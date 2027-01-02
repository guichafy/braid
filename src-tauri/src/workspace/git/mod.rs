//! The only place where Braid runs Git in the person's repository. The open folder may be
//! untrusted, so nothing its configuration names can run; the person's global one still counts.

pub(crate) mod changes;
pub(crate) mod network;
pub(crate) mod setup;

use crate::{
    dev_server::runner::{resolve_binary_outside_repo, signal_process_group},
    error::{AppError, AppResult},
};
use std::{
    collections::BTreeSet,
    ffi::OsString,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const READ_LIMIT: Duration = Duration::from_secs(60);
const WRITE_LIMIT: Duration = Duration::from_secs(5 * 60);

#[cfg(windows)]
const NO_HOOKS: &str = "core.hooksPath=NUL";
#[cfg(not(windows))]
const NO_HOOKS: &str = "core.hooksPath=/dev/null";

/// Where Git LFS is told to download from, so that it never picks a server or `ssh`.
const NO_LFS_SERVER: &str = "file:///dev/null";

const OVERRIDES: &[&str] = &[
    NO_HOOKS,
    "core.fsmonitor=false",
    "commit.gpgSign=false",
    // `commit` would otherwise diff, and run a textconv of the repository, to fill the message.
    "commit.verbose=false",
    // Both would otherwise run `gpg.program` in `merge` and `log`.
    "merge.verifySignatures=false",
    "log.showSignature=false",
    "gc.auto=0",
    "maintenance.auto=false",
    "protocol.allow=never",
    "credential.helper=",
    "submodule.recurse=false",
    // Both make Git run another Git inside a submodule.
    "diff.submodule=short",
    "status.submoduleSummary=false",
    "merge.autoStash=false",
    // What the agent is told about the markers of a conflict.
    "merge.conflictStyle=merge",
    // Signing and verifying are also turned off by flags; these cover what flags do not reach.
    "gpg.program=false",
    "gpg.openpgp.program=false",
    "gpg.x509.program=false",
    "gpg.ssh.program=false",
    // Git LFS ignores `protocol.allow`. Objects already here are used; the rest stay pointers.
    // The address is `NO_LFS_SERVER`, and `blocked_option` refuses a rewrite of it.
    "lfs.url=file:///dev/null",
    "lfs.skipdownloaderrors=true",
    "core.sshCommand=false",
    "core.askPass=",
];

/// What a folder is to Git: the root of its repository, or without one; or part of another.
pub(crate) enum Opened {
    Root(Git),
    Inside(PathBuf),
}

#[derive(Clone)]
pub(crate) struct Git {
    root: PathBuf,
    binary: PathBuf,
    path: OsString,
    home: Option<OsString>,
    config_home: Option<OsString>,
    /// How the person reaches the network. Only `network` passes it on.
    proxies: Vec<(&'static str, OsString)>,
    /// Paths that never go into a commit, besides the ones `changes` withholds by name.
    keep_out: BTreeSet<String>,
}

#[derive(Default)]
pub(crate) struct Worktree {
    /// As `canonicalize` gives it, which on Windows is not how Git writes it.
    pub path: PathBuf,
    pub head: String,
    /// The whole reference.
    pub branch: String,
    /// What a killed `worktree add` leaves: part of the files of the branch.
    pub half_made: bool,
    /// Its folder was deleted.
    pub gone: bool,
}

/// Of a file or folder that was deleted, the folder where it was still tells.
fn canonical(path: &Path) -> PathBuf {
    let above = || Some(path.parent()?.canonicalize().ok()?.join(path.file_name()?));
    let found = path.canonicalize().ok().or_else(above);
    found.unwrap_or_else(|| path.into())
}

impl Git {
    /// Refuses a repository whose own configuration would run a program, and a folder that is
    /// only part of a repository, so that nothing is committed from a subfolder.
    pub(crate) fn open(root: &Path) -> AppResult<Self> {
        let mut git = Self::open_in(
            root,
            std::env::var_os("HOME"),
            std::env::var_os("XDG_CONFIG_HOME"),
        )?;
        let found = |name| Some((name, std::env::var_os(name)?));
        git.proxies = network::PROXIES.into_iter().filter_map(found).collect();
        Ok(git)
    }

    /// For tests, which never read the Git configuration of the computer.
    #[cfg(test)]
    pub(in crate::workspace) fn open_with_home(root: &Path, home: &Path) -> AppResult<Self> {
        Self::open_in(root, Some(home.into()), None)
    }

    fn open_in(
        root: &Path,
        home: Option<OsString>,
        config_home: Option<OsString>,
    ) -> AppResult<Self> {
        match Self::discover_in(root, home, config_home)? {
            Opened::Root(git) => Ok(git),
            Opened::Inside(_) => Err(invalid(
                "Esta pasta faz parte de outro repositório. Abra a pasta principal dele.",
            )),
        }
    }

    /// `open` that also tells where the repository around the folder is.
    fn discover(root: &Path) -> AppResult<Opened> {
        Self::discover_in(
            root,
            std::env::var_os("HOME"),
            std::env::var_os("XDG_CONFIG_HOME"),
        )
    }

    fn discover_in(
        root: &Path,
        home: Option<OsString>,
        config_home: Option<OsString>,
    ) -> AppResult<Opened> {
        let root = root
            .canonicalize()
            .map_err(|_| invalid("Não encontrei a pasta do projeto."))?;
        let (binary, path) = resolve_binary_outside_repo("git", &root).map_err(|_| {
            invalid("Não encontrei o Git no PATH. Confira a instalação e tente novamente.")
        })?;
        let git = Self {
            root,
            binary,
            path,
            home,
            config_home,
            proxies: Vec::new(),
            keep_out: BTreeSet::new(),
        };
        let own = git.root.join(".git").symlink_metadata().is_ok();
        // Before the options: a folder inside a repository is told so, whatever that one has.
        if !own {
            if let Some(outer) = git.enclosing()? {
                return Ok(Opened::Inside(outer));
            }
        }
        let unreadable = || {
            invalid("O Git não conseguiu ler o repositório desta pasta. Confira a pasta .git e quem é o dono dela.")
        };
        let config = git
            .run(&["config", "--list", "-z", "--show-scope", "--includes"])
            .map_err(|error| if own { unreadable() } else { error })?;
        if let Some(option) = blocked_option(&config) {
            return Err(invalid(&format!(
                "A configuração deste repositório não é segura para o Braid ({option}). Remova a opção para usar o Git pelo Braid."
            )));
        }
        // Otherwise it would pass for a folder without Git, or for part of the one around it.
        if own && !git.reads_own_repository()? {
            return Err(unreadable());
        }
        Ok(Opened::Root(git))
    }

    fn reads_own_repository(&self) -> AppResult<bool> {
        let (status, output) = self.execute(
            &["rev-parse", "--show-toplevel", "--show-prefix"],
            b"",
            None,
        )?;
        if status.success() {
            // The second line is empty at the root.
            return Ok(output.ends_with(b"\n\n"));
        }
        // A bare repository has no work tree.
        let dot_git = self.root.join(".git").canonicalize().ok();
        Ok(self
            .bare_directory()?
            .is_some_and(|found| Some(found) == dot_git))
    }

    /// The root of the repository around a folder that has no `.git` of its own.
    fn enclosing(&self) -> AppResult<Option<PathBuf>> {
        let (status, output) = self.execute(
            &["rev-parse", "--show-toplevel", "--show-prefix"],
            b"",
            None,
        )?;
        if status.success() {
            if output.ends_with(b"\n\n") {
                return Ok(None);
            }
            let top = String::from_utf8_lossy(&output);
            return Ok(Some(top.lines().next().unwrap_or_default().into()));
        }
        if let Some(found) = self.bare_directory()? {
            return Ok(match found.parent() {
                _ if found == self.root => None,
                Some(parent) if found.ends_with(".git") => Some(parent.into()),
                _ => Some(found),
            });
        }
        // Git may refuse to read a repository that is there, such as one of another owner.
        Ok(self
            .root
            .ancestors()
            .skip(1)
            .find(|folder| folder.join(".git").symlink_metadata().is_ok())
            .map(Path::to_path_buf))
    }

    /// The Git folder found from here, when Git can read one without a work tree.
    fn bare_directory(&self) -> AppResult<Option<PathBuf>> {
        let (status, output) = self.execute(&["rev-parse", "--absolute-git-dir"], b"", None)?;
        if !status.success() {
            return Ok(None);
        }
        let path = changes::utf8(output.strip_suffix(b"\n").unwrap_or(&output))?;
        Ok(Path::new(path).canonicalize().ok())
    }

    pub(crate) fn keeping_out(mut self, paths: impl IntoIterator<Item = String>) -> Self {
        self.keep_out.extend(paths);
        self
    }

    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    /// Where Git keeps `name`, also in a linked worktree.
    pub(crate) fn git_path(&self, name: &str) -> AppResult<PathBuf> {
        let output = self.run(&["rev-parse", "--git-path", name])?;
        // Only the line break: the folder may end in a space.
        let path = changes::utf8(output.strip_suffix(b"\n").unwrap_or(&output))?;
        Ok(self.root.join(path))
    }

    pub(crate) fn run(&self, args: &[&str]) -> AppResult<Vec<u8>> {
        self.run_with(args, b"", None)
    }

    pub(crate) fn run_with(
        &self,
        args: &[&str],
        stdin: &[u8],
        index: Option<&Path>,
    ) -> AppResult<Vec<u8>> {
        let (status, output) = self.execute(args, stdin, index)?;
        if !status.success() {
            return Err(failed());
        }
        Ok(output)
    }

    /// `None` when Git answers with status 1, which is how it says "no".
    pub(crate) fn ask(&self, args: &[&str]) -> AppResult<Option<Vec<u8>>> {
        let (status, output) = self.execute(args, b"", None)?;
        match status.code() {
            Some(0) => Ok(Some(output)),
            Some(1) => Ok(None),
            _ => Err(failed()),
        }
    }

    /// The tree that merging `theirs` into `ours` gives, markers included, whether it is free of
    /// conflicts, and the files that have them. Changes neither the index nor the work tree.
    pub(crate) fn merge_tree(
        &self,
        ours: &str,
        theirs: &str,
    ) -> AppResult<(bool, String, Vec<Vec<u8>>)> {
        let args = [
            "merge-tree",
            "--write-tree",
            "--name-only",
            "--no-messages",
            "-z",
            ours,
            theirs,
        ];
        let (status, output) = self.execute(&args, b"", None)?;
        let Some(code @ (0 | 1)) = status.code() else {
            return Err(failed());
        };
        let mut fields = output.split(|byte| *byte == 0);
        let tree = String::from_utf8_lossy(fields.next().unwrap_or_default()).into_owned();
        Ok((code == 0, tree, fields.map(<[u8]>::to_vec).collect()))
    }

    pub(crate) fn head(&self) -> AppResult<String> {
        self.text(&["rev-parse", "HEAD"])
    }

    pub(crate) fn worktrees(&self) -> AppResult<Vec<Worktree>> {
        let listed = self.run(&["worktree", "list", "--porcelain", "-z"])?;
        let mut found: Vec<Worktree> = Vec::new();
        for line in String::from_utf8_lossy(&listed).split('\0') {
            let (name, value) = line.split_once(' ').unwrap_or((line, ""));
            match (name, found.last_mut()) {
                ("worktree", _) => found.push(Worktree {
                    path: canonical(Path::new(value)),
                    ..Default::default()
                }),
                ("HEAD", Some(at)) => at.head = value.into(),
                ("branch", Some(at)) => at.branch = value.into(),
                ("locked", Some(at)) => at.half_made = value == "initializing",
                ("prunable", Some(at)) => at.gone = true,
                _ => {}
            }
        }
        Ok(found)
    }

    pub(crate) fn text(&self, args: &[&str]) -> AppResult<String> {
        Ok(String::from_utf8_lossy(&self.run(args)?)
            .trim_end()
            .to_owned())
    }

    /// Whether the index has a gitlink. Git looks inside those folders, under their own
    /// configuration, which `open` never saw.
    pub(crate) fn has_submodules(&self) -> AppResult<bool> {
        self.has_gitlink(None)
    }

    fn has_gitlink(&self, index: Option<&Path>) -> AppResult<bool> {
        let entries = self.run_with(&["ls-files", "-s", "-z", "--", ":/"], b"", index)?;
        Ok(entries
            .split(|byte| *byte == 0)
            .any(|entry| entry.starts_with(b"160000 ")))
    }

    fn execute(
        &self,
        args: &[&str],
        stdin: &[u8],
        index: Option<&Path>,
    ) -> AppResult<(ExitStatus, Vec<u8>)> {
        // Unlike `status` and `diff`, it cannot be told to stay out of a submodule.
        if subcommand(args).is_some_and(|at| args[at] == "commit") && self.has_gitlink(index)? {
            return Err(invalid(
                "Projetos com submódulos ainda não são aceitos pelo Braid.",
            ));
        }
        let mut child = self.command(args, index).spawn().map_err(|_| failed())?;
        if let Some(mut pipe) = child.stdin.take() {
            let input = stdin.to_vec();
            // Git may answer before it reads everything; its status tells whether that was fine.
            thread::spawn(move || pipe.write_all(&input));
        }
        finish(child, limit(args))
    }

    fn command(&self, args: &[&str], index: Option<&Path>) -> Command {
        let mut command = Command::new(&self.binary);
        command
            .current_dir(&self.root)
            .env_clear()
            .env("PATH", &self.path)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_EDITOR", "true")
            .env("LC_ALL", "C")
            // Keeps `status` from rewriting the index, and locking it, just to note new file times.
            .env("GIT_OPTIONAL_LOCKS", "0")
            // Empty list: a repository cannot re-enable a transport, not even for a lazy fetch.
            .env("GIT_ALLOW_PROTOCOL", "")
            // Both would show other commits than the ones that `push` sends.
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env(
                "GIT_GRAFT_FILE",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            );
        if let Some(home) = &self.home {
            command.env("HOME", home);
        }
        if let Some(config_home) = &self.config_home {
            command.env("XDG_CONFIG_HOME", config_home);
        }
        #[cfg(windows)]
        for name in ["SystemRoot", "USERPROFILE"] {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        if let Some(index) = index {
            command.env("GIT_INDEX_FILE", index);
        }
        for option in OVERRIDES {
            command.args(["-c", option]);
        }
        let split = subcommand(args).map_or(args.len(), |at| at + 1);
        let (head, rest) = args.split_at(split);
        command.args(head).args(inserted_flags(head.last()));
        command.args(rest);
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        #[cfg(windows)]
        crate::dev_server::runner::without_console(&mut command);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        command
    }
}

/// Where the subcommand is, after global options such as `--literal-pathspecs`.
fn subcommand(args: &[&str]) -> Option<usize> {
    let mut at = 0;
    while let Some(arg) = args.get(at) {
        match *arg {
            "-c" | "-C" => at += 2,
            option if option.starts_with('-') => at += 1,
            _ => return Some(at),
        }
    }
    None
}

/// What goes right after the subcommand, so that the configuration of the repository cannot
/// choose otherwise.
fn inserted_flags(subcommand: Option<&&str>) -> &'static [&'static str] {
    match subcommand.copied() {
        // `dirty`: Git does not look inside a submodule, where another configuration rules.
        Some("diff") => &[
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=dirty",
        ],
        Some("status") => &["--ignore-submodules=dirty"],
        Some("commit") => &["--no-gpg-sign"],
        Some("merge") => &[
            "--no-gpg-sign",
            "--no-verify-signatures",
            "--no-squash",
            "--no-autostash",
            "--commit",
        ],
        _ => &[],
    }
}

/// Anything not known to only read gets the longer limit.
fn limit(args: &[&str]) -> Duration {
    let Some(at) = subcommand(args) else {
        return WRITE_LIMIT;
    };
    let rest = &args[at + 1..];
    let reads = match args[at] {
        "cat-file" | "config" | "diff" | "diff-tree" | "grep" | "ls-files" | "ls-tree"
        | "merge-base" | "rev-list" | "rev-parse" | "status" => true,
        "worktree" => rest.first() == Some(&"list"),
        // With a second name it points the first one somewhere else.
        "symbolic-ref" => rest.iter().filter(|arg| !arg.starts_with('-')).count() <= 1,
        _ => false,
    };
    if reads {
        READ_LIMIT
    } else {
        WRITE_LIMIT
    }
}

fn finish(mut child: Child, limit: Duration) -> AppResult<(ExitStatus, Vec<u8>)> {
    let deadline = Instant::now() + limit;
    let receiver = read(child.stdout.take());
    // Not a join: a grandchild may keep the pipe open after Git is gone.
    let output = receiver.recv_timeout(limit);
    while output.is_ok() && Instant::now() < deadline {
        if let Some(status) = child.try_wait().map_err(|_| failed())? {
            let output = output.map_err(|_| failed())?.map_err(|_| failed())?;
            return Ok((status, output));
        }
        thread::sleep(Duration::from_millis(5));
    }
    stop(&mut child);
    Err(invalid("O Git demorou demais e foi interrompido."))
}

/// Reads while Git runs, so that a full pipe does not stop it.
fn read(pipe: Option<impl Read + Send + 'static>) -> mpsc::Receiver<std::io::Result<Vec<u8>>> {
    let (sender, receiver) = mpsc::channel();
    if let Some(mut pipe) = pipe {
        thread::spawn(move || {
            let mut output = Vec::new();
            sender.send(pipe.read_to_end(&mut output).map(|_| output))
        });
    }
    receiver
}

/// Ends the whole process group: gently first, so that Git removes its lock files.
fn stop(child: &mut Child) {
    signal_process_group(child.id(), false);
    let grace = Instant::now() + Duration::from_secs(2);
    while Instant::now() < grace && matches!(child.try_wait(), Ok(None)) {
        thread::sleep(Duration::from_millis(5));
    }
    // Also reaches the children that ignored the first signal.
    signal_process_group(child.id(), true);
    let _ = child.wait();
}

/// One option that `git config --list -z --show-scope` gives.
struct Entry {
    /// Of the repository, and not of the person.
    own: bool,
    key: String,
    section: String,
    subsection: String,
    name: String,
    value: String,
}

fn entries(config: &[u8]) -> Vec<Entry> {
    let mut fields = config.split(|byte| *byte == 0);
    let mut found = Vec::new();
    while let (Some(scope), Some(entry)) = (fields.next(), fields.next()) {
        let entry = String::from_utf8_lossy(entry);
        let (key, value) = entry.split_once('\n').unwrap_or((&entry, ""));
        let (section, rest) = key.split_once('.').unwrap_or((key, ""));
        let (subsection, name) = rest.rsplit_once('.').unwrap_or(("", rest));
        found.push(Entry {
            own: scope == b"local" || scope == b"worktree",
            key: key.into(),
            section: section.to_ascii_lowercase(),
            subsection: subsection.into(),
            name: name.to_ascii_lowercase(),
            value: value.into(),
        });
    }
    found
}

/// First option of the repository (`local` and `worktree` scopes) that names a program which
/// local commands would run despite `OVERRIDES`, or that moves the work tree elsewhere.
/// shortcut: checked on `open` only, so a configuration changed afterwards is seen by the next one.
fn blocked_option(config: &[u8]) -> Option<String> {
    for entry in entries(config).iter().filter(|entry| entry.own) {
        let (subsection, value) = (&entry.subsection, entry.value.as_str());
        let blocked = match (entry.section.as_str(), entry.name.as_str()) {
            ("core", "worktree") => subsection.is_empty(),
            // Git LFS applies these to `lfs.url` too, which would undo the override.
            // Not echoed with its URL, which may carry a token.
            ("url", "insteadof") if NO_LFS_SERVER.starts_with(value) => {
                return Some("url.insteadOf".into())
            }
            ("filter", "clean") => value != "git-lfs clean -- %f",
            ("filter", "smudge") => value != "git-lfs smudge -- %f",
            ("filter", "process") => value != "git-lfs filter-process",
            ("merge", "driver") | ("hook", "command") => !subsection.is_empty(),
            // Git LFS runs these itself.
            ("lfs", "clean" | "smudge") => subsection.starts_with("extension."),
            ("lfs", "path") => subsection.starts_with("customtransfer."),
            // Its condition may only hold later, in a worktree or on another branch. Not
            // echoed with the condition, which is a path of this machine.
            ("includeif", "path") => return Some("includeIf".into()),
            _ => false,
        };
        if blocked {
            return Some(entry.key.clone());
        }
    }
    None
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

fn failed() -> AppError {
    invalid("O Git não conseguiu concluir a operação neste projeto.")
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::{fs, path::PathBuf, time::Instant};

    /// A repository and a HOME of its own, so the machine's Git configuration does not count.
    pub(crate) struct Project {
        _temp: tempfile::TempDir,
        pub(crate) root: PathBuf,
        pub(crate) home: PathBuf,
    }

    impl Project {
        pub(crate) fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let base = temp.path().canonicalize().unwrap();
            let (root, home) = (base.join("project"), base.join("home"));
            fs::create_dir_all(&root).unwrap();
            fs::create_dir_all(&home).unwrap();
            fs::write(
                home.join(".gitconfig"),
                "[user]\n\tname = Ada\n\temail = ada@example.com\n",
            )
            .unwrap();
            let project = Self {
                _temp: temp,
                root,
                home,
            };
            project.open().unwrap().run(&["init", "--quiet"]).unwrap();
            project
        }

        pub(crate) fn open(&self) -> AppResult<Git> {
            self.open_at(&self.root)
        }

        pub(crate) fn open_at(&self, root: &Path) -> AppResult<Git> {
            Git::open_in(root, Some(self.home.clone().into()), None)
        }

        pub(super) fn configure(&self, text: &str) {
            let path = self.root.join(".git/config");
            let config = fs::read_to_string(&path).unwrap();
            fs::write(path, format!("{config}\n{text}\n")).unwrap();
        }

        fn refusal(&self) -> String {
            match self.open() {
                Ok(_) => panic!("the repository was accepted"),
                Err(error) => error.to_string(),
            }
        }
    }

    #[test]
    fn a_folder_without_git_opens() {
        let project = Project::new();
        fs::remove_dir_all(project.root.join(".git")).unwrap();
        project.open().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn husky_hooks_do_not_block_and_do_not_run() {
        use std::os::unix::fs::PermissionsExt;
        let project = Project::new();
        project.configure("[core]\n\thooksPath = .husky");
        fs::create_dir(project.root.join(".husky")).unwrap();
        let hook = project.root.join(".husky/pre-commit");
        fs::write(&hook, "#!/bin/sh\ntouch ran\n").unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        let git = project.open().unwrap();
        git.run(&["add", "."]).unwrap();
        git.run(&["commit", "--quiet", "-m", "first"]).unwrap();
        assert_eq!(git.text(&["log", "--format=%an %s"]).unwrap(), "Ada first");
        assert!(!project.root.join("ran").exists());
    }

    #[test]
    fn repository_programs_are_refused_by_name() {
        for (section, name) in [
            ("filter \"x\"", "filter.x.clean"),
            ("filter \"x\"", "filter.x.smudge"),
            ("Filter \"x\"", "filter.x.process"),
            ("merge \"x\"", "merge.x.driver"),
            ("hook \"x\"", "hook.x.command"),
            ("lfs \"extension.x\"", "lfs.extension.x.clean"),
            ("lfs \"customtransfer.x\"", "lfs.customtransfer.x.path"),
        ] {
            let project = Project::new();
            let variable = name.rsplit('.').next().unwrap();
            project.configure(&format!("[{section}]\n\t{variable} = run-me"));
            assert!(project.refusal().contains(name), "{name}");
        }
    }

    #[test]
    fn a_conditional_include_is_refused() {
        // It may only apply inside a worktree or on a branch that does not exist yet.
        let project = Project::new();
        project.configure("[includeIf \"onbranch:braid/**\"]\n\tpath = later");
        assert!(project.refusal().contains("includeIf"));
    }

    #[test]
    fn standard_lfs_filter_is_accepted() {
        let project = Project::new();
        project.configure(
            "[filter \"lfs\"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process",
        );
        project.open().unwrap();
    }

    #[test]
    fn other_lfs_command_is_refused() {
        let project = Project::new();
        project.configure("[filter \"lfs\"]\n\tclean = sh -c x");
        assert!(project.refusal().contains("filter.lfs.clean"));
    }

    #[test]
    fn an_included_file_is_checked_too() {
        let project = Project::new();
        fs::write(
            project.root.join(".git/extra"),
            "[merge \"x\"]\n\tdriver = run-me\n",
        )
        .unwrap();
        project.configure("[include]\n\tpath = extra");
        assert!(project.refusal().contains("merge.x.driver"));
    }

    #[test]
    fn the_person_global_programs_do_not_block() {
        let project = Project::new();
        fs::write(
            project.home.join(".gitconfig"),
            "[filter \"x\"]\n\tclean = mine\n",
        )
        .unwrap();
        project.open().unwrap();
    }

    #[test]
    fn a_command_past_the_limit_is_killed() {
        let project = Project::new();
        let git = project.open().unwrap();
        let mut child = git.command(&["cat-file", "--batch"], None).spawn().unwrap();
        // Held open, so Git keeps waiting for the next object name.
        let _stdin = child.stdin.take();
        let started = Instant::now();
        let error = finish(child, Duration::from_millis(50)).unwrap_err();
        assert!(error.to_string().contains("demorou"));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn errors_do_not_carry_the_output_of_git() {
        let project = Project::new();
        let git = project.open().unwrap();
        let error = git.run(&["cat-file", "-p", "deadbeef"]).unwrap_err();
        assert!(!error.to_string().contains("deadbeef"));
        assert!(!error.to_string().contains("fatal"));
        project.configure("[filter \"x\"]\n\tclean = /opt/private/tool --token=abc");
        let error = project.refusal();
        assert!(!error.contains("/opt/private") && !error.contains("abc"));
        project.configure("[broken");
        assert!(!project.refusal().contains("config line"));
    }

    #[test]
    fn a_status_of_one_means_no() {
        let project = Project::new();
        let git = project.open().unwrap();
        assert!(git
            .ask(&["config", "--get", "braid.none"])
            .unwrap()
            .is_none());
        assert!(git
            .ask(&["config", "--get", "user.name"])
            .unwrap()
            .is_some());
        assert!(git.ask(&["cat-file", "-p", "deadbeef"]).is_err());
    }

    #[test]
    fn a_private_index_and_stdin_leave_the_repository_index_alone() {
        let project = Project::new();
        fs::write(project.root.join("a"), "a").unwrap();
        let git = project.open().unwrap();
        let index = project.home.join("index");
        git.run_with(&["update-index", "--add", "--stdin"], b"a\n", Some(&index))
            .unwrap();
        assert!(index.is_file());
        assert!(git.text(&["ls-files"]).unwrap().is_empty());
    }

    #[test]
    fn diff_programs_of_the_repository_do_not_run() {
        let project = Project::new();
        project.configure("[diff]\n\texternal = touch ran");
        fs::write(project.root.join("a"), "a\n").unwrap();
        // `open` itself reads the machine's global configuration, which is never refused.
        Git::open(&project.root).unwrap();
        let git = project.open().unwrap();
        git.run(&["add", "a"]).unwrap();
        git.run(&["commit", "--quiet", "-m", "first"]).unwrap();
        fs::write(project.root.join("a"), "b\n").unwrap();
        for args in [&["diff"][..], &["--literal-pathspecs", "diff"]] {
            assert!(git.text(args).unwrap().contains("+b"));
        }
        assert!(!project.root.join("ran").exists());
    }

    /// A commit with the given files of the project, so that other tests have a history.
    pub(crate) fn commit(git: &Git, message: &str) {
        git.run(&["add", "."]).unwrap();
        git.run(&["commit", "--quiet", "-m", message]).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_nested_repository_runs_none_of_its_programs() {
        let project = Project::new();
        let marker = project.home.join("ran");
        let nested = Project {
            _temp: tempfile::tempdir().unwrap(),
            root: project.root.join("nested"),
            home: project.home.clone(),
        };
        project
            .open()
            .unwrap()
            .run(&["init", "--quiet", "nested"])
            .unwrap();
        let inner = nested.open().unwrap();
        fs::write(nested.root.join("a"), "a\n").unwrap();
        commit(&inner, "inner");
        let git = project.open().unwrap();
        assert!(!git.has_submodules().unwrap());
        git.run(&["add", "."]).unwrap();
        // `run` refuses it, and the history is needed below.
        let commit = git
            .command(&["commit", "--quiet", "-m", "outer"], None)
            .status()
            .unwrap();
        assert!(commit.success());
        assert!(git.has_submodules().unwrap());
        nested.configure(&format!(
            "[filter \"x\"]\n\tclean = touch {}; cat",
            marker.display()
        ));
        fs::write(nested.root.join(".git/info/attributes"), "* filter=x\n").unwrap();
        fs::write(nested.root.join("a"), "b\n").unwrap();
        // What the repository could use to have Git look inside anyway.
        fs::write(
            project.root.join(".gitmodules"),
            "[submodule \"n\"]\n\tpath = nested\n\turl = ./nested\n",
        )
        .unwrap();
        project.configure(
            "[submodule \"n\"]\n\tignore = none\n\turl = ./nested\n\tactive = true\n[diff]\n\tsubmodule = diff\n\tignoreSubmodules = none\n[status]\n\tsubmoduleSummary = true",
        );
        for args in [
            &["status", "--porcelain=v2", "-z", "--untracked-files=all"][..],
            &["status"],
            &["diff"],
            &["diff", "--name-only", "HEAD"],
            &["--literal-pathspecs", "diff"],
        ] {
            git.run(args).unwrap();
            assert!(!marker.exists(), "{args:?}");
        }
        let error = git.run(&["commit", "-m", "nothing"]);
        let error = error.unwrap_err().to_string();
        assert!(error.contains("submódulos"), "{error}");
        assert!(!marker.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_worktree_has_its_real_path_also_when_it_was_deleted() {
        let project = Project::new();
        fs::write(project.root.join("a"), "a").unwrap();
        let git = project.open().unwrap();
        commit(&git, "first");
        let copy = project.home.join("copy");
        let path = copy.to_str().unwrap();
        git.run(&["worktree", "add", "--quiet", "-b", "side", path])
            .unwrap();
        // Written as another program may write it, as Git does on Windows.
        let link = project.root.with_file_name("link");
        std::os::unix::fs::symlink(&project.home, &link).unwrap();
        let written = link.join("copy/.git").display().to_string();
        fs::write(project.root.join(".git/worktrees/copy/gitdir"), written).unwrap();
        for gone in [false, true] {
            let found = git.worktrees().unwrap();
            assert_eq!(found[1].path, copy, "{gone}");
            assert_eq!(
                (found[1].branch.as_str(), found[1].gone),
                ("refs/heads/side", gone)
            );
            let _ = fs::remove_dir_all(&copy);
        }
    }

    #[test]
    fn a_configuration_of_one_worktree_is_checked_when_it_is_opened() {
        let project = Project::new();
        fs::write(project.root.join("a"), "a").unwrap();
        let git = project.open().unwrap();
        commit(&git, "first");
        let copy = project.home.join("copy");
        git.run(&[
            "worktree",
            "add",
            "--quiet",
            "--detach",
            copy.to_str().unwrap(),
        ])
        .unwrap();
        let open = || Git::open_in(&copy, Some(project.home.clone().into()), None);
        open().unwrap();
        project.configure("[extensions]\n\tworktreeConfig = true");
        fs::write(
            project.root.join(".git/worktrees/copy/config.worktree"),
            "[filter \"x\"]\n\tclean = run-me\n",
        )
        .unwrap();
        project.open().unwrap();
        let error = open().err().expect("refused").to_string();
        assert!(error.contains("filter.x.clean"));
    }

    #[test]
    fn a_work_tree_elsewhere_is_refused() {
        let project = Project::new();
        project.configure("[core]\n\tworktree = /elsewhere");
        assert!(project.refusal().contains("core.worktree"));
    }

    #[cfg(unix)]
    #[test]
    fn signature_programs_of_the_repository_do_not_run() {
        use std::os::unix::fs::PermissionsExt;
        let project = Project::new();
        let marker = project.home.join("ran");
        let program = project.home.join("gpg");
        fs::write(&program, format!("#!/bin/sh\ntouch {}\n", marker.display())).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        let git = project.open().unwrap();
        fs::write(project.root.join("a"), "a").unwrap();
        commit(&git, "first");
        let tree = git.text(&["rev-parse", "HEAD^{tree}"]).unwrap();
        let head = git.text(&["rev-parse", "HEAD"]).unwrap();
        let branch = git.text(&["symbolic-ref", "--short", "HEAD"]).unwrap();
        let signed = format!(
            "tree {tree}\nparent {head}\nauthor A <a@b> 1 +0000\ncommitter A <a@b> 1 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\nsigned\n"
        );
        let id = git
            .run_with(
                &["hash-object", "-t", "commit", "-w", "--stdin"],
                signed.as_bytes(),
                None,
            )
            .unwrap();
        let id = String::from_utf8(id).unwrap();
        git.run(&["update-ref", "refs/heads/side", id.trim()])
            .unwrap();
        let path = program.display();
        project.configure(&format!(
            "[gpg]\n\tprogram = {path}\n[gpg \"openpgp\"]\n\tprogram = {path}\n[format]\n\tpretty = %G?\n[branch \"{branch}\"]\n\tmergeOptions = --verify-signatures -S --squash --autostash --no-commit"
        ));
        git.run(&["log", "side"]).unwrap();
        git.run(&["show", "side"]).unwrap();
        git.run(&["merge", "--ff-only", "side"]).unwrap();
        assert_eq!(git.text(&["rev-parse", "HEAD"]).unwrap(), id.trim());
        git.run(&["reset", "--quiet", "--hard", &head]).unwrap();
        git.run(&["merge", "--no-ff", "--no-edit", "side"]).unwrap();
        assert!(git.text(&["rev-parse", "HEAD^2"]).is_ok());
        assert!(!marker.exists());
    }

    #[test]
    fn git_lfs_cannot_reach_the_network() {
        let project = Project::new();
        project.configure(
            "[core]\n\tsshCommand = run-me\n\taskPass = run-me\n[lfs]\n\turl = ssh://elsewhere\n\tskipDownloadErrors = false",
        );
        let git = project.open().unwrap();
        for (key, value) in [
            ("core.sshCommand", "false"),
            ("core.askPass", ""),
            ("lfs.url", "file:///dev/null"),
            ("lfs.skipdownloaderrors", "true"),
        ] {
            assert_eq!(git.text(&["config", "--get", key]).unwrap(), value, "{key}");
        }
    }

    #[test]
    fn a_rewrite_of_the_address_git_lfs_is_given_is_refused() {
        for prefix in ["file:///dev/null", "file:"] {
            let project = Project::new();
            project.configure(&format!(
                "[url \"https://token@elsewhere/\"]\n\tinsteadOf = {prefix}"
            ));
            let error = project.refusal();
            assert!(
                error.contains("url.insteadOf") && !error.contains("token"),
                "{error}"
            );
        }
        let project = Project::new();
        project.configure("[url \"git@host:\"]\n\tinsteadOf = https://host/");
        project.open().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_child_of_git_does_not_outlive_the_limit() {
        let project = Project::new();
        let late = project.root.join("late");
        fs::write(
            project.home.join(".gitconfig"),
            "[alias]\n\tslow = \"!(trap '' TERM; sleep 1; touch late) & sleep 30\"\n",
        )
        .unwrap();
        let git = project.open().unwrap();
        let child = git.command(&["slow"], None).spawn().unwrap();
        finish(child, Duration::from_millis(200)).unwrap_err();
        std::thread::sleep(Duration::from_millis(1500));
        assert!(!late.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_verbose_commit_runs_no_textconv() {
        let project = Project::new();
        project.configure("[commit]\n\tverbose = true\n[diff \"x\"]\n\ttextconv = touch ran; cat");
        fs::write(project.root.join(".gitattributes"), "* diff=x\n").unwrap();
        let git = project.open().unwrap();
        commit(&git, "first");
        fs::write(project.root.join(".gitattributes"), "* diff=x\n\n").unwrap();
        git.run(&["add", "."]).unwrap();
        // Without a message Git gives up, after filling the template.
        assert!(git.run(&["commit"]).is_err());
        assert!(!project.root.join("ran").exists());
    }

    #[test]
    fn a_subfolder_of_a_repository_does_not_open() {
        let project = Project::new();
        let folder = project.root.join("app");
        fs::create_dir(&folder).unwrap();
        let error = Git::open_in(&folder, Some(project.home.clone().into()), None)
            .err()
            .expect("refused");
        assert!(error.to_string().contains("outro repositório"));
    }

    #[test]
    fn a_missing_folder_is_reported_without_the_system_error() {
        let project = Project::new();
        let error = Git::open(&project.root.join("none"))
            .err()
            .expect("refused");
        assert!(!error.to_string().contains("os error"));
    }

    #[test]
    fn reads_have_the_shorter_limit() {
        for args in [
            &["worktree", "list", "--porcelain"][..],
            &["merge-base", "a", "b"],
            &["rev-list", "a"],
            &["diff-tree", "a"],
            &["--literal-pathspecs", "ls-files"],
            &["symbolic-ref", "--quiet", "--short", "HEAD"],
            &["-c", "a.b=c", "status"],
        ] {
            assert_eq!(limit(args), READ_LIMIT, "{args:?}");
        }
        for args in [
            &["worktree", "add", "x"][..],
            &["symbolic-ref", "HEAD", "refs/heads/x"],
            &["--literal-pathspecs", "add", "x"],
            &["commit"],
        ] {
            assert_eq!(limit(args), WRITE_LIMIT, "{args:?}");
        }
    }
}
