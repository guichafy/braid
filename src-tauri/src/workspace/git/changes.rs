//! What changed in the work tree, what of it never goes into a commit, and saving the rest.

use super::{invalid, Git};
use crate::{acp::files::scoped_entry, error::AppResult};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fs::File,
    io::{self, Read},
    path::Path,
};

const NPMRC_LIMIT: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Added,
    Modified,
    Deleted,
}

#[derive(Debug, Serialize)]
pub(crate) struct Change {
    pub path: String,
    pub kind: Kind,
}

pub(crate) struct Changes {
    pub files: Vec<Change>,
    pub withheld: Vec<String>,
}

/// What `status` found. Paths are relative to `root`, the top of the work tree.
struct Scan {
    root: String,
    head: bool,
    merging: bool,
    unmerged: bool,
    /// The paths to save, and whether each one is gone from the work tree.
    paths: BTreeMap<String, bool>,
    withheld: BTreeSet<String>,
}

pub(crate) fn pending(git: &Git) -> AppResult<Changes> {
    let scan = scan(git)?;
    // Compared as trees: `status` alone lists what was staged and then undone.
    let base = if scan.head {
        "HEAD".to_owned()
    } else {
        String::from_utf8_lossy(&git.run(&["mktree"])?)
            .trim_end()
            .to_owned()
    };
    let tree = tree(git, &scan, scan.paths.iter())?;
    Ok(Changes {
        files: between(git, &base, &tree)?,
        withheld: scan.withheld.into_iter().collect(),
    })
}

pub(crate) fn between(git: &Git, from: &str, to: &str) -> AppResult<Vec<Change>> {
    let output = git.run(&[
        "diff-tree",
        "-r",
        "-z",
        "--name-status",
        "--no-renames",
        from,
        to,
    ])?;
    let mut fields = output.split(|byte| *byte == 0);
    let mut changes = Vec::new();
    while let (Some(status), Some(path)) = (fields.next(), fields.next()) {
        changes.push(Change {
            path: utf8(path)?.to_owned(),
            kind: match status {
                b"A" => Kind::Added,
                b"D" => Kind::Deleted,
                _ => Kind::Modified,
            },
        });
    }
    Ok(changes)
}

pub(crate) fn is_withheld(path: &str) -> bool {
    let path = path.to_lowercase();
    let name = path.rsplit('/').next().unwrap_or(&path);
    let extension = name.rsplit_once('.').map(|(_, extension)| extension);
    path.starts_with(".braid/baselines/")
        || path.starts_with(".braid/preview-")
        || (name.starts_with(".env.") && name != ".env.example")
        || matches!(
            name,
            ".env"
                | "id_rsa"
                | "id_ed25519"
                | "credentials"
                | "credentials.json"
                | ".netrc"
                | ".pypirc"
                | ".git-credentials"
        )
        || matches!(
            extension,
            Some("pem" | "key" | "p12" | "pfx" | "jks" | "keystore" | "crt" | "cer")
        )
}

/// The tree of the working files, without touching them or their index.
pub(crate) fn working_tree(git: &Git, changes: &Changes) -> AppResult<String> {
    let scan = scan(git)?;
    let files: HashSet<&String> = changes.files.iter().map(|change| &change.path).collect();
    let paths = scan.paths.iter().filter(|(path, _)| files.contains(path));
    tree(git, &scan, paths)
}

/// `None` with nothing to save. Finishes a merge when there is one.
pub(crate) fn commit(git: &Git, message: &str) -> AppResult<Option<String>> {
    let scan = scan(git)?;
    if scan.unmerged {
        return Err(invalid(
            "Há arquivos em conflito. Resolva o conflito antes de salvar.",
        ));
    }
    // Without paths, `reset` would unstage everything.
    if !scan.withheld.is_empty() {
        git.run_with(
            &[
                "-C",
                &scan.root,
                "--literal-pathspecs",
                "reset",
                "--quiet",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ],
            &nul(scan.withheld.iter()),
            None,
        )?;
    }
    stage(git, &scan.root, scan.paths.iter(), None)?;
    if !scan.merging && git.ask(&["diff", "--cached", "--quiet"])?.is_some() {
        return Ok(None);
    }
    git.run_with(
        &[
            "commit",
            "--quiet",
            "--no-verify",
            "--cleanup=verbatim",
            "-F",
            "-",
        ],
        message.as_bytes(),
        None,
    )?;
    git.text(&["rev-parse", "HEAD"]).map(Some)
}

