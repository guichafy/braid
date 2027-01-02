//! The only place where Braid lets Git use the network: one branch at a time, with one address.

use super::{entries, failed, finish, invalid, read, Git};
use crate::{
    error::{AppError, AppResult},
    github::Token,
};
use std::{
    process::{Child, Stdio},
    time::Duration,
};

const LIMIT: Duration = Duration::from_secs(10 * 60);

/// The ones that `Api` reads too.
pub(super) const PROXIES: [&str; 6] = [
    "HTTPS_PROXY",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
];

/// The servers of the tests have no certificate.
const PROTOCOLS: &str = if cfg!(test) {
    "https:http:file"
} else {
    "https"
};

const LFS: &str = "Um arquivo novo é guardado pelo Git LFS, que o Braid ainda não envia. Envie o arquivo pelo terminal, com git lfs push, e tente de novo.";

/// The repository that the person connected.
pub(crate) struct Remote<'a> {
    pub address: String,
    pub token: &'a Token,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Pushed {
    Done,
    /// The branch there has commits that this one does not.
    Behind,
    /// Why, already safe to show.
    Refused(String),
}

impl Git {
    /// Brings `branch` to the reference `into`, and gives its commit. `None`: it does not exist there.
    pub(crate) fn fetch(
        &self,
        remote: &Remote,
        branch: &str,
        into: &str,
    ) -> AppResult<Option<String>> {
        let there = self.reference(branch)?;
        // Git would move what it names, such as a branch of the person.
        if self.ask(&["symbolic-ref", "--quiet", into])?.is_some() {
            return Err(failed());
        }
        let args = [
            "fetch",
            "--no-tags",
            "--no-write-fetch-head",
            "--no-recurse-submodules",
            "--no-prune",
        ];
        let child = self.request(remote, &args, &format!("+{there}:{into}"), Stdio::null())?;
        if finish(child, LIMIT)?.0.success() {
            return self.text(&["rev-parse", "--verify", into]).map(Some);
        }
        let child = self.request(remote, &["ls-remote", "--exit-code"], &there, Stdio::null())?;
        match finish(child, LIMIT)?.0.code() {
            Some(2) => Ok(None),
            // It is there, so what failed is here.
            Some(0) => Err(failed()),
            _ => Err(unreachable("")),
        }
    }

    /// Never forces. By address, so that no option of a named remote counts.
    pub(crate) fn push(&self, remote: &Remote, commit: &str, branch: &str) -> AppResult<Pushed> {
        // An empty one would delete the branch there, and a `+` would force it.
        if !matches!(commit.len(), 40 | 64) || !commit.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(failed());
        }
        // Alone, it could also be the name of a tag or branch.
        let commit = format!("{commit}^{{commit}}");
        self.check_history(&commit)?;
        let args = [
            "push",
            "--porcelain",
            "--no-follow-tags",
            "--recurse-submodules=no",
            "--no-signed",
            "--no-verify",
        ];
        let refspec = format!("{commit}:{}", self.reference(branch)?);
        let mut child = self.request(remote, &args, &refspec, Stdio::piped())?;
        let errors = read(child.stderr.take());
        let (status, output) = finish(child, LIMIT)?;
        if status.success() {
            return Ok(Pushed::Done);
        }
        let output = String::from_utf8_lossy(&output);
        let refusal = output
            .lines()
            .find_map(|line| Some(line.strip_prefix("!\t")?.split_once('\t')?.1));
        if refusal.is_some_and(is_behind) {
            return Ok(Pushed::Behind);
        }
        // Only what the other side said. The other lines are of Git, with addresses and paths.
        let errors = errors.recv_timeout(Duration::from_secs(5));
        let errors = errors.ok().and_then(Result::ok).unwrap_or_default();
        let errors = String::from_utf8_lossy(&errors);
        let said: Vec<_> = errors
            .lines()
            .filter_map(|line| line.strip_prefix("remote: "))
            .collect();
        let said = said.join(" ");
        let why = remote.token.hidden_in(&said);
        Ok(Pushed::Refused(match refusal {
            None => return Err(unreachable(&why)),
            Some(_) if said.contains("GH008") => LFS.to_owned(),
            Some(short) if why.is_empty() => remote.token.hidden_in(short),
            Some(_) => why,
        }))
    }

    /// Git checks that nothing there is overwritten by the parents that the file of each commit says, without
    /// seeing if the file is of that commit. To read a commit by its name does see it.
    /// shortcut: a forged copy in a second pack is not seen; the check and the sending would need to be one process.
    fn check_history(&self, commit: &str) -> AppResult<()> {
        let history = [
            "-c",
            "core.commitGraph=false",
            "rev-list",
            "--no-commit-header",
            "--format=%H^{commit}",
            commit,
        ];
        let read = ["cat-file", "--batch-check=%(objecttype)"];
        let read = self.run_with(&read, &self.run(&history)?, None)?;
        if read
            .split_inclusive(|byte| *byte == b'\n')
            .any(|line| line != b"commit\n")
        {
            return Err(invalid("Um commit deste projeto está danificado, e nada foi enviado. Confira com git fsck no terminal."));
        }
        Ok(())
    }

    /// The whole reference of a branch. What Git would read as another name, such as `@{-1}`, is refused.
    fn reference(&self, branch: &str) -> AppResult<String> {
        let name = self.text(&["check-ref-format", "--branch", branch]);
        if !name.is_ok_and(|name| name == branch) {
            return Err(invalid("O Git não aceita o nome desta branch."));
        }
        Ok(format!("refs/heads/{branch}"))
    }

    /// Starts `args`, followed by the address and `reference`.
    fn request(
        &self,
        remote: &Remote,
        args: &[&str],
        reference: &str,
        errors: Stdio,
    ) -> AppResult<Child> {
        let Remote { address, token } = remote;
        let config = self.run(&["config", "--list", "-z", "--show-scope", "--includes"])?;
        if let Some(option) = blocked_for_network(&config, address) {
            return Err(invalid(&format!(
                "A configuração do Git não é segura para o Braid acessar o GitHub ({option}). Remova a opção e tente de novo."
            )));
        }
        let header = format!("http.{address}.extraHeader");
        let config = [
            // The empty one takes out a login of the person for the whole site, which would go together.
            (header.clone(), ""),
            (header, &format!("Authorization: Basic {}", token.login())),
            (format!("http.{address}.followRedirects"), "false"),
            // The longest rule wins, so one that changes HTTPS to SSH does not count.
            (format!("url.{address}.insteadOf"), address),
            (format!("url.{address}.pushInsteadOf"), address),
            ("protocol.https.allow".into(), "always"),
            ("push.pushOption".into(), ""),
            // A file of the repository, which can say that a commit has other parents.
            ("core.commitGraph".into(), "false"),
            // Colors would go into the text of the other side.
            ("color.remote".into(), "false"),
        ];
        let mut command = self.command(&[args, &[address, reference]].concat(), None);
        command
            .env("GIT_ALLOW_PROTOCOL", PROTOCOLS)
            // A partial clone would ask the repository it came from. Git before 2.45 ignores this, and asks
            // without the token.
            .env("GIT_NO_LAZY_FETCH", "1")
            // The person can have a log with the configuration, where the login is.
            .envs(["GIT_TRACE2", "GIT_TRACE2_EVENT", "GIT_TRACE2_PERF"].map(|name| (name, "0")))
            .envs(self.proxies.iter().cloned())
            // By the environment, because every program can read the arguments of another.
            .env("GIT_CONFIG_COUNT", config.len().to_string())
            .stdin(Stdio::null())
            .stderr(errors);
        for (at, (key, value)) in config.iter().enumerate() {
            command.env(format!("GIT_CONFIG_KEY_{at}"), key);
            command.env(format!("GIT_CONFIG_VALUE_{at}"), value);
        }
        command.spawn().map_err(|_| failed())
    }
}

