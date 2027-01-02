//! What changed in the work tree, what of it never goes into a commit, and saving the rest.

use super::{invalid, Git};
use crate::{
    acp::files::scoped_entry,
    error::{AppError, AppResult},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fs::File,
    io::{self, Read},
    path::Path,
};

const NPMRC_LIMIT: u64 = 1024 * 1024;
/// For `git grep`, what every line of `closing_lines` starts with.
const CLOSING: &str = "^>{7,} [0-9a-fA-F]{40}";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Added,
    Modified,
    Deleted,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Change {
    pub path: String,
    pub kind: Kind,
}

/// Mode and object of a file.
pub(crate) type Entry = (String, String);

pub(crate) struct Changes {
    pub files: Vec<Change>,
    pub withheld: Vec<String>,
}

/// What `status` found.
struct Scan {
    head: bool,
    merging: bool,
    unmerged: bool,
    /// The paths to save, and whether each one is gone from the work tree.
    paths: BTreeMap<String, bool>,
    withheld: BTreeSet<String>,
    /// The withheld paths whose staged version goes back to the one in `HEAD`.
    reset: BTreeSet<String>,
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
    let tree = tree(git, &scan.reset, scan.paths.iter(), scan.head)?;
    Ok(Changes {
        files: between(git, &base, &tree)?,
        withheld: scan.withheld.into_iter().collect(),
    })
}

