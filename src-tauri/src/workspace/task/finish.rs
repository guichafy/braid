//! Brings the base branch into the branch of a task, settles the conflicts, and undoes a request.

use super::{Request, Store, Task};
use crate::{
    error::{AppError, AppResult},
    figma::parser::{parse_fig_bytes_with_archive, ParsedFigDocument},
    workspace::{
        git::{
            changes::{self, between, nul, utf8, Changes, Entry, Kind},
            Git,
        },
        project::role_of,
    },
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fs,
    path::Path,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ConflictKind {
    Text,
    Fig,
    /// Binary, or deleted on one side.
    Choice,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Conflict {
    pub path: String,
    pub kind: ConflictKind,
    /// Whether each side has the file. Choosing one that does not deletes it.
    pub in_task: bool,
    pub in_base: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Side {
    Task,
    Base,
    /// As the file is on disk now, also deleted.
    Edited,
}

/// A path that the merge could not do by itself: what each side has of it.
#[derive(Default)]
struct Sides {
    task: Option<Entry>,
    base: Option<Entry>,
    /// What the two sides started from.
    ancestor: Option<Entry>,
    /// Git has both versions of it, and still waits.
    both: bool,
    unmerged: bool,
}

/// What is at a path of the copy.
enum Disk {
    Missing,
    Folder,
    /// The object that Git would make of it.
    File(String),
}

fn merge_head(git: &Git) -> AppResult<Option<String>> {
    commit_of_reference(git, "MERGE_HEAD")
}

pub(crate) fn merging(git: &Git) -> AppResult<bool> {
    Ok(merge_head(git)?.is_some())
}

/// A merge, or what a cherry-pick leaves, which has no `MERGE_HEAD`.
pub(super) fn unfinished(git: &Git) -> AppResult<bool> {
    Ok(merging(git)? || !git.run(&["ls-files", "-u", "-z"])?.is_empty())
}

/// The commit that the update in progress brings. A merge of anything else is not touched.
pub(super) fn of_update(git: &Git, task: &Task) -> AppResult<Option<String>> {
    let Some(theirs) = merge_head(git)? else {
        return Ok(None);
    };
    on_branch(git, task)?;
    // The message that `update` wrote: the base may have been amended or deleted since.
    let base = task.base.as_ref().map_or("", |base| &base.branch);
    let message = fs::read(git.git_path("MERGE_MSG")?).unwrap_or_default();
    if message.starts_with(merge_message(task, base).as_bytes()) {
        return Ok(Some(theirs));
    }
    let (name, tip) = base_tip(git, task)?;
    if !is_ancestor(git, &theirs, &tip)? {
        return Err(invalid(&format!(
            "O merge em andamento na cópia não é da atualização desta tarefa, porque não vem do branch “{name}”. Termine ou cancele esse merge no terminal."
        )));
    }
    Ok(Some(theirs))
}

/// Brings the base into the branch. Empty: the base is in the branch.
pub(crate) fn update(git: &Git, task: &Task) -> AppResult<Vec<Conflict>> {
    on_branch(git, task)?;
    if merging(git)? {
        return settle(git, task);
    }
    let (name, tip) = base_tip(git, task)?;
    if is_ancestor(git, &tip, "HEAD")? {
        return Ok(Vec::new());
    }
    check_in_the_way(git, &draft(git)?, &tip)?;
    changes::commit(git, "Save manual edits")?;
    let message = merge_message(task, &name);
    let merged = git.ask(&["merge", "--no-ff", "--no-edit", "-m", &message, &tip])?;
    if merged.is_none() && !merging(git)? {
        return Err(invalid("O Git não conseguiu trazer a base para a tarefa."));
    }
    settle(git, task)
}

/// The commit that saving what is pending would make, without moving or staging anything.
fn draft(git: &Git) -> AppResult<String> {
    draft_of(git, &changes::pending(git)?)
}

pub(super) fn draft_of(git: &Git, changes: &Changes) -> AppResult<String> {
    let tree = changes::working_tree(git, changes)?;
    git.text(&["commit-tree", &tree, "-p", "HEAD", "-m", "draft"])
}

/// The paths that wait for the person or the agent. `None` without an update in progress.
pub(crate) fn conflicts(git: &Git, task: &Task) -> AppResult<Option<Vec<Conflict>>> {
    let Some(theirs) = of_update(git, task)? else {
        return Ok(None);
    };
    let left = unresolved(git, &theirs)?.into_iter();
    Ok(Some(left.map(|(conflict, _)| conflict).collect()))
}

/// What only the person settles in an update: a `.fig`, a binary file, or one deleted on a side.
pub(super) struct Waiting {
    theirs: String,
    pub paths: BTreeSet<String>,
    /// For `update-index --index-info`.
    entries: String,
}

/// What waits for the person in the update that brings `theirs`.
pub(super) fn waiting(git: &Git, theirs: String) -> AppResult<Waiting> {
    let left = unresolved(git, &theirs)?.into_iter();
    let left = left.filter(|(conflict, _)| conflict.kind != ConflictKind::Text);
    let paths: BTreeSet<String> = left.map(|(conflict, _)| conflict.path).collect();
    let (mut removals, mut entries) = (String::new(), String::new());
    for line in utf8(&git.run(&["ls-files", "-u", "-z"])?)?.split_terminator('\0') {
        let (info, path) = line.split_once('\t').ok_or_else(unreadable)?;
        if paths.contains(path) {
            let object = info.split(' ').nth(1).ok_or_else(unreadable)?;
            // Mode 0 takes out whatever is there. Git wants it before the versions of a conflict.
            removals.push_str(&format!("0 {object}\t{path}\0"));
            entries.push_str(&format!("{line}\0"));
        }
    }
    Ok(Waiting {
        theirs,
        paths,
        entries: removals + &entries,
    })
}

/// Puts back in conflict what the agent staged of `waiting`. The files stay as they are. Not
/// `--unresolve`: it needs what the index noted, which `read-tree` forgets, and it differs
/// between versions of Git. `false`: the update is over, and nothing changes.
pub(super) fn put_back(git: &Git, waiting: &Waiting) -> AppResult<bool> {
    if merge_head(git)?.as_ref() != Some(&waiting.theirs) {
        return Ok(false);
    }
    let args = ["update-index", "-z", "--index-info"];
    git.run_with(&args, waiting.entries.as_bytes(), None)?;
    Ok(true)
}

/// Whether the version of the task is the file on disk, and not the one of its commit. It is for a
/// `.fig` or a binary file, unless a choice that failed or the agent put the one of the base there.
fn task_is_on_disk(
    git: &Git,
    conflict: &Conflict,
    sides: &Sides,
    on_disk: &Disk,
) -> AppResult<bool> {
    let Some((_, object)) = &sides.task else {
        return Ok(false);
    };
    Ok(conflict.kind != ConflictKind::Text
        && matches!(on_disk, Disk::File(_))
        && !is_one_of(on_disk, &[&sides.base])
        && (sides.both
            || conflict.path.to_ascii_lowercase().ends_with(".fig")
            || git.run(&["cat-file", "blob", object])?.contains(&0)))
}

/// Resolves one path of `conflicts` with a side, or with what was written in it. A name in the
/// answer is work that the choice would discard: nothing was done. `discard` has the names whose
/// loss the person accepted.
pub(crate) fn choose(
    git: &Git,
    task: &Task,
    path: &str,
    side: Side,
    discard: &[String],
) -> AppResult<Vec<String>> {
    let not_listed = || invalid("Este arquivo não está em conflito.");
    let theirs = of_update(git, task)?.ok_or_else(not_listed)?;
    let waiting = unresolved(git, &theirs)?;
    let found = waiting.into_iter().find(|(found, _)| found.path == path);
    // A moved file leaves the list as soon as its markers are gone: nothing is left to do.
    if found.is_none() && side == Side::Edited {
        return Ok(Vec::new());
    }
    let (conflict, sides) = found.ok_or_else(not_listed)?;
    let tracked = paths(&git.run(&["ls-files", "-z"])?)?;
    let withheld = withheld(git)?;
    let on_disk = disk(git, path)?;
    if matches!(on_disk, Disk::Folder) {
        let inside = beneath(git, &tracked, &withheld, path)?;
        return Err(invalid(&format!(
            "“{path}” virou uma pasta na cópia. Tire a pasta de lá antes de resolver o conflito. {}",
            inside.join(", ")
        )));
    }
    let target = match side {
        Side::Task => sides.task.clone(),
        Side::Base => sides.base.clone(),
        Side::Edited => {
            if has_markers(git, path, &sides)? {
                return Err(invalid(&format!(
                    "“{path}” ainda tem marcas de conflito. Apague as marcas antes de continuar."
                )));
            }
            stage(git, path)?;
            return Ok(Vec::new());
        }
    };
    if side == Side::Task && task_is_on_disk(git, &conflict, &sides, &on_disk)? {
        stage(git, path)?;
        return Ok(Vec::new());
    }
    if target.is_some() {
        let in_the_way = beneath(git, &tracked, &withheld, path)?;
        if !in_the_way.is_empty() {
            return Err(delete_refusal(&in_the_way));
        }
    }
    let merged = entry(git, &auto_tree(git, &theirs)?, path)?;
    // Text that this side does not have was moved there: taking the side only deletes it.
    let deletes = conflict.kind == ConflictKind::Text && target.is_none();
    let lost = path.to_owned();
    if !discard.contains(&lost) && (deletes || !is_one_of(&on_disk, &[&merged, &target])) {
        return Ok(vec![lost]);
    }
    match target {
        Some((mode, object)) => {
            let info = format!("{mode},{object},{path}");
            let add = ["update-index", "--add", "--replace", "--cacheinfo", &info];
            // Written from another index: the path is in conflict until the file is there.
            let folder = tempfile::tempdir()?;
            let index = folder.path().join("index");
            git.run_with(&add, b"", Some(&index))?;
            git.run_with(&["checkout-index", "-f", "--", path], b"", Some(&index))?;
            git.run(&add)?;
        }
        None => remove_path(git, path)?,
    }
    Ok(Vec::new())
}

/// Stages the text that was resolved, and ends the update when nothing is left.
pub(crate) fn settle(git: &Git, task: &Task) -> AppResult<Vec<Conflict>> {
    let base = task.base.as_ref().map_or("", |base| &base.branch);
    settle_as(git, task, &merge_message(task, base))
}

/// `settle` with the message of the commit that ends the update.
pub(super) fn settle_as(git: &Git, task: &Task, message: &str) -> AppResult<Vec<Conflict>> {
    let Some(theirs) = of_update(git, task)? else {
        return Ok(Vec::new());
    };
    let mut left = Vec::new();
    for (conflict, sides) in unresolved(git, &theirs)? {
        let resolved = conflict.kind == ConflictKind::Text
            && !matches!(disk(git, &conflict.path)?, Disk::Folder)
            && !has_markers(git, &conflict.path, &sides)?;
        if resolved {
            stage(git, &conflict.path)?;
        } else {
            left.push(conflict);
        }
    }
    if left.is_empty() {
        changes::commit(git, message)?;
    }
    Ok(left)
}

/// Back to the commit before the update. Names in the answer are work that this would discard:
/// nothing was done, because one of them is not in `discard`, the ones that the person accepted.
pub(crate) fn cancel_update(git: &Git, task: &Task, discard: &[String]) -> AppResult<Vec<String>> {
    let theirs =
        of_update(git, task)?.ok_or_else(|| invalid("Não há uma atualização em andamento."))?;
    let merged = auto_tree(git, &theirs)?;
    let stages = stages(git)?;
    let mut touched: BTreeSet<String> = between(git, "HEAD", &merged)?
        .into_iter()
        .map(|change| change.path)
        .chain(stages.keys().cloned())
        .collect();
    let staged = [
        "diff",
        "--cached",
        "--name-only",
        "--no-renames",
        "-z",
        "HEAD",
    ];
    touched.extend(paths(&git.run(&staged)?)?);
    let in_head = paths(&git.run(&["ls-tree", "-r", "-z", "--name-only", "HEAD"])?)?;
    let tracked = paths(&git.run(&["ls-files", "-z"])?)?;
    let withheld = withheld(git)?;
    // All of it is found out before anything changes.
    let (mut in_the_way, mut lost) = (BTreeSet::new(), Vec::new());
    let mut folders = Vec::new();
    for path in &touched {
        let inside = beneath(git, &tracked, &withheld, path)?;
        let on_disk = disk(git, path)?;
        // What is in a folder has paths of its own here, or is in the way.
        if matches!(on_disk, Disk::Folder) {
            folders.push(path);
            in_the_way.extend(inside);
            continue;
        }
        in_the_way.extend(inside);
        let mut left = vec![
            entry(git, &merged, path)?,
            entry(git, "HEAD", path)?,
            entry(git, &theirs, path)?,
        ];
        if let Some(sides) = stages.get(path) {
            left.extend([sides.task.clone(), sides.base.clone()]);
        }
        if !is_one_of(&on_disk, &left.iter().collect::<Vec<_>>()) {
            lost.push(path.clone());
        }
    }
    if !in_the_way.is_empty() {
        return Err(delete_refusal(&Vec::from_iter(in_the_way)));
    }
    if lost.iter().any(|path| !discard.contains(path)) {
        return Ok(lost);
    }
    // Forgets the merge and takes the index back to `HEAD`, leaving the files. It takes the lock
    // of the index first: with another program holding it, nothing changes.
    if let Err(error) = git.run(&["reset", "--quiet"]) {
        // With `HEAD` or the branch locked it fails after doing both, and the files still go back.
        if merging(git)? {
            return Err(error);
        }
    }
    // Every file is tried, so that as few as possible stay with what the merge left.
    let mut failed = false;
    for path in touched.iter().filter(|path| !in_head.contains(*path)) {
        failed |= delete_file(git.root(), path).is_err();
    }
    for folder in folders {
        remove_empty(&git.root().join(folder));
    }
    let earlier = touched.iter().filter(|path| in_head.contains(*path));
    failed |= restore(git, None, earlier).is_err();
    if !failed {
        return Ok(Vec::new());
    }
    let mut left = Vec::new();
    for path in &touched {
        let before = entry(git, "HEAD", path).ok().flatten();
        if !disk(git, path).is_ok_and(|now| is_one_of(&now, &[&before])) {
            left.push(path.as_str());
        }
    }
    if left.is_empty() {
        left = touched.iter().map(String::as_str).collect();
    }
    Err(invalid(&format!(
        "A atualização foi cancelada, mas não foi possível repor estes arquivos: {}. Libere o acesso a eles e confira o conteúdo antes do próximo pedido.",
        left.join(", ")
    )))
}

/// The folders that `path` is in, from the root.
pub(super) fn above(path: &str) -> impl Iterator<Item = &str> {
    path.match_indices('/').map(|(end, _)| &path[..end])
}

/// What is at `path` itself. Nothing is looked for through a link.
pub(super) fn found_at(root: &Path, path: &str) -> Option<fs::Metadata> {
    let is_folder = |at: &str| {
        let found = root.join(at).symlink_metadata();
        found.is_ok_and(|found| found.is_dir())
    };
    let reached = above(path).all(is_folder);
    reached.then(|| root.join(path).symlink_metadata().ok())?
}

/// Deletes the file or link at `path`, and the folders that this leaves empty. Never a folder
/// with something in it, and nothing through a link.
pub(super) fn delete_file(root: &Path, path: &str) -> AppResult<()> {
    match found_at(root, path) {
        Some(found) if !found.is_dir() => fs::remove_file(root.join(path))?,
        _ => return Ok(()),
    }
    let above: Vec<&str> = above(path).collect();
    for folder in above.iter().rev() {
        // One that is not empty stays, and so do the ones above it.
        if fs::remove_dir(root.join(folder)).is_err() {
            break;
        }
    }
    Ok(())
}

/// A new commit with the files as they were before the request, and after it. Answers the commit
/// of the branch, and the files that stay as they are on disk.
pub(crate) fn go_back(git: &Git, task: &Task, request: &str) -> AppResult<(String, Vec<String>)> {
    on_branch(git, task)?;
    if unfinished(git)? {
        return Err(invalid(
            "Há uma atualização em andamento. Termine ou cancele a atualização antes de voltar um pedido.",
        ));
    }
    let request: &Request = task
        .requests
        .iter()
        .find(|entry| entry.id == request)
        .ok_or_else(|| invalid("Este pedido não é desta tarefa."))?;
    // `task.json` is a file: nothing of it goes to Git unchecked.
    let before = commit_of(git, &request.before)?
        .ok_or_else(|| invalid("O commit anterior a este pedido não existe mais."))?;
    let source = source_of(git, task, before)?;
    let current = draft(git)?;
    let tracked = paths(&git.run(&["ls-tree", "-r", "-z", "--name-only", &current])?)?;
    let withheld = withheld(git)?;
    let (mut changed, mut left, mut in_the_way) = (Vec::new(), Vec::new(), BTreeSet::new());
    for change in between(git, &source, &current)? {
        let path = &change.path;
        // These stay as they are on disk, and so does whatever else is only there.
        if changes::is_withheld(path)
            || task.local_files.contains_key(path)
            || withheld.contains(path)
            || only_on_disk(git, &tracked, path)
        {
            left.push(change.path);
            continue;
        }
        if change.kind != Kind::Added {
            in_the_way.extend(beneath(git, &tracked, &withheld, path)?);
        }
        changed.push(change);
    }
    if !in_the_way.is_empty() {
        return Err(delete_refusal(&Vec::from_iter(in_the_way)));
    }
    // What would come back with the markers of a merge, which the branch no longer has.
    let mut marked = Vec::new();
    for change in changed.iter().filter(|change| change.kind != Kind::Added) {
        let path = &change.path;
        let earlier = git.run(&["cat-file", "blob", &format!("{source}:{path}")])?;
        if changes::brings_markers(git, &earlier, &[&current], path)? {
            marked.push(path.as_str());
        }
    }
    if !marked.is_empty() {
        return Err(invalid(&format!(
            "Nada foi alterado: a versão anterior destes arquivos tem marcas de conflito não resolvidas e não pode voltar: {}.",
            marked.join(", ")
        )));
    }
    changes::commit(git, "Save manual edits")?;
    if !changed.is_empty() {
        // The removals first: Git refuses a path that a restored file or folder already replaced.
        let (added, earlier): (Vec<_>, Vec<_>) = changed
            .into_iter()
            .partition(|change| change.kind == Kind::Added);
        remove(git, added.iter().map(|change| &change.path))?;
        restore(
            git,
            Some(&source),
            earlier.iter().map(|change| &change.path),
        )?;
        // Not `changes::commit`: an older `.gitignore` can show files that are not of this.
        if git.ask(&["diff", "--cached", "--quiet"])?.is_none() {
            let message = format!("Go back to before: {}", request.title);
            let args = [
                "commit",
                "--quiet",
                "--no-verify",
                "--cleanup=verbatim",
                "-F",
                "-",
            ];
            git.run_with(&args, message.as_bytes(), None)?;
        }
    }
    Ok((git.text(&["rev-parse", "HEAD"])?, left))
}

/// What to restore from: `before`, with the base that an update brought after it.
fn source_of(git: &Git, task: &Task, before: String) -> AppResult<String> {
    let Some(base) = brought_since(git, task, &before)? else {
        return Ok(before);
    };
    let (clean, tree) = git.merge_tree(&before, &base)?;
    if !clean {
        return Err(invalid(
            "Não dá para voltar a antes deste pedido: a atualização da base mudou os mesmos trechos.",
        ));
    }
    Ok(tree)
}

/// The commit of the base that came into the branch after `before`.
fn brought_since(git: &Git, task: &Task, before: &str) -> AppResult<Option<String>> {
    let recorded = match &task.base {
        Some(base) => commit_of(git, &base.commit)?,
        None => None,
    };
    // The later of the two: the record may be stale, and the branch may have been rewritten.
    let base = match base_tip(git, task) {
        Ok((_, tip)) => {
            let shared = git.text(&["merge-base", "HEAD", &tip])?;
            match recorded {
                Some(noted)
                    if is_ancestor(git, &noted, "HEAD")? && is_ancestor(git, &shared, &noted)? =>
                {
                    Some(noted)
                }
                _ => Some(shared),
            }
        }
        Err(_) => recorded,
    };
    match base {
        Some(base) if !is_ancestor(git, &base, before)? => Ok(Some(base)),
        _ => Ok(None),
    }
}

/// Takes out of the branch what the agent committed by itself since `before` and Braid never does,
/// `committed`, in a commit on top of its own. Each file goes back to what it was, and the ones on
/// disk stay. Answers the paths, without the versions that came from the base.
pub(super) fn keep_out(
    git: &Git,
    task: &Task,
    before: &str,
    update: Option<&Waiting>,
    mut committed: BTreeMap<String, String>,
) -> AppResult<Vec<String>> {
    let tip = git.text(&["rev-parse", "HEAD"])?;
    let mut task = task.clone();
    if let (Some(update), Some(base)) = (update, &mut task.base) {
        // Not noted yet, and the branch of the base may have been rewritten since.
        if is_ancestor(git, &update.theirs, &tip)? {
            base.commit.clone_from(&update.theirs);
        }
    }
    if let Some(base) = brought_since(git, &task, before)? {
        let (_, merged) = git.merge_tree(before, &base)?;
        let theirs = changes::withheld_between(git, &base, &tip)?;
        let merged = changes::withheld_between(git, &merged, &tip)?;
        committed.retain(|path, was| {
            // Equal to the base, or to what Git makes of the two sides.
            let (Some(theirs), Some(merged)) = (theirs.get(path), merged.get(path)) else {
                return false;
            };
            // Only the base changed it: with the older one, the conclusion would undo that there.
            if theirs == merged {
                was.clone_from(theirs);
            }
            true
        });
    }
    if committed.is_empty() {
        return Ok(Vec::new());
    }
    let put = |index: Option<&Path>, but: &HashSet<String>| -> AppResult<()> {
        let put = committed.iter().filter(|(path, _)| !but.contains(*path));
        let entries: String = put.map(|(path, was)| format!("{was}\t{path}\0")).collect();
        let args = ["update-index", "-z", "--index-info"];
        git.run_with(&args, entries.as_bytes(), index).map(drop)
    };
    // On another index: `commit` would refuse with a conflict open, and take what is staged.
    let folder = tempfile::tempdir()?;
    let index = folder.path().join("index");
    git.run_with(&["read-tree", &tip], b"", Some(&index))?;
    put(Some(&index), &HashSet::new())?;
    let tree = git.run_with(&["write-tree"], b"", Some(&index))?;
    let tree = utf8(&tree)?.trim_end();
    let message = "Keep out files that Braid never commits";
    let commit = git.text(&["commit-tree", tree, "-p", &tip, "-m", message])?;
    git.run(&["update-ref", "HEAD", &commit, &tip])?;
    // What was staged after the commit of the agent, or by a merge, is for `changes::commit`.
    let staged = [
        "diff",
        "--cached",
        "--name-only",
        "--no-renames",
        "-z",
        &tip,
    ];
    put(None, &paths(&git.run(&staged)?)?)?;
    Ok(committed.into_keys().collect())
}

/// A version of a `.fig`, `None` when it cannot be opened, and its size in bytes.
type FigVersion = (Option<ParsedFigDocument>, usize);

/// What `choose` keeps with each side of a `.fig` in conflict, read in memory.
pub(crate) fn fig_versions(
    git: &Git,
    task: &Task,
    path: &str,
) -> AppResult<(FigVersion, FigVersion)> {
    let found = match of_update(git, task)? {
        Some(theirs) => unresolved(git, &theirs)?,
        None => Vec::new(),
    }
    .into_iter()
    .find(|(conflict, _)| conflict.path == path && conflict.kind == ConflictKind::Fig);
    let Some((conflict, sides)) = found else {
        return Err(invalid("Este arquivo .fig não está em conflito."));
    };
    let stored = |entry: &Option<Entry>| -> AppResult<Vec<u8>> {
        let (_, object) = entry
            .as_ref()
            .ok_or_else(|| invalid("Falta uma das versões do .fig."))?;
        // With the filters, as the file would be on disk.
        git.run(&["cat-file", "--filters", &format!("--path={path}"), object])
    };
    let on_disk = || -> AppResult<Vec<u8>> {
        let file = git.root().join(path);
        // As Git keeps a link: nothing is read through it.
        Ok(match fs::read_link(&file) {
            Ok(target) => target.into_os_string().into_encoded_bytes(),
            Err(_) => fs::read(file)?,
        })
    };
    let open = |bytes: Vec<u8>| -> FigVersion {
        let file = Path::new(path);
        let name = file.file_name().unwrap_or_default().to_string_lossy();
        let doc = parse_fig_bytes_with_archive(&bytes, None, name.into_owned(), role_of(file));
        (doc.ok().map(|(doc, _)| doc), bytes.len())
    };
    let task = if task_is_on_disk(git, &conflict, &sides, &disk(git, path)?)? {
        on_disk()?
    } else {
        stored(&sides.task)?
    };
    let (task, mut base) = (open(task), open(stored(&sides.base)?));
    if let (Some(task), Some(base)) = (&task.0, &mut base.0) {
        // Its name is the hash of its bytes, and a design can have many megabytes of them.
        let known = &task.images;
        base.images.retain(|hash, _| !known.contains_key(hash));
    }
    Ok((task, base))
}

/// Notes in the task the commit of the base that an update brought since `since`: the second
/// parent of its merge, which tells it even when the base branch was rewritten or deleted.
/// `false`: no update brought anything since then.
pub(crate) fn note_base(store: &Store, git: &Git, id: &str, since: &str) -> AppResult<bool> {
    let range = format!("{since}..HEAD");
    let args = ["rev-list", "-1", "--merges", "--first-parent", &range];
    let merge = git.text(&args)?;
    if merge.is_empty() {
        return Ok(false);
    }
    let brought = git.text(&["rev-parse", &format!("{merge}^2")])?;
    store.change(id, |task| {
        if let Some(base) = &mut task.base {
            base.commit = brought;
        }
        task.updated_at = Utc::now();
    })?;
    Ok(true)
}

/// The base branch and its commit.
fn base_tip(git: &Git, task: &Task) -> AppResult<(String, String)> {
    let base = task.base.as_ref();
    let base = base.ok_or_else(|| invalid("Esta tarefa não tem uma base."))?;
    let reference = format!("refs/heads/{}", base.branch);
    let tip = commit_of_reference(git, &reference)?.ok_or_else(|| {
        invalid(&format!(
            "O branch “{}”, base desta tarefa, não existe mais no repositório. Nada foi alterado.",
            base.branch
        ))
    })?;
    Ok((base.branch.clone(), tip))
}

pub(super) fn commit_of_reference(git: &Git, reference: &str) -> AppResult<Option<String>> {
    let spec = format!("{reference}^{{commit}}");
    let found = git.ask(&["rev-parse", "--verify", "--quiet", &spec])?;
    Ok(found.map(|found| String::from_utf8_lossy(&found).trim_end().to_owned()))
}

/// `None` also for a value that is not a commit id.
pub(super) fn commit_of(git: &Git, id: &str) -> AppResult<Option<String>> {
    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Ok(None);
    }
    commit_of_reference(git, id)
}

pub(super) fn is_ancestor(git: &Git, commit: &str, of: &str) -> AppResult<bool> {
    let args = ["merge-base", "--is-ancestor", commit, of];
    Ok(git.ask(&args)?.is_some())
}

fn merge_message(task: &Task, base: &str) -> String {
    let branch = task.branch.as_deref().unwrap_or_default();
    format!("Merge branch '{base}' into {branch}")
}

pub(super) fn on_branch(git: &Git, task: &Task) -> AppResult<()> {
    let branch = task.branch.as_deref();
    let branch = branch.ok_or_else(|| invalid("Esta tarefa não tem um branch."))?;
    let head = git.ask(&["symbolic-ref", "--quiet", "HEAD"])?;
    let expected = format!("refs/heads/{branch}\n");
    if head.as_deref() != Some(expected.as_bytes()) {
        return Err(invalid(&format!(
            "A cópia não está no branch “{branch}” da tarefa. Volte para ele antes de continuar."
        )));
    }
    Ok(())
}

/// Refuses while the merge would write over a file that Git does not keep. `merge` does it
/// without a word to an ignored one.
fn check_in_the_way(git: &Git, ours: &str, tip: &str) -> AppResult<()> {
    let (_, merged) = git.merge_tree(ours, tip)?;
    let tracked = paths(&git.run(&["ls-tree", "-r", "-z", "--name-only", ours])?)?;
    let withheld = withheld(git)?;
    let mut blocked = BTreeSet::new();
    for change in between(git, ours, &merged)? {
        let path = &change.path;
        if withheld.contains(path) {
            blocked.insert(path.clone());
        }
        if change.kind != Kind::Deleted {
            if only_on_disk(git, &tracked, path) {
                blocked.insert(path.clone());
            }
            blocked.extend(beneath(git, &tracked, &withheld, path)?);
        }
    }
    if blocked.is_empty() {
        return Ok(());
    }
    Err(delete_refusal(&Vec::from_iter(blocked)))
}

fn delete_refusal(names: &[String]) -> AppError {
    invalid(&format!(
        "Nada foi alterado: isto apagaria ou trocaria arquivos que só existem no seu disco: {}. Tire esses arquivos da cópia e tente de novo.",
        changes::listed(names)
    ))
}

fn withheld(git: &Git) -> AppResult<HashSet<String>> {
    Ok(changes::withheld_names(git)?.into_iter().collect())
}

/// Whether there is a file at `path` that is not in `tracked`.
fn only_on_disk(git: &Git, tracked: &HashSet<String>, path: &str) -> bool {
    found_at(git.root(), path).is_some_and(|found| !found.is_dir()) && !tracked.contains(path)
}

/// What writing a file at `path` would delete besides it: a file that is only on disk where a
/// folder has to be, or what only the folder in its place has.
pub(super) fn beneath(
    git: &Git,
    tracked: &HashSet<String>,
    withheld: &HashSet<String>,
    path: &str,
) -> AppResult<Vec<String>> {
    let mut found: Vec<String> = above(path)
        .filter(|above| only_on_disk(git, tracked, above))
        .map(str::to_owned)
        .collect();
    if found_at(git.root(), path).is_some_and(|folder| folder.is_dir()) {
        let inside = format!("{path}/");
        // Without exclude rules: also the ignored ones.
        let others = [
            "--literal-pathspecs",
            "ls-files",
            "--others",
            "-z",
            "--",
            &inside,
        ];
        found.extend(paths(&git.run(&others)?)?);
        found.extend(
            withheld
                .iter()
                .filter(|name| name.starts_with(&inside) && !found.contains(name))
                .cloned()
                .collect::<Vec<_>>(),
        );
        found.sort();
    }
    Ok(found)
}

fn disk(git: &Git, path: &str) -> AppResult<Disk> {
    let file = git.root().join(path);
    let Some(found) = found_at(git.root(), path) else {
        return Ok(Disk::Missing);
    };
    if found.is_dir() {
        return Ok(Disk::Folder);
    }
    let object = if found.is_symlink() {
        let target = fs::read_link(file)?;
        let args = ["hash-object", "--stdin", "--no-filters"];
        git.run_with(&args, target.as_os_str().as_encoded_bytes(), None)?
    } else {
        // With the filters, as Git would keep it.
        git.run(&["hash-object", &format!("--path={path}"), "--", path])?
    };
    Ok(Disk::File(
        String::from_utf8_lossy(&object).trim_end().to_owned(),
    ))
}

/// Whether what is on disk is one of these versions, `None` being no file.
fn is_one_of(on_disk: &Disk, versions: &[&Option<Entry>]) -> bool {
    versions.iter().any(|version| match (on_disk, version) {
        (Disk::Missing, None) => true,
        (Disk::File(found), Some((_, object))) => found == object,
        _ => false,
    })
}

/// The file at `path` of a commit or tree.
fn entry(git: &Git, tree: &str, path: &str) -> AppResult<Option<Entry>> {
    let args = ["--literal-pathspecs", "ls-tree", "-z", tree, "--", path];
    let output = git.run(&args)?;
    let line = output.split(|byte| *byte == 0).next().unwrap_or_default();
    let mut fields = utf8(line)?.split([' ', '\t']);
    Ok(match (fields.next(), fields.next(), fields.next()) {
        (Some(mode), Some("blob"), Some(object)) => Some((mode.to_owned(), object.to_owned())),
        _ => None,
    })
}

/// What Git merges by itself, markers included: what the merge left on disk.
fn auto_tree(git: &Git, theirs: &str) -> AppResult<String> {
    // By the commit, as `update` merges, so that the labels of the markers are the same.
    Ok(git.merge_tree("HEAD", theirs)?.1)
}

/// Removes `folder` and the folders in it, as far as they have no file.
fn remove_empty(folder: &Path) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            remove_empty(&entry.path());
        }
    }
    // A folder with a file stays.
    let _ = fs::remove_dir(folder);
}