fn scan(git: &Git) -> AppResult<Scan> {
    let root = git.text(&["rev-parse", "--show-toplevel"])?;
    let exists = |name| git.ask(&["rev-parse", "--verify", "--quiet", name]);
    let head = exists("HEAD")?.is_some();
    let merging = exists("MERGE_HEAD")?.is_some();
    // During a merge, what is staged as the other side has it is history, not a local file.
    let ours = if merging {
        let output = git.run(&[
            "diff",
            "--cached",
            "--name-only",
            "--no-renames",
            "-z",
            "MERGE_HEAD",
        ])?;
        Some(
            output
                .split(|byte| *byte == 0)
                .map(<[u8]>::to_vec)
                .collect::<HashSet<_>>(),
        )
    } else {
        None
    };
    let status = git.run(&[
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=all",
        "--no-renames",
    ])?;
    let mut scan = Scan {
        head,
        merging,
        unmerged: false,
        paths: BTreeMap::new(),
        withheld: BTreeSet::new(),
        root,
    };
    for entry in status.split(|byte| *byte == 0).filter(|e| !e.is_empty()) {
        let entry = utf8(entry)?;
        // The number of fields before the path, and which of them is the mode in the work tree.
        let (skip, mode) = match entry.as_bytes()[0] {
            b'1' => (8, Some(5)),
            b'u' => (10, Some(6)),
            _ => (1, None),
        };
        let fields: Vec<&str> = entry.splitn(skip + 1, ' ').collect();
        let path = *fields.get(skip).ok_or_else(super::failed)?;
        scan.unmerged |= entry.starts_with('u');
        let gone = mode.is_some_and(|at| fields[at] == "000000");
        // A gitlink, or a folder with its own repository, which would become one.
        let nested = path.ends_with('/')
            || (entry.starts_with('1') && (fields[4] == "160000" || fields[5] == "160000"));
        let incoming = entry.starts_with('1')
            && fields[1].ends_with('.')
            && ours
                .as_ref()
                .is_some_and(|ours| !ours.contains(path.as_bytes()));
        if nested || (!incoming && withheld(&scan.root, path)) {
            scan.withheld.insert(path.to_owned());
        } else {
            // A file removed from the index only shows twice: gone, and then untracked.
            let entry = scan.paths.entry(path.to_owned()).or_insert(gone);
            *entry &= gone;
        }
    }
    Ok(scan)
}

fn withheld(root: &str, path: &str) -> bool {
    is_withheld(path)
        || (path
            .rsplit('/')
            .next()
            .is_some_and(|name| name.eq_ignore_ascii_case(".npmrc"))
            && has_credential(Path::new(root), path))
}

/// Whatever cannot be read counts as a credential.
fn has_credential(root: &Path, path: &str) -> bool {
    let Ok(file) = scoped_entry(root, path) else {
        return true;
    };
    let mut bytes = Vec::new();
    match File::open(file).and_then(|file| file.take(NPMRC_LIMIT + 1).read_to_end(&mut bytes)) {
        Err(error) => error.kind() != io::ErrorKind::NotFound,
        Ok(_) if bytes.len() as u64 > NPMRC_LIMIT => true,
        Ok(_) => String::from_utf8_lossy(&bytes).lines().any(|line| {
            let line = line.trim_start();
            !line.starts_with(['#', ';'])
                && line
                    .split_once('=')
                    .is_some_and(|(key, _)| key.contains("_auth") || key.contains("_password"))
        }),
    }
}

