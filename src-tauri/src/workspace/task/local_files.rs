//! Files that Git does not take, which go from the folder to the copy of a task, and back.

use super::{
    finish::{above, found_at},
    TaskState,
};
use crate::{
    acp::{config_store::write_private_atomic, files::scoped_entry},
    error::{AppError, AppResult},
    workspace::git::{
        changes::{pending, utf8, Changes, Kind},
        Git,
    },
};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

/// Folders of dependencies and builds, which the copy makes again.
const SKIPPED: &[&str] = &[
    "node_modules",
    "dist",
    "build",
    "coverage",
    "target",
    "storybook-static",
    "test-results",
    "playwright-report",
    ".vite",
    ".next",
    ".nuxt",
    ".output",
    ".svelte-kit",
    ".turbo",
    ".cache",
    ".pnpm-store",
    ".yarn",
];
/// Next to the copy: path → sha256 of each file that `take_of_braid` copied.
const OF_BRAID: &str = "braid-files.json";
const SHOWN: usize = 100;
const MAX_ENTRIES: usize = 5_000;
const MAX_BYTES: u64 = 256 * 1024 * 1024;

/// What the person may take to the copy, by name: ignored by Git, or left out of its commits.
/// A folder ends in `/`.
pub(crate) fn offered(git: &Git) -> AppResult<Vec<String>> {
    let withheld: BTreeSet<String> = pending(git)?.withheld.into_iter().collect();
    let mut names: Vec<String> = outside_git(git)?
        .into_iter()
        .filter(|(ignored, path)| {
            // An untracked folder with its own repository also ends in `/`.
            let wanted = *ignored || (!path.ends_with('/') && withheld.contains(path));
            wanted && may_offer(git.root(), path)
        })
        .map(|(_, path)| path)
        .collect();
    names.sort();
    names.truncate(SHOWN);
    Ok(names)
}

/// The files of Braid that are not in Git, which every copy takes.
fn of_braid(git: &Git) -> AppResult<Vec<String>> {
    Ok(outside_git(git)?
        .into_iter()
        .map(|(_, path)| path)
        .filter(|path| path.starts_with(".braid/"))
        .collect())
}

/// The paths that `HEAD` lacks and no commit of the changes has to take, and whether Git ignores
/// each one.
fn outside_git(git: &Git) -> AppResult<Vec<(bool, String)>> {
    Ok(status(git)?
        .split(|byte| *byte == 0)
        // A name that is not UTF-8 is not offered.
        .filter_map(|entry| std::str::from_utf8(entry).ok())
        .filter_map(|entry| match entry.split_once(' ')? {
            ("!", path) => Some((true, path.to_owned())),
            ("?", path) => Some((false, path.to_owned())),
            // Staged, and not yet in `HEAD`: its mode there is zero.
            ("1", fields) => {
                let fields: Vec<&str> = fields.splitn(8, ' ').collect();
                (fields.len() == 8 && fields[2] == "000000").then(|| (false, fields[7].to_owned()))
            }
            _ => None,
        })
        .collect())
}

fn status(git: &Git) -> AppResult<Vec<u8>> {
    git.run(&[
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=all",
        "--ignored=matching",
        "--no-renames",
    ])
}

fn may_offer(root: &Path, path: &str) -> bool {
    let mut folders: Vec<&str> = path.split('/').collect();
    // The name of a file, or the nothing after the `/` of a folder.
    let name = folders.pop().unwrap_or_default();
    !path.starts_with(".braid/")
        && !folders.iter().any(|folder| SKIPPED.contains(folder))
        && name != ".DS_Store"
        && !name.ends_with(".tsbuildinfo")
        // Also refuses links and the folders that agents load by themselves.
        && scoped_entry(root, path).is_ok()
}

/// Copies the chosen files and folders, private to the person, and returns the sha256 of each
/// file. Links are never followed.
pub(crate) fn take(
    from: &Path,
    to: &Path,
    chosen: &[String],
) -> AppResult<BTreeMap<String, String>> {
    take_within(from, to, chosen, true, MAX_ENTRIES, MAX_BYTES)
}