/// Takes the file out of the disk, and then of the index: until then the path is in conflict.
fn remove_path(git: &Git, path: &str) -> AppResult<()> {
    delete_file(git.root(), path)?;
    git.run(&["update-index", "--force-remove", "--", path])?;
    Ok(())
}

fn remove<'a>(git: &Git, files: impl Iterator<Item = &'a String>) -> AppResult<()> {
    let input = nul(files);
    if input.is_empty() {
        return Ok(());
    }
    let args = [
        "--literal-pathspecs",
        "rm",
        "--quiet",
        "-f",
        "--pathspec-from-file=-",
        "--pathspec-file-nul",
    ];
    git.run_with(&args, &input, None)?;
    Ok(())
}

/// Puts `files` as in `source`, or as in the index.
fn restore<'a>(
    git: &Git,
    source: Option<&str>,
    files: impl Iterator<Item = &'a String>,
) -> AppResult<()> {
    let input = nul(files);
    // Without paths Git refuses.
    if input.is_empty() {
        return Ok(());
    }
    let source = source.map(|source| format!("--source={source}"));
    let mut args = vec!["--literal-pathspecs", "restore", "--worktree"];
    if let Some(source) = &source {
        args.extend([source.as_str(), "--staged"]);
    }
    args.extend(["--pathspec-from-file=-", "--pathspec-file-nul"]);
    git.run_with(&args, &input, None)?;
    Ok(())
}

