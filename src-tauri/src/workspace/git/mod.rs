//! The only place where Braid runs Git in the person's repository. The open folder may be
//! untrusted, so nothing its configuration names can run; the person's global one still counts.

use crate::error::{AppError, AppResult};
use std::{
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

const OVERRIDES: &[&str] = &[
    NO_HOOKS,
    "core.fsmonitor=false",
    "commit.gpgSign=false",
    // Both would otherwise run `gpg.program` in `merge` and `log`.
    "merge.verifySignatures=false",
    "log.showSignature=false",
    "gc.auto=0",
    "maintenance.auto=false",
    "protocol.allow=never",
    "credential.helper=",
    "submodule.recurse=false",
];

#[derive(Clone)]
pub(crate) struct Git {
    root: PathBuf,
    binary: PathBuf,
    path: OsString,
    home: Option<OsString>,
    config_home: Option<OsString>,
}

impl Git {
    /// Refuses a repository whose own configuration would run a program.
    pub(crate) fn open(root: &Path) -> AppResult<Self> {
        Self::open_in(
            root,
            std::env::var_os("HOME"),
            std::env::var_os("XDG_CONFIG_HOME"),
        )
    }

    fn open_in(
        root: &Path,
        home: Option<OsString>,
        config_home: Option<OsString>,
    ) -> AppResult<Self> {
        let root = root.canonicalize()?;
        let (binary, path) = crate::dev_server::runner::resolve_binary_outside_repo("git", &root)
            .map_err(|_| {
            invalid("Não encontrei o Git no PATH. Confira a instalação e tente novamente.")
        })?;
        let git = Self {
            root,
            binary,
            path,
            home,
            config_home,
        };
        let config = git.run(&["config", "--list", "-z", "--show-scope", "--includes"])?;
        if let Some(option) = blocked_option(&config) {
            return Err(invalid(&format!(
                "A configuração deste repositório pode executar um programa ({option}). Remova a opção para usar o Git pelo Braid."
            )));
        }
        Ok(git)
    }

    /// The same repository seen from another worktree.
    pub(crate) fn at(&self, root: &Path) -> Self {
        Self {
            root: root.to_owned(),
            ..self.clone()
        }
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

    pub(crate) fn text(&self, args: &[&str]) -> AppResult<String> {
        Ok(String::from_utf8_lossy(&self.run(args)?)
            .trim_end()
            .to_owned())
    }

    fn execute(
        &self,
        args: &[&str],
        stdin: &[u8],
        index: Option<&Path>,
    ) -> AppResult<(ExitStatus, Vec<u8>)> {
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
            // Empty list: a repository cannot re-enable a transport, not even for a lazy fetch.
            .env("GIT_ALLOW_PROTOCOL", "");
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
        if let Some((subcommand, rest)) = args.split_first() {
            command.arg(subcommand);
            if matches!(*subcommand, "diff" | "log" | "show") {
                command.args(["--no-ext-diff", "--no-textconv"]);
            }
            command.args(rest);
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        command
    }
}

/// Anything not known to only read gets the longer limit.
fn limit(args: &[&str]) -> Duration {
    match args.first() {
        Some(
            &("cat-file" | "config" | "diff" | "log" | "ls-files" | "ls-tree" | "rev-parse"
            | "show" | "status"),
        ) => READ_LIMIT,
        _ => WRITE_LIMIT,
    }
}

fn finish(mut child: Child, limit: Duration) -> AppResult<(ExitStatus, Vec<u8>)> {
    let deadline = Instant::now() + limit;
    let (sender, receiver) = mpsc::channel();
    if let Some(mut pipe) = child.stdout.take() {
        // Read while Git runs, so that a full pipe does not stop it.
        thread::spawn(move || {
            let mut output = Vec::new();
            sender.send(pipe.read_to_end(&mut output).map(|_| output))
        });
    }
    // Not a join: a grandchild may keep the pipe open after Git is gone.
    let output = receiver.recv_timeout(limit);
    while output.is_ok() && Instant::now() < deadline {
        if let Some(status) = child.try_wait()? {
            return Ok((status, output.map_err(|_| failed())??));
        }
        thread::sleep(Duration::from_millis(5));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(invalid("O Git demorou demais e foi interrompido."))
}

/// First option of the repository (`local` and `worktree` scopes) that names a program which
/// local commands would run despite `OVERRIDES`.
/// shortcut: checked on `open` only, so a configuration changed afterwards is seen by the next one.
fn blocked_option(config: &[u8]) -> Option<String> {
    let mut fields = config.split(|byte| *byte == 0);
    while let (Some(scope), Some(entry)) = (fields.next(), fields.next()) {
        if scope != b"local" && scope != b"worktree" {
            continue;
        }
        let entry = String::from_utf8_lossy(entry);
        let (key, value) = entry.split_once('\n').unwrap_or((&entry, ""));
        let (section, rest) = key.split_once('.').unwrap_or((key, ""));
        let (subsection, name) = rest.rsplit_once('.').unwrap_or(("", rest));
        let section = section.to_ascii_lowercase();
        let blocked = match (section.as_str(), name.to_ascii_lowercase().as_str()) {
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
            return Some(key.to_owned());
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
mod tests {
    use super::*;
    use std::{fs, path::PathBuf, time::Instant};

    /// A repository and a HOME of its own, so the machine's Git configuration does not count.
    struct Project {
        _temp: tempfile::TempDir,
        root: PathBuf,
        home: PathBuf,
    }

    impl Project {
        fn new() -> Self {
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

        fn open(&self) -> AppResult<Git> {
            Git::open_in(&self.root, Some(self.home.clone().into()), None)
        }

        fn configure(&self, text: &str) {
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
    fn another_worktree_is_seen_and_diff_programs_do_not_run() {
        let project = Project::new();
        project.configure("[diff]\n\texternal = touch ran");
        fs::write(project.root.join("a"), "a\n").unwrap();
        // `open` itself reads the machine's global configuration, which is never refused.
        Git::open(&project.root).unwrap();
        let git = project.open().unwrap();
        git.run(&["add", "a"]).unwrap();
        git.run(&["commit", "--quiet", "-m", "first"]).unwrap();
        fs::write(project.root.join("a"), "b\n").unwrap();
        assert!(git.text(&["diff"]).unwrap().contains("+b"));
        assert!(!project.root.join("ran").exists());
        let copy = project.home.join("copy");
        let path = copy.to_str().unwrap();
        git.run(&["worktree", "add", "--quiet", "--detach", path])
            .unwrap();
        assert!(git
            .at(&copy)
            .text(&["status", "--porcelain"])
            .unwrap()
            .is_empty());
    }
}
