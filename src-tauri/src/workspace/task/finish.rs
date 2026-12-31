//! Brings the base branch into the branch of a task, settles the conflicts, and undoes a request.

use super::{Request, Store, Task};
use crate::{
    error::{AppError, AppResult},
    figma::parser::{parse_fig_bytes_with_archive, ParsedFigDocument},
    workspace::{
        git::{
            changes::{self, between, Kind},
            Git,
        },
        project::role_of,
    },
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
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
pub(crate) struct Conflict {
    pub path: String,
    pub kind: ConflictKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Side {
    Task,
    Base,
    /// The text, resolved by hand in the file.
    Edited,
}

/// Mode and object of a path.
type Entry = (String, String);

/// A path that the merge could not do by itself: its two sides, and whether Git still waits.
#[derive(Default)]
struct Sides {
    task: Option<Entry>,
    base: Option<Entry>,
    unmerged: bool,
}

pub(crate) fn merging(git: &Git) -> AppResult<bool> {
    let args = ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"];
    Ok(git.ask(&args)?.is_some())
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
    changes::commit(git, "Save manual edits")?;
    check_in_the_way(git, &tip)?;
    let message = merge_message(task, &name);
    let merged = git.ask(&["merge", "--no-ff", "--no-edit", "-m", &message, &tip])?;
    if merged.is_none() && !merging(git)? {
        return Err(invalid("O Git não conseguiu trazer a base para a tarefa."));
    }
    settle(git, task)
}

/// The paths that wait for the person or the agent. Empty without an update in progress.
pub(crate) fn conflicts(git: &Git) -> AppResult<Vec<Conflict>> {
    Ok(unresolved(git)?
        .into_iter()
        .map(|(conflict, _)| conflict)
        .collect())
}

/// Resolves one path of `conflicts` with a side, or with what was written in it.
pub(crate) fn choose(git: &Git, path: &str, side: Side) -> AppResult<()> {
    let found = unresolved(git)?
        .into_iter()
        .find(|(conflict, _)| conflict.path == path);
    let Some((conflict, sides)) = found else {
        return Err(invalid("Este arquivo não está em conflito."));
    };
    let entry = match side {
        Side::Task => sides.task,
        Side::Base => sides.base,
        Side::Edited => {
            if conflict.kind != ConflictKind::Text {
                return Err(invalid("Escolha a versão da tarefa ou a da base."));
            }
            if has_markers(git, path, &sides)? {
                return Err(invalid(&format!(
                    "“{path}” ainda tem marcas de conflito. Apague as marcas antes de continuar."
                )));
            }
            return stage(git, path);
        }
    };
    let Some((mode, object)) = entry else {
        // That side deleted it.
        let remove = ["rm", "-f", "--quiet", "--ignore-unmatch", "--", path];
        git.run(&[&["--literal-pathspecs"], &remove[..]].concat())?;
        return Ok(());
    };
    let info = format!("{mode},{object},{path}");
    git.run(&["update-index", "--add", "--replace", "--cacheinfo", &info])?;
    git.run(&["checkout-index", "-f", "--", path])?;
    Ok(())
}

/// Stages the text that was resolved, and ends the update when nothing is left.
pub(crate) fn settle(git: &Git, task: &Task) -> AppResult<Vec<Conflict>> {
    on_branch(git, task)?;
    let base = task.base.as_ref().map_or("", |base| &base.branch);
    settle_with(git, &merge_message(task, base))
}

/// `settle` with the message of the commit that ends the update.
pub(super) fn settle_with(git: &Git, message: &str) -> AppResult<Vec<Conflict>> {
    if !merging(git)? {
        return Ok(Vec::new());
    }
    for (conflict, sides) in unresolved(git)? {
        if conflict.kind == ConflictKind::Text && !has_markers(git, &conflict.path, &sides)? {
            stage(git, &conflict.path)?;
        }
    }
    let left = conflicts(git)?;
    if left.is_empty() {
        changes::commit(git, message)?;
    }
    Ok(left)
}

/// Back to the commit before the update.
pub(crate) fn cancel_update(git: &Git) -> AppResult<()> {
    if !merging(git)? {
        return Err(invalid("Não há uma atualização em andamento."));
    }
    // What was changed since in a file of the update would otherwise stop `--abort`.
    let names = |args: &[&str]| -> AppResult<HashSet<String>> {
        let args = [&["diff", "--name-only", "--no-renames", "-z"], args].concat();
        paths(&git.run(&args)?)
    };
    let changed = names(&[])?;
    let mut merged = names(&["--cached", "--diff-filter=u", "HEAD"])?;
    let withheld: HashSet<String> = changes::withheld_names(git)?.into_iter().collect();
    merged.retain(|path| changed.contains(path) && !withheld.contains(path));
    restore(git, None, merged.iter())?;
    git.run(&["merge", "--abort"])?;
    Ok(())
}

/// A new commit with the files as they were before the request, and after it.
pub(crate) fn go_back(git: &Git, task: &Task, request: &str) -> AppResult<String> {
    on_branch(git, task)?;
    if merging(git)? {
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
    changes::commit(git, "Save manual edits")?;
    let source = source_of(git, task, before)?;
    let tracked = paths(&git.run(&["ls-tree", "-r", "-z", "--name-only", "HEAD"])?)?;
    let withheld: HashSet<String> = changes::withheld_names(git)?.into_iter().collect();
    let mut changed = between(git, &source, "HEAD")?;
    // These stay as they are on disk, and so does whatever else is only there.
    changed.retain(|change| {
        let path = &change.path;
        !changes::is_withheld(path)
            && !task.local_files.contains_key(path)
            && !withheld.contains(path)
            && !only_on_disk(git, &tracked, path)
    });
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
    git.text(&["rev-parse", "HEAD"])
}

/// What to restore from: `before`, with the base that an update brought after it.
fn source_of(git: &Git, task: &Task, before: String) -> AppResult<String> {
    let base = match &task.base {
        Some(base) => commit_of(git, &base.commit)?,
        None => None,
    };
    let Some(base) = base else {
        return Ok(before);
    };
    if is_ancestor(git, &base, &before)? {
        return Ok(before);
    }
    let (clean, tree) = git.merge_tree(&before, &base)?;
    if !clean {
        return Err(invalid(
            "Não dá para voltar a antes deste pedido: a atualização da base mudou os mesmos trechos.",
        ));
    }
    Ok(tree)
}

/// Both sides of a `.fig` in conflict, read in memory.
pub(crate) fn fig_versions(
    git: &Git,
    path: &str,
) -> AppResult<(ParsedFigDocument, ParsedFigDocument)> {
    let found = unresolved(git)?
        .into_iter()
        .find(|(conflict, _)| conflict.path == path && conflict.kind == ConflictKind::Fig);
    let Some((_, sides)) = found else {
        return Err(invalid("Este arquivo .fig não está em conflito."));
    };
    let read = |entry: Option<Entry>| -> AppResult<ParsedFigDocument> {
        let (_, object) = entry.ok_or_else(|| invalid("Falta uma das versões do .fig."))?;
        // With the filters, as the file would be on disk.
        let filtered = format!("--path={path}");
        let bytes = git.run(&["cat-file", "--filters", &filtered, &object])?;
        let file = Path::new(path);
        let name = file.file_name().unwrap_or_default().to_string_lossy();
        let (doc, _) =
            parse_fig_bytes_with_archive(&bytes, None, name.into_owned(), role_of(file))?;
        Ok(doc)
    };
    Ok((read(sides.task)?, read(sides.base)?))
}

/// Notes in the task which commit of the base its branch has now.
pub(crate) fn note_base(store: &Store, git: &Git, id: &str) -> AppResult<()> {
    if merging(git)? {
        return Ok(());
    }
    let task = store.load(id)?;
    let Some(base) = &task.base else {
        return Ok(());
    };
    // Without the branch, what was noted stays.
    let reference = format!("refs/heads/{}", base.branch);
    let Some(tip) = commit_of_reference(git, &reference)? else {
        return Ok(());
    };
    let found = git.ask(&["merge-base", "HEAD", &tip])?;
    let Some(found) = found else {
        return Ok(());
    };
    let found = String::from_utf8_lossy(&found).trim_end().to_owned();
    if found != base.commit {
        store.change(id, |task| {
            if let Some(base) = &mut task.base {
                base.commit = found;
            }
            task.updated_at = Utc::now();
        })?;
    }
    Ok(())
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

fn commit_of_reference(git: &Git, reference: &str) -> AppResult<Option<String>> {
    let spec = format!("{reference}^{{commit}}");
    let found = git.ask(&["rev-parse", "--verify", "--quiet", &spec])?;
    Ok(found.map(|found| String::from_utf8_lossy(&found).trim_end().to_owned()))
}

/// `None` also for a value that is not a commit id.
fn commit_of(git: &Git, id: &str) -> AppResult<Option<String>> {
    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Ok(None);
    }
    commit_of_reference(git, id)
}

fn is_ancestor(git: &Git, commit: &str, of: &str) -> AppResult<bool> {
    let args = ["merge-base", "--is-ancestor", commit, of];
    Ok(git.ask(&args)?.is_some())
}

fn merge_message(task: &Task, base: &str) -> String {
    let branch = task.branch.as_deref().unwrap_or_default();
    format!("Merge branch '{base}' into {branch}")
}

fn on_branch(git: &Git, task: &Task) -> AppResult<()> {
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

/// Refuses while a file that Git does not keep is where the base changes one. `merge` overwrites
/// an ignored file without a word.
fn check_in_the_way(git: &Git, tip: &str) -> AppResult<()> {
    let from = git.text(&["merge-base", "HEAD", tip])?;
    let tracked = paths(&git.run(&["ls-tree", "-r", "-z", "--name-only", "HEAD"])?)?;
    let withheld: HashSet<String> = changes::withheld_names(git)?.into_iter().collect();
    let blocked: Vec<String> = between(git, &from, tip)?
        .into_iter()
        .filter(|change| {
            let path = &change.path;
            withheld.contains(path)
                || (change.kind != Kind::Deleted && only_on_disk(git, &tracked, path))
        })
        .map(|change| change.path)
        .collect();
    if blocked.is_empty() {
        return Ok(());
    }
    Err(invalid(&format!(
        "A base muda arquivos que só existem no seu disco, e eles ficam como estão: {}. Tire esses arquivos da cópia para atualizar.",
        blocked.join(", ")
    )))
}

/// Whether writing `path` would replace something that is not in `HEAD`, there or above it.
fn only_on_disk(git: &Git, tracked: &HashSet<String>, path: &str) -> bool {
    let found = |at: &str| git.root().join(at).symlink_metadata().ok();
    let above = path.match_indices('/').map(|(end, _)| &path[..end]);
    above
        .chain([path])
        .any(|at| found(at).is_some_and(|found| !found.is_dir()) && !tracked.contains(at))
        || (found(path).is_some_and(|found| found.is_dir())
            && !tracked.iter().any(|file| {
                file.strip_prefix(path)
                    .is_some_and(|rest| rest.starts_with('/'))
            }))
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

fn nul<'a>(paths: impl Iterator<Item = &'a String>) -> Vec<u8> {
    paths.flat_map(|path| path.bytes().chain([0])).collect()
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

/// The conflicts that are not resolved: the ones Git waits for, and text staged with its markers.
fn unresolved(git: &Git) -> AppResult<Vec<(Conflict, Sides)>> {
    if !merging(git)? {
        return Ok(Vec::new());
    }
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
                "2" => sides.task = entry,
                "3" => sides.base = entry,
                _ => {}
            }
        }
    }
    // What Git made by itself: only a text merge leaves markers there.
    let (_, merged) = git.merge_tree("HEAD", "MERGE_HEAD")?;
    let mut found = Vec::new();
    for (path, sides) in all {
        let kind = if sides.task.is_none() || sides.base.is_none() {
            ConflictKind::Choice
        } else if path.to_ascii_lowercase().ends_with(".fig") {
            ConflictKind::Fig
        } else {
            let made = git.ask(&[
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("{merged}:{path}"),
            ])?;
            let text = made.is_some()
                && marked(
                    git,
                    &git.run(&["cat-file", "blob", &format!("{merged}:{path}")])?,
                    &sides,
                )?;
            if text {
                ConflictKind::Text
            } else {
                ConflictKind::Choice
            }
        };
        // Staged by somebody else: the markers may be in the index, in the file, or in both.
        if sides.unmerged
            || (kind == ConflictKind::Text
                && (has_markers(git, &path, &sides)? || staged_markers(git, &path, &sides)?))
        {
            found.push((Conflict { path, kind }, sides));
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
    marked(git, &fs::read(file)?, sides)
}

/// Whether there is a conflict marker that neither side had by itself.
fn marked(git: &Git, content: &[u8], sides: &Sides) -> AppResult<bool> {
    let mut markers: HashSet<&[u8]> = lines(content).filter(|line| is_marker(line)).collect();
    for (_, object) in [&sides.task, &sides.base].into_iter().flatten() {
        if markers.is_empty() {
            break;
        }
        for line in lines(&git.run(&["cat-file", "blob", object])?) {
            markers.remove(line);
        }
    }
    Ok(!markers.is_empty())
}

fn lines(content: &[u8]) -> impl Iterator<Item = &[u8]> {
    content
        .split(|byte| *byte == b'\n')
        .map(|line| line.strip_suffix(b"\r").unwrap_or(line))
}

fn is_marker(line: &[u8]) -> bool {
    line == b"======="
        || [b'<', b'>'].into_iter().any(|mark| {
            let length = line.iter().take_while(|byte| **byte == mark).count();
            length >= 7 && matches!(line.get(length), None | Some(b' '))
        })
}

fn paths(output: &[u8]) -> AppResult<HashSet<String>> {
    output
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .map(|path| Ok(utf8(path)?.to_owned()))
        .collect()
}

fn utf8(bytes: &[u8]) -> AppResult<&str> {
    std::str::from_utf8(bytes)
        .map_err(|_| invalid("Há um arquivo com o nome fora do padrão UTF-8. Renomeie-o."))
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
            let left = update(&self.git(), &self.task()).unwrap();
            note_base(&self.store, &self.git(), &self.id).unwrap();
            left
        }

        fn go_back(&self, request: &str) -> AppResult<String> {
            go_back(&self.git(), &self.task(), request)
        }

        fn contains(&self, commit: &str) -> bool {
            let args = ["merge-base", "--is-ancestor", commit, "HEAD"];
            self.git().ask(&args).unwrap().is_some()
        }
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
        assert!(fix.update().is_empty());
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
        assert_eq!(fix.head(), head);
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
        assert!(choose(&fix.git(), "page.txt", Side::Edited).is_err());
        // Nor when somebody else staged it.
        fix.git().run(&["add", "page.txt"]).unwrap();
        let settled = settle(&fix.git(), &fix.task()).unwrap();
        assert_eq!(listed(&settled), [("page.txt", ConflictKind::Text)]);
        assert_eq!(fix.head(), ours);
        // Half resolved.
        write(&fix.copy, "page.txt", "ours\n=======\ntheirs\n");
        assert!(choose(&fix.git(), "page.txt", Side::Edited).is_err());

        write(&fix.copy, "page.txt", "both\n");
        choose(&fix.git(), "page.txt", Side::Edited).unwrap();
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
            assert!(choose(&fix.git(), path, Side::Base).is_err(), "{path}");
        }
        assert_eq!(fix.read("gone.txt"), "gone\n");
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
            assert!(choose(&fix.git(), "A.fig", Side::Edited).is_err());
            let (task, base) = fig_versions(&fix.git(), "A.fig").unwrap();
            assert_eq!(task.pages[0].children[0].name, "mine");
            assert_eq!(base.pages[0].children[0].name, "theirs");
            assert!(fig_versions(&fix.git(), "gone.txt").is_err());
            for path in ["A.fig", "gone.txt"] {
                choose(&fix.git(), path, side).unwrap();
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
        cancel_update(&fix.git()).unwrap();
        assert_eq!(fix.head(), ours);
        assert_eq!(fix.read("page.txt"), "ours\n");
        assert!(!fix.copy.join("theirs").exists());
        assert_eq!(fix.read("key.pem"), "mine\n");
        assert_eq!(fix.read(LOCAL), "SECRET=1\n");
        assert_eq!(fix.task().base.unwrap().commit, base);
        assert!(cancel_update(&fix.git()).is_err());
    }

    #[test]
    fn a_request_during_an_update_settles_what_it_resolved() {
        let fix = Fix::new();
        let (ours, theirs) = fix.diverge();
        let mut ws = WorkspaceState::empty();
        ws.target_repo_path = Some(fix.copy.clone());
        ws.task = Some(super::super::OpenTask {
            id: fix.id.clone(),
            title: "Login".into(),
            project_path: fix.project.root.clone(),
        });
        let mut state = ManagedAppState::for_tests(ws, None);
        state.tasks = Some((fix.store.base.clone(), fix.project.home.clone()));
        let state = Arc::new(state);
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
        settle(&fix.git(), &fix.task()).unwrap();
        note_base(&fix.store, &fix.git(), &fix.id).unwrap();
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
        let back = reload(&mut ws, || go_back(&git, &task, "r")).unwrap();
        assert_eq!(name_in(&copy.join("A.fig")), original);
        // The open document is the one on disk again, and the edit stayed in the branch.
        assert_eq!(ws.documents[0].pages[0].children[0].name, original);
        let saved = format!("{back}~1:A.fig");
        let bytes = git.run(&["cat-file", "blob", &saved]).unwrap();
        let edited = copy.join("saved.fig");
        fs::write(&edited, bytes).unwrap();
        assert_eq!(name_in(&edited), "Edited");
    }
}