/// The changed files that stay out of commits, without building the tree that `pending` compares.
pub(crate) fn withheld_names(git: &Git) -> AppResult<Vec<String>> {
    Ok(scan(git)?.withheld.into_iter().collect())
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
        "--",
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

/// The files that differ between two commits and that a commit of Braid leaves out: of each one,
/// the mode and the object in `from`, as `update-index --index-info` takes them. As in `pending`,
/// a folder with its own repository ends in `/`.
pub(crate) fn withheld_between(
    git: &Git,
    from: &str,
    to: &str,
) -> AppResult<BTreeMap<String, String>> {
    let output = git.run(&["diff-tree", "-r", "-z", "--no-renames", from, to, "--"])?;
    withheld_in(git, &output)
}

/// The files that any commit of the history of `commit` had and that a commit of Braid leaves out.
pub(crate) fn withheld_in_history(git: &Git, commit: &str) -> AppResult<Vec<String>> {
    let output = git.run(&[
        // `push` sends the commits that a file of the repository can hide.
        "-c",
        "core.commitGraph=false",
        "log",
        "--format=",
        "--raw",
        "-z",
        "--root",
        "--no-renames",
        // What comes from the other parents is in their own commits.
        "--diff-merges=first-parent",
        "--ignore-submodules=none",
        commit,
        "--",
    ])?;
    // A name that is not UTF-8 cannot be changed in a commit that exists.
    let output = String::from_utf8_lossy(&output);
    let found = withheld_in(git, output.as_bytes())?;
    Ok(found.into_keys().collect())
}

/// `output`: raw changes, separated by NUL.
fn withheld_in(git: &Git, output: &[u8]) -> AppResult<BTreeMap<String, String>> {
    let mut fields = output.split(|byte| *byte == 0);
    let mut found = BTreeMap::new();
    while let (Some(info), Some(path)) = (fields.next(), fields.next()) {
        let (info, path) = (utf8(info)?, utf8(path)?);
        let info: Vec<&str> = info.trim_start_matches(':').split(' ').collect();
        let [from_mode, mode, from_object, object, status] = info[..] else {
            return Err(super::failed());
        };
        let nested = mode == "160000";
        // What was committed, and not what is on disk now.
        let withheld = nested
            || git.keep_out.contains(path)
            || is_withheld(path)
            || (is_npmrc(path)
                && status != "D"
                && credential_in(&git.run(&["cat-file", "blob", object])?));
        if withheld {
            let end = if nested { "/" } else { "" };
            found.insert(format!("{path}{end}"), format!("{from_mode} {from_object}"));
        }
    }
    Ok(found)
}

pub(crate) fn is_withheld(path: &str) -> bool {
    let path = path.to_lowercase();
    let name = path.rsplit('/').next().unwrap_or(&path);
    let extension = name.rsplit_once('.').map(|(_, extension)| extension);
    path.starts_with(".braid/baselines/")
        || (path.starts_with(".braid/preview-") && extension == Some("png"))
        || (name.starts_with(".env.") && name != ".env.example")
        || matches!(
            name,
            ".env"
                | ".envrc"
                | "id_rsa"
                | "id_dsa"
                | "id_ecdsa"
                | "id_ecdsa_sk"
                | "id_ed25519_sk"
                | "id_ed25519"
                | "credentials"
                | "credentials.json"
                | ".netrc"
                | ".pypirc"
                | ".git-credentials"
        )
        || matches!(
            extension,
            Some(
                "env"
                    | "pem"
                    | "key"
                    | "p8"
                    | "p12"
                    | "pfx"
                    | "ppk"
                    | "jks"
                    | "keystore"
                    | "crt"
                    | "cer"
                    | "der"
            )
        )
}

/// The tree of the working files, without touching them or their index.
pub(crate) fn working_tree(git: &Git, changes: &Changes) -> AppResult<String> {
    let scan = scan(git)?;
    let files: HashSet<&String> = changes.files.iter().map(|change| &change.path).collect();
    // A change that is not listed goes back to `HEAD`, also when it is already staged.
    let others = scan.paths.keys().filter(|path| !files.contains(path));
    let reset = scan.reset.iter().chain(others).cloned().collect();
    let paths = scan.paths.iter().filter(|(path, _)| files.contains(path));
    tree(git, &reset, paths, scan.head)
}

/// The files that `commit` would take with the conflict markers of a merge in them.
pub(crate) fn with_markers(git: &Git) -> AppResult<Vec<String>> {
    marked_in(git, &scan(git)?)
}

fn marked_in(git: &Git, scan: &Scan) -> AppResult<Vec<String>> {
    // The first commit takes the files of the project as they are.
    if !scan.head {
        return Ok(Vec::new());
    }
    // In a merge, also what came with the base.
    let had: &[&str] = if scan.merging {
        &["HEAD", "MERGE_HEAD"]
    } else {
        &["HEAD"]
    };
    let mut found = Vec::new();
    for (path, gone) in &scan.paths {
        let file = git.root.join(path);
        if *gone || !file.symlink_metadata().is_ok_and(|found| found.is_file()) {
            continue;
        }
        if brings_markers(git, &std::fs::read(file)?, had, path)? {
            found.push(path.clone());
        }
    }
    Ok(found)
}

/// Those of `files` that the commit or tree `to` has with the conflict markers of a merge, unless
/// they are in one of `revs` too.
pub(crate) fn marked_between(
    git: &Git,
    files: &[Change],
    to: &str,
    revs: &[&str],
) -> AppResult<Vec<String>> {
    // One look at everything, so that only the few that have such a line are read.
    let args = [
        "grep",
        "--no-color",
        "-z",
        "-l",
        "-I",
        "-E",
        CLOSING,
        to,
        "--",
    ];
    let listed = git.ask(&args)?.unwrap_or_default();
    let start = format!("{to}:");
    let marked: HashSet<&[u8]> = listed
        .split(|byte| *byte == 0)
        .filter_map(|name| name.strip_prefix(start.as_bytes()))
        .collect();
    let mut found = Vec::new();
    let marked = |change: &&Change| marked.contains(change.path.as_bytes());
    for Change { path, .. } in files.iter().filter(marked) {
        let content = git.run(&["cat-file", "blob", &format!("{start}{path}")])?;
        if brings_markers(git, &content, revs, path)? {
            found.push(path.clone());
        }
    }
    Ok(found)
}

/// Whether `content` has a line that closes a conflict more times than the file at `path` has it
/// in each of `revs`.
pub(crate) fn brings_markers(
    git: &Git,
    content: &[u8],
    revs: &[&str],
    path: &str,
) -> AppResult<bool> {
    let mut closing = closing_lines(content);
    for rev in revs {
        if closing.is_empty() {
            break;
        }
        // It also fails where `rev` has a folder, or nothing: no line is known from there.
        let file = format!("{rev}:{path}");
        let (_, had) = git.execute(&["cat-file", "blob", &file], b"", None)?;
        let had = closing_lines(&had);
        closing.retain(|line, times| *times > had.get(line).copied().unwrap_or(0));
    }
    Ok(!closing.is_empty())
}

/// The lines that close a conflict, `>>>>>>> <commit>` with `:<path>` after it in a rename, and
/// how many times each one is there.
fn closing_lines(content: &[u8]) -> BTreeMap<&[u8], usize> {
    let mut found = BTreeMap::new();
    let lines = content
        .split(|byte| *byte == b'\n')
        .map(|line| line.strip_suffix(b"\r").unwrap_or(line))
        .filter(|line| {
            let marks = line.iter().take_while(|byte| **byte == b'>').count();
            let Some(label) = line[marks..].strip_prefix(b" ").filter(|_| marks >= 7) else {
                return false;
            };
            let id = label
                .iter()
                .take_while(|byte| byte.is_ascii_hexdigit())
                .count();
            matches!(id, 40 | 64) && matches!(label.get(id), None | Some(b':'))
        });
    for line in lines {
        *found.entry(line).or_default() += 1;
    }
    found
}

fn marked_refusal(names: &[String]) -> AppError {
    invalid(&format!(
        "Nada foi salvo: estes arquivos ainda têm marcas de conflito de uma atualização: {}. Resolva as marcas, ou peça isso ao agente, e tente de novo.",
        listed(names)
    ))
}

/// `None` with nothing to save. Finishes a merge when there is one.
pub(crate) fn commit(git: &Git, message: &str) -> AppResult<Option<String>> {
    let scan = scan(git)?;
    if scan.unmerged {
        return Err(invalid(
            "Há arquivos em conflito. Resolva o conflito antes de salvar.",
        ));
    }
    let marked = marked_in(git, &scan)?;
    if !marked.is_empty() {
        return Err(marked_refusal(&marked));
    }
    update(git, &scan.reset, scan.paths.iter(), None)?;
    if !scan.merging && git.ask(&["diff", "--cached", "--quiet"])?.is_some() {
        return Ok(None);
    }
    commit_index(git, message)?;
    git.head().map(Some)
}

/// Commits what is staged, whatever it is.
pub(crate) fn commit_index(git: &Git, message: &str) -> AppResult<()> {
    let args = [
        "commit",
        "--quiet",
        "--no-verify",
        "--cleanup=verbatim",
        "-F",
        "-",
    ];
    git.run_with(&args, message.as_bytes(), None).map(drop)
}

/// Puts these files in the index, in the versions of `withheld_between`. The disk stays as it is.
pub(crate) fn set_versions(
    git: &Git,
    versions: &BTreeMap<String, String>,
    index: Option<&Path>,
) -> AppResult<()> {
    let lines: String = versions
        .iter()
        .map(|(path, version)| format!("{version}\t{}\0", path.trim_end_matches('/')))
        .collect();
    let args = ["update-index", "-z", "--index-info"];
    git.run_with(&args, lines.as_bytes(), index).map(drop)
}

fn scan(git: &Git) -> AppResult<Scan> {
    let exists = |name| git.ask(&["rev-parse", "--verify", "--quiet", name]);
    let head = exists("HEAD")?.is_some();
    let merging = exists("MERGE_HEAD")?.is_some();
    // The index differs from each of these in the paths of its set.
    let merged = if merging { merged(git)? } else { Vec::new() };
    // Marked to be left as they are in the index, whether or not they are on disk.
    let tagged = git.run(&["ls-files", "-t", "-z"])?;
    let skipped: HashSet<&[u8]> = tagged
        .split(|byte| *byte == 0)
        .filter_map(|entry| entry.strip_prefix(b"S "))
        .collect();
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
        reset: BTreeSet::new(),
    };
    for entry in status.split(|byte| *byte == 0).filter(|e| !e.is_empty()) {
        let entry = utf8(entry)?;
        // The number of fields before the path, and which of them is the mode in the work tree.
        let (skip, mode) = match entry.as_bytes()[0] {
            b'1' => (8, Some(5)),
            b'u' => (10, Some(6)),
            b'?' => (1, None),
            // Headers, such as the number of stashes.
            _ => continue,
        };
        let fields: Vec<&str> = entry.splitn(skip + 1, ' ').collect();
        let path = *fields.get(skip).ok_or_else(super::failed)?;
        scan.unmerged |= entry.starts_with('u');
        let gone = mode.is_some_and(|at| fields[at] == "000000");
        // A gitlink, or a folder with its own repository, which would become one.
        let nested = path.ends_with('/')
            || (entry.starts_with('1') && (fields[4] == "160000" || fields[5] == "160000"));
        if nested || git.keep_out.contains(path) || withheld(&git.root, path) {
            let staged = mode.is_some() && !fields[1].starts_with('.');
            // What a merge made of the two sides is history, not a local file.
            let accepted = !nested
                && staged
                && entry.starts_with('1')
                && merged
                    .iter()
                    .any(|differs| !differs.contains(path.as_bytes()));
            if !accepted || !fields[1].ends_with('.') {
                scan.withheld.insert(path.to_owned());
            }
            if staged && !accepted {
                scan.reset.insert(path.to_owned());
            }
        } else if !skipped.contains(path.as_bytes()) {
            // A file removed from the index only shows twice: gone, and then untracked.
            let entry = scan.paths.entry(path.to_owned()).or_insert(gone);
            *entry &= gone;
        }
    }
    Ok(scan)
}