/// Takes the files of Braid to a new copy, and notes next to it what each one was.
pub(crate) fn take_of_braid(git: &Git, copy: &Path) -> AppResult<()> {
    let taken = take_all(git.root(), copy, &of_braid(git)?)?;
    write_private_atomic(&copy.with_file_name(OF_BRAID), &serde_json::to_vec(&taken)?)
}

/// `take` without limits, for the files of Braid: the person did not choose them, and what the
/// target already has stays.
fn take_all(from: &Path, to: &Path, paths: &[String]) -> AppResult<BTreeMap<String, String>> {
    take_within(from, to, paths, false, usize::MAX, u64::MAX)
}

/// The digest that each file of Braid had when it went to `copy`.
pub(crate) fn taken_of_braid(copy: &Path) -> BTreeMap<String, String> {
    let taken = fs::read(copy.with_file_name(OF_BRAID)).ok();
    taken
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// A file of the copy that Git does not have, and the folder does not have equal.
pub(crate) struct Left {
    /// Ends in `/` for a folder that is not copied: it has a repository of its own, cannot be
    /// read, or has a name in it that is not UTF-8.
    pub path: String,
    /// The topmost folder that it is in and that Git ignores as a whole.
    pub ignored: Option<String>,
    /// The folder has another one in its place.
    pub replaces: bool,
    /// A file of Braid that only the task changed: it goes back without a question.
    pub returns: bool,
}

/// What goes away with a copy.
#[derive(Default)]
pub(crate) struct Lost {
    pub files: Vec<Left>,
    /// Folders of dependencies and builds, which nobody is asked about.
    pub generated: BTreeSet<String>,
}

/// Whether the folder has the same file or link at `path`. One that cannot be read is not known to
/// be equal.
pub(crate) fn is_equal(root: &Path, folder: &Path, path: &str) -> bool {
    let (from, to) = (root.join(path), folder.join(path));
    match (found_at(root, path), found_at(folder, path)) {
        (Some(here), Some(there)) if here.is_file() && there.is_file() => {
            let same = |from: String| digest(&to).is_ok_and(|to| to == from);
            here.len() == there.len() && digest(&from).is_ok_and(same)
        }
        (Some(here), Some(there)) if here.is_symlink() && there.is_symlink() => {
            let same = |from: PathBuf| fs::read_link(&to).is_ok_and(|to| to == from);
            fs::read_link(&from).is_ok_and(same)
        }
        _ => false,
    }
}

/// What would be lost with the copy where `git` runs. `changes` are its pending ones.
pub(crate) fn left(
    git: &Git,
    changes: &Changes,
    folder: &Path,
    state: TaskState,
) -> AppResult<Lost> {
    let root = git.root();
    let mut lost = Lost::default();
    // Each path, and the ignored folder that it is in.
    let mut paths = BTreeMap::new();
    for path in &changes.withheld {
        let name = path.trim_end_matches('/');
        if let Some(found) = found_at(root, name) {
            // A folder in the place of a file: what is in it has names of its own.
            let nested = || root.join(name).join(".git").symlink_metadata().is_ok();
            if found.is_dir() && !path.ends_with('/') && !nested() {
                continue;
            }
            let end = if found.is_dir() { "/" } else { "" };
            paths.insert(format!("{name}{end}"), None);
        }
    }
    if state == TaskState::Done {
        // Edited after the conclusion: no commit will take it.
        let edited = changes.files.iter().filter(|c| c.kind != Kind::Deleted);
        paths.extend(edited.map(|change| (change.path.clone(), None)));
    }
    for entry in status(git)?.split(|byte| *byte == 0) {
        let Some(ignored) = entry.strip_prefix(b"! ") else {
            continue;
        };
        let Ok(path) = utf8(ignored) else {
            // Only the folder around it has a name to show.
            let valid = ignored
                .utf8_chunks()
                .next()
                .map_or("", |chunk| chunk.valid());
            let folder = valid.rsplit_once('/').map_or(".", |(folder, _)| folder);
            paths.insert(format!("{folder}/"), None);
            continue;
        };
        let name = path.trim_end_matches('/');
        if let Some(folder) = above(name).find(|at| SKIPPED.contains(&name_of(at))) {
            lost.generated.insert(format!("{folder}/"));
            continue;
        }
        let mut files = Vec::new();
        list_files(root, name, &mut files, &mut lost.generated);
        let ignored = path.ends_with('/').then(|| path.to_owned());
        paths.extend(files.into_iter().map(|file| (file, ignored.clone())));
    }
    let of_braid = taken_of_braid(root);
    for (path, ignored) in paths {
        let name = path.trim_end_matches('/');
        let Some(here) = found_at(root, name) else {
            continue;
        };
        let there = found_at(folder, name);
        let (from, to) = (root.join(name), folder.join(name));
        let start = of_braid.get(&path);
        let as_at_start = |found: &fs::Metadata, file: &Path| {
            found.is_file() && start.is_some() && digest(file).ok().as_ref() == start
        };
        // The task did not change this file of Braid, and the folder has a newer one.
        if is_equal(root, folder, name) || (there.is_some() && as_at_start(&here, &from)) {
            continue;
        }
        let blocked = |at: &str| found_at(folder, at).is_some_and(|found| !found.is_dir());
        let in_the_way = above(name).any(blocked);
        let only_here = match &there {
            Some(there) => as_at_start(there, &to),
            None => !in_the_way,
        };
        lost.files.push(Left {
            replaces: there.is_some() || in_the_way,
            returns: path.starts_with(".braid/") && here.is_file() && only_here,
            path,
            ignored,
        });
    }
    Ok(lost)
}

/// The files of an ignored path, and apart from them the folders of dependencies and builds.
fn list_files(root: &Path, path: &str, files: &mut Vec<String>, generated: &mut BTreeSet<String>) {
    let name = name_of(path);
    let Some(found) = found_at(root, path) else {
        return;
    };
    if found.is_file() {
        if name != ".DS_Store" && !name.ends_with(".tsbuildinfo") {
            files.push(path.to_owned());
        }
        return;
    }
    // Also a link to one of them.
    if SKIPPED.contains(&name) {
        generated.insert(format!("{path}/"));
        return;
    }
    if !found.is_dir() {
        files.push(path.to_owned());
        return;
    }
    let folder = root.join(path);
    let names = || -> Option<Vec<String>> {
        let entries = fs::read_dir(&folder).ok()?;
        entries
            .map(|entry| entry.ok()?.file_name().into_string().ok())
            .collect()
    };
    match names().filter(|_| folder.join(".git").symlink_metadata().is_err()) {
        Some(names) => {
            for name in names {
                list_files(root, &format!("{path}/{name}"), files, generated);
            }
        }
        None => files.push(format!("{path}/")),
    }
}

fn name_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Refuses what `bring_back` would not copy: a link, a folder, or a path that Braid never writes.
pub(crate) fn check_back(from: &Path, to: &Path, paths: &[String]) -> AppResult<()> {
    for path in paths {
        let source = scoped_entry(from, path).is_ok_and(|file| file.is_file());
        if !source || path.ends_with('/') || !scoped_entry(to, path).is_ok_and(|to| !to.is_dir()) {
            return Err(invalid(&format!(
                "O Braid não consegue copiar “{path}” para a pasta do projeto. Copie à mão, desmarque o arquivo e tente de novo."
            )));
        }
    }
    Ok(())
}

/// Copies files of the copy to the folder, in place of the ones there.
pub(crate) fn bring_back(from: &Path, to: &Path, paths: &[String]) -> AppResult<()> {
    check_back(from, to, paths)?;
    take_within(from, to, paths, true, usize::MAX, u64::MAX).map(drop)
}

fn take_within(
    from: &Path,
    to: &Path,
    chosen: &[String],
    // Whether the person chose them: one of those that vanished is an error.
    by_person: bool,
    mut entries: usize,
    mut bytes: u64,
) -> AppResult<BTreeMap<String, String>> {
    let too_much =
        || invalid("Os arquivos locais são grandes demais para copiar. Escolha menos arquivos.");
    let mut taken = BTreeMap::new();
    // Whether the path was chosen, or found inside a chosen folder.
    let mut pending: Vec<(String, bool)> = chosen
        .iter()
        .map(|path| (path.clone(), by_person))
        .collect();
    while let Some((path, asked)) = pending.pop() {
        let path = path.trim_end_matches('/');
        if fs::symlink_metadata(from.join(path)).is_ok_and(|meta| meta.is_symlink()) {
            continue;
        }
        let source = match scoped_entry(from, path) {
            Ok(source) => source,
            Err(_) if asked => return Err(outside(path)),
            // Such as a `.git` inside the folder.
            Err(_) => continue,
        };
        entries = entries.checked_sub(1).ok_or_else(too_much)?;
        let Some(meta) = found(fs::symlink_metadata(&source), path, asked)? else {
            continue;
        };
        if meta.is_dir() {
            let Some(listed) = found(fs::read_dir(&source), path, asked)? else {
                continue;
            };
            for entry in listed {
                let name = entry?.file_name();
                let name = name.to_str().ok_or_else(|| outside(path))?;
                pending.push((format!("{path}/{name}"), false));
            }
        } else if meta.is_file() {
            let Some(file) = found(File::open(&source), path, asked)? else {
                continue;
            };
            let mut content = Vec::new();
            file.take(bytes.saturating_add(1))
                .read_to_end(&mut content)?;
            bytes = bytes
                .checked_sub(content.len() as u64)
                .ok_or_else(too_much)?;
            let target = scoped_entry(to, path).map_err(|_| outside(path))?;
            // What the person did not choose never replaces the version of the branch.
            if !by_person && target.symlink_metadata().is_ok() {
                continue;
            }
            write(&target, &content, &meta)?;
            taken.insert(path.to_owned(), hex(&Sha256::digest(&content)));
        }
    }
    Ok(taken)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn digest(file: &Path) -> AppResult<String> {
    let mut file = File::open(file)?;
    let (mut hash, mut part) = (Sha256::new(), vec![0; 64 * 1024]);
    loop {
        match file.read(&mut part)? {
            0 => return Ok(hex(&hash.finalize())),
            read => hash.update(&part[..read]),
        }
    }
}

/// `None` for what vanished and was not chosen by itself.
fn found<T>(result: std::io::Result<T>, path: &str, asked: bool) -> AppResult<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && !asked => Ok(None),
        Err(_) => Err(outside(path)),
    }
}