/// The tree of `HEAD` with `paths` taken from the work tree, built in an index of its own.
fn tree<'a>(
    git: &Git,
    scan: &Scan,
    paths: impl Iterator<Item = (&'a String, &'a bool)> + Clone,
) -> AppResult<String> {
    let folder = tempfile::tempdir()?;
    let index = folder.path().join("index");
    let start = if scan.head { "HEAD" } else { "--empty" };
    git.run_with(&["read-tree", start], b"", Some(&index))?;
    stage(git, &scan.root, paths, Some(&index))?;
    let tree = git.run_with(&["write-tree"], b"", Some(&index))?;
    Ok(String::from_utf8_lossy(&tree).trim_end().to_owned())
}

/// Exactly these files: `add` would also take what is inside a path that is now a folder.
fn stage<'a>(
    git: &Git,
    root: &str,
    paths: impl Iterator<Item = (&'a String, &'a bool)> + Clone,
    index: Option<&Path>,
) -> AppResult<()> {
    // The removals first: a file may be taking the place of a folder, or a link.
    for (gone, flags) in [
        (true, &["--force-remove"][..]),
        (false, &["--add", "--remove", "--replace"][..]),
    ] {
        let input = nul(paths.clone().filter(|p| *p.1 == gone).map(|p| p.0));
        if input.is_empty() {
            continue;
        }
        let mut args = vec!["-C", root, "update-index"];
        args.extend(flags);
        args.extend(["-z", "--stdin"]);
        git.run_with(&args, &input, index)?;
    }
    Ok(())
}

fn nul<'a>(paths: impl Iterator<Item = &'a String>) -> Vec<u8> {
    paths.flat_map(|path| path.bytes().chain([0])).collect()
}