/// Where the index differs from `MERGE_HEAD`, and from what Git merges by itself without a
/// conflict.
fn merged(git: &Git) -> AppResult<Vec<HashSet<Vec<u8>>>> {
    let differs = |rev: &str| -> AppResult<HashSet<Vec<u8>>> {
        let output = git.run(&[
            "diff",
            "--cached",
            "--name-only",
            "--no-renames",
            "-z",
            rev,
            "--",
        ])?;
        Ok(output
            .split(|byte| *byte == 0)
            .map(<[u8]>::to_vec)
            .collect())
    };
    let mut merged = vec![differs("MERGE_HEAD")?];
    // Git refuses two histories without a common commit: only the two sides are accepted.
    if let Ok((_, tree, conflicts)) = git.merge_tree("HEAD", "MERGE_HEAD") {
        let mut automatic = differs(&tree)?;
        automatic.extend(conflicts);
        merged.push(automatic);
    }
    Ok(merged)
}

pub(crate) fn withheld(root: &Path, path: &str) -> bool {
    is_withheld(path) || (is_npmrc(path) && has_credential(root, path))
}

fn is_npmrc(path: &str) -> bool {
    path.rsplit('/')
        .next()
        .is_some_and(|name| name.eq_ignore_ascii_case(".npmrc"))
}