/// Takes what is on disk as the resolution of `path`.
fn stage(git: &Git, path: &str) -> AppResult<()> {
    git.run(&["update-index", "--add", "--remove", "--replace", "--", path])?;
    Ok(())
}

/// The sides of each path that the merge could not do by itself.
fn stages(git: &Git) -> AppResult<BTreeMap<String, Sides>> {
    let mut all: BTreeMap<String, Sides> = BTreeMap::new();
    // The second list keeps the sides of what was already staged.
    for (list, unmerged) in [("-u", true), ("--resolve-undo", false)] {
        let output = git.run(&["ls-files", list, "-z"])?;
        for line in output
            .split(|byte| *byte == 0)
            .filter(|line| !line.is_empty())
        {
            let line = utf8(line)?;
            let (info, path) = line.split_once('\t').ok_or_else(unreadable)?;
            let mut info = info.split(' ');
            let (Some(mode), Some(object), Some(stage)) = (info.next(), info.next(), info.next())
            else {
                return Err(unreadable());
            };
            let sides = all.entry(path.to_owned()).or_default();
            sides.unmerged |= unmerged;
            let entry = Some((mode.to_owned(), object.to_owned()));
            match stage {
                "1" => sides.ancestor = entry,
                "2" => sides.task = entry,
                "3" => sides.base = entry,
                _ => {}
            }
        }
    }
    for sides in all.values_mut() {
        sides.both = sides.task.is_some() && sides.base.is_some();
    }
    Ok(all)
}

/// The conflicts that are not resolved: the ones Git waits for, text staged with its markers, and
/// whatever else `changes::commit` would refuse, such as a conflicted file that was moved.
fn unresolved(git: &Git, theirs: &str) -> AppResult<Vec<(Conflict, Sides)>> {
    let merged = auto_tree(git, theirs)?;
    let fork = git.text(&["merge-base", "HEAD", theirs])?;
    let mut found = Vec::new();
    let mut all = stages(git)?;
    let refused = changes::with_markers(git)?;
    for path in &refused {
        all.entry(path.clone()).or_default();
    }
    for (path, mut sides) in all {
        let refused = refused.contains(&path);
        // The file of each commit first: in a rename, a stage can carry markers of its own.
        let waiting = (sides.task.is_some(), sides.base.is_some());
        sides.task = entry(git, "HEAD", &path)?.or(sides.task);
        sides.base = entry(git, theirs, &path)?.or(sides.base);
        if sides.ancestor.is_none() {
            sides.ancestor = entry(git, &fork, &path)?;
        }
        let kind = if refused && !sides.unmerged {
            ConflictKind::Text
        } else if waiting != (true, true) {
            ConflictKind::Choice
        } else if path.to_ascii_lowercase().ends_with(".fig") {
            ConflictKind::Fig
        } else {
            let text = match entry(git, &merged, &path)? {
                Some((_, object)) => {
                    marked(git, &git.run(&["cat-file", "blob", &object])?, &sides)?
                }
                None => false,
            };
            if text {
                ConflictKind::Text
            } else {
                ConflictKind::Choice
            }
        };
        // Staged by somebody else: the markers may be in the index, in the file, or in both.
        if sides.unmerged
            || refused
            || (kind == ConflictKind::Text
                && (has_markers(git, &path, &sides)? || staged_markers(git, &path, &sides)?))
        {
            let conflict = Conflict {
                path,
                kind,
                in_task: sides.task.is_some(),
                in_base: sides.base.is_some(),
            };
            found.push((conflict, sides));
        }
    }
    Ok(found)
}

fn staged_markers(git: &Git, path: &str, sides: &Sides) -> AppResult<bool> {
    let staged = format!(":0:{path}");
    let found = git.ask(&["rev-parse", "--verify", "--quiet", &staged])?;
    match found {
        Some(_) => marked(git, &git.run(&["cat-file", "blob", &staged])?, sides),
        None => Ok(false),
    }
}

fn has_markers(git: &Git, path: &str, sides: &Sides) -> AppResult<bool> {
    let file = git.root().join(path);
    // Nothing else is read: not a folder, not where a link points.
    if !file.symlink_metadata().is_ok_and(|found| found.is_file()) {
        return Ok(false);
    }
    let content = fs::read(file)?;
    Ok(marked(git, &content, sides)?
        || changes::brings_markers(git, &content, &["HEAD", "MERGE_HEAD"], path)?)
}

/// Whether there are more conflict markers of some kind than the two sides bring: what one of
/// them had, or what each added to what they started from, such as two headings underlined with `=======`.
fn marked(git: &Git, content: &[u8], sides: &Sides) -> AppResult<bool> {
    let found = count_markers(content);
    if found == [0; 4] {
        return Ok(false);
    }
    let count = |entry: &Option<Entry>| -> AppResult<[usize; 4]> {
        match entry {
            Some((_, object)) => Ok(count_markers(&git.run(&["cat-file", "blob", object])?)),
            None => Ok([0; 4]),
        }
    };
    let (task, base) = (count(&sides.task)?, count(&sides.base)?);
    let ancestor = count(&sides.ancestor)?;
    Ok((0..4).any(|kind| {
        let both = (task[kind] + base[kind]).saturating_sub(ancestor[kind]);
        found[kind] > task[kind].max(base[kind]).max(both)
    }))
}

fn count_markers(content: &[u8]) -> [usize; 4] {
    let mut count = [0; 4];
    for kind in lines(content).filter_map(marker) {
        count[kind] += 1;
    }
    count
}

fn lines(content: &[u8]) -> impl Iterator<Item = &[u8]> {
    content
        .split(|byte| *byte == b'\n')
        .map(|line| line.strip_suffix(b"\r").unwrap_or(line))
}

/// Which conflict marker the line is: `<<<<<<<`, `|||||||`, `=======` or `>>>>>>>`.
fn marker(line: &[u8]) -> Option<usize> {
    if line == b"=======" {
        return Some(2);
    }
    [(0, b'<'), (1, b'|'), (3, b'>')]
        .into_iter()
        .find(|(_, mark)| {
            let length = line.iter().take_while(|byte| *byte == mark).count();
            length >= 7 && matches!(line.get(length), None | Some(b' '))
        })
        .map(|(kind, _)| kind)
}

fn paths(output: &[u8]) -> AppResult<HashSet<String>> {
    output
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .map(|path| Ok(utf8(path)?.to_owned()))
        .collect()
}