/// Keeps only the permissions of the owner.
fn write(target: &Path, content: &[u8], source: &fs::Metadata) -> AppResult<()> {
    if let Some(folder) = target.parent() {
        fs::create_dir_all(folder)?;
    }
    // Replaces instead of writing over, which would keep the permissions that were there.
    match fs::remove_file(target) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.into()),
        _ => {}
    }
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        options.mode(source.permissions().mode() & 0o700);
    }
    options.open(target)?.write_all(content)?;
    Ok(())
}

fn outside(path: &str) -> AppError {
    invalid(&format!("Não foi possível copiar “{path}”."))
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn copying_stops_at_the_limits_and_outside_the_project() {
        let temp = tempfile::tempdir().unwrap();
        let (from, to) = (temp.path().join("from"), temp.path().join("to"));
        fs::create_dir_all(from.join("many")).unwrap();
        fs::create_dir_all(&to).unwrap();
        for name in ["a", "b", "c"] {
            fs::write(from.join("many").join(name), "1234").unwrap();
        }
        fs::write(temp.path().join("x"), "x").unwrap();
        let folder = ["many/".to_owned()];
        assert_eq!(
            take_within(&from, &to, &folder, true, 4, 12).unwrap().len(),
            3
        );
        for (files, bytes) in [(3, 12), (4, 11)] {
            let error = take_within(&from, &to, &folder, true, files, bytes).unwrap_err();
            assert!(error.to_string().contains("grandes demais"), "{error}");
        }
        assert!(take(&from, &to, &["../x".to_owned()]).is_err());
        let gone = [".braid/gone".to_owned()];
        let error = take(&from, &to, &gone).unwrap_err().to_string();
        assert!(error.contains("“.braid/gone”"), "{error}");
        take_all(&from, &to, &gone).unwrap();
        assert!(!to.join("../x").is_dir());
    }
}