/// Whatever cannot be read counts as a credential.
fn has_credential(root: &Path, path: &str) -> bool {
    let Ok(file) = scoped_entry(root, path) else {
        return true;
    };
    let mut bytes = Vec::new();
    match File::open(file).and_then(|file| file.take(NPMRC_LIMIT + 1).read_to_end(&mut bytes)) {
        Err(error) => error.kind() != io::ErrorKind::NotFound,
        Ok(_) => credential_in(&bytes),
    }
}

fn credential_in(npmrc: &[u8]) -> bool {
    npmrc.len() as u64 > NPMRC_LIMIT
        || std::str::from_utf8(npmrc).map_or(true, |text| {
            text.lines().any(|line| {
                let line = line.trim_start();
                !line.starts_with(['#', ';'])
                    && line
                        .split_once('=')
                        .is_some_and(|(key, _)| key.contains("_auth") || key.contains("_password"))
            })
        })
}

/// The tree that `update` would leave, made on a copy of the index, which keeps what only it
/// knows: modes, flags and file times.
fn tree<'a>(
    git: &Git,
    reset: &BTreeSet<String>,
    paths: impl Iterator<Item = (&'a String, &'a bool)> + Clone,
    head: bool,
) -> AppResult<String> {
    let folder = tempfile::tempdir()?;
    let index = folder.path().join("index");
    copy_index(git, &index, head)?;
    update(git, reset, paths, Some(&index))?;
    let tree = git.run_with(&["write-tree"], b"", Some(&index))?;
    Ok(String::from_utf8_lossy(&tree).trim_end().to_owned())
}