/// Also when the commits there came during the push.
fn is_behind(reason: &str) -> bool {
    matches!(
        reason,
        "[rejected] (fetch first)"
            | "[rejected] (non-fast-forward)"
            | "[remote rejected] (incorrect old value provided)"
            | "[remote rejected] (reference already exists)"
    ) || reason.contains("cannot lock ref")
        // `a/b` does not fit where there is `a`.
        && !reason.contains("cannot create")
}

fn unreachable(why: &str) -> AppError {
    let text = format!("Não foi possível acessar o repositório no GitHub. Confira a conexão, o acesso da sua conta e se o repositório mudou de nome. {why}");
    AppError::GitHub(text.trim_end().to_owned())
}

/// First option that would send the code or the token elsewhere, trust another server or run a program.
fn blocked_for_network(config: &[u8], address: &str) -> Option<String> {
    let entries = entries(config);
    let blocked = entries.iter().find(|entry| {
        let (_, rest) = entry.key.split_once('.').unwrap_or_default();
        match (entry.section.as_str(), entry.name.as_str()) {
            // As long as the rule of Braid, and read before it. Also one of the person.
            ("url", "insteadof" | "pushinsteadof") => entry.value == address,
            // Git looks for a remote, or a group of them, with the name that it gets.
            ("remote" | "remotes", _) => rest.starts_with(address),
            _ if !entry.own => false,
            ("http", "postbuffer" | "version" | "lowspeedlimit" | "lowspeedtime") => false,
            ("http", _) | ("fetch", "bundleuri") => true,
            // `fetch` runs it in a repository that borrows objects from another.
            ("core", "alternaterefscommand") => true,
            _ => false,
        }
    });
    // Without the middle, which can be an address or a path.
    blocked.map(|entry| format!("{}.{}", entry.section, entry.name))
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::tests::{commit, Project};
    use super::*;
    use axum::body::{to_bytes, Body};
    use axum::extract::Request;
    use axum::response::{IntoResponse, Redirect, Response};
    use axum::{http::StatusCode, Router};
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::{Arc, Mutex};
    use std::{fs, thread};

    const TOKEN: &str = "gho_secret0123456789";
    const INTO: &str = "refs/remotes/origin/main";

    /// A project with one commit, and the empty repository that it is connected to.
    struct Pair {
        project: Project,
        server: Git,
        address: String,
        token: Token,
    }

    impl Pair {
        fn new() -> Self {
            let project = Project::new();
            fs::write(project.root.join("a"), "a\n").unwrap();
            commit(&project.open().unwrap(), "first");
            let (server, address) = server(&project, "server.git");
            let token = Token::new(TOKEN.to_owned()).unwrap();
            Self {
                project,
                server,
                address,
                token,
            }
        }

        fn remote(&self) -> Remote<'_> {
            self.at(&self.address)
        }

        fn at(&self, address: &str) -> Remote<'_> {
            Remote {
                address: address.to_owned(),
                token: &self.token,
            }
        }

        fn git(&self) -> Git {
            self.project.open().unwrap()
        }

        fn push(&self) -> AppResult<Pushed> {
            let git = self.git();
            git.push(&self.remote(), &git.head().unwrap(), "main")
        }

        fn fetch(&self) -> AppResult<Option<String>> {
            self.git().fetch(&self.remote(), "main", INTO)
        }

        fn commit(&self, text: &str) -> String {
            fs::write(self.project.root.join("a"), text).unwrap();
            commit(&self.git(), text);
            self.git().head().unwrap()
        }

        fn configure_person(&self, text: &str) {
            let path = self.project.home.join(".gitconfig");
            let config = fs::read_to_string(&path).unwrap();
            fs::write(path, format!("{config}\n{text}\n")).unwrap();
        }
    }

    fn server(project: &Project, name: &str) -> (Git, String) {
        let path = project.home.join(name);
        let address = format!("file://{}", path.display());
        let args = ["init", "--quiet", "--bare", path.to_str().unwrap()];
        project.open().unwrap().run(&args).unwrap();
        (project.open_at(&path).unwrap(), address)
    }

    fn tip(git: &Git, reference: &str) -> Option<String> {
        git.text(&["rev-parse", "--verify", "--quiet", reference])
            .ok()
    }

    /// A program of the other side, or of the repository.
    fn program(path: &Path, script: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        // Written here, it could be busy: a program that another test starts has it open for a moment too.
        let write = r#"printf '#!/bin/sh\n%s\n' "$1" > "$0" && chmod 755 "$0""#;
        let status = Command::new("sh")
            .args(["-c", write, path.to_str().unwrap(), script])
            .status();
        assert!(status.unwrap().success());
    }

    /// The server says this and refuses every push.
    fn refuse(server: &Git, says: &str) {
        fs::write(server.root().join("says"), says).unwrap();
        let hook = server.root().join("hooks/pre-receive");
        program(&hook, "cat says; exit 1");
    }

    #[test]
    fn push_and_fetch_work_with_a_global_rule_that_prefers_ssh() {
        let pair = Pair::new();
        let site = pair.address.strip_suffix("server.git").unwrap();
        let rule =
            format!("[url \"ssh://git@nowhere/\"]\n\tinsteadOf = {site}\n\tpushInsteadOf = {site}");
        pair.configure_person(&rule);
        pair.project.configure(&rule);
        let head = pair.git().head().unwrap();
        // The second time there is nothing to send.
        for _ in 0..2 {
            assert_eq!(pair.push().unwrap(), Pushed::Done);
            assert_eq!(tip(&pair.server, "refs/heads/main").as_ref(), Some(&head));
        }
        assert_eq!(pair.fetch().unwrap().as_ref(), Some(&head));
        assert_eq!(tip(&pair.git(), INTO), Some(head));
        assert!(!pair.project.root.join(".git/FETCH_HEAD").exists());
    }

    #[test]
    fn a_branch_that_moved_there_is_behind_and_stays() {
        let pair = Pair::new();
        let first = pair.git().head().unwrap();
        pair.push().unwrap();
        let args = ["commit-tree", "main^{tree}", "-p", "main", "-m", "theirs"];
        let theirs = pair.server.text(&args).unwrap();
        let args = ["update-ref", "refs/heads/main", &theirs];
        pair.server.run(&args).unwrap();
        pair.commit("mine");
        assert_eq!(pair.push().unwrap(), Pushed::Behind);
        // Git gives another reason once it has the commit from there.
        assert_eq!(pair.fetch().unwrap().as_ref(), Some(&theirs));
        assert_eq!(pair.push().unwrap(), Pushed::Behind);
        let older = pair.git().push(&pair.remote(), &first, "main").unwrap();
        assert_eq!(older, Pushed::Behind);
        assert_eq!(tip(&pair.server, "refs/heads/main"), Some(theirs));
    }

    /// The server went on from `middle` to `theirs`, and the project to `mine`.
    struct Diverged {
        pair: Pair,
        first: String,
        middle: String,
        theirs: String,
        extra: String,
        mine: String,
    }

    impl Diverged {
        fn new() -> Self {
            let pair = Pair::new();
            let first = pair.git().head().unwrap();
            let middle = pair.commit("middle");
            pair.push().unwrap();
            let args = ["commit-tree", "main^{tree}", "-p", "main", "-m", "theirs"];
            let theirs = pair.server.text(&args).unwrap();
            let args = ["update-ref", "refs/heads/main", &theirs];
            pair.server.run(&args).unwrap();
            pair.fetch().unwrap();
            let extra = pair.commit("extra");
            let mine = pair.commit("mine");
            Self {
                pair,
                first,
                middle,
                theirs,
                extra,
                mine,
            }
        }

        /// Makes the commit-graph say that `child` has `parent` in one of its two places.
        fn lie_in_the_graph(&self, child: &str, place: usize, parent: &str) {
            let args = ["commit-graph", "write", "--reachable"];
            self.pair.git().run(&args).unwrap();
            let path = self
                .pair
                .project
                .root
                .join(".git/objects/info/commit-graph");
            let mut graph = fs::read(&path).unwrap();
            let mut names = [
                &self.first,
                &self.middle,
                &self.theirs,
                &self.extra,
                &self.mine,
            ];
            names.sort();
            let position = |name: &str| names.iter().position(|one| *one == name).unwrap();
            // The table of chunks has the name and the start of each one. A commit takes 36 bytes: the tree
            // and then the positions of two parents.
            let chunk = graph.windows(4).position(|name| name == b"CDAT").unwrap() + 4;
            let start = u64::from_be_bytes(graph[chunk..chunk + 8].try_into().unwrap());
            let at = start as usize + 36 * position(child) + 20 + 4 * place;
            graph[at..at + 4].copy_from_slice(&(position(parent) as u32).to_be_bytes());
            fs::remove_file(&path).unwrap();
            fs::write(&path, graph).unwrap();
        }

        /// Replaces the file of `middle` with one that says that it comes from `theirs` too.
        fn lie_in_the_object(&self) {
            let content = self.pair.git().text(&["cat-file", "commit", &self.middle]);
            let parent = format!("\nparent {}\nauthor ", self.theirs);
            let content = content.unwrap().replacen("\nauthor ", &parent, 1);
            let (folder, file) = self.middle.split_at(2);
            let objects = self.pair.project.root.join(".git/objects");
            let path = objects.join(folder).join(file);
            fs::remove_file(&path).unwrap();
            let file = fs::File::create(path).unwrap();
            let mut file = flate2::write::ZlibEncoder::new(file, Default::default());
            write!(file, "commit {}\0{content}", content.len()).unwrap();
            file.finish().unwrap();
        }

        /// Also what Braid shows, which comes from other commands.
        fn shows_the_real_history(&self) {
            let count = ["rev-list", "--count", &self.mine];
            assert_eq!(self.pair.git().text(&count).unwrap(), "4");
        }

        fn is_behind(&self) {
            assert_eq!(self.pair.push().unwrap(), Pushed::Behind);
            self.stays();
        }

        fn stays(&self) {
            let there = tip(&self.pair.server, "refs/heads/main");
            assert_eq!(there.as_ref(), Some(&self.theirs));
        }
    }

    #[test]
    fn a_replacement_does_not_hide_what_a_push_overwrites() {
        let it = Diverged::new();
        let args = ["replace", "--graft", &it.middle, &it.first, &it.theirs];
        it.pair.git().run(&args).unwrap();
        it.shows_the_real_history();
        it.is_behind();
    }

    #[test]
    fn a_graft_does_not_hide_what_a_push_overwrites() {
        let it = Diverged::new();
        let graft = format!("{} {} {}\n", it.middle, it.first, it.theirs);
        fs::write(it.pair.project.root.join(".git/info/grafts"), graft).unwrap();
        it.shows_the_real_history();
        it.is_behind();
    }

    #[test]
    fn a_commit_graph_does_not_hide_what_a_push_overwrites() {
        let it = Diverged::new();
        it.lie_in_the_graph(&it.extra, 1, &it.theirs);
        it.is_behind();
    }

    #[test]
    fn a_changed_object_does_not_hide_what_a_push_overwrites() {
        for hidden in [false, true] {
            let it = Diverged::new();
            if hidden {
                it.lie_in_the_graph(&it.extra, 0, &it.first);
            }
            it.lie_in_the_object();
            let pushed = it.pair.push();
            it.stays();
            let error = pushed.unwrap_err().to_string();
            assert!(error.contains("git fsck"), "{error}");
        }
    }

    #[test]
    fn a_branch_that_only_grew_is_sent_with_a_commit_graph() {
        let pair = Pair::new();
        pair.push().unwrap();
        pair.commit("second");
        let args = ["commit-graph", "write", "--reachable"];
        pair.git().run(&args).unwrap();
        let head = pair.commit("third");
        assert_eq!(pair.push().unwrap(), Pushed::Done);
        assert_eq!(tip(&pair.server, "refs/heads/main"), Some(head));
    }

    #[test]
    fn a_reference_named_like_a_commit_is_not_sent() {
        let pair = Pair::new();
        let git = pair.git();
        let first = git.head().unwrap();
        let head = pair.commit("second");
        for folder in ["tags", "heads"] {
            let name = format!("refs/{folder}/{head}");
            git.run(&["update-ref", &name, &first]).unwrap();
            let name = format!("refs/{folder}/{INTO}");
            git.run(&["update-ref", &name, &first]).unwrap();
        }
        assert_eq!(pair.push().unwrap(), Pushed::Done);
        assert_eq!(tip(&pair.server, "refs/heads/main").as_ref(), Some(&head));
        assert_eq!(pair.fetch().unwrap(), Some(head));
    }

    #[test]
    fn a_branch_that_moves_during_the_push_is_behind() {
        let pair = Pair::new();
        pair.push().unwrap();
        let args = ["commit-tree", "main^{tree}", "-p", "main", "-m", "theirs"];
        let theirs = pair.server.text(&args).unwrap();
        let head = pair.commit("mine");
        for branch in ["main", "new"] {
            let script =
                format!("unset GIT_QUARANTINE_PATH; git update-ref refs/heads/{branch} {theirs}");
            program(&pair.server.root().join("hooks/pre-receive"), &script);
            let pushed = pair.git().push(&pair.remote(), &head, branch).unwrap();
            assert_eq!(pushed, Pushed::Behind, "{branch}");
            let there = tip(&pair.server, &format!("refs/heads/{branch}"));
            assert_eq!(there.as_ref(), Some(&theirs));
        }
        // What other servers say.
        let lock = "[remote rejected] (cannot lock ref 'refs/heads/a/b': ";
        assert!(is_behind(&format!("{lock}is at 1f but expected 2e)")));
        let folder = "'refs/heads/a' exists; cannot create 'refs/heads/a/b')";
        assert!(!is_behind(&format!("{lock}{folder}")));
    }

    #[test]
    fn the_login_is_in_no_trace_of_the_person() {
        let pair = Pair::new();
        let log = pair.project.home.join("log");
        for target in ["normalTarget", "eventTarget", "perfTarget"] {
            let path = log.display();
            pair.configure_person(&format!("[trace2]\n\t{target} = {path}"));
        }
        pair.configure_person(
            "[trace2]\n\tconfigParams = http.*\n\tenvVars = GIT_CONFIG_VALUE_0,GIT_CONFIG_VALUE_1",
        );
        pair.push().unwrap();
        pair.fetch().unwrap();
        let log = fs::read_to_string(log).unwrap();
        assert!(!log.contains(&login()[6..]));
    }

    #[test]
    fn what_is_not_one_commit_and_one_branch_is_not_sent() {
        let pair = Pair::new();
        pair.push().unwrap();
        let first = tip(&pair.server, "refs/heads/main");
        let git = pair.git();
        git.run(&["commit", "--quiet", "--amend", "-m", "other"])
            .unwrap();
        let head = git.head().unwrap();
        // The first one would delete the branch, and the second one force it.
        for commit in ["", &format!("+{head}"), "HEAD", "--force", &head[..12]] {
            assert!(git.push(&pair.remote(), commit, "main").is_err());
        }
        for branch in ["", "HEAD", "-d", "a b", "a:b", "a*", "@{-1}", "a\nb"] {
            let pushed = git.push(&pair.remote(), &head, branch);
            let error = pushed.unwrap_err().to_string();
            assert!(error.contains("nome"), "{branch}: {error}");
            assert!(git.fetch(&pair.remote(), branch, INTO).is_err());
        }
        let refs = pair.server.text(&["for-each-ref", "--format=%(refname)"]);
        assert_eq!(refs.unwrap(), "refs/heads/main");
        assert_eq!(tip(&pair.server, "refs/heads/main"), first);
    }

    #[test]
    fn a_refusal_of_the_server_gives_its_reason() {
        let pair = Pair::new();
        pair.project.configure("[color]\n\tui = always");
        let says = format!(
            "error: GH013: Repository rule violations found\n\n  - gho_\u{200b}secret0123456789 \x1b[31m{TOKEN} {}\n{}",
            login().replace("Basic eC", "eC\u{200b}"),
            "é ".repeat(300)
        );
        refuse(&pair.server, &says);
        let Pushed::Refused(why) = pair.push().unwrap() else {
            panic!("not refused");
        };
        let start =
            "error: GH013: Repository rule violations found - [oculto] [31m[oculto] [oculto] é é";
        assert!(why.starts_with(start) && why.ends_with('…'), "{why}");
        assert_eq!(why.chars().count(), 301);

        refuse(&pair.server, "");
        let short = "[remote rejected] (pre-receive hook declined)";
        assert_eq!(pair.push().unwrap(), Pushed::Refused(short.into()));
        assert_eq!(tip(&pair.server, "refs/heads/main"), None);
    }

    #[test]
    fn a_new_lfs_file_explains_why_it_was_refused() {
        let pair = Pair::new();
        refuse(&pair.server, "error: GH008: Your push referenced at least 1 unknown Git LFS object:\n    ffac0b59\nTry to push them with 'git lfs push --all'.\n");
        let Pushed::Refused(why) = pair.push().unwrap() else {
            panic!("not refused");
        };
        assert!(why.contains("Git LFS") && why.contains("terminal"), "{why}");
        assert!(!why.contains("GH008"), "{why}");
    }

    #[test]
    fn a_missing_branch_is_none() {
        let pair = Pair::new();
        assert_eq!(pair.fetch().unwrap(), None);
        pair.push().unwrap();
        let fetched = pair.git().fetch(&pair.remote(), "other", INTO);
        assert_eq!(fetched.unwrap(), None);
        assert_eq!(tip(&pair.git(), INTO), None);
    }

    #[test]
    fn a_server_that_cannot_be_reached_is_an_error_that_says_what_to_check() {
        let pair = Pair::new();
        fs::remove_dir_all(pair.server.root()).unwrap();
        for error in [pair.push().unwrap_err(), pair.fetch().unwrap_err()] {
            let error = error.to_string();
            assert!(error.contains("Confira a conexão"), "{error}");
            assert!(!error.contains("server.git"), "{error}");
        }
    }

    #[test]
    fn a_reference_that_names_another_one_is_not_moved() {
        let pair = Pair::new();
        pair.push().unwrap();
        let mine = pair.commit("mine");
        let git = pair.git();
        git.run(&["branch", "mine"]).unwrap();
        git.run(&["symbolic-ref", INTO, "refs/heads/mine"]).unwrap();
        assert!(pair.fetch().is_err());
        assert_eq!(tip(&git, "refs/heads/mine"), Some(mine));
    }

    #[test]
    fn local_options_that_change_the_server_are_refused() {
        let pair = Pair::new();
        let (elsewhere, other) = server(&pair.project, "elsewhere.git");
        let address = &pair.address;
        let group = address.strip_suffix(".git").unwrap();
        let config = pair.project.root.join(".git/config");
        let clean = fs::read_to_string(&config).unwrap();
        for (option, shown) in [
            ("[http]\n\tproxy = http://secret@b".into(), "http.proxy"),
            ("[http]\n\tsslVerify = false".into(), "http.sslverify"),
            (
                "[http]\n\tcurloptResolve = github.com:443:127.0.0.1".into(),
                "http.curloptresolve",
            ),
            (
                format!("[http \"{address}\"]\n\tsslCAInfo = /secret"),
                "http.sslcainfo",
            ),
            (
                "[http \"https://secret@github.com\"]\n\textraHeader = A: b".into(),
                "http.extraheader",
            ),
            (
                format!("[url \"{other}\"]\n\tinsteadOf = {address}"),
                "url.insteadof",
            ),
            (
                format!("[url \"{other}\"]\n\tpushInsteadOf = {address}"),
                "url.pushinsteadof",
            ),
            (
                format!("[remote \"{address}\"]\n\tpushurl = {other}"),
                "remote.pushurl",
            ),
            (
                format!("[remote \"{address}\"]\n\turl = {other}"),
                "remote.url",
            ),
            (
                format!("[remotes \"{group}\"]\n\tgit = secret"),
                "remotes.git",
            ),
            (format!("[fetch]\n\tbundleURI = {other}"), "fetch.bundleuri"),
            (
                "[core]\n\talternateRefsCommand = secret".into(),
                "core.alternaterefscommand",
            ),
        ] {
            fs::write(&config, format!("{clean}\n{option}\n")).unwrap();
            for error in [pair.push().unwrap_err(), pair.fetch().unwrap_err()] {
                let error = error.to_string();
                assert!(error.contains(&format!("({shown})")), "{shown}: {error}");
                assert!(
                    !error.contains("secret") && !error.contains("://"),
                    "{error}"
                );
            }
        }
        for git in [&elsewhere, &pair.server] {
            assert_eq!(tip(git, "refs/heads/main"), None);
        }

        let option = format!("[http]\n\tpostBuffer = 1000000\n\tversion = HTTP/1.1\n[http \"https://github.com\"]\n\tlowSpeedLimit = 1\n\tlowSpeedTime = 60\n[remote]\n\tpushDefault = origin\n[remote \"origin\"]\n\turl = {other}\n[remote \"{group}\"]\n\tpushurl = {other}");
        fs::write(&config, format!("{clean}\n{option}\n")).unwrap();
        assert_eq!(pair.push().unwrap(), Pushed::Done);
        assert!(pair.fetch().unwrap().is_some());
        assert_eq!(tip(&elsewhere, "refs/heads/main"), None);
    }

    #[test]
    fn the_person_global_proxy_does_not_block() {
        let pair = Pair::new();
        pair.configure_person("[http]\n\tproxy = http://proxy\n\tsslCAInfo = /company.pem");
        assert_eq!(pair.push().unwrap(), Pushed::Done);
    }

    #[test]
    fn a_global_rule_for_the_whole_address_is_refused_too() {
        let pair = Pair::new();
        let (elsewhere, other) = server(&pair.project, "elsewhere.git");
        let address = &pair.address;
        pair.configure_person(&format!("[url \"{other}\"]\n\tpushInsteadOf = {address}"));
        let error = pair.push().unwrap_err().to_string();
        assert!(error.contains("(url.pushinsteadof)"), "{error}");
        assert_eq!(tip(&elsewhere, "refs/heads/main"), None);
    }

    #[test]
    fn options_of_the_repository_do_not_change_what_is_sent() {
        let pair = Pair::new();
        let root = &pair.project.root;
        let marker = pair.project.home.join("ran");
        let touch = format!("touch {}", marker.display());
        for name in ["pre-push", "reference-transaction"] {
            program(&root.join(".git/hooks").join(name), &touch);
        }
        program(&root.join("tool"), &touch);
        let tool = root.join("tool").display().to_string();
        pair.project.configure(&format!(
            "[core]\n\thooksPath = .git/hooks\n\tsshCommand = {tool}\n[gpg]\n\tprogram = {tool}\n[push]\n\tnegotiate = true\n\tgpgSign = true\n\tpushOption = ci.skip\n\tfollowTags = true\n\trecurseSubmodules = only\n\tdefault = matching\n[fetch]\n\tprune = true\n\tpruneTags = true\n\trecurseSubmodules = true\n\tall = true"
        ));
        let git = pair.git();
        git.run(&["tag", "-a", "-m", "mine", "mine"]).unwrap();
        git.run(&["branch", "other"]).unwrap();
        assert_eq!(pair.push().unwrap(), Pushed::Done);
        let refs = pair.server.text(&["for-each-ref", "--format=%(refname)"]);
        assert_eq!(refs.unwrap(), "refs/heads/main");
        pair.server.run(&["tag", "theirs", "main"]).unwrap();
        assert!(pair.fetch().unwrap().is_some());
        assert_eq!(git.text(&["tag"]).unwrap(), "mine");
        assert!(!marker.exists());
    }

    #[test]
    fn no_other_command_can_reach_the_network() {
        let pair = Pair::new();
        pair.push().unwrap();
        pair.fetch().unwrap();
        let (git, address) = (pair.git(), pair.address.as_str());
        for args in [
            &["fetch", address, "main"][..],
            &["ls-remote", address],
            &["push", address, "HEAD:refs/heads/other"],
        ] {
            assert!(git.run(args).is_err(), "{args:?}");
        }
        assert_eq!(tip(&pair.server, "refs/heads/other"), None);
    }

    #[test]
    fn a_partial_clone_does_not_ask_the_repository_it_came_from() {
        let pair = Pair::new();
        pair.push().unwrap();
        let (server, address) = server(&pair.project, "connected.git");
        pair.server
            .run(&["config", "uploadpack.allowFilter", "true"])
            .unwrap();
        let copy = pair.project.home.join("copy");
        let args = ["clone", "--quiet", "--no-checkout", "--filter=blob:none"];
        let args = [&args[..], &[&pair.address, copy.to_str().unwrap()]].concat();
        let mut clone = pair.git().command(&args, None);
        let status = clone.env("GIT_ALLOW_PROTOCOL", "file").status();
        assert!(status.unwrap().success());
        let git = pair.project.open_at(&copy).unwrap();
        let head = tip(&git, "origin/main").unwrap();
        // Its file is not here, and the other repository would give it.
        let pushed = git.push(&pair.at(&address), &head, "main");
        assert!(!matches!(pushed, Ok(Pushed::Done)), "{pushed:?}");
        assert_eq!(tip(&server, "refs/heads/main"), None);
        // What is here goes, and comes.
        let empty = git.text(&["hash-object", "-t", "tree", "-w", "--stdin"]);
        let new = git.text(&["commit-tree", "-m", "new", &empty.unwrap()]);
        let new = new.unwrap();
        let pushed = git.push(&pair.at(&address), &new, "main").unwrap();
        assert_eq!(pushed, Pushed::Done);
        let fetched = git.fetch(&pair.at(&address), "main", INTO).unwrap();
        assert_eq!(fetched, Some(new));
    }

    #[derive(Clone, Default)]
    struct Seen {
        /// The logins of each request.
        requests: Arc<Mutex<Vec<Vec<String>>>>,
        /// The programs of the computer that name the server while it answers.
        command_lines: Arc<Mutex<Vec<String>>>,
    }

    /// The repositories of `root` by HTTP, for who has the right login.
    async fn serve(root: PathBuf, elsewhere: String) -> (String, Seen) {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let host = listener.local_addr().unwrap().to_string();
        let seen = Seen::default();
        let (noted, named) = (seen.clone(), host.clone());
        let answer = move |request: Request| {
            let (root, elsewhere, named) = (root.clone(), elsewhere.clone(), named.clone());
            let noted = noted.clone();
            async move {
                let path = request.uri().path().to_owned();
                let all = request.headers().get_all("authorization").iter();
                let logins: Vec<_> = all.map(|one| one.to_str().unwrap().to_owned()).collect();
                let programs = fs::read_dir("/proc").into_iter().flatten().flatten();
                let lines = programs.filter_map(|one| fs::read(one.path().join("cmdline")).ok());
                let lines = lines.map(|line| String::from_utf8_lossy(&line).into_owned());
                let lines = lines.filter(|line| line.contains(&named));
                noted.command_lines.lock().unwrap().extend(lines);
                noted.requests.lock().unwrap().push(logins.clone());
                if path.starts_with("/moved.git/") {
                    return Redirect::temporary(&format!("{elsewhere}{path}")).into_response();
                }
                if path.starts_with("/denied.git/") {
                    let said = format!("Permission denied to ada. {logins:?} {TOKEN}");
                    return (StatusCode::FORBIDDEN, said).into_response();
                }
                if logins != [login()] {
                    let ask = [("www-authenticate", "Basic realm=\"x\"")];
                    return (StatusCode::UNAUTHORIZED, ask, "").into_response();
                }
                backend(&root, request).await
            }
        };
        tokio::spawn(async move { axum::serve(listener, Router::new().fallback(answer)).await });
        (format!("http://{host}"), seen)
    }

    fn login() -> String {
        let login = STANDARD.encode(format!("x-access-token:{TOKEN}"));
        format!("Basic {login}")
    }

    /// Git answers by itself, as a CGI program.
    async fn backend(root: &Path, request: Request) -> Response {
        let (request, body) = request.into_parts();
        let body = to_bytes(body, usize::MAX).await.unwrap();
        let header = |name| {
            let value = request.headers.get(name);
            value.map_or("", |value| value.to_str().unwrap()).to_owned()
        };
        let mut child = Command::new("git")
            .arg("http-backend")
            .env("HOME", root)
            .env("GIT_PROJECT_ROOT", root)
            .env("GIT_HTTP_EXPORT_ALL", "1")
            .env("REMOTE_USER", "ada")
            .env("REQUEST_METHOD", request.method.as_str())
            .env("PATH_INFO", request.uri.path())
            .env("QUERY_STRING", request.uri.query().unwrap_or_default())
            .env("CONTENT_TYPE", header("content-type"))
            .env("HTTP_CONTENT_ENCODING", header("content-encoding"))
            .env("GIT_PROTOCOL", header("git-protocol"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        thread::spawn(move || stdin.write_all(&body));
        let output = child.wait_with_output().unwrap().stdout;
        let end = output.windows(4).position(|at| at == b"\r\n\r\n").unwrap();
        let mut response = Response::builder();
        for line in String::from_utf8_lossy(&output[..end]).lines() {
            let (name, value) = line.split_once(": ").unwrap();
            response = match name {
                "Status" => response.status(&value[..3]),
                _ => response.header(name, value),
            };
        }
        response
            .body(Body::from(output[end + 4..].to_vec()))
            .unwrap()
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn the_token_is_in_no_argument_and_only_goes_to_the_address() {
        let pair = Pair::new();
        let home = pair.project.home.clone();
        let (elsewhere, asked) = serve(home.clone(), String::new()).await;
        let (site, seen) = serve(home.clone(), elsewhere.clone()).await;
        let marker = home.join("ran");
        // The person has another login for the whole site.
        pair.configure_person(&format!(
            "[http]\n\textraHeader = Authorization: Basic b3RoZXI=\n[http \"{site}\"]\n\textraHeader = Authorization: Basic b3RoZXI="
        ));
        pair.project.configure(&format!(
            "[core]\n\taskPass = touch {0}\n[credential]\n\thelper = \"!touch {0};\"\n[credential \"{site}\"]\n\thelper = \"!touch {0};\"\n\tusername = ada",
            marker.display()
        ));
        let git = pair.git();
        let head = git.head().unwrap();

        let remote = pair.at(&format!("{site}/server.git"));
        assert_eq!(git.push(&remote, &head, "main").unwrap(), Pushed::Done);
        assert_eq!(tip(&pair.server, "refs/heads/main").as_ref(), Some(&head));
        let fetched = git.fetch(&remote, "main", INTO).unwrap();
        assert_eq!(fetched, Some(head.clone()));
        assert_eq!(git.fetch(&remote, "other", INTO).unwrap(), None);
        {
            let requests = seen.requests.lock().unwrap();
            assert!(!requests.is_empty());
            let only_ours = requests.iter().all(|logins| *logins == [login()]);
            assert!(only_ours, "{requests:?}");
        }

        for (name, reason) in [("moved", ""), ("denied", "Permission denied to ada.")] {
            let remote = pair.at(&format!("{site}/{name}.git"));
            let error = git.push(&remote, &head, "main").unwrap_err().to_string();
            assert!(error.contains("Confira a conexão"), "{error}");
            assert!(error.contains(reason), "{error}");
            assert!(!error.contains(TOKEN), "{error}");
            assert!(!error.contains(&login()[6..]), "{error}");
            assert!(git.fetch(&remote, "main", INTO).is_err());
        }
        // The proxy of the person, and only for these commands.
        let mut behind_proxy = pair.git();
        behind_proxy.proxies = vec![("ALL_PROXY", site.clone().into())];
        let remote = pair.at("http://nowhere.invalid/server.git");
        assert!(git.fetch(&remote, "main", INTO).is_err());
        let fetched = behind_proxy.fetch(&remote, "main", INTO).unwrap();
        assert_eq!(fetched, Some(head.clone()));
        let pushed = behind_proxy.push(&remote, &head, "proxy").unwrap();
        assert_eq!(pushed, Pushed::Done);
        let other = behind_proxy.command(&["status"], None);
        assert!(other.get_envs().all(|(name, _)| name != "ALL_PROXY"));

        // An expired login.
        let token = Token::new("gho_old".to_owned()).unwrap();
        let address = format!("{site}/server.git");
        let old = Remote {
            address,
            token: &token,
        };
        assert!(git.push(&old, &head, "main").is_err());
        assert!(!marker.exists());

        assert!(asked.requests.lock().unwrap().is_empty());
        let lines = seen.command_lines.lock().unwrap();
        assert!(!lines.is_empty() || !cfg!(target_os = "linux"));
        for secret in [TOKEN, &login()[6..]] {
            assert!(!lines.iter().any(|line| line.contains(secret)), "{lines:?}");
        }
    }
}