fn unreadable() -> AppError {
    invalid("O Git não conseguiu listar os conflitos deste projeto.")
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        acp::turn::Mode,
        figma::{parser::DocumentRole, sample::generate_sample_screen_fig},
        workspace::{
            git::tests::{commit, Project},
            project::load_document,
            save_document,
            task::{
                start,
                switch::{
                    reload,
                    tests::{edit, in_task, name_in},
                },
                turn,
            },
            WorkspaceState,
        },
        ManagedAppState,
    };
    use std::{
        fs,
        path::{Path, PathBuf},
        sync::Arc,
    };

    const LOCAL: &str = ".env.local";
    const PAGE: &str = "one\n\ntwo\n\nthree\n\nfour\n\nfive\n";

    /// A `.fig` whose first layer is called `name`.
    fn fig(name: &str) -> Vec<u8> {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("A.fig");
        fs::write(&path, generate_sample_screen_fig().unwrap()).unwrap();
        let mut ws = WorkspaceState::empty();
        load_document(&mut ws, &path, DocumentRole::Screen).unwrap();
        edit(&mut ws, 0);
        ws.documents[0].pages[0].children[0].name = name.into();
        save_document(&mut ws, 0, &path, None).unwrap();
        fs::read(path).unwrap()
    }

    fn write(folder: &Path, name: &str, content: impl AsRef<[u8]>) {
        let path = folder.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    /// A project on a branch, and a started task that took a local file.
    struct Fix {
        project: Project,
        store: Store,
        id: String,
        copy: PathBuf,
    }

    impl Fix {
        fn new() -> Self {
            let project = Project::new();
            let root = &project.root;
            write(root, "page.txt", PAGE);
            write(root, "gone.txt", "gone\n");
            write(root, "key.pem", "key\n");
            write(root, "A.fig", fig("first"));
            write(root, ".github/x.yml", "a: 1\n");
            write(root, ".gitignore", ".env*\n");
            commit(&project.open().unwrap(), "first");
            write(root, LOCAL, "SECRET=1\n");
            let data = root.parent().unwrap().join("data");
            fs::create_dir_all(&data).unwrap();
            let store = Store::at(data.join(super::super::FOLDER));
            let task = Task::draft(root.clone(), "Login".into(), String::new(), vec![]);
            store.save(&task).unwrap();
            let git = project.open().unwrap();
            let choice = start::Choice {
                carry: false,
                local_files: vec![LOCAL.into()],
                revision: start::offer_in(&git).unwrap().revision,
            };
            let task = start::start_in(&git, &store, task, choice).unwrap();
            Self {
                id: task.id.clone(),
                copy: task.copy.clone().unwrap(),
                project,
                store,
            }
        }

        fn task(&self) -> Task {
            self.store.load(&self.id).unwrap()
        }

        fn git(&self) -> Git {
            self.task().open_copy_with_home(&self.project.home).unwrap()
        }

        fn head(&self) -> String {
            self.git().text(&["rev-parse", "HEAD"]).unwrap()
        }

        fn read(&self, name: &str) -> String {
            fs::read_to_string(self.copy.join(name)).unwrap()
        }

        /// A commit in the base, made in the folder of the project.
        fn in_base(&self, files: &[(&str, Option<&[u8]>)]) -> String {
            for (name, content) in files {
                match content {
                    Some(content) => write(&self.project.root, name, content),
                    None => fs::remove_file(self.project.root.join(name)).unwrap(),
                }
            }
            let git = self.project.open().unwrap();
            git.run(&["add", "-A"]).unwrap();
            git.run(&["commit", "--quiet", "-m", "base"]).unwrap();
            git.text(&["rev-parse", "HEAD"]).unwrap()
        }

        fn in_copy(&self, files: &[(&str, Option<&[u8]>)]) -> String {
            for (name, content) in files {
                match content {
                    Some(content) => write(&self.copy, name, content),
                    None => fs::remove_file(self.copy.join(name)).unwrap(),
                }
            }
            changes::commit(&self.git(), "task").unwrap();
            self.head()
        }

        /// Both sides change the same line.
        fn diverge(&self) -> (String, String) {
            let ours = self.in_copy(&[("page.txt", Some(b"ours\n"))]);
            let theirs = self.in_base(&[("page.txt", Some(b"theirs\n"))]);
            (ours, theirs)
        }

        /// A request of the agent that writes `files`.
        fn request(&self, files: &[(&str, Option<&[u8]>)]) -> String {
            let before = self.head();
            let after = self.in_copy(files);
            let id = uuid::Uuid::new_v4().to_string();
            let request = Request {
                id: id.clone(),
                area: Mode::Code,
                title: "Request".into(),
                before,
                after,
            };
            self.store
                .change(&self.id, |task| task.requests.push(request))
                .unwrap();
            id
        }

        fn update(&self) -> Vec<Conflict> {
            let since = self.head();
            let left = update(&self.git(), &self.task()).unwrap();
            note_base(&self.store, &self.git(), &self.id, &since).unwrap();
            left
        }

        /// The conflicts of an update that is open.
        fn left(&self) -> Vec<Conflict> {
            conflicts(&self.git(), &self.task()).unwrap().unwrap()
        }

        fn go_back(&self, request: &str) -> AppResult<String> {
            go_back(&self.git(), &self.task(), request).map(|back| back.0)
        }

        fn contains(&self, commit: &str) -> bool {
            let args = ["merge-base", "--is-ancestor", commit, "HEAD"];
            self.git().ask(&args).unwrap().is_some()
        }
    }

    /// What the person accepts to lose.
    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| (*name).to_owned()).collect()
    }

    fn listed(conflicts: &[Conflict]) -> Vec<(&str, ConflictKind)> {
        conflicts
            .iter()
            .map(|conflict| (conflict.path.as_str(), conflict.kind))
            .collect()
    }

    #[test]
    fn update_brings_the_base_and_keeps_the_commits_of_the_task() {
        let fix = Fix::new();
        let ours = fix.in_copy(&[("mine", Some(b"x"))]);
        let theirs = fix.in_base(&[("theirs", Some(b"x"))]);
        // Not in a commit yet.
        write(&fix.copy, "manual", "x");
        write(&fix.copy, "key.pem", "mine\n");
        let brought = |since: &str| note_base(&fix.store, &fix.git(), &fix.id, since).unwrap();
        assert!(fix.update().is_empty());
        assert!(brought(&ours));
        assert!(fix.contains(&ours) && fix.contains(&theirs));
        assert_eq!(fix.read("theirs"), "x");
        assert_eq!(fix.task().base.unwrap().commit, theirs);
        // Only the withheld one stays out of the commits.
        let status = fix.git().text(&["status", "--porcelain"]).unwrap();
        assert_eq!(status, " M key.pem");
        assert_eq!(fix.read("key.pem"), "mine\n");
        assert_eq!(fix.read(LOCAL), "SECRET=1\n");

        // The base has not moved: not even a commit of what was changed by hand.
        let head = fix.head();
        write(&fix.copy, "later", "x");
        assert!(fix.update().is_empty());
        assert!(!brought(&head));
        assert_eq!(fix.head(), head);
    }

    #[test]
    fn an_update_with_nothing_left_to_choose_is_not_the_same_as_none() {
        let fix = Fix::new();
        assert!(conflicts(&fix.git(), &fix.task()).unwrap().is_none());
        let (_, theirs) = fix.diverge();
        fix.update();
        assert_eq!(fix.left().len(), 1);
        // Solved in a terminal, without the commit that ends the merge.
        write(&fix.copy, "page.txt", "both\n");
        fix.git().run(&["add", "page.txt"]).unwrap();
        assert!(fix.left().is_empty());
        assert!(fix.update().is_empty());
        assert!(conflicts(&fix.git(), &fix.task()).unwrap().is_none());
        assert!(fix.contains(&theirs));
    }

    #[test]
    fn a_conflict_tells_which_side_has_the_file() {
        let fix = Fix::new();
        fix.in_copy(&[("page.txt", Some(b"ours\n")), ("gone.txt", None)]);
        fix.in_base(&[
            ("page.txt", Some(b"theirs\n")),
            ("gone.txt", Some(b"changed\n")),
        ]);
        let sides = |conflicts: Vec<Conflict>| -> Vec<(String, bool, bool)> {
            let sides = conflicts.into_iter();
            sides.map(|it| (it.path, it.in_task, it.in_base)).collect()
        };
        let update = [
            ("gone.txt".into(), false, true),
            ("page.txt".into(), true, true),
        ];
        assert_eq!(sides(fix.update()), update);
        fs::rename(fix.copy.join("page.txt"), fix.copy.join("moved.txt")).unwrap();
        fix.git().run(&["add", "page.txt"]).unwrap();
        assert!(sides(fix.left()).contains(&("moved.txt".into(), false, false)));
    }

    #[test]
    fn an_update_without_the_branch_of_the_base_changes_nothing() {
        let fix = Fix::new();
        let base = fix.task().base.unwrap();
        let git = fix.project.open().unwrap();
        git.run(&["switch", "--quiet", "-c", "other"]).unwrap();
        git.run(&["branch", "--quiet", "-D", &base.branch]).unwrap();
        write(&fix.copy, "manual", "x");
        let head = fix.head();
        let error = update(&fix.git(), &fix.task()).err().unwrap().to_string();
        assert!(error.contains(&base.branch), "{error}");
        assert_eq!(fix.head(), head);
    }

    #[test]
    fn an_update_does_not_overwrite_local_or_withheld_files() {
        let fix = Fix::new();
        // Forced into the base, where it is ignored.
        write(&fix.project.root, LOCAL, "SECRET=2\n");
        let git = fix.project.open().unwrap();
        git.run(&["add", "-f", LOCAL]).unwrap();
        fix.in_base(&[("key.pem", Some(b"new\n"))]);
        write(&fix.copy, "key.pem", "mine\n");
        let head = fix.head();
        let error = update(&fix.git(), &fix.task()).err().unwrap().to_string();
        assert!(
            error.contains(LOCAL) && error.contains("key.pem"),
            "{error}"
        );
        assert!(!error.contains("SECRET"), "{error}");
        assert_eq!(fix.head(), head);
        assert_eq!(fix.read(LOCAL), "SECRET=1\n");
        assert_eq!(fix.read("key.pem"), "mine\n");
    }

    #[test]
    fn a_file_and_a_folder_that_take_the_place_of_each_other_are_followed() {
        let fix = Fix::new();
        let request = fix.request(&[("gone.txt", None), ("gone.txt/in", Some(b"x"))]);
        fix.go_back(&request).unwrap();
        assert_eq!(fix.read("gone.txt"), "gone\n");
        fix.in_base(&[("page.txt", None), ("page.txt/in", Some(b"x"))]);
        assert!(fix.update().is_empty());
        assert_eq!(fix.read("page.txt/in"), "x");
    }

    #[test]
    fn text_with_markers_is_not_committed() {
        let fix = Fix::new();
        let (ours, _) = fix.diverge();
        assert_eq!(listed(&fix.update()), [("page.txt", ConflictKind::Text)]);
        assert!(fix.read("page.txt").contains("<<<<<<<"));
        let settled = settle(&fix.git(), &fix.task()).unwrap();
        assert_eq!(listed(&settled), [("page.txt", ConflictKind::Text)]);
        assert_eq!(fix.head(), ours);
        assert!(choose(&fix.git(), &fix.task(), "page.txt", Side::Edited, &[]).is_err());
        // Nor when somebody else staged it.
        fix.git().run(&["add", "page.txt"]).unwrap();
        let settled = settle(&fix.git(), &fix.task()).unwrap();
        assert_eq!(listed(&settled), [("page.txt", ConflictKind::Text)]);
        assert_eq!(fix.head(), ours);
        // Half resolved.
        write(&fix.copy, "page.txt", "ours\n=======\ntheirs\n");
        assert!(choose(&fix.git(), &fix.task(), "page.txt", Side::Edited, &[]).is_err());

        write(&fix.copy, "page.txt", "both\n");
        choose(&fix.git(), &fix.task(), "page.txt", Side::Edited, &[]).unwrap();
        assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
        assert_eq!(fix.read("page.txt"), "both\n");
        assert!(!merging(&fix.git()).unwrap() && fix.contains(&ours));
    }

    #[test]
    fn lines_that_a_side_already_had_are_not_markers() {
        let fix = Fix::new();
        fix.in_copy(&[("page.txt", Some(b"Title\n=======\nours\n"))]);
        fix.in_base(&[("page.txt", Some(b"Title\n=======\ntheirs\n"))]);
        assert_eq!(fix.update().len(), 1);
        write(&fix.copy, "page.txt", "Title\n=======\nboth\n");
        assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
    }

    #[test]
    fn only_a_path_in_conflict_is_chosen() {
        let fix = Fix::new();
        fix.diverge();
        fix.update();
        for path in ["gone.txt", "../page.txt", "."] {
            assert!(
                choose(&fix.git(), &fix.task(), path, Side::Base, &[]).is_err(),
                "{path}"
            );
        }
        assert_eq!(fix.read("gone.txt"), "gone\n");
    }

    /// The first layer and the size of the two versions of `A.fig`.
    fn shown(fix: &Fix) -> [(String, usize); 2] {
        let (task, base) = fig_versions(&fix.git(), &fix.task(), "A.fig").unwrap();
        [task, base].map(|(doc, size)| (doc.unwrap().pages[0].children[0].name.clone(), size))
    }

    #[test]
    fn fig_and_deleted_files_wait_for_a_choice() {
        for side in [Side::Task, Side::Base] {
            let fix = Fix::new();
            let (mine, theirs) = (fig("mine"), fig("theirs"));
            fix.in_copy(&[("A.fig", Some(&mine)), ("gone.txt", None)]);
            fix.in_base(&[("A.fig", Some(&theirs)), ("gone.txt", Some(b"changed\n"))]);
            let conflicts = fix.update();
            assert_eq!(
                listed(&conflicts),
                [
                    ("A.fig", ConflictKind::Fig),
                    ("gone.txt", ConflictKind::Choice)
                ]
            );
            assert_eq!(settle(&fix.git(), &fix.task()).unwrap().len(), 2);
            assert_eq!(
                shown(&fix),
                [("mine".into(), mine.len()), ("theirs".into(), theirs.len())]
            );
            assert!(fig_versions(&fix.git(), &fix.task(), "gone.txt").is_err());
            for path in ["A.fig", "gone.txt"] {
                choose(&fix.git(), &fix.task(), path, side, &[]).unwrap();
            }
            assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
            let chosen = fs::read(fix.copy.join("A.fig")).unwrap();
            if side == Side::Task {
                assert_eq!(chosen, mine);
                assert!(!fix.copy.join("gone.txt").exists());
            } else {
                assert_eq!(chosen, theirs);
                assert_eq!(fix.read("gone.txt"), "changed\n");
            }
            assert_eq!(fix.git().text(&["status", "--porcelain"]).unwrap(), "");
            assert_eq!(fix.read(LOCAL), "SECRET=1\n");
        }
    }

    #[test]
    fn the_version_of_the_task_that_is_shown_is_the_one_that_stays() {
        let fix = Fix::new();
        fix.in_copy(&[("A.fig", Some(&fig("mine")))]);
        fix.in_base(&[("A.fig", Some(&fig("theirs")))]);
        fix.update();
        // What the agent, or the person in Designer, wrote during the update.
        let edited = fig("edited during the update");
        write(&fix.copy, "A.fig", &edited);
        let [task, (base, _)] = shown(&fix);
        assert_eq!(task, ("edited during the update".into(), edited.len()));
        assert_eq!(base, "theirs");
        let lost = choose(&fix.git(), &fix.task(), "A.fig", Side::Task, &[]).unwrap();
        assert!(lost.is_empty());
        assert_eq!(fs::read(fix.copy.join("A.fig")).unwrap(), edited);
    }

    #[cfg(unix)]
    #[test]
    fn a_version_is_never_read_through_a_link() {
        let fix = Fix::new();
        fix.in_copy(&[("A.fig", Some(&fig("mine")))]);
        fix.in_base(&[("A.fig", Some(&fig("theirs")))]);
        fix.update();
        let outside = fix.project.home.join("private.fig");
        fs::write(&outside, fig("private")).unwrap();
        fs::remove_file(fix.copy.join("A.fig")).unwrap();
        std::os::unix::fs::symlink(&outside, fix.copy.join("A.fig")).unwrap();
        let (task, base) = fig_versions(&fix.git(), &fix.task(), "A.fig").unwrap();
        assert!(task.0.is_none() && base.0.is_some());
        assert_eq!(task.1, outside.as_os_str().len());
    }

    #[test]
    fn a_version_that_cannot_be_opened_still_has_a_size() {
        let fix = Fix::new();
        fix.in_copy(&[("A.fig", Some(&fig("mine")))]);
        fix.in_base(&[("A.fig", Some(b"\0broken"))]);
        fix.update();
        let (task, base) = fig_versions(&fix.git(), &fix.task(), "A.fig").unwrap();
        assert!(task.0.is_some());
        assert!(base.0.is_none() && base.1 == 7);
    }

    #[test]
    fn markers_are_the_ones_that_the_agent_is_told_about() {
        let fix = Fix::new();
        let git = fix.project.open().unwrap();
        git.run(&["config", "merge.conflictStyle", "diff3"])
            .unwrap();
        fix.diverge();
        fix.update();
        let text = fix.read("page.txt");
        assert!(
            text.contains("<<<<<<<") && !text.contains("|||||||"),
            "{text}"
        );
    }

    #[test]
    fn a_picture_that_both_versions_have_is_sent_once() {
        let fix = Fix::new();
        let design = include_bytes!("../../../tests/fixtures/figma/laranjapay.fig");
        // What comes after the end of a ZIP is not read.
        let edited = |end: u8| [design.as_slice(), &[end]].concat();
        fix.in_copy(&[("A.fig", Some(&edited(1)))]);
        fix.in_base(&[("A.fig", Some(&edited(2)))]);
        fix.update();
        let (task, base) = fig_versions(&fix.git(), &fix.task(), "A.fig").unwrap();
        let images = |version: FigVersion| version.0.unwrap().images.len();
        assert_eq!((images(task), images(base)), (1, 0));
    }

    #[test]
    fn cancelling_returns_to_the_commit_before_the_update() {
        let fix = Fix::new();
        let (ours, _) = fix.diverge();
        fix.in_base(&[("theirs", Some(b"x"))]);
        write(&fix.copy, "key.pem", "mine\n");
        let base = fix.task().base.unwrap().commit;
        fix.update();
        // Changed while the update was open: a merged file and a conflicted one.
        write(&fix.copy, "theirs", "edited");
        write(&fix.copy, "page.txt", "edited");
        let accepted = names(&["page.txt", "theirs"]);
        assert!(cancel_update(&fix.git(), &fix.task(), &accepted)
            .unwrap()
            .is_empty());
        assert_eq!(fix.head(), ours);
        assert_eq!(fix.read("page.txt"), "ours\n");
        assert!(!fix.copy.join("theirs").exists());
        assert_eq!(fix.read("key.pem"), "mine\n");
        assert_eq!(fix.read(LOCAL), "SECRET=1\n");
        assert_eq!(fix.task().base.unwrap().commit, base);
        assert!(cancel_update(&fix.git(), &fix.task(), &[]).is_err());
    }

    #[test]
    fn a_request_during_an_update_settles_what_it_resolved() {
        let fix = Fix::new();
        let (ours, theirs) = fix.diverge();
        let state = app(&fix);
        fix.update();
        let request = || {
            let before = turn::begin(&state).unwrap().unwrap();
            turn::finish(&state, before, Mode::Code, "").unwrap()
        };

        let finished = request();
        assert!(finished.warning.unwrap().contains("page.txt"));
        assert!(finished.request.is_none());
        assert_eq!(fix.head(), ours);

        let before = turn::begin(&state).unwrap().unwrap();
        write(&fix.copy, "page.txt", "both\n");
        let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
        assert!(finished.warning.is_none(), "{:?}", finished.warning);
        assert!(finished.request.is_some());
        assert!(!merging(&fix.git()).unwrap() && fix.contains(&theirs));
        assert_eq!(fix.task().base.unwrap().commit, theirs);
    }

    #[test]
    fn going_back_makes_a_new_commit_with_the_earlier_content() {
        let fix = Fix::new();
        let original = fs::read(fix.copy.join("A.fig")).unwrap();
        let edited = fig("edited");
        let first = fix.request(&[
            ("A.fig", Some(&edited)),
            (".github/x.yml", Some(b"a: 2\n")),
            ("gone.txt", None),
        ]);
        let second = fix.request(&[("later", Some(b"x"))]);
        write(&fix.copy, "key.pem", "mine\n");
        let head = fix.head();
        let back = fix.go_back(&first).unwrap();
        assert_eq!(fix.head(), back);
        assert!(back != head && fix.contains(&head));
        assert_eq!(fs::read(fix.copy.join("A.fig")).unwrap(), original);
        assert_eq!(fix.read(".github/x.yml"), "a: 1\n");
        assert_eq!(fix.read("gone.txt"), "gone\n");
        assert!(!fix.copy.join("later").exists());
        assert_eq!(fix.read("key.pem"), "mine\n");
        assert_eq!(fix.read(LOCAL), "SECRET=1\n");

        // Again, and a later one that is already undone: nothing to commit.
        assert_eq!(fix.go_back(&first).unwrap(), back);
        assert!(fix.go_back("unknown").is_err());
        // The later one brings back what was there before it.
        fix.go_back(&second).unwrap();
        assert_eq!(fix.read(".github/x.yml"), "a: 2\n");
    }

    #[test]
    fn going_back_keeps_what_an_update_brought() {
        let fix = Fix::new();
        let request = fix.request(&[("mine", Some(b"x"))]);
        fix.in_base(&[("theirs", Some(b"x"))]);
        fix.update();
        fix.go_back(&request).unwrap();
        assert!(!fix.copy.join("mine").exists());
        assert_eq!(fix.read("theirs"), "x");

        // Where the base changed what an earlier request had, there is nothing to go back to.
        fix.request(&[("page.txt", Some(b"ours\n"))]);
        let request = fix.request(&[("page.txt", Some(b"ours again\n"))]);
        fix.in_base(&[("page.txt", Some(b"theirs\n"))]);
        fix.update();
        write(&fix.copy, "page.txt", "both\n");
        let head = fix.head();
        settle(&fix.git(), &fix.task()).unwrap();
        note_base(&fix.store, &fix.git(), &fix.id, &head).unwrap();
        let head = fix.head();
        assert!(fix.go_back(&request).is_err());
        assert_eq!(fix.head(), head);
    }

    #[test]
    fn going_back_during_an_update_is_refused() {
        let fix = Fix::new();
        let request = fix.request(&[("page.txt", Some(b"ours\n"))]);
        fix.in_base(&[("page.txt", Some(b"theirs\n"))]);
        fix.update();
        let head = fix.head();
        let error = fix.go_back(&request).err().unwrap().to_string();
        assert!(error.contains("atualização"), "{error}");
        assert_eq!(fix.head(), head);
        assert!(merging(&fix.git()).unwrap());
    }

    #[test]
    fn going_back_saves_pending_edits_first() {
        let (project, store, mut ws, task, copy) = in_task();
        let git = project.open_at(&copy).unwrap();
        let before = git.text(&["rev-parse", "HEAD"]).unwrap();
        let request = Request {
            id: "r".into(),
            area: Mode::Design,
            title: "Request".into(),
            before: before.clone(),
            after: before,
        };
        let task = store
            .change(&task.id, |task| task.requests.push(request))
            .unwrap();
        let original = name_in(&copy.join("A.fig"));
        edit(&mut ws, 0);
        let read = reload(&mut ws, "voltar o pedido", || go_back(&git, &task, "r"));
        let ((back, _), _) = read.unwrap();
        assert_eq!(name_in(&copy.join("A.fig")), original);
        // The open document is the one on disk again, and the edit stayed in the branch.
        assert_eq!(ws.documents[0].pages[0].children[0].name, original);
        let saved = format!("{back}~1:A.fig");
        let bytes = git.run(&["cat-file", "blob", &saved]).unwrap();
        let edited = copy.join("saved.fig");
        fs::write(&edited, bytes).unwrap();
        assert_eq!(name_in(&edited), "Edited");
    }

    /// Everything that a refusal has to leave as it was.
    fn snapshot(fix: &Fix) -> (String, bool, String, Vec<(String, Vec<u8>)>) {
        fn walk(root: &Path, folder: &Path, files: &mut Vec<(String, Vec<u8>)>) {
            let mut entries: Vec<_> = fs::read_dir(folder)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .collect();
            entries.sort();
            for path in entries {
                if path.file_name().unwrap() == ".git" {
                    continue;
                }
                if path.is_dir() {
                    walk(root, &path, files);
                } else {
                    let name = path.strip_prefix(root).unwrap().display().to_string();
                    files.push((name, fs::read(path).unwrap()));
                }
            }
        }
        let mut files = Vec::new();
        walk(&fix.copy, &fix.copy, &mut files);
        let index = fix.git().text(&["ls-files", "-s"]).unwrap();
        (fix.head(), merging(&fix.git()).unwrap(), index, files)
    }

    /// Takes `side` of every conflict and ends the update.
    fn take(fix: &Fix, side: Side) {
        for conflict in conflicts(&fix.git(), &fix.task())
            .unwrap()
            .unwrap_or_default()
        {
            let lost = choose(&fix.git(), &fix.task(), &conflict.path, side, &[]).unwrap();
            assert!(lost.is_empty(), "{lost:?}");
        }
        assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
    }

    fn assert_no_markers(fix: &Fix) {
        let args = ["grep", "-I", "-l", "-E", "^(<<<<<<<|>>>>>>>)", "HEAD"];
        let found = fix.git().ask(&args).unwrap();
        assert_eq!(found.map(|found| String::from_utf8(found).unwrap()), None);
    }

    fn page(first: &str) -> String {
        PAGE.replacen("one", first, 1)
    }

    fn rename(folder: &Path, to: &str, first: &str) {
        fs::remove_file(folder.join("page.txt")).unwrap();
        write(folder, to, page(first));
    }

    #[test]
    fn a_rename_on_both_sides_never_commits_markers() {
        for side in [Side::Task, Side::Base] {
            let fix = Fix::new();
            rename(&fix.copy, "t.txt", "ours");
            changes::commit(&fix.git(), "task").unwrap();
            rename(&fix.project.root, "m.txt", "theirs");
            fix.in_base(&[]);
            fix.update();
            take(&fix, side);
            assert_no_markers(&fix);
        }
    }

    #[test]
    fn a_rename_over_an_added_file_never_commits_markers() {
        let fix = Fix::new();
        rename(&fix.copy, "new.txt", "ours");
        changes::commit(&fix.git(), "task").unwrap();
        fix.in_base(&[
            ("page.txt", Some(page("theirs").as_bytes())),
            ("new.txt", Some(b"added\n")),
        ]);
        assert_eq!(fix.update().len(), 1);
        // The inner markers are not something that the side of the task had.
        assert!(choose(&fix.git(), &fix.task(), "new.txt", Side::Edited, &[]).is_err());
        take(&fix, Side::Task);
        assert_eq!(fix.read("new.txt"), page("ours"));
        assert_no_markers(&fix);
    }

    #[test]
    fn a_conflicted_file_that_was_moved_keeps_the_update_open() {
        let fix = Fix::new();
        let (ours, _) = fix.diverge();
        fix.update();
        fs::rename(fix.copy.join("page.txt"), fix.copy.join("moved.txt")).unwrap();
        let waits = [("moved.txt", ConflictKind::Text)];
        assert_eq!(listed(&settle(&fix.git(), &fix.task()).unwrap()), waits);
        assert_eq!(listed(&fix.left()), waits);
        let edited = || choose(&fix.git(), &fix.task(), "moved.txt", Side::Edited, &[]);
        assert_refused(edited(), "marcas");
        // No side has it: taking one deletes what is there.
        let lost = choose(&fix.git(), &fix.task(), "moved.txt", Side::Base, &[]).unwrap();
        assert_eq!(lost, ["moved.txt"]);
        assert_eq!(fix.head(), ours);
        write(&fix.copy, "moved.txt", "both\n");
        assert!(edited().unwrap().is_empty());
        assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
        assert_eq!(fix.read("moved.txt"), "both\n");
        assert!(!merging(&fix.git()).unwrap());
        assert_no_markers(&fix);
    }

    #[test]
    fn a_choice_does_not_discard_what_was_done_during_the_update() {
        let fix = Fix::new();
        let (mine, edited, theirs) = (fig("mine"), fig("edited"), fig("theirs"));
        fix.in_copy(&[("A.fig", Some(&mine)), ("page.txt", Some(b"ours\n"))]);
        fix.in_base(&[("A.fig", Some(&theirs)), ("page.txt", Some(b"theirs\n"))]);
        fix.update();
        write(&fix.copy, "A.fig", &edited);
        write(&fix.copy, "page.txt", "half\n=======\ntheirs\n");
        let before = snapshot(&fix);
        for (path, side) in [
            ("A.fig", Side::Base),
            ("page.txt", Side::Base),
            ("page.txt", Side::Task),
        ] {
            let lost = choose(&fix.git(), &fix.task(), path, side, &[]).unwrap();
            assert_eq!(lost, [path]);
            assert_eq!(snapshot(&fix), before);
        }
        // The version of the task of a `.fig` is the one on disk.
        let lost = choose(&fix.git(), &fix.task(), "A.fig", Side::Task, &[]).unwrap();
        assert!(lost.is_empty());
        assert_eq!(fs::read(fix.copy.join("A.fig")).unwrap(), edited);
        // Accepted for another file.
        let other = names(&["A.fig"]);
        let lost = choose(&fix.git(), &fix.task(), "page.txt", Side::Base, &other).unwrap();
        assert_eq!(lost, ["page.txt"]);
        assert_eq!(fix.read("page.txt"), "half\n=======\ntheirs\n");
        let lost = choose(&fix.git(), &fix.task(), "page.txt", Side::Base, &lost).unwrap();
        assert!(lost.is_empty());
        assert_eq!(fix.read("page.txt"), "theirs\n");
    }

    #[test]
    fn cancelling_names_what_it_would_discard_before_touching_anything() {
        let fix = Fix::new();
        let ours = fix.in_copy(&[("page.txt", Some(b"ours\n"))]);
        fix.in_base(&[
            ("page.txt", Some(b"theirs\n")),
            ("gone.txt", None),
            ("theirs", Some(b"x")),
            ("new.pem", Some(b"x")),
        ]);
        fix.update();
        write(&fix.copy, "theirs", "edited");
        write(&fix.copy, "page.txt", "edited");
        write(&fix.copy, "new.pem", "edited");
        write(&fix.copy, "gone.txt", "new");
        let before = snapshot(&fix);
        let lost = cancel_update(&fix.git(), &fix.task(), &[]).unwrap();
        assert_eq!(lost, ["gone.txt", "new.pem", "page.txt", "theirs"]);
        assert_eq!(snapshot(&fix), before);
        // Some of them were not named when the person accepted.
        let some = names(&["gone.txt", "page.txt", "another"]);
        let again = cancel_update(&fix.git(), &fix.task(), &some).unwrap();
        assert_eq!(again, lost);
        assert_eq!(snapshot(&fix), before);
        let lost = cancel_update(&fix.git(), &fix.task(), &lost).unwrap();
        assert!(lost.is_empty());
        assert_eq!(fix.head(), ours);
        assert_eq!(fix.read("gone.txt"), "gone\n");
        assert!(!fix.copy.join("theirs").exists() && !fix.copy.join("new.pem").exists());
        assert_eq!(fix.git().text(&["status", "--porcelain"]).unwrap(), "");
    }

    #[test]
    fn a_choice_is_not_lost_work_when_cancelling() {
        for side in [Side::Task, Side::Base] {
            let fix = Fix::new();
            let ours = fix.in_copy(&[("page.txt", Some(b"ours\n")), ("gone.txt", None)]);
            fix.in_base(&[
                ("page.txt", Some(b"theirs\n")),
                ("gone.txt", Some(b"changed\n")),
            ]);
            fix.update();
            for path in ["page.txt", "gone.txt"] {
                choose(&fix.git(), &fix.task(), path, side, &[]).unwrap();
            }
            let lost = cancel_update(&fix.git(), &fix.task(), &[]).unwrap();
            assert!(lost.is_empty(), "{lost:?}");
            assert_eq!(fix.head(), ours);
            assert_eq!(fix.git().text(&["status", "--porcelain"]).unwrap(), "");
        }
    }

    /// A folder with a file that Git does not keep, where the other side has a file.
    fn with_folder() -> Fix {
        let fix = Fix::new();
        fix.in_base(&[("data/x", Some(b"x"))]);
        fix.update();
        write(&fix.copy, "data/.env.mine", "mine");
        fix
    }

    #[test]
    fn an_update_does_not_delete_what_only_a_folder_on_disk_has() {
        let fix = with_folder();
        fs::remove_dir_all(fix.project.root.join("data")).unwrap();
        fix.in_base(&[("data", Some(b"file"))]);
        write(&fix.copy, "manual", "x");
        let before = snapshot(&fix);
        let error = update(&fix.git(), &fix.task()).err().unwrap().to_string();
        assert!(error.contains("data/.env.mine"), "{error}");
        assert_eq!(snapshot(&fix), before);
    }

    #[test]
    fn going_back_does_not_delete_what_only_a_folder_on_disk_has() {
        let fix = Fix::new();
        fix.in_copy(&[("data", Some(b"file"))]);
        let request = fix.request(&[("data", None), ("data/x", Some(b"x"))]);
        write(&fix.copy, "data/.env.mine", "mine");
        write(&fix.copy, "manual", "x");
        let before = snapshot(&fix);
        let error = fix.go_back(&request).err().unwrap().to_string();
        assert!(error.contains("data/.env.mine"), "{error}");
        assert_eq!(snapshot(&fix), before);
    }

    #[test]
    fn a_folder_in_place_of_a_conflicted_file_is_named() {
        let fix = Fix::new();
        fix.diverge();
        fix.update();
        fs::remove_file(fix.copy.join("page.txt")).unwrap();
        write(&fix.copy, "page.txt/.env.mine", "mine");
        let before = snapshot(&fix);
        let accepted = names(&["page.txt"]);
        for side in [Side::Task, Side::Base, Side::Edited] {
            let error = choose(&fix.git(), &fix.task(), "page.txt", side, &accepted);
            let error = error.err().unwrap().to_string();
            assert!(
                error.contains("page.txt") && error.contains("pasta"),
                "{error}"
            );
        }
        let left = settle(&fix.git(), &fix.task()).unwrap();
        assert_eq!(listed(&left), [("page.txt", ConflictKind::Text)]);
        let error = cancel_update(&fix.git(), &fix.task(), &accepted);
        let error = error.err().unwrap();
        assert!(error.to_string().contains("page.txt/.env.mine"), "{error}");
        assert_eq!(snapshot(&fix), before);
    }

    #[test]
    fn going_back_reads_the_base_from_the_branch() {
        let fix = Fix::new();
        let request = fix.request(&[("mine", Some(b"x"))]);
        fix.in_base(&[("theirs", Some(b"x"))]);
        // Brought without noting it in the task.
        update(&fix.git(), &fix.task()).unwrap();
        fix.go_back(&request).unwrap();
        assert_eq!(fix.read("theirs"), "x");
    }

    #[test]
    fn a_merge_that_is_not_of_the_base_is_left_alone() {
        let fix = Fix::new();
        let branch = fix.task().branch.unwrap();
        fix.git()
            .run(&["switch", "--quiet", "-c", "other"])
            .unwrap();
        fix.in_copy(&[("page.txt", Some(b"other\n"))]);
        fix.git().run(&["switch", "--quiet", &branch]).unwrap();
        fix.in_copy(&[("page.txt", Some(b"ours\n"))]);
        assert!(fix.git().run(&["merge", "other"]).is_err());
        let before = snapshot(&fix);
        let (git, task, all) = (fix.git(), fix.task(), names(&["page.txt"]));
        let refusals = [
            conflicts(&git, &task).err(),
            fig_versions(&git, &task, "page.txt").err(),
            cancel_update(&git, &task, &all).err(),
            update(&git, &task).err(),
            settle(&git, &task).err(),
            choose(&git, &task, "page.txt", Side::Base, &all).err(),
        ];
        for refusal in refusals {
            let refusal = refusal.unwrap().to_string();
            assert!(refusal.contains("não é da atualização"), "{refusal}");
        }
        assert_eq!(snapshot(&fix), before);
    }

    #[test]
    fn markers_are_counted_and_diff3_ones_too() {
        let fix = Fix::new();
        // Both started from a file that already had the heading.
        fix.in_base(&[("page.txt", Some(b"Title\n=======\none\n"))]);
        fix.update();
        fix.in_copy(&[("page.txt", Some(b"Title\n=======\nours\n"))]);
        fix.in_base(&[("page.txt", Some(b"Title\n=======\ntheirs\n"))]);
        fix.update();
        for left in ["Title\n=======\nours\n=======\n", "||||||| base\nboth\n"] {
            write(&fix.copy, "page.txt", left);
            assert_eq!(settle(&fix.git(), &fix.task()).unwrap().len(), 1, "{left}");
        }
    }

    #[test]
    fn going_back_names_what_it_left_on_disk() {
        let fix = Fix::new();
        fix.in_copy(&[(".gitignore", Some(b".env*\n"))]);
        let request = fix.request(&[("note", Some(b"x")), ("gone.txt", None)]);
        write(&fix.copy, "gone.txt", "mine");
        fs::write(fix.copy.join(".gitignore"), ".env*\ngone.txt\n").unwrap();
        let (_, left) = go_back(&fix.git(), &fix.task(), &request).unwrap();
        assert_eq!(left, ["gone.txt"]);
        assert_eq!(fix.read("gone.txt"), "mine");
    }

    /// The base added `aaa` and `theirs`, and changed the same line as the task.
    fn adding() -> (Fix, String) {
        let fix = Fix::new();
        fix.in_copy(&[("page.txt", Some(b"ours\n")), ("gone.txt", None)]);
        let theirs = fix.in_base(&[
            ("page.txt", Some(b"theirs\n")),
            ("gone.txt", Some(b"changed\n")),
            ("aaa", Some(b"x")),
            ("theirs", Some(b"x")),
        ]);
        fix.update();
        (fix, theirs)
    }

    fn settles_with_all_of_the_base(fix: &Fix, theirs: &str) {
        take(fix, Side::Base);
        assert!(fix.contains(theirs));
        let diff = ["diff", "--name-only", theirs, "HEAD"];
        assert_eq!(fix.git().text(&diff).unwrap(), "");
    }

    #[test]
    fn a_folder_where_the_update_added_a_file_is_named_before_cancelling() {
        // A file of the base, and a conflicted one that the task had deleted.
        for path in ["theirs", "gone.txt"] {
            let (fix, theirs) = adding();
            fs::remove_file(fix.copy.join(path)).unwrap();
            write(&fix.copy, &format!("{path}/mine"), "mine");
            let before = snapshot(&fix);
            for accepted in [names(&[]), names(&[path])] {
                let error = cancel_update(&fix.git(), &fix.task(), &accepted);
                let error = error.err().unwrap().to_string();
                assert!(error.contains(&format!("{path}/mine")), "{error}");
                assert_eq!(snapshot(&fix), before);
            }
            fs::remove_dir_all(fix.copy.join(path)).unwrap();
            write(
                &fix.copy,
                path,
                if path == "theirs" { "x" } else { "changed\n" },
            );
            settles_with_all_of_the_base(&fix, &theirs);
        }
    }

    #[test]
    fn an_empty_or_staged_folder_does_not_stop_a_cancel() {
        for staged in [false, true] {
            for path in ["theirs", "gone.txt"] {
                let (fix, _) = adding();
                let ours = fix.head();
                fs::remove_file(fix.copy.join(path)).unwrap();
                fs::create_dir_all(fix.copy.join(path).join("empty")).unwrap();
                if staged {
                    write(&fix.copy, &format!("{path}/mine"), "mine");
                    fix.git().run(&["add", "-A"]).unwrap();
                }
                let inside = names(&[&format!("{path}/mine")]);
                let lost = cancel_update(&fix.git(), &fix.task(), &inside).unwrap();
                assert!(lost.is_empty());
                assert_eq!(fix.head(), ours);
                assert!(!fix.copy.join(path).exists());
                assert_eq!(fix.git().text(&["status", "--porcelain"]).unwrap(), "");
            }
        }
    }

    #[test]
    fn headings_that_both_sides_added_are_not_markers() {
        let fix = Fix::new();
        let before = "Install\n=======\na\n\nx\n\nmiddle\n\ny\n\nend\n";
        fix.in_base(&[("doc.md", Some(before.as_bytes()))]);
        fix.update();
        let ours = before.replace("middle", "ours") + "\nLicense\n=======\n";
        let theirs = format!("Feature\n=======\n\n{}", before.replace("middle", "theirs"));
        fix.in_copy(&[("doc.md", Some(ours.as_bytes()))]);
        fix.in_base(&[("doc.md", Some(theirs.as_bytes()))]);
        assert_eq!(fix.update().len(), 1);
        let both = format!(
            "Feature\n=======\n\n{}\nLicense\n=======\n",
            before.replace("middle", "both")
        );
        write(&fix.copy, "doc.md", format!("{both}=======\n"));
        assert_eq!(settle(&fix.git(), &fix.task()).unwrap().len(), 1);
        write(&fix.copy, "doc.md", both);
        assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
    }

    #[test]
    fn an_update_ends_after_its_base_was_amended_or_deleted() {
        for deleted in [false, true] {
            for cancel in [false, true] {
                let fix = Fix::new();
                let (ours, theirs) = fix.diverge();
                fix.update();
                let git = fix.project.open().unwrap();
                if deleted {
                    let base = fix.task().base.unwrap().branch;
                    git.run(&["switch", "--quiet", "-c", "other"]).unwrap();
                    git.run(&["branch", "--quiet", "-D", &base]).unwrap();
                } else {
                    git.run(&["commit", "--quiet", "--amend", "-m", "amended"])
                        .unwrap();
                }
                if cancel {
                    assert!(cancel_update(&fix.git(), &fix.task(), &[])
                        .unwrap()
                        .is_empty());
                    assert_eq!(fix.head(), ours);
                } else {
                    take(&fix, Side::Base);
                    assert!(fix.contains(&theirs));
                }
            }
        }
    }

    #[test]
    fn going_back_keeps_what_was_brought_from_a_base_that_was_rewritten() {
        let fix = Fix::new();
        let request = fix.request(&[("mine", Some(b"x"))]);
        fix.in_base(&[("theirs", Some(b"x"))]);
        fix.update();
        let git = fix.project.open().unwrap();
        git.run(&["commit", "--quiet", "--amend", "-m", "amended"])
            .unwrap();
        fix.go_back(&request).unwrap();
        assert!(!fix.copy.join("mine").exists());
        assert_eq!(fix.read("theirs"), "x");
    }

    #[test]
    fn a_rename_on_both_sides_can_be_solved_by_hand() {
        let fix = Fix::new();
        rename(&fix.copy, "t.txt", "ours");
        changes::commit(&fix.git(), "task").unwrap();
        rename(&fix.project.root, "m.txt", "theirs");
        fix.in_base(&[]);
        fix.update();
        let edited = |path: &str| choose(&fix.git(), &fix.task(), path, Side::Edited, &[]);
        assert!(edited("t.txt").is_err());
        write(&fix.copy, "t.txt", page("both"));
        fs::remove_file(fix.copy.join("m.txt")).unwrap();
        for conflict in fix.left() {
            edited(&conflict.path).unwrap();
        }
        assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
        assert_eq!(fix.read("t.txt"), page("both"));
        assert!(!fix.copy.join("m.txt").exists() && !fix.copy.join("page.txt").exists());
        assert_no_markers(&fix);
    }

    /// Updates and cancels: the copy ends as it was.
    fn cancels_back(fix: &Fix) {
        let before = snapshot(fix);
        assert!(!fix.update().is_empty());
        let lost = cancel_update(&fix.git(), &fix.task(), &[]).unwrap();
        assert!(lost.is_empty(), "{lost:?}");
        assert_eq!(snapshot(fix), before);
        assert_eq!(fix.git().text(&["status", "--porcelain"]).unwrap(), "");
    }

    #[test]
    fn a_cancel_undoes_renames_and_swaps_of_files_and_folders() {
        // Renamed on both sides, with a file changed and deleted and another added.
        let fix = Fix::new();
        rename(&fix.copy, "t.txt", "ours");
        fix.in_copy(&[("gone.txt", Some(b"changed\n"))]);
        rename(&fix.project.root, "m.txt", "theirs");
        fix.in_base(&[("gone.txt", None), ("new/added", Some(b"x"))]);
        cancels_back(&fix);
        assert!(!fix.copy.join("new").exists());

        // A file of the task where the base has a folder, and the opposite.
        let fix = Fix::new();
        fix.in_copy(&[("x", Some(b"mine\n"))]);
        fix.in_base(&[("x/y", Some(b"y\n"))]);
        cancels_back(&fix);
        let fix = Fix::new();
        fix.in_copy(&[("x/y", Some(b"y\n"))]);
        fix.in_base(&[("x", Some(b"theirs\n"))]);
        cancels_back(&fix);

        // A file that became a folder without a conflict of its own.
        let fix = Fix::new();
        fix.diverge();
        fix.in_base(&[("gone.txt", None), ("gone.txt/in", Some(b"x"))]);
        cancels_back(&fix);
    }

    #[cfg(unix)]
    #[test]
    fn a_cancel_that_fails_halfway_never_counts_the_base_as_merged() {
        use std::os::unix::fs::PermissionsExt;
        let fix = Fix::new();
        fix.in_base(&[("dir/f", Some(b"a\n"))]);
        fix.update();
        fix.in_copy(&[("page.txt", Some(b"ours\n"))]);
        let theirs = fix.in_base(&[
            ("page.txt", Some(b"theirs\n")),
            ("dir/f", Some(b"b\n")),
            ("dir/new", Some(b"x")),
        ]);
        fix.update();
        let folder = fix.copy.join("dir");
        let writable = |mode| {
            fs::set_permissions(&folder, fs::Permissions::from_mode(mode)).unwrap();
        };
        writable(0o500);
        let result = cancel_update(&fix.git(), &fix.task(), &[]);
        writable(0o700);
        let error = result.unwrap_err().to_string();
        assert!(
            error.contains("foi cancelada") && error.contains("dir/f") && error.contains("dir/new"),
            "{error}"
        );
        assert!(!merging(&fix.git()).unwrap() && !fix.contains(&theirs));
        assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
        assert!(!fix.contains(&theirs));

        assert_eq!(fix.update().len(), 1);
        take(&fix, Side::Base);
        settles_with_all_of_the_base(&fix, &theirs);
    }

    /// The app with the copy of the task open.
    fn app(fix: &Fix) -> Arc<ManagedAppState> {
        let mut ws = WorkspaceState::empty();
        ws.target_repo_path = Some(fix.copy.clone());
        ws.task = Some(super::super::OpenTask {
            id: fix.id.clone(),
            title: "Login".into(),
            project_path: fix.project.root.clone(),
        });
        let mut state = ManagedAppState::for_tests(ws, None);
        state.tasks = Some((fix.store.base.clone(), fix.project.home.clone()));
        Arc::new(state)
    }

    fn assert_refused<T>(result: AppResult<T>, names: &str) {
        let error = result.err().expect("not refused").to_string();
        assert!(error.contains(names), "{error}");
    }

    /// A request and an update, after a cancel left markers in `path`: neither commits them.
    fn keeps_markers_out(fix: &Fix, path: &str) {
        let head = fix.head();
        let state = app(fix);
        let before = turn::begin(&state).unwrap().unwrap();
        assert_eq!(fix.head(), head);
        let error = turn::finish(&state, before, Mode::Code, "").err().unwrap();
        assert!(error.to_string().contains(path), "{error}");
        assert_refused(update(&fix.git(), &fix.task()), path);
        assert_eq!(fix.head(), head);
        assert_no_markers(fix);
    }

    #[cfg(unix)]
    #[test]
    fn a_conflicted_file_that_a_cancel_could_not_rewrite_is_never_committed() {
        use std::os::unix::fs::PermissionsExt;
        let fix = Fix::new();
        fix.in_base(&[("dir/f", Some(b"a\n"))]);
        fix.update();
        fix.in_copy(&[("dir/f", Some(b"ours\n")), ("page.txt", Some(b"ours\n"))]);
        fix.in_base(&[
            ("dir/f", Some(b"theirs\n")),
            ("page.txt", Some(b"theirs\n")),
        ]);
        fix.update();
        let folder = fix.copy.join("dir");
        let writable = |mode| {
            fs::set_permissions(&folder, fs::Permissions::from_mode(mode)).unwrap();
        };
        writable(0o500);
        let result = cancel_update(&fix.git(), &fix.task(), &[]);
        writable(0o700);
        let error = result.unwrap_err().to_string();
        assert!(
            error.contains("dir/f") && !error.contains("page.txt"),
            "{error}"
        );
        assert_eq!(fix.read("page.txt"), "ours\n");
        keeps_markers_out(&fix, "dir/f");
        // Solved, it is saved.
        write(&fix.copy, "dir/f", "both\n");
        assert_eq!(fix.update().len(), 2);
    }

    #[test]
    fn a_moved_file_that_a_cancel_left_is_never_committed() {
        let fix = Fix::new();
        fix.diverge();
        fix.update();
        fs::rename(fix.copy.join("page.txt"), fix.copy.join("moved.txt")).unwrap();
        let accepted = names(&["page.txt"]);
        assert!(cancel_update(&fix.git(), &fix.task(), &accepted)
            .unwrap()
            .is_empty());
        keeps_markers_out(&fix, "moved.txt");
    }

    #[test]
    fn markers_of_a_rename_are_not_committed_either() {
        let fix = Fix::new();
        rename(&fix.copy, "t.txt", "ours");
        changes::commit(&fix.git(), "task").unwrap();
        rename(&fix.project.root, "m.txt", "theirs");
        fix.in_base(&[]);
        fix.update();
        // As an agent could do it.
        fix.git().run(&["add", "-A"]).unwrap();
        assert_eq!(
            listed(&settle(&fix.git(), &fix.task()).unwrap()),
            [("m.txt", ConflictKind::Text), ("t.txt", ConflictKind::Text)]
        );
        // The task has no such file: taking its side deletes this one.
        let task =
            |names: &[String]| choose(&fix.git(), &fix.task(), "m.txt", Side::Task, names).unwrap();
        let lost = task(&[]);
        assert_eq!(lost, ["m.txt"]);
        assert!(fix.copy.join("m.txt").exists());
        assert!(task(&lost).is_empty());
        assert!(!fix.copy.join("m.txt").exists());
        take(&fix, Side::Task);
        assert_eq!(fix.read("t.txt"), page("ours"));
        assert_no_markers(&fix);
    }

    #[test]
    fn a_line_that_the_branch_already_had_can_be_committed() {
        let fix = Fix::new();
        let line = format!(">>>>>>> {}\n", "a".repeat(40));
        write(&fix.copy, "example", &line);
        // Committed by somebody: it is in `HEAD` now.
        let git = fix.git();
        git.run(&["add", "example"]).unwrap();
        git.run(&["commit", "--quiet", "-m", "example"]).unwrap();
        write(&fix.copy, "example", format!("more\n{line}"));
        changes::commit(&fix.git(), "edit").unwrap().unwrap();
        // Once more than there is a marker of now.
        write(&fix.copy, "example", format!("{line}{line}"));
        assert_refused(changes::commit(&fix.git(), "twice"), "example");
        write(&fix.copy, "example", format!("more\n{line}"));
        // Anything else with such a line waits, and so does going back to it.
        write(&fix.copy, "other", &line);
        assert_refused(changes::commit(&fix.git(), "other"), "other");
        // Also where the branch has a folder.
        fs::remove_file(fix.copy.join("other")).unwrap();
        fix.in_copy(&[("folder/in", Some(b"x"))]);
        fs::remove_dir_all(fix.copy.join("folder")).unwrap();
        write(&fix.copy, "folder", &line);
        assert_refused(changes::commit(&fix.git(), "folder"), "folder");
        fs::remove_file(fix.copy.join("folder")).unwrap();
        let request = fix.request(&[("example", Some(b"gone\n"))]);
        let head = fix.head();
        assert_refused(fix.go_back(&request), "versão anterior");
        assert_refused(fix.go_back(&request), "example");
        assert_eq!(fix.head(), head);
        assert_eq!(fix.read("example"), "gone\n");
    }

    /// `page.txt` with what somebody committed of an older conflict, in the task or in the base,
    /// and an update that conflicts there.
    fn with_leftover(in_task: bool) -> (Fix, String) {
        let fix = Fix::new();
        let old = "a".repeat(40);
        let old = format!("<<<<<<< HEAD\na\n=======\nb\n>>>>>>> {old}\nend\n");
        if in_task {
            write(&fix.copy, "page.txt", &old);
            let git = fix.git();
            git.run(&["commit", "--quiet", "-am", "old"]).unwrap();
            fix.in_base(&[("page.txt", Some(b"theirs\n"))]);
        } else {
            fix.in_copy(&[("page.txt", Some(b"ours\n"))]);
            fix.in_base(&[("page.txt", Some(old.as_bytes()))]);
        }
        assert_eq!(fix.update().len(), 1);
        (fix, old)
    }

    #[test]
    fn an_older_leftover_does_not_hide_the_markers_of_an_update() {
        for in_task in [true, false] {
            let (fix, old) = with_leftover(in_task);
            let head = fix.head();
            let theirs = merge_head(&fix.git()).unwrap().unwrap();
            // The older one goes away, and the one of this update stays.
            let left = format!("<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> {theirs}\n");
            write(&fix.copy, "page.txt", left);
            let edited = || choose(&fix.git(), &fix.task(), "page.txt", Side::Edited, &[]);
            assert_refused(edited(), "marcas");
            assert_refused(changes::commit(&fix.git(), "x"), "conflito");
            fix.git().run(&["add", "page.txt"]).unwrap();
            assert_refused(changes::commit(&fix.git(), "x"), "page.txt");
            let settled = settle(&fix.git(), &fix.task()).unwrap();
            assert_eq!(listed(&settled), [("page.txt", ConflictKind::Text)]);
            assert_eq!(fix.head(), head);
            // The older one was there before.
            write(&fix.copy, "page.txt", &old);
            edited().unwrap();
            assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
            assert_eq!(fix.read("page.txt"), old);
        }
    }

    #[test]
    fn a_leftover_of_the_same_update_does_not_hide_its_markers() {
        let fix = Fix::new();
        let (_, theirs) = fix.diverge();
        fix.update();
        cancel_update(&fix.git(), &fix.task(), &[]).unwrap();
        let old = format!("<<<<<<< HEAD\na\n=======\nb\n>>>>>>> {theirs}\n");
        write(&fix.copy, "page.txt", &old);
        let git = fix.git();
        git.run(&["commit", "--quiet", "-am", "old"]).unwrap();
        assert_eq!(fix.update().len(), 1);
        // Git no longer knows that there was a conflict.
        git.run(&["read-tree", "HEAD"]).unwrap();
        git.run(&["add", "-A"]).unwrap();
        let settled = settle(&fix.git(), &fix.task()).unwrap();
        assert_eq!(listed(&settled), [("page.txt", ConflictKind::Text)]);
        assert!(!fix.contains(&theirs));
        write(&fix.copy, "page.txt", &old);
        assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn an_older_leftover_does_not_hide_the_markers_that_a_cancel_left() {
        use std::os::unix::fs::PermissionsExt;
        let (fix, _) = with_leftover(true);
        let head = fix.head();
        let writable = |mode| {
            fs::set_permissions(&fix.copy, fs::Permissions::from_mode(mode)).unwrap();
        };
        writable(0o500);
        let result = cancel_update(&fix.git(), &fix.task(), &[]);
        writable(0o700);
        assert_refused(result, "page.txt");
        let state = app(&fix);
        let before = turn::begin(&state).unwrap().unwrap();
        assert_refused(turn::finish(&state, before, Mode::Code, ""), "page.txt");
        assert_eq!(fix.head(), head);
    }

    #[test]
    fn a_cancel_ends_while_the_branch_is_locked() {
        for of_branch in [false, true] {
            let (fix, _) = adding();
            let ours = fix.head();
            let name = if of_branch {
                format!("refs/heads/{}.lock", fix.task().branch.unwrap())
            } else {
                "HEAD.lock".into()
            };
            let lock = fix.git().git_path(&name).unwrap();
            fs::write(&lock, "").unwrap();
            let result = cancel_update(&fix.git(), &fix.task(), &[]);
            fs::remove_file(&lock).unwrap();
            assert!(result.unwrap().is_empty());
            assert!(!merging(&fix.git()).unwrap());
            assert_eq!(fix.head(), ours);
            assert_eq!(fix.read("page.txt"), "ours\n");
            assert_eq!(fix.git().text(&["status", "--porcelain"]).unwrap(), "");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_choice_that_cannot_write_leaves_the_conflict() {
        use std::os::unix::fs::PermissionsExt;
        let fix = Fix::new();
        fix.in_base(&[
            ("dir/A.fig", Some(&fig("first"))),
            ("dir/gone", Some(b"x\n")),
        ]);
        fix.update();
        let theirs = fig("theirs");
        fix.in_copy(&[
            ("dir/A.fig", Some(&fig("mine"))),
            ("dir/gone", Some(b"mine\n")),
        ]);
        let tip = fix.in_base(&[("dir/A.fig", Some(&theirs)), ("dir/gone", None)]);
        let waits = [
            ("dir/A.fig", ConflictKind::Fig),
            ("dir/gone", ConflictKind::Choice),
        ];
        assert_eq!(listed(&fix.update()), waits);
        let before = snapshot(&fix);
        let folder = fix.copy.join("dir");
        let writable = |mode| {
            fs::set_permissions(&folder, fs::Permissions::from_mode(mode)).unwrap();
        };
        writable(0o500);
        let base = |path: &str| choose(&fix.git(), &fix.task(), path, Side::Base, &[]);
        let results = waits.map(|(path, _)| base(path));
        writable(0o700);
        assert!(results.iter().all(Result::is_err), "{results:?}");
        assert!(snapshot(&fix) == before);
        assert_eq!(listed(&fix.left()), waits);
        assert_eq!(listed(&settle(&fix.git(), &fix.task()).unwrap()), waits);

        take(&fix, Side::Base);
        assert!(fix.contains(&tip));
        assert_eq!(fs::read(folder.join("A.fig")).unwrap(), theirs);
        assert!(!folder.join("gone").exists());
    }

    #[test]
    fn the_file_of_the_base_on_disk_is_not_the_version_of_the_task() {
        let fix = Fix::new();
        let (mine, theirs) = (fig("mine"), fig("theirs"));
        fix.in_copy(&[("A.fig", Some(&mine))]);
        fix.in_base(&[("A.fig", Some(&theirs))]);
        fix.update();
        let take = |side, names: &[String]| choose(&fix.git(), &fix.task(), "A.fig", side, names);
        let on_disk = || fs::read(fix.copy.join("A.fig")).unwrap();
        // The file is written, and the index is not.
        let lock = fix.git().git_path("index.lock").unwrap();
        fs::write(&lock, "").unwrap();
        assert!(take(Side::Base, &[]).is_err());
        fs::remove_file(&lock).unwrap();
        assert!(on_disk() == theirs);
        assert_eq!(shown(&fix)[0].0, "mine");
        assert_eq!(take(Side::Task, &[]).unwrap(), ["A.fig"]);
        assert!(on_disk() == theirs);
        assert_eq!(fix.left().len(), 1);
        assert!(take(Side::Task, &names(&["A.fig"])).unwrap().is_empty());
        assert!(on_disk() == mine);
        assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
        let saved = fix.git().run(&["cat-file", "blob", "HEAD:A.fig"]).unwrap();
        assert!(saved == mine);
    }

    #[test]
    fn taking_the_task_asks_nothing_where_the_base_has_no_other_file() {
        let fix = Fix::new();
        // Not a `.fig`: Git would take the two that are alike for a rename.
        fix.in_copy(&[("A.fig", Some(&fig("mine"))), ("same.bin", Some(b"\0same"))]);
        fix.in_base(&[("A.fig", None), ("same.bin", Some(b"\0same"))]);
        fix.update();
        // Git settles two equal files by itself: only an index written by hand has this.
        let git = fix.git();
        let object = git.text(&["rev-parse", "HEAD:same.bin"]).unwrap();
        let sides = [("0", ""), ("100644", " 2"), ("100644", " 3")]
            .map(|(mode, stage)| format!("{mode} {object}{stage}\tsame.bin\n"));
        let args = ["update-index", "--index-info"];
        git.run_with(&args, sides.concat().as_bytes(), None)
            .unwrap();
        assert_eq!(fix.left().len(), 2);
        // Also with what was changed during the update.
        write(&fix.copy, "A.fig", fig("edited"));
        take(&fix, Side::Task);
    }

    #[test]
    fn an_update_that_the_agent_ends_names_what_nobody_chose() {
        let fix = Fix::new();
        fix.in_copy(&[
            ("A.fig", Some(&fig("mine"))),
            ("gone.txt", Some(b"mine\n")),
            ("page.txt", Some(b"ours\n")),
        ]);
        let theirs = fix.in_base(&[
            ("A.fig", Some(&fig("theirs"))),
            ("gone.txt", None),
            ("page.txt", Some(b"theirs\n")),
        ]);
        fix.update();
        let state = app(&fix);
        let before = turn::begin(&state).unwrap().unwrap();
        write(&fix.copy, "page.txt", "both\n");
        let git = fix.git();
        git.run(&["commit", "--quiet", "-am", "by the agent"])
            .unwrap();
        let head = fix.head();
        let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
        let warning = finished.warning.unwrap();
        assert!(warning.contains(": A.fig, gone.txt."), "{warning}");
        assert!(finished.request.is_some());
        assert!(fix.head() == head && fix.contains(&theirs));
        let before = turn::begin(&state).unwrap().unwrap();
        let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
        assert!(finished.warning.is_none());
    }

    /// A commit that Braid did not make, also of what Git ignores.
    fn commit_by_hand(fix: &Fix, files: &[&str]) -> String {
        let git = fix.git();
        git.run(&[&["add", "-A", "-f", "--"], files].concat())
            .unwrap();
        // Not `commit`, which `Git` refuses with a repository inside.
        let tree = git.text(&["write-tree"]).unwrap();
        let args = ["commit-tree", &tree, "-p", "HEAD", "-m", "by hand"];
        let commit = git.text(&args).unwrap();
        git.run(&["update-ref", "HEAD", &commit]).unwrap();
        commit
    }

    fn in_head(fix: &Fix, path: &str) -> Option<String> {
        fix.git().text(&["show", &format!("HEAD:{path}")]).ok()
    }

    fn changed(finished: &turn::Finished) -> Vec<&str> {
        let files = finished.files.iter();
        files.map(|file| file.path.as_str()).collect()
    }

    #[test]
    fn what_the_agent_commits_by_itself_goes_back_when_braid_never_commits_it() {
        let fix = Fix::new();
        let state = app(&fix);
        // Of the person, in a terminal: it stays.
        write(&fix.copy, "own.key", "own\n");
        commit_by_hand(&fix, &["own.key"]);
        let before = turn::begin(&state).unwrap().unwrap();
        let secrets = [
            (".env", "A=1\n"),
            (LOCAL, "SECRET=2\n"),
            ("app/.npmrc", "_auth=x\n"),
            ("key.pem", "of the agent\n"),
            ("new.key", "x\n"),
            ("own.key", "of the agent\n"),
        ];
        for (name, content) in secrets {
            write(&fix.copy, name, content);
        }
        write(&fix.copy, "lib/.npmrc", "_auth=x\n");
        write(&fix.copy, "page.txt", "agent\n");
        write(&fix.copy, "nested/a", "x");
        let git = fix.git();
        git.run(&["init", "--quiet", "nested"]).unwrap();
        commit(
            &fix.project.open_at(&fix.copy.join("nested")).unwrap(),
            "inside",
        );
        let by_agent = commit_by_hand(&fix, &["."]);
        // What counts is what was committed, and not what is there now.
        write(&fix.copy, "lib/.npmrc", "a=b\n");
        let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
        assert!(finished.warning.is_none(), "{:?}", finished.warning);
        assert_eq!(changed(&finished), ["lib/.npmrc", "page.txt"]);
        assert_eq!(in_head(&fix, "lib/.npmrc").unwrap(), "a=b");
        let withheld = [
            ".env",
            LOCAL,
            "app/.npmrc",
            "key.pem",
            "lib/.npmrc",
            "nested/",
            "new.key",
            "own.key",
        ];
        assert_eq!(finished.withheld, withheld);
        assert_eq!(in_head(&fix, "key.pem").unwrap(), "key");
        assert_eq!(in_head(&fix, "own.key").unwrap(), "own");
        for (name, content) in secrets {
            assert_eq!(fix.read(name), content);
        }
        // Nothing is rewritten, and nothing waits in the index.
        assert!(fix.contains(&by_agent));
        assert!(git.ask(&["diff", "--cached", "--quiet"]).unwrap().is_some());

        // Also one that the agent took out.
        let before = turn::begin(&state).unwrap().unwrap();
        fs::remove_file(fix.copy.join("key.pem")).unwrap();
        commit_by_hand(&fix, &["key.pem"]);
        let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
        assert!(changed(&finished).is_empty());
        assert_eq!(in_head(&fix, "key.pem").unwrap(), "key");
        assert!(!fix.copy.join("key.pem").exists());
    }

    #[test]
    fn without_a_commit_of_the_agent_a_request_makes_only_its_own() {
        let fix = Fix::new();
        let state = app(&fix);
        let start = fix.head();
        for (page, commits) in [(PAGE, "0"), ("agent\n", "1")] {
            let before = turn::begin(&state).unwrap().unwrap();
            write(&fix.copy, "new.key", "x\n");
            write(&fix.copy, "page.txt", page);
            let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
            assert_eq!(finished.withheld, ["new.key"]);
            let range = format!("{start}..HEAD");
            let made = fix.git().text(&["rev-list", "--count", &range]).unwrap();
            assert_eq!(made, commits);
        }
    }

    #[test]
    fn what_the_base_brought_stays_when_the_agent_commits_the_update() {
        for how in ["update", "rewritten", "merge"] {
            for edits in [false, true] {
                let fix = Fix::new();
                let base = fix.task().base.unwrap().branch;
                fix.in_copy(&[("page.txt", Some(b"ours\n"))]);
                let theirs = fix.in_base(&[
                    ("key.pem", Some(b"newer\n")),
                    ("new.env", Some(b"A=1\n")),
                    ("page.txt", Some(b"theirs\n")),
                ]);
                if how != "merge" {
                    fix.update();
                }
                let state = app(&fix);
                let before = turn::begin(&state).unwrap().unwrap();
                let git = fix.git();
                match how {
                    "merge" => assert!(git.run(&["merge", &base]).is_err()),
                    "rewritten" => {
                        let git = fix.project.open().unwrap();
                        let args = ["commit", "--quiet", "--amend", "-m", "amended"];
                        git.run(&args).unwrap();
                    }
                    _ => {}
                }
                write(&fix.copy, "page.txt", "both\n");
                if edits {
                    write(&fix.copy, "key.pem", "of the agent\n");
                    write(&fix.copy, "new.env", "of the agent\n");
                }
                git.run(&["commit", "--quiet", "-am", "by the agent"])
                    .unwrap();
                let head = fix.head();
                let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
                assert!(finished.warning.is_none(), "{:?}", finished.warning);
                assert!(fix.contains(&theirs), "{how}");
                // Never to the older one: the conclusion would take it to the base.
                assert_eq!(in_head(&fix, "key.pem").unwrap(), "newer", "{how}");
                assert_eq!(in_head(&fix, "new.env").unwrap(), "A=1", "{how}");
                let withheld: &[&str] = if edits { &["key.pem", "new.env"] } else { &[] };
                assert_eq!(finished.withheld, withheld, "{how}");
                assert_eq!(fix.head() == head, !edits, "{how}");
            }
        }
    }

    #[test]
    fn what_git_merged_of_the_two_sides_stays_when_the_agent_merges() {
        let fix = Fix::new();
        let base = fix.task().base.unwrap().branch;
        let key = |first: &str, last: &str| format!("{first}\n1\n2\n3\n4\n{last}\n");
        fix.in_base(&[("two.pem", Some(key("a", "b").as_bytes()))]);
        fix.update();
        write(&fix.copy, "two.pem", key("mine", "b"));
        commit_by_hand(&fix, &["two.pem"]);
        fix.in_base(&[("two.pem", Some(key("a", "theirs").as_bytes()))]);
        let state = app(&fix);
        let before = turn::begin(&state).unwrap().unwrap();
        let git = fix.git();
        git.run(&["merge", "--quiet", "--no-ff", "-m", "by the agent", &base])
            .unwrap();
        let head = fix.head();
        let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
        assert_eq!(fix.head(), head);
        assert!(finished.withheld.is_empty());
        assert_eq!(fix.read("two.pem"), key("mine", "theirs"));
    }

    #[test]
    fn a_secret_that_the_agent_committed_goes_back_with_a_conflict_open() {
        let fix = Fix::new();
        let base = fix.task().base.unwrap().branch;
        fix.diverge();
        let state = app(&fix);
        let before = turn::begin(&state).unwrap().unwrap();
        write(&fix.copy, "new.key", "x\n");
        commit_by_hand(&fix, &["new.key"]);
        assert!(fix.git().run(&["merge", &base]).is_err());
        let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
        assert!(finished.warning.unwrap().contains("page.txt"));
        assert_eq!(finished.withheld, ["new.key"]);
        assert_eq!(in_head(&fix, "new.key"), None);
        assert_eq!(listed(&fix.left()), [("page.txt", ConflictKind::Text)]);
        // Cancelling does not count it as part of the update.
        let lost = cancel_update(&fix.git(), &fix.task(), &names(&["page.txt"])).unwrap();
        assert!(lost.is_empty(), "{lost:?}");
        assert_eq!(fix.read("new.key"), "x\n");
    }

    #[test]
    fn a_key_in_conflict_still_waits_after_the_one_of_the_agent_goes_back() {
        let fix = Fix::new();
        let base = fix.task().base.unwrap().branch;
        fix.in_base(&[("key.pem", Some(b"newer\n"))]);
        let state = app(&fix);
        let before = turn::begin(&state).unwrap().unwrap();
        write(&fix.copy, "key.pem", "of the agent\n");
        commit_by_hand(&fix, &["key.pem"]);
        assert!(fix.git().run(&["merge", &base]).is_err());
        turn::finish(&state, before, Mode::Code, "").unwrap();
        assert_eq!(in_head(&fix, "key.pem").unwrap(), "key");
        assert_eq!(listed(&fix.left()), [("key.pem", ConflictKind::Choice)]);
        // The version of the agent is still on disk, and the choice names it.
        let choose =
            |lost: &[String]| choose(&fix.git(), &fix.task(), "key.pem", Side::Base, lost).unwrap();
        assert_eq!(choose(&[]), ["key.pem"]);
        assert!(choose(&names(&["key.pem"])).is_empty());
        take(&fix, Side::Base);
        assert_eq!(in_head(&fix, "key.pem").unwrap(), "newer");
    }

    #[test]
    fn a_secret_that_stays_in_the_branch_is_told() {
        for other in [false, true] {
            let fix = Fix::new();
            let state = app(&fix);
            let before = turn::begin(&state).unwrap().unwrap();
            write(&fix.copy, "new.key", "x\n");
            let head = commit_by_hand(&fix, &["new.key"]);
            let git = fix.git();
            let branch = format!("refs/heads/{}", fix.task().branch.unwrap());
            let lock = git.git_path(&format!("{branch}.lock")).unwrap();
            if other {
                git.run(&["switch", "--quiet", "-c", "other"]).unwrap();
            } else {
                fs::write(&lock, "").unwrap();
            }
            // The answer of the agent is not lost.
            let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
            let warning = finished.warning.unwrap();
            assert!(warning.contains("new.key"), "{warning}");
            assert_eq!(git.text(&["rev-parse", &branch]).unwrap(), head);
            assert_eq!(fix.read("new.key"), "x\n");
        }
    }

    #[test]
    fn what_only_the_person_settles_waits_after_a_request_that_staged_it() {
        let fix = Fix::new();
        let (edited, theirs) = (fig("edited"), fig("theirs"));
        fix.in_base(&[("chosen", Some(b"x")), ("deleted", Some(b"x"))]);
        fix.update();
        fix.in_copy(&[
            ("A.fig", Some(&fig("mine"))),
            ("chosen", Some(b"mine")),
            ("deleted", None),
            ("gone.txt", Some(b"mine\n")),
            ("page.txt", Some(b"ours\n")),
        ]);
        let tip = fix.in_base(&[
            ("A.fig", Some(&theirs)),
            ("chosen", None),
            ("deleted", Some(b"changed")),
            ("gone.txt", None),
            ("page.txt", Some(b"theirs\n")),
        ]);
        assert_eq!(fix.update().len(), 5);
        // Settled before the request: it stays so.
        choose(&fix.git(), &fix.task(), "chosen", Side::Base, &[]).unwrap();
        let head = fix.head();
        let state = app(&fix);
        let before = turn::begin(&state).unwrap().unwrap();
        write(&fix.copy, "page.txt", "both\n");
        write(&fix.copy, "A.fig", &edited);
        fix.git().run(&["add", "-A"]).unwrap();
        let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
        let warning = finished.warning.unwrap();
        assert!(warning.contains("A.fig, deleted, gone.txt."), "{warning}");
        assert!(finished.request.is_none());
        assert_eq!(fix.head(), head);
        assert_eq!(
            listed(&fix.left()),
            [
                ("A.fig", ConflictKind::Fig),
                ("deleted", ConflictKind::Choice),
                ("gone.txt", ConflictKind::Choice)
            ]
        );
        // The files stay as the agent left them.
        assert_eq!(fs::read(fix.copy.join("A.fig")).unwrap(), edited);
        assert_eq!(fix.read("gone.txt"), "mine\n");

        let base =
            |names: &[String]| choose(&fix.git(), &fix.task(), "A.fig", Side::Base, names).unwrap();
        assert_eq!(base(&[]), ["A.fig"]);
        assert!(base(&names(&["A.fig"])).is_empty());
        take(&fix, Side::Base);
        assert!(fix.contains(&tip) && !merging(&fix.git()).unwrap());
        assert_eq!(fs::read(fix.copy.join("A.fig")).unwrap(), theirs);
        assert_eq!(fix.read("page.txt"), "both\n");
        assert_eq!(fix.read("deleted"), "changed");
        for path in ["chosen", "gone.txt"] {
            assert!(!fix.copy.join(path).exists(), "{path}");
        }
    }

    #[test]
    fn a_request_notes_only_what_an_update_brought() {
        let fix = Fix::new();
        let state = app(&fix);
        let noted = || fix.task().base.unwrap().commit;
        let base = noted();
        let branch = fix.task().branch.unwrap();
        let git = fix.git();
        git.run(&["switch", "--quiet", "-c", "other"]).unwrap();
        fix.in_copy(&[("page.txt", Some(b"other\n"))]);
        git.run(&["switch", "--quiet", &branch]).unwrap();
        // Another branch, merged in a terminal while the agent works.
        let before = turn::begin(&state).unwrap().unwrap();
        git.run(&["merge", "--quiet", "--no-ff", "-m", "other", "other"])
            .unwrap();
        let finished = turn::finish(&state, before, Mode::Code, "").unwrap();
        assert!(finished.request.is_some());
        assert_eq!(noted(), base);

        // The same, and the agent ends one that was already there.
        git.run(&["switch", "--quiet", "other"]).unwrap();
        fix.in_copy(&[("page.txt", Some(b"again\n"))]);
        git.run(&["switch", "--quiet", &branch]).unwrap();
        let ends = |theirs: &str| {
            fix.in_copy(&[("page.txt", Some(b"ours\n"))]);
            if theirs == "other" {
                assert!(git.run(&["merge", "other"]).is_err());
            } else {
                assert_eq!(fix.update().len(), 1);
            }
            let before = turn::begin(&state).unwrap().unwrap();
            write(&fix.copy, "page.txt", "both\n");
            git.run(&["commit", "--quiet", "-a", "-m", "by the agent"])
                .unwrap();
            turn::finish(&state, before, Mode::Code, "").unwrap();
        };
        ends("other");
        assert_eq!(noted(), base);
        let theirs = fix.in_base(&[("page.txt", Some(b"theirs\n"))]);
        ends("base");
        assert_eq!(noted(), theirs);
    }

    #[test]
    fn a_cancel_with_a_locked_index_changes_nothing() {
        let fix = Fix::new();
        let (ours, _) = fix.diverge();
        fix.update();
        let before = snapshot(&fix);
        let lock = fix.git().git_path("index.lock").unwrap();
        fs::write(&lock, "").unwrap();
        let error = cancel_update(&fix.git(), &fix.task(), &[]);
        fs::remove_file(&lock).unwrap();
        let error = error.unwrap_err().to_string();
        assert!(!error.contains("permiss"), "{error}");
        assert_eq!(snapshot(&fix), before);
        assert!(cancel_update(&fix.git(), &fix.task(), &[])
            .unwrap()
            .is_empty());
        assert_eq!(fix.head(), ours);
    }

    #[test]
    fn what_an_update_brought_is_noted_even_if_the_base_was_rewritten() {
        for deleted in [false, true] {
            let fix = Fix::new();
            let request = fix.request(&[("mine", Some(b"x"))]);
            fix.in_copy(&[("page.txt", Some(b"ours\n"))]);
            let theirs = fix.in_base(&[("page.txt", Some(b"theirs\n")), ("theirs", Some(b"x"))]);
            fix.update();
            let git = fix.project.open().unwrap();
            if deleted {
                let base = fix.task().base.unwrap().branch;
                git.run(&["switch", "--quiet", "-c", "other"]).unwrap();
                git.run(&["branch", "--quiet", "-D", &base]).unwrap();
            } else {
                git.run(&["commit", "--quiet", "--amend", "-m", "amended"])
                    .unwrap();
            }
            write(&fix.copy, "page.txt", "both\n");
            let since = fix.head();
            assert!(settle(&fix.git(), &fix.task()).unwrap().is_empty());
            note_base(&fix.store, &fix.git(), &fix.id, &since).unwrap();
            assert_eq!(fix.task().base.unwrap().commit, theirs);
            fix.go_back(&request).unwrap();
            assert_eq!(fix.read("theirs"), "x");
        }
    }
}