fn copy_index(git: &Git, to: &Path, head: bool) -> AppResult<()> {
    match File::open(git.git_path("index")?) {
        Ok(from) => copy_with_time(from, to)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            if head {
                git.run_with(&["read-tree", "HEAD"], b"", Some(to))?;
            }
        }
        Err(error) => return Err(error.into()),
    }
    Ok(())
}

/// For an index: Git trusts a file time only when it is older than the index.
pub(crate) fn copy_with_time(mut from: File, to: &Path) -> io::Result<()> {
    let mut copy = File::create(to)?;
    io::copy(&mut from, &mut copy)?;
    copy.set_modified(from.metadata()?.modified()?)
}

/// At most 20 names, for a message.
pub(crate) fn listed(names: &[impl AsRef<str>]) -> String {
    let shown: Vec<&str> = names.iter().take(20).map(AsRef::as_ref).collect();
    match names.len() - shown.len() {
        0 => shown.join(", "),
        more => format!("{} e mais {more}", shown.join(", ")),
    }
}

/// Puts `reset` back as in `HEAD`, and takes `paths` from the work tree.
fn update<'a>(
    git: &Git,
    reset: &BTreeSet<String>,
    paths: impl Iterator<Item = (&'a String, &'a bool)> + Clone,
    index: Option<&Path>,
) -> AppResult<()> {
    // Without paths, `reset` would unstage everything.
    if !reset.is_empty() {
        git.run_with(
            &[
                "--literal-pathspecs",
                "reset",
                "--quiet",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ],
            &nul(reset.iter()),
            index,
        )?;
    }
    stage(git, paths, index)
}

/// Exactly these files: `add` would also take what is inside a path that is now a folder.
fn stage<'a>(
    git: &Git,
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
        let mut args = vec!["update-index"];
        args.extend(flags);
        args.extend(["-z", "--stdin"]);
        git.run_with(&args, &input, index)?;
    }
    Ok(())
}

/// The files of the index.
pub(crate) fn staged(git: &Git) -> AppResult<BTreeMap<String, Entry>> {
    entries(&git.run(&["ls-files", "-s", "-z"])?)
}

/// The files of a commit or tree.
pub(crate) fn files_of(git: &Git, tree: &str) -> AppResult<BTreeMap<String, Entry>> {
    entries(&git.run(&["ls-tree", "-r", "-z", tree])?)
}

/// `files`, which have to exist, as Git would take them now. It stores nothing: one of them may
/// be a file that Git ignores.
pub(crate) fn on_disk(git: &Git, files: &BTreeSet<String>) -> AppResult<BTreeMap<String, Entry>> {
    let folder = tempfile::tempdir()?;
    let index = folder.path().join("index");
    // On a copy of the index, which knows modes and line ends that the disk does not tell.
    copy_index(git, &index, true)?;
    // Made again, they lose the flags that tell Git not to look at the disk.
    let staged = staged(git)?;
    let known = files
        .iter()
        .filter_map(|path| Some((path, staged.get(path)?)));
    let known: String = known
        .map(|(path, (mode, object))| format!("{mode} {object}\t{path}\0"))
        .collect();
    let args = ["update-index", "-z", "--index-info"];
    git.run_with(&args, known.as_bytes(), Some(&index))?;
    let args = [
        "update-index",
        "--info-only",
        "--add",
        "--remove",
        "--replace",
        "-z",
        "--stdin",
    ];
    git.run_with(&args, &nul(files.iter()), Some(&index))?;
    let mut found = entries(&git.run_with(&["ls-files", "-s", "-z"], b"", Some(&index))?)?;
    found.retain(|path, _| files.contains(path));
    Ok(found)
}