fn utf8(bytes: &[u8]) -> AppResult<&str> {
    std::str::from_utf8(bytes)
        .map_err(|_| invalid("Há um arquivo com o nome fora do padrão UTF-8. Renomeie-o."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::git::tests::{commit as commit_all, Project};
    use sha2::{Digest, Sha256};
    use std::fs;

    fn write(project: &Project, path: &str, text: &str) {
        let path = project.root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    /// The paths of the tree of `rev`.
    fn files(git: &Git, rev: &str) -> Vec<String> {
        String::from_utf8(
            git.run(&["ls-tree", "-r", "-z", "--name-only", rev])
                .unwrap(),
        )
        .unwrap()
        .split_terminator('\0')
        .map(str::to_owned)
        .collect()
    }

    fn summary(changes: &[Change]) -> Vec<(&str, Kind)> {
        changes.iter().map(|c| (c.path.as_str(), c.kind)).collect()
    }

    fn save(git: &Git) -> String {
        commit(git, "save").unwrap().expect("a commit")
    }

    fn content(git: &Git, spec: &str) -> String {
        git.text(&["cat-file", "-p", spec]).unwrap()
    }

    #[test]
    fn withheld_names() {
        for path in [
            ".env",
            ".env.local",
            "app/.env.production",
            ".ENV",
            "certs/site.pem",
            "id_rsa",
            "id_ed25519",
            "x.key",
            "x.p12",
            "x.pfx",
            "x.jks",
            "x.keystore",
            "x.crt",
            "x.cer",
            "credentials",
            "credentials.json",
            ".netrc",
            ".pypirc",
            ".git-credentials",
            ".braid/baselines/k.json",
            ".braid/preview-1.png",
        ] {
            assert!(is_withheld(path), "{path}");
        }
        for path in [
            ".env.example",
            "src/env.ts",
            "Telas.fig",
            ".gitignore",
            ".braid/design-systems.json",
            ".github/workflows/ci.yml",
            "src/keyboard.key.ts",
        ] {
            assert!(!is_withheld(path), "{path}");
        }
    }

    #[test]
    fn commit_takes_hidden_and_fig_files_but_not_withheld_ones() {
        let project = Project::new();
        for path in [".gitignore", ".github/ci.yml", "Telas.fig", ".env.example"] {
            write(&project, path, "x\n");
        }
        for path in [".env", "certs/site.pem", ".braid/preview-1.png"] {
            write(&project, path, "secret\n");
        }
        let git = project.open().unwrap();
        // The agent staged one in the terminal.
        git.run(&["add", ".env"]).unwrap();
        let changes = pending(&git).unwrap();
        let taken = [".env.example", ".github/ci.yml", ".gitignore", "Telas.fig"];
        assert_eq!(summary(&changes.files), taken.map(|p| (p, Kind::Added)));
        assert_eq!(
            changes.withheld,
            [".braid/preview-1.png", ".env", "certs/site.pem"]
        );
        let id = save(&git);
        assert_eq!(files(&git, &id), taken);
        assert_eq!(content(&git, &format!("{id}:Telas.fig")), "x");
        assert_eq!(
            fs::read_to_string(project.root.join(".env")).unwrap(),
            "secret\n"
        );
    }

    #[test]
    fn a_withheld_file_that_git_already_tracks_stays_out() {
        let project = Project::new();
        write(&project, ".env", "old\n");
        write(&project, "a.pem", "old\n");
        write(&project, "a", "old\n");
        let git = project.open().unwrap();
        commit_all(&git, "first");
        write(&project, ".env", "new\n");
        fs::remove_file(project.root.join("a.pem")).unwrap();
        write(&project, "a", "new\n");
        git.run(&["add", ".env"]).unwrap();
        let changes = pending(&git).unwrap();
        assert_eq!(summary(&changes.files), [("a", Kind::Modified)]);
        assert_eq!(changes.withheld, [".env", "a.pem"]);
        let tree = working_tree(&git, &changes).unwrap();
        let id = save(&git);
        assert_eq!(
            git.text(&["rev-parse", &format!("{id}^{{tree}}")]).unwrap(),
            tree
        );
        assert_eq!(content(&git, &format!("{id}:.env")), "old");
        assert_eq!(content(&git, &format!("{id}:a.pem")), "old");
    }

    #[test]
    fn an_npmrc_is_withheld_only_with_a_credential() {
        for (text, withheld) in [
            ("registry=https://example.com/\n# _auth=x\n", false),
            ("_auth=abc\n", true),
            ("//example.com/:_authToken=${TOKEN}\n", true),
            ("//example.com/:_password = abc\n", true),
        ] {
            let project = Project::new();
            write(&project, "app/.npmrc", text);
            let changes = pending(&project.open().unwrap()).unwrap();
            assert_eq!(changes.withheld.len(), usize::from(withheld), "{text}");
            assert_eq!(changes.files.len(), usize::from(!withheld), "{text}");
        }
        let project = Project::new();
        write(&project, ".npmrc", &"a=b\n".repeat(300_000));
        let changes = pending(&project.open().unwrap()).unwrap();
        assert_eq!(changes.withheld, [".npmrc"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_npmrc_is_not_followed() {
        let project = Project::new();
        fs::write(project.home.join("npmrc"), "a=b\n").unwrap();
        std::os::unix::fs::symlink(project.home.join("npmrc"), project.root.join(".npmrc"))
            .unwrap();
        let changes = pending(&project.open().unwrap()).unwrap();
        assert_eq!(changes.withheld, [".npmrc"]);
    }

    #[test]
    fn names_are_literal() {
        let project = Project::new();
        let names = ["-n", ":(exclude)x", "src/[id].tsx", "ação.ts"];
        // `:` is not a legal file name on Windows.
        let names: Vec<_> = names
            .into_iter()
            .filter(|name| cfg!(unix) || !name.contains(':'))
            .collect();
        for name in &names {
            write(&project, name, "x");
        }
        write(&project, "src/i.tsx", "x");
        let git = project.open().unwrap();
        let changes = pending(&git).unwrap();
        assert_eq!(changes.files.len(), names.len() + 1);
        let id = save(&git);
        for name in names {
            assert!(files(&git, &id).iter().any(|file| file == name), "{name}");
        }
    }

    #[test]
    fn working_tree_leaves_the_folder_and_its_index_alone() {
        let project = Project::new();
        project.configure("[core]\n\tautocrlf = true");
        for path in ["a", "b", "old"] {
            write(&project, path, "x\n");
        }
        let git = project.open().unwrap();
        commit_all(&git, "first");
        let head = git.text(&["rev-parse", "HEAD"]).unwrap();
        write(&project, "a", "staged\n");
        git.run(&["add", "a"]).unwrap();
        write(&project, "a", "y\r\n");
        fs::remove_file(project.root.join("b")).unwrap();
        fs::rename(project.root.join("old"), project.root.join("renamed")).unwrap();
        write(&project, "new", "n\r\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(project.root.join("new"), fs::Permissions::from_mode(0o755))
                .unwrap();
        }
        let state = || {
            let status = git.text(&["status", "--porcelain=v2"]).unwrap();
            let index = fs::read(project.root.join(".git/index")).unwrap();
            (Sha256::digest(index).to_vec(), status)
        };
        let before = state();
        let changes = pending(&git).unwrap();
        let tree = working_tree(&git, &changes).unwrap();
        assert_eq!(state(), before);
        assert_eq!(
            summary(&between(&git, &head, &tree).unwrap()),
            [
                ("a", Kind::Modified),
                ("b", Kind::Deleted),
                ("new", Kind::Added),
                ("old", Kind::Deleted),
                ("renamed", Kind::Added),
            ]
        );
        assert_eq!(
            git.run(&["cat-file", "-p", &format!("{tree}:new")])
                .unwrap(),
            b"n\n"
        );
        #[cfg(unix)]
        assert!(git
            .text(&["ls-tree", &tree, "new"])
            .unwrap()
            .starts_with("100755 "));
        let id = save(&git);
        assert_eq!(
            git.text(&["rev-parse", &format!("{id}^{{tree}}")]).unwrap(),
            tree
        );
    }

    #[cfg(unix)]
    #[test]
    fn files_that_became_folders_or_links_are_saved_as_they_are() {
        use std::os::unix::fs::symlink;
        let project = Project::new();
        write(&project, "file", "x");
        write(&project, "folder/a", "x");
        write(&project, "linked/a", "x");
        write(&project, "kind", "x");
        let git = project.open().unwrap();
        commit_all(&git, "first");
        fs::remove_file(project.root.join("file")).unwrap();
        write(&project, "file/a", "x");
        write(&project, "file/.env", "secret");
        fs::remove_dir_all(project.root.join("folder")).unwrap();
        write(&project, "folder", "x");
        fs::rename(project.root.join("linked"), project.root.join("moved")).unwrap();
        symlink("moved", project.root.join("linked")).unwrap();
        fs::remove_file(project.root.join("kind")).unwrap();
        symlink("folder", project.root.join("kind")).unwrap();
        let changes = pending(&git).unwrap();
        assert_eq!(changes.withheld, ["file/.env"]);
        let id = save(&git);
        assert_eq!(
            files(&git, &id),
            ["file/a", "folder", "kind", "linked", "moved/a"]
        );
        for link in ["kind", "linked"] {
            let entry = git.text(&["ls-tree", &id, link]).unwrap();
            assert!(entry.starts_with("120000 "), "{entry}");
        }
    }

    #[test]
    fn a_nested_repository_stays_out() {
        let project = Project::new();
        write(&project, "a", "x");
        write(&project, "nested/b", "x");
        let git = project.open().unwrap();
        let inner = Git::open_in(
            &project.root.join("nested"),
            Some(project.home.clone().into()),
            None,
        )
        .unwrap();
        inner.run(&["init", "--quiet"]).unwrap();
        commit_all(&inner, "inner");
        let changes = pending(&git).unwrap();
        assert_eq!(changes.withheld, ["nested/"]);
        assert_eq!(files(&git, &working_tree(&git, &changes).unwrap()), ["a"]);
        // Even when the agent staged it as a gitlink.
        git.run(&["add", "nested"]).unwrap();
        assert_eq!(pending(&git).unwrap().withheld, ["nested"]);
        assert_eq!(files(&git, &save(&git)), ["a"]);
    }

    #[test]
    fn commit_uses_the_identity_of_the_person() {
        let project = Project::new();
        write(&project, "a", "x");
        let git = project.open().unwrap();
        let message = "Title\n\n# not a comment\n";
        let id = commit(&git, message).unwrap().expect("a commit");
        assert_eq!(git.text(&["rev-parse", "HEAD"]).unwrap(), id);
        assert_eq!(
            git.text(&["log", "--format=%an <%ae>%n%B"]).unwrap(),
            "Ada <ada@example.com>\nTitle\n\n# not a comment"
        );
    }

    #[test]
    fn an_empty_change_makes_no_commit() {
        let project = Project::new();
        let git = project.open().unwrap();
        assert!(commit(&git, "nothing").unwrap().is_none());
        write(&project, ".env", "secret");
        assert!(commit(&git, "nothing").unwrap().is_none());
        write(&project, "a", "x");
        save(&git);
        assert!(commit(&git, "nothing").unwrap().is_none());
        // Staged and then undone in the folder.
        write(&project, "a", "y");
        git.run(&["add", "a"]).unwrap();
        write(&project, "a", "x");
        assert!(pending(&git).unwrap().files.is_empty());
        assert!(commit(&git, "nothing").unwrap().is_none());
    }

    #[test]
    fn commit_finishes_a_merge_but_not_a_conflict() {
        let project = Project::new();
        write(&project, "a", "a");
        write(&project, ".env", "old");
        let git = project.open().unwrap();
        commit_all(&git, "first");
        let branch = git.text(&["symbolic-ref", "--short", "HEAD"]).unwrap();
        git.run(&["checkout", "--quiet", "-b", "side"]).unwrap();
        write(&project, "a", "side");
        write(&project, ".env", "theirs");
        commit_all(&git, "side");
        git.run(&["checkout", "--quiet", &branch]).unwrap();
        write(&project, "a", "mine");
        commit_all(&git, "mine");
        assert!(git.run(&["merge", "side"]).is_err());
        assert!(commit(&git, "merge")
            .unwrap_err()
            .to_string()
            .contains("conflito"));
        write(&project, "a", "mine");
        git.run(&["add", "a"]).unwrap();
        // What the other side brought is history, not a local secret.
        let changes = pending(&git).unwrap();
        assert!(changes.withheld.is_empty());
        let id = save(&git);
        assert!(git.text(&["rev-parse", "HEAD^2"]).is_ok());
        assert_eq!(content(&git, &format!("{id}:.env")), "theirs");
    }

    #[test]
    fn a_project_in_a_subfolder_saves_the_whole_repository() {
        let project = Project::new();
        write(&project, "outside", "x");
        write(&project, "app/inside", "x");
        write(&project, "app/.env", "secret");
        let git = Git::open_in(
            &project.root.join("app"),
            Some(project.home.clone().into()),
            None,
        )
        .unwrap();
        git.run(&["add", ".env"]).unwrap();
        assert_eq!(pending(&git).unwrap().withheld, ["app/.env"]);
        let id = save(&git);
        assert_eq!(
            files(&project.open().unwrap(), &id),
            ["app/inside", "outside"]
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_verbose_commit_runs_no_textconv() {
        let project = Project::new();
        project.configure("[commit]\n\tverbose = true\n[diff \"x\"]\n\ttextconv = touch ran; cat");
        write(&project, ".gitattributes", "* diff=x\n");
        let git = project.open().unwrap();
        commit_all(&git, "first");
        write(&project, ".gitattributes", "* diff=x\n\n");
        git.run(&["add", "."]).unwrap();
        // Without a message Git gives up, after filling the template.
        assert!(git.run(&["commit"]).is_err());
        assert!(!project.root.join("ran").exists());
    }
}