/// From `<mode> <object> <stage>` or `<mode> <type> <object>`, a tab and the path.
fn entries(listed: &[u8]) -> AppResult<BTreeMap<String, Entry>> {
    let mut found = BTreeMap::new();
    for line in listed.split(|byte| *byte == 0).filter(|l| !l.is_empty()) {
        let (info, path) = utf8(line)?.split_once('\t').ok_or_else(super::failed)?;
        let fields: Vec<&str> = info.split(' ').collect();
        let object = match fields[..] {
            [_, "commit", _] => continue,
            [_, "blob", object] | [_, object, _] => object,
            _ => return Err(super::failed()),
        };
        found.insert(path.to_owned(), (fields[0].to_owned(), object.to_owned()));
    }
    Ok(found)
}

pub(crate) fn nul<'a>(paths: impl Iterator<Item = &'a String>) -> Vec<u8> {
    paths.flat_map(|path| path.bytes().chain([0])).collect()
}

pub(in crate::workspace) fn utf8(bytes: &[u8]) -> AppResult<&str> {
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
            "id_ecdsa",
            "id_dsa",
            "id_ecdsa_sk",
            "id_ed25519_sk",
            "AuthKey.p8",
            "x.ppk",
            "x.der",
            ".envrc",
            "deploy/prod.env",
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
            ".braid/preview-config.json",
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
        for path in [".same", "a", "b", "old"] {
            write(&project, path, "x\n");
        }
        // Without conversion, so that Git can tell it is unchanged and note its new times.
        write(&project, ".gitattributes", ".same -text\n");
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
        let status = || git.text(&["status", "--porcelain=v2"]).unwrap();
        let index = || Sha256::digest(fs::read(project.root.join(".git/index")).unwrap()).to_vec();
        let listed = status();
        // The same content with other times: `status` would rewrite the index to note them.
        fs::File::options()
            .write(true)
            .open(project.root.join(".same"))
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH)
            .unwrap();
        let before = index();
        let changes = pending(&git).unwrap();
        let tree = working_tree(&git, &changes).unwrap();
        assert_eq!(status(), listed);
        assert_eq!(index(), before);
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
        let git = project.open().unwrap();
        git.run(&["init", "--quiet", "nested"]).unwrap();
        write(&project, "nested/b", "x");
        let inner = Git::open_in(
            &project.root.join("nested"),
            Some(project.home.clone().into()),
            None,
        )
        .unwrap();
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

    /// `first` on the current branch and on `side`, then `theirs` and `mine` on top of each.
    fn diverge(project: &Project, git: &Git, theirs: &[(&str, &str)], mine: &[(&str, &str)]) {
        commit_all(git, "first");
        let branch = git.text(&["symbolic-ref", "--short", "HEAD"]).unwrap();
        git.run(&["checkout", "--quiet", "-b", "side"]).unwrap();
        for (path, text) in theirs {
            write(project, path, text);
        }
        commit_all(git, "theirs");
        git.run(&["checkout", "--quiet", &branch]).unwrap();
        for (path, text) in mine {
            write(project, path, text);
        }
        commit_all(git, "mine");
    }

    #[test]
    fn a_merge_keeps_what_git_merged_of_a_withheld_file() {
        let project = Project::new();
        let lines = |first: &str, last: &str| format!("{first}\n1\n2\n3\n4\n5\n{last}\n");
        for path in [".env", "theirs.pem", "ours.pem", "agent.pem", "a"] {
            write(&project, path, &lines("old", "old"));
        }
        let git = project.open().unwrap();
        let (new_first, new_last) = (lines("new", "old"), lines("old", "new"));
        diverge(
            &project,
            &git,
            &[
                (".env", &new_first),
                ("theirs.pem", "theirs"),
                ("a", "theirs"),
            ],
            &[(".env", &new_last), ("ours.pem", "ours"), ("a", "mine")],
        );
        // A conflict elsewhere must not hide what merged cleanly.
        assert!(git.run(&["merge", "side"]).is_err());
        write(&project, "a", "both");
        write(&project, "agent.pem", "secret");
        git.run(&["add", "a", "agent.pem"]).unwrap();
        let changes = pending(&git).unwrap();
        assert_eq!(changes.withheld, ["agent.pem"]);
        assert_eq!(
            summary(&changes.files),
            [".env", "a", "theirs.pem"].map(|path| (path, Kind::Modified))
        );
        let tree = working_tree(&git, &changes).unwrap();
        let id = save(&git);
        assert_eq!(
            git.text(&["rev-parse", &format!("{id}^{{tree}}")]).unwrap(),
            tree
        );
        assert_eq!(
            content(&git, &format!("{id}:.env")),
            lines("new", "new").trim_end()
        );
        assert_eq!(content(&git, &format!("{id}:theirs.pem")), "theirs");
        assert_eq!(content(&git, &format!("{id}:ours.pem")), "ours");
        assert_eq!(
            content(&git, &format!("{id}:agent.pem")),
            lines("old", "old").trim_end()
        );
    }

    #[test]
    fn a_merge_keeps_the_files_outside_a_sparse_checkout() {
        let project = Project::new();
        write(&project, "a", "x");
        write(&project, "out/b", "x");
        let git = project.open().unwrap();
        diverge(
            &project,
            &git,
            &[("out/b", "theirs"), ("out/new", "theirs")],
            &[("a", "mine")],
        );
        git.run(&["sparse-checkout", "set", "--no-cone", "/*", "!/out/"])
            .unwrap();
        assert!(!project.root.join("out").exists());
        git.run(&["merge", "--no-commit", "side"]).unwrap();
        let changes = pending(&git).unwrap();
        assert_eq!(
            summary(&changes.files),
            [("out/b", Kind::Modified), ("out/new", Kind::Added)]
        );
        let tree = working_tree(&git, &changes).unwrap();
        let id = save(&git);
        assert_eq!(
            git.text(&["rev-parse", &format!("{id}^{{tree}}")]).unwrap(),
            tree
        );
        assert_eq!(files(&git, &id), ["a", "out/b", "out/new"]);
        assert_eq!(content(&git, &format!("{id}:out/b")), "theirs");
    }

    #[test]
    fn a_file_marked_as_skipped_is_not_a_change() {
        let project = Project::new();
        write(&project, "a", "x");
        let git = project.open().unwrap();
        commit_all(&git, "first");
        git.run(&["update-index", "--skip-worktree", "a"]).unwrap();
        fs::remove_file(project.root.join("a")).unwrap();
        let changes = pending(&git).unwrap();
        assert!(changes.files.is_empty());
        assert_eq!(files(&git, &working_tree(&git, &changes).unwrap()), ["a"]);
        assert!(commit(&git, "nothing").unwrap().is_none());
    }

    #[test]
    fn a_staged_mode_is_kept_where_the_folder_has_none() {
        let project = Project::new();
        project.configure("[core]\n\tfileMode = false");
        write(&project, "a", "x");
        let git = project.open().unwrap();
        commit_all(&git, "first");
        git.run(&["update-index", "--chmod=+x", "a"]).unwrap();
        let changes = pending(&git).unwrap();
        assert_eq!(summary(&changes.files), [("a", Kind::Modified)]);
        let tree = working_tree(&git, &changes).unwrap();
        let id = save(&git);
        assert_eq!(
            git.text(&["rev-parse", &format!("{id}^{{tree}}")]).unwrap(),
            tree
        );
        assert!(git
            .text(&["ls-tree", &id, "a"])
            .unwrap()
            .starts_with("100755 "));
    }

    #[test]
    fn header_lines_of_status_are_not_files() {
        let project = Project::new();
        write(&project, "a", "x");
        let git = project.open().unwrap();
        commit_all(&git, "first");
        git.run(&["update-ref", "--create-reflog", "refs/stash", "HEAD"])
            .unwrap();
        project.configure("[status]\n\tshowStash = true");
        assert!(scan(&project.open().unwrap()).unwrap().paths.is_empty());
    }

    #[test]
    fn an_npmrc_that_is_not_text_is_withheld() {
        let project = Project::new();
        fs::write(project.root.join(".npmrc"), b"a=\xff\n").unwrap();
        let changes = pending(&project.open().unwrap()).unwrap();
        assert_eq!(changes.withheld, [".npmrc"]);
    }

    #[test]
    fn nothing_in_the_repository_hides_a_file_of_its_history() {
        let project = Project::new();
        write(&project, ".env", "KEY=1");
        write(&project, "a.pem", "key");
        let git = project.open().unwrap();
        commit_all(&git, "first");
        git.run(&["mv", ".env", "env"]).unwrap();
        commit_all(&git, "second");
        let root = git.text(&["rev-parse", "HEAD~1"]).unwrap();
        let clean = git.text(&["commit-tree", "HEAD^{tree}", "-m", "clean"]);
        git.run(&["replace", &root, &clean.unwrap()]).unwrap();
        // A folder with its own repository.
        let nested = format!("160000,{root},nested");
        let add = ["update-index", "--add", "--cacheinfo", &nested];
        git.run(&add).unwrap();
        let tree = git.text(&["write-tree"]).unwrap();
        let nested = git.text(&["commit-tree", &tree, "-p", "HEAD", "-m", "nested"]);
        let nested = nested.unwrap();
        for (key, value) in [
            ("log.showRoot", "false"),
            ("diff.renames", "copies"),
            ("color.ui", "always"),
            ("log.diffMerges", "off"),
            ("diff.ignoreSubmodules", "all"),
        ] {
            git.run(&["config", key, value]).unwrap();
            let found = withheld_in_history(&git, &nested).unwrap();
            assert_eq!(found, [".env", "a.pem", "nested/"], "{key}");
        }
        git.run(&["config", "--unset", "diff.ignoreSubmodules"])
            .unwrap();
        let modules = "[submodule \"nested\"]\n\tpath = nested\n\tignore = all\n";
        write(&project, ".gitmodules", modules);
        let found = withheld_in_history(&git, &nested).unwrap();
        assert_eq!(found, [".env", "a.pem", "nested/"]);
    }

    #[test]
    fn a_name_that_is_not_utf8_does_not_stop_the_history() {
        let project = Project::new();
        write(&project, "a", "a");
        let git = project.open().unwrap();
        commit_all(&git, "first");
        let blob = git.text(&["rev-parse", "HEAD:a"]).unwrap();
        let tree = [format!("100644 blob {blob}\t").as_bytes(), b"\xff.pem\0"].concat();
        let tree = git.run_with(&["mktree", "-z"], &tree, None).unwrap();
        let tree = String::from_utf8(tree).unwrap();
        let old = git
            .text(&["commit-tree", tree.trim(), "-m", "old"])
            .unwrap();
        let head = git.text(&["commit-tree", "HEAD^{tree}", "-p", &old, "-m", "new"]);
        let found = withheld_in_history(&git, &head.unwrap()).unwrap();
        assert_eq!(found, ["\u{fffd}.pem"]);
    }

    #[test]
    fn a_file_named_like_a_revision_is_not_one() {
        let project = Project::new();
        write(&project, "a", "a");
        let git = project.open().unwrap();
        diverge(&project, &git, &[("b", "theirs")], &[("a", "mine")]);
        write(&project, "HEAD", "x");
        assert_eq!(
            summary(&pending(&git).unwrap().files),
            [("HEAD", Kind::Added)]
        );
        git.run(&["merge", "--no-commit", "side"]).unwrap();
        write(&project, "MERGE_HEAD", "x");
        assert_eq!(pending(&git).unwrap().files.len(), 3);
    }

    #[test]
    fn a_file_rewritten_in_the_second_it_was_staged_is_read_again() {
        use std::time::{Duration, SystemTime, UNIX_EPOCH};
        let project = Project::new();
        let git = project.open().unwrap();
        let into_second = || {
            let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
            Duration::from_nanos(now.subsec_nanos().into())
        };
        // Both writes and the index within one second, so that only the content differs.
        std::thread::sleep(Duration::from_millis(1050) - into_second());
        write(&project, "a", "one");
        git.run(&["add", "a"]).unwrap();
        write(&project, "a", "two");
        std::thread::sleep(Duration::from_millis(1100));
        let changes = pending(&git).unwrap();
        let tree = working_tree(&git, &changes).unwrap();
        assert_eq!(content(&git, &format!("{tree}:a")), "two");
    }
}
