//! Ends a task: one commit in its base, in the folder of the project, or nothing at all, and then
//! its copy and its branch go away.

use super::{
    finish::{
        above, beneath, commit_of, commit_of_reference, delete_file, draft_of, draft_on, found_at,
        is_ancestor, left_behind, note_base, on_branch, save, unfinished, update,
    },
    local_files::{self, is_equal, Left, Lost},
    start::undo,
    switch,
    turn::current_branch,
    Store, Task, TaskState,
};
use crate::{
    design_systems::library_store,
    error::{AppError, AppResult},
    fs_atomic::create_file,
    workspace::{
        git::{
            changes::{
                self, between, copy_with_time, files_of, listed, Change, Changes, Entry, Kind,
            },
            setup::half_done,
            Git, Worktree,
        },
        WorkspaceState,
    },
};
use chrono::Utc;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fs,
    path::{Path, PathBuf},
};

const DIFF_LIMIT: usize = 512 * 1024;

/// What the person confirms before a task ends.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Review {
    pub files: Vec<Change>,
    /// Those of the files that are in no commit yet.
    pub pending: Vec<Change>,
    /// Changed by the task, and never in its result: not in a commit, or in one that Braid did
    /// not make. In none of the `files`.
    pub withheld: Vec<String>,
    /// Up to 512 KiB, cut at a line. Binary and withheld files only by name.
    pub diff: String,
    pub diff_cut: bool,
    pub base_advanced: bool,
    /// Why the task cannot be concluded now.
    pub blocker: Option<Blocker>,
    pub leftovers: Vec<Leftover>,
    /// Files of Braid outside Git that only the copy has like this. A conclusion takes them to the
    /// folder without a question, and a discard loses them.
    pub of_braid: Vec<String>,
    /// Folders of dependencies and builds that go away with the copy, by name.
    pub generated: BTreeSet<String>,
    pub revision: String,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Blocker {
    /// `None`: a detached `HEAD`.
    OtherBranch {
        current: Option<String>,
    },
    OtherWorktree {
        path: String,
    },
    Unfinished,
    FolderChanges {
        files: Vec<String>,
        /// Those that are not there, such as after a crash. In none of the `files`.
        missing: Vec<String>,
    },
    /// The files that the task would take to its base with a conflict still in them.
    Markers {
        files: Vec<String>,
    },
    BaseGone,
}

impl Blocker {
    fn refusal(&self, base: &str) -> AppError {
        invalid(&match self {
            Self::OtherBranch { current } => {
                let current = current.as_ref().map_or("com HEAD solto".into(), |name| {
                    format!("na branch “{name}”")
                });
                format!("A pasta do projeto está {current}. Volte para “{base}”, a base desta tarefa, e tente de novo.")
            }
            Self::OtherWorktree { path } => {
                format!("“{base}”, a base desta tarefa, está aberta em outra pasta: {path}. Troque de branch lá e tente de novo.")
            }
            Self::Unfinished => {
                "Há uma operação do Git pela metade na pasta do projeto. Termine ou cancele antes de concluir.".into()
            }
            Self::FolderChanges { files, missing } => folder_changed(files, missing),
            Self::Markers { files } => {
                format!("A tarefa ainda tem arquivos com marcas de conflito: {}. Resolva o conflito em cada um e tente de novo.", listed(files))
            }
            Self::BaseGone => {
                format!("A branch “{base}”, base desta tarefa, não existe mais no repositório ou não tem um commit em comum com a tarefa.")
            }
        })
    }
}

fn folder_changed(files: &[String], missing: &[String]) -> String {
    let mut text = "Nada mudou na pasta do projeto.".to_owned();
    if !files.is_empty() {
        text += &format!(
            " A tarefa trocaria ou apagaria estes arquivos, e só essa pasta tem a versão deles que está lá: {}. Guarde ou desfaça essas alterações e tente de novo.",
            listed(files)
        );
    }
    if !missing.is_empty() {
        text += &format!(
            " A tarefa muda estes arquivos, e eles não estão mais na pasta: {}. Traga cada um de volta com “git restore <arquivo>”, ou coloque o arquivo lá de novo, e tente de novo.",
            listed(missing)
        );
    }
    text
}

/// Nothing is at `path` or in its way: `git restore` would delete what is.
fn is_missing(root: &Path, path: &str) -> bool {
    let in_the_way = |at: &str| found_at(root, at).is_some_and(|found| !found.is_dir());
    found_at(root, path).is_none() && !above(path).any(in_the_way)
}

/// A file that is not in Git, and that the folder does not have equal.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Leftover {
    /// Ends in `/` for a folder.
    pub path: String,
    /// The folder has another one in its place, or in the place of a file in it.
    pub replaces: bool,
}

/// Those that the person chooses, by the name that is shown: a folder that Git ignores as a whole
/// is one, when there are too many in it.
fn shown(left: Vec<Left>) -> BTreeMap<String, Vec<Left>> {
    let asked: Vec<Left> = left.into_iter().filter(|left| !left.returns).collect();
    let mut inside: BTreeMap<String, usize> = BTreeMap::new();
    for folder in asked.iter().filter_map(|left| left.ignored.as_ref()) {
        *inside.entry(folder.clone()).or_default() += 1;
    }
    let mut shown: BTreeMap<String, Vec<Left>> = BTreeMap::new();
    for left in asked {
        let folder = left.ignored.as_ref().filter(|folder| inside[*folder] > 20);
        let name = folder.unwrap_or(&left.path).clone();
        shown.entry(name).or_default().push(left);
    }
    shown
}

fn named(shown: &BTreeMap<String, Vec<Left>>) -> Vec<Leftover> {
    let shown = shown.iter().map(|(path, inside)| Leftover {
        path: path.clone(),
        replaces: inside.iter().any(|left| left.replaces),
    });
    shown.collect()
}

/// Git in the folder of the project and, while it is there, in the copy.
struct Places {
    folder: Git,
    copy: Option<Git>,
}

impl Places {
    fn open(project: &Path, task: &Task) -> AppResult<Self> {
        Self::with(task, Git::open(project)?, Task::open_copy)
    }

    /// Refuses a folder that is not, or is no longer, a copy of this repository: what is in it is
    /// not known.
    fn with(
        task: &Task,
        folder: Git,
        open: impl FnOnce(&Task) -> AppResult<Git>,
    ) -> AppResult<Self> {
        let path = task.copy_path()?;
        let copy = match path.symlink_metadata() {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            found => {
                let listed = || AppResult::Ok(folder.worktrees()?.iter().any(|w| w.path == path));
                if !found?.is_dir() || !path.join(".git").is_file() || !listed()? {
                    return Err(invalid(&format!(
                        "A pasta da cópia não é mais uma cópia do repositório: {}. Guarde o que quiser em outro lugar, apague a pasta e tente de novo.",
                        path.display()
                    )));
                }
                Some(open(task)?)
            }
        };
        // The two sides leave out the same files.
        let folder = task.keep_local(folder);
        Ok(Self { folder, copy })
    }
}

pub(crate) fn review(project: &Path, task: &Task) -> AppResult<Review> {
    review_in(&Places::open(project, task)?, task)
}

/// Changes nothing.
fn review_in(places: &Places, task: &Task) -> AppResult<Review> {
    let Places { folder, copy } = places;
    let mut review = Review::default();
    // Everything that the person sees and that the action uses.
    let mut seen = vec![format!("{}", task.state as u8)];
    let branch = commit_of_reference(folder, &reference_of(task)?)?;
    seen.push(format!("{branch:?}"));
    let (changes, taken) = changes_of(places, task)?;
    if let Some(copy) = copy {
        let lost = local_files::left(copy, &changes, folder.root(), task.state)?;
        review.generated = lost.generated;
        let returning = lost.files.iter().filter(|left| left.returns);
        review.of_braid = returning.map(|left| left.path.clone()).collect();
        seen.extend(review.of_braid.iter().cloned());
        review.leftovers = named(&shown(lost.files));
        // Not what is in them: a log that grows is still the same one.
        let leftovers = review.leftovers.iter();
        seen.extend(leftovers.map(|left| format!("{}\0{}", left.path, left.replaces)));
        // Of a finished task, only what is not in Git can be lost.
        if task.state != TaskState::Done {
            on_branch(copy, task)?;
            seen.push(format!("{}", unfinished(copy)?));
        }
    }
    if task.state != TaskState::Done {
        (review.pending, review.withheld) = (changes.files, changes.withheld);
        if let Some(taken) = taken {
            compare(places, task, &taken, &mut review, &mut seen)?;
        }
    }
    seen.extend(review.withheld.iter().cloned());
    seen.push(format!("{:?}", review.blocker));
    review.revision = Sha256::digest(seen.join("\0\0"))
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(review)
}

/// What is pending in the copy, and what the task takes to its base. The files that it does not
/// take are among the withheld ones also when they are in a commit, where Git shows nothing. The
/// others are not, where the folder has them equal: nothing is lost with those.
fn changes_of(places: &Places, task: &Task) -> AppResult<(Changes, Option<Taken>)> {
    let mut changes = Changes {
        files: Vec::new(),
        withheld: Vec::new(),
    };
    let content = if let Some(copy) = &places.copy {
        changes = changes::pending(copy)?;
        let equal = |path: &String| is_equal(copy.root(), places.folder.root(), path);
        changes.withheld.retain(|path| !equal(path));
        Some(draft_of(copy, &changes)?)
    } else {
        commit_of_reference(&places.folder, &reference_of(task)?)?
    };
    let taken = content.map(|content| taken(&places.folder, task, content));
    let taken = taken.transpose()?;
    if let Some(taken) = &taken {
        let names: BTreeSet<String> = changes
            .withheld
            .into_iter()
            // A repository that is in a commit has no `/` when it is pending again.
            .filter(|path| !taken.withheld.contains(&format!("{path}/")))
            .chain(taken.withheld.iter().cloned())
            .collect();
        changes.withheld = names.into_iter().collect();
    }
    Ok((changes, taken))
}

/// What the commit `content` of a task takes to its base: from the tree `from` to the tree `to`.
struct Taken {
    content: String,
    /// The commit of the base, and the tree of the two. `None` when the base is gone.
    merged: Option<(String, String)>,
    from: String,
    to: String,
    /// What the task changes and does not take.
    withheld: Vec<String>,
}

fn taken(git: &Git, task: &Task, content: String) -> AppResult<Taken> {
    let base = task.base.as_ref();
    let base = base.ok_or_else(|| invalid("Esta tarefa não tem uma base."))?;
    let tip = commit_of_reference(git, &format!("refs/heads/{}", base.branch))?;
    let fork = match &tip {
        // Without a common commit, the branch only has the name of the base.
        Some(tip) => git.ask(&["merge-base", tip, &content])?,
        None => None,
    };
    let (Some(tip), Some(fork)) = (tip, fork) else {
        let known = commit_of(git, &base.commit)?;
        let from = known.unwrap_or_else(|| content.clone());
        let (to, withheld) = keep_base(git, &from, &content)?;
        return Ok(Taken {
            content,
            merged: None,
            from,
            to,
            withheld,
        });
    };
    let fork = String::from_utf8_lossy(&fork).trim_end().to_owned();
    let apart = set_apart(git, &fork, &content, &tip)?;
    let (clean, merged, _) = git.merge_tree(&apart.commit, &tip)?;
    let mut withheld: Vec<String> = apart.files.into_keys().collect();
    // Also what the base put in a withheld place, such as a file that it renamed.
    let (merged, others) = keep_base(git, &tip, &merged)?;
    withheld.extend(others);
    let (from, to) = if clean {
        (tip.clone(), merged.clone())
    } else {
        let (to, _) = keep_base(git, &fork, &content)?;
        (fork, to)
    };
    Ok(Taken {
        content,
        merged: Some((tip, merged)),
        from,
        to,
        withheld,
    })
}

/// A commit of a task as Braid merges it with the base.
pub(super) struct Apart {
    pub commit: String,
    /// The files that it does not have as the task does, in the versions of `withheld_between`.
    pub files: BTreeMap<String, String>,
}

/// The commit `content` of a task without what the task changed since `fork` in the files that
/// Braid withholds, unless `tip`, of the base, has the same. Every merge starts from it: Git has
/// nothing to take to another name, which may be an ordinary one, and nobody has to choose a side.
pub(super) fn set_apart(git: &Git, fork: &str, content: &str, tip: &str) -> AppResult<Apart> {
    let mut own = changes::withheld_between(git, fork, content)?;
    let differs = changes::withheld_between(git, tip, content)?;
    own.retain(|path, _| differs.contains_key(path));
    let (tree, files) = with_versions(git, fork, content, own)?;
    let commit = if files.is_empty() {
        content.to_owned()
    } else {
        draft_on(git, &tree, content)?
    };
    Ok(Apart { commit, files })
}

/// The tree that a conclusion of `result` makes in `base`, and the files that stay in it as in the
/// base: those that Braid withholds, whoever committed them.
fn keep_base(git: &Git, base: &str, result: &str) -> AppResult<(String, Vec<String>)> {
    let withheld = changes::withheld_between(git, base, result)?;
    let (tree, kept) = with_versions(git, base, result, withheld)?;
    Ok((tree, kept.into_keys().collect()))
}

/// The tree of `result` with these files as in `base`, and the ones that could go back.
fn with_versions(
    git: &Git,
    base: &str,
    result: &str,
    mut kept: BTreeMap<String, String>,
) -> AppResult<(String, BTreeMap<String, String>)> {
    if kept.is_empty() {
        return Ok((tree_of(git, result)?, kept));
    }
    let others: BTreeSet<String> = between(git, base, result)?
        .into_iter()
        .filter(|change| change.kind != Kind::Deleted)
        .map(|change| change.path)
        .filter(|path| !kept.contains_key(path) && !kept.contains_key(&format!("{path}/")))
        .collect();
    // Git would delete, without a word, a file of the task where one of these has to be.
    kept.retain(|path, _| {
        let inside = format!("{path}/");
        let mut beneath = others.range(inside.clone()..);
        !above(path).any(|at| others.contains(at))
            && !beneath.next().is_some_and(|at| at.starts_with(&inside))
    });
    let folder = tempfile::tempdir()?;
    let index = folder.path().join("index");
    git.run_with(&["read-tree", result], b"", Some(&index))?;
    changes::set_versions(git, &kept, Some(&index))?;
    let tree = git.run_with(&["write-tree"], b"", Some(&index))?;
    let tree = String::from_utf8_lossy(&tree).trim_end().to_owned();
    Ok((tree, kept))
}

/// The files that the branch of the task has in commits since `before`, and that its conclusion
/// will leave out.
pub(super) fn left_out(git: &Git, task: &Task, before: &str) -> AppResult<Vec<String>> {
    let branch = reference_of(task)?;
    let committed = changes::withheld_between(git, before, &branch)?;
    if committed.is_empty() {
        return Ok(Vec::new());
    }
    // Without the versions that came from the base.
    let mut names = taken(git, task, branch)?.withheld;
    names.retain(|path| committed.contains_key(path));
    Ok(names)
}

/// The files that the branch of the task has with conflict markers since `before`, and that stop
/// its conclusion.
pub(super) fn marked_since(git: &Git, task: &Task, before: &str) -> AppResult<Vec<String>> {
    let Taken { from, to, .. } = taken(git, task, reference_of(task)?)?;
    changes::marked_between(git, &between(git, &from, &to)?, &to, &[&from, before])
}

/// What the task changes in its base, and what stops it from going there.
fn compare(
    places: &Places,
    task: &Task,
    taken: &Taken,
    review: &mut Review,
    seen: &mut Vec<String>,
) -> AppResult<()> {
    let git = &places.folder;
    let Taken { content, .. } = taken;
    let tip = taken.merged.as_ref().map(|(tip, _)| tip);
    seen.push(format!("{tip:?} {}", tree_of(git, content)?));
    if let (Some((tip, merged)), Some(base)) = (&taken.merged, &task.base) {
        review.base_advanced = !is_ancestor(git, tip, content)?
            && tree_of(git, tip)? != keep_base(git, tip, content)?.0;
        review.blocker = blocker(git, &base.branch)?;
        if review.blocker.is_none() {
            let plan = Plan::new(git, task, tip, merged)?;
            seen.push(plan.stamp());
            review.blocker = plan.blocker;
        }
    } else {
        review.blocker = Some(Blocker::BaseGone);
    }
    review.files = between(git, &taken.from, &taken.to)?;
    let files = &review.files;
    if review.blocker.is_none() {
        let marked = changes::marked_between(git, files, &taken.to, &[&taken.from])?;
        review.blocker = (!marked.is_empty()).then_some(Blocker::Markers { files: marked });
    }
    let in_files = |path: &String| files.iter().any(|change| change.path == *path);
    review.withheld.retain(|path| !in_files(path));
    (review.diff, review.diff_cut) = diff(places, task, &taken.from, &taken.to, files)?;
    Ok(())
}

fn tree_of(git: &Git, commit: &str) -> AppResult<String> {
    git.text(&["rev-parse", &format!("{commit}^{{tree}}")])
}

fn blocker(git: &Git, base: &str) -> AppResult<Option<Blocker>> {
    let reference = format!("refs/heads/{base}");
    let elsewhere = git
        .worktrees()?
        .into_iter()
        .find(|at| at.branch == reference && at.path != git.root() && !at.gone);
    if let Some(at) = elsewhere {
        let path = at.path.display().to_string();
        return Ok(Some(Blocker::OtherWorktree { path }));
    }
    let current = current_branch(git)?;
    if current.as_deref() != Some(base) {
        return Ok(Some(Blocker::OtherBranch { current }));
    }
    Ok(half_done(git)?.then_some(Blocker::Unfinished))
}

/// The second answer is whether it was cut.
fn diff(
    places: &Places,
    task: &Task,
    from: &str,
    to: &str,
    files: &[Change],
) -> AppResult<(String, bool)> {
    // One of them is in the result only when it gives its place to a file of the task, or is a
    // `.npmrc` that no longer has a credential.
    let root = places.copy.as_ref().unwrap_or(&places.folder).root();
    let hidden: Vec<String> = files
        .iter()
        .map(|change| &change.path)
        // The version on disk does not tell what is in the two of the diff.
        .filter(|path| {
            path.to_lowercase().ends_with(".npmrc")
                || changes::withheld(root, path)
                || task.local_files.contains_key(*path)
        })
        .map(|path| format!(":(exclude,literal){path}"))
        .collect();
    let mut args = vec!["-c", "core.quotePath=false", "diff", "--no-color", from, to];
    args.extend(["--", "."]);
    args.extend(hidden.iter().map(String::as_str));
    let mut diff = String::from_utf8_lossy(&places.folder.run(&args)?).into_owned();
    let cut = diff.len() > DIFF_LIMIT;
    if cut {
        let kept = &diff.as_bytes()[..DIFF_LIMIT];
        let end = kept.iter().rposition(|byte| *byte == b'\n');
        diff.truncate(end.map_or(0, |end| end + 1));
    }
    Ok((diff, cut))
}

/// A file that the result changes or that is in its way, with its versions: `None` is no file.
struct File {
    base: Option<Entry>,
    result: Option<Entry>,
    /// On disk and in the index of the folder.
    now: Option<Entry>,
    staged: Option<Entry>,
}

impl File {
    fn as_in_base(&self) -> bool {
        self.now == self.base && self.staged == self.base
    }

    /// The line of `update-index --index-info` that leaves the version of the base in the index.
    fn line(&self, path: &str) -> String {
        match &self.base {
            Some((mode, object)) => format!("{mode} {object}\t{path}\0"),
            // Mode 0 takes the path out. Git wants an object there too.
            None => {
                let any = self.result.as_ref().or(self.now.as_ref());
                let any = any.or(self.staged.as_ref());
                let object = any.map_or("", |(_, object)| object);
                format!("0 {object}\t{path}\0")
            }
        }
    }
}

/// What the folder has in place of the files that the result changes.
struct Plan {
    files: BTreeMap<String, File>,
    /// Names the ones that Git would write over or delete, and that only the folder has.
    blocker: Option<Blocker>,
}

impl Plan {
    fn new(git: &Git, task: &Task, base: &str, result: &str) -> AppResult<Self> {
        let paths: HashSet<String> = between(git, base, result)?
            .into_iter()
            .map(|change| change.path)
            .collect();
        let index = changes::staged(git)?;
        // Only on disk, and only in the index: in a folder that becomes a file, or the reverse.
        let mut in_the_way = BTreeSet::new();
        for path in &paths {
            in_the_way.extend(beneath(git, &paths, &HashSet::new(), path)?);
            let inside = format!("{path}/");
            let staged = index.range(inside.clone()..).map(|(staged, _)| staged);
            in_the_way.extend(staged.take_while(|at| at.starts_with(&inside)).cloned());
            let above = above(path).filter(|at| index.contains_key(*at));
            in_the_way.extend(above.map(str::to_owned));
        }
        // The others are compared by themselves.
        in_the_way.retain(|path| !paths.contains(path));
        let mut now = on_disk(git, paths.iter().chain(&in_the_way))?;
        let (mut base, mut result) = (files_of(git, base)?, files_of(git, result)?);
        // `task.json` is a file: nothing of it goes to Git unchecked.
        let carried = match &task.carried {
            Some(carried) => commit_of(git, carried)?,
            None => None,
        };
        let carried = carried.map(|commit| files_of(git, &commit)).transpose()?;
        let of_braid = task.copy.as_deref().map(local_files::taken_of_braid);
        let of_braid = of_braid.unwrap_or_default();
        // The person never touched this file of Braid, which is not in Git, but the task did.
        let as_taken = |path: &String| {
            let file = git.root().join(path);
            of_braid.get(path).is_some_and(|taken| {
                found_at(git.root(), path).is_some_and(|found| found.is_file())
                    && local_files::digest(&file).is_ok_and(|now| now == *taken)
            })
        };
        // What `git add -N` puts in the index: there is nothing in it to lose.
        let empty = git.text(&["hash-object", "-t", "blob", "--stdin"])?;
        let mut files = BTreeMap::new();
        let (mut blocked, mut missing) = (BTreeSet::new(), BTreeSet::new());
        for path in paths.iter().chain(&in_the_way) {
            let file = File {
                base: base.remove(path),
                result: result.remove(path),
                now: now.remove(path),
                staged: index.get(path).cloned(),
            };
            // `None` in it: the person had deleted the file.
            let carried = carried.as_ref().map(|files| files.get(path));
            let known = |version: &Option<Entry>| {
                *version == file.base
                    || *version == file.result
                    || carried.is_some_and(|carried| carried == version.as_ref())
            };
            let nothing = matches!(&file.staged, Some((_, object)) if *object == empty);
            // Such as the folder of another repository, which is no file.
            let other = in_the_way.contains(path) && carried.flatten().is_none();
            let on_disk = known(&file.now) || as_taken(path);
            if !on_disk && is_missing(git.root(), path) {
                missing.insert(path.clone());
            } else if other || !on_disk || !(known(&file.staged) || nothing) {
                blocked.insert(path.clone());
            }
            files.insert(path.clone(), file);
        }
        let any = !(blocked.is_empty() && missing.is_empty());
        let blocker = any.then(|| Blocker::FolderChanges {
            files: blocked.into_iter().collect(),
            missing: missing.into_iter().collect(),
        });
        Ok(Self { files, blocker })
    }

    fn stamp(&self) -> String {
        let files = self.files.iter();
        let files = files.map(|(path, file)| format!("{path} {:?} {:?}", file.now, file.staged));
        files.collect::<Vec<_>>().join("\0")
    }

    fn aside(&self) -> impl Iterator<Item = (&String, &File)> {
        self.files.iter().filter(|(_, file)| !file.as_in_base())
    }

    /// Advances the branch of the folder to `commit`. A failure leaves the folder as it was, or
    /// says what is not.
    fn apply(&self, git: &Git, commit: &str, base: &str, branch: &str) -> AppResult<()> {
        let kept = self.keep(git)?;
        let at = At {
            branch: base,
            commit: &git.text(&["rev-parse", &format!("{commit}^")])?,
        };
        let saved = tempfile::tempdir()?;
        let saved = saved.path().join("index");
        if self.set_index_aside(git, &at, &saved).is_err() {
            return Err(at.stopped(git, branch, &[], true));
        }
        let folders: Vec<&String> = self
            .aside()
            .map(|(path, _)| path)
            .filter(|path| is_folder(git, path))
            .collect();
        // Git moves the branch last.
        let advanced = self
            .take_out(git, &kept)
            .and_then(|()| self.advance(git, commit));
        if advanced.is_ok() || git.head().is_ok_and(|head| head == commit) {
            return Ok(());
        }
        let (left, index_back) = self.put_back(git, &at, &saved, &kept);
        for path in folders {
            if found_at(git.root(), path).is_none() {
                let _ = fs::create_dir_all(git.root().join(path));
            }
        }
        Err(at.stopped(git, branch, &left, index_back))
    }

    /// What the files are, read before anything changes. Refuses when one of them was saved since
    /// it was compared.
    fn keep(&self, git: &Git) -> AppResult<BTreeMap<&String, Kept>> {
        let mut kept = BTreeMap::new();
        for (path, _) in self.files.iter().filter(|(_, file)| file.now.is_some()) {
            // One that is gone shows below.
            if let Ok(file) = Kept::read(&git.root().join(path)) {
                kept.insert(path, file);
            }
        }
        let now = on_disk(git, self.files.keys())?;
        let saved = self.files.iter().filter(|(path, file)| {
            now.get(*path) != file.now.as_ref() || kept.contains_key(path) != file.now.is_some()
        });
        let saved = saved.map(|(path, _)| path.clone());
        let (missing, saved): (Vec<_>, Vec<_>) =
            saved.partition(|path| is_missing(git.root(), path));
        if saved.is_empty() && missing.is_empty() {
            return Ok(kept);
        }
        Err(invalid(&folder_changed(&saved, &missing)))
    }

    /// Git refuses to write over the files that are not as in the base: they become so, first in
    /// the index, which goes to `saved` as it was.
    fn set_index_aside(&self, git: &Git, at: &At, saved: &Path) -> AppResult<()> {
        change_index(git, at, |index, lock| {
            copy_with_time(fs::File::open(index)?, saved)?;
            copy_with_time(fs::File::open(index)?, lock)?;
            let lines: String = self.aside().map(|(path, file)| file.line(path)).collect();
            let args = ["update-index", "-z", "--index-info"];
            git.run_with(&args, lines.as_bytes(), Some(lock)).map(drop)
        })
    }

    /// Deletes the files that are not as in the base, and an empty folder in the place of one.
    fn take_out(&self, git: &Git, kept: &BTreeMap<&String, Kept>) -> AppResult<()> {
        for (path, _) in self.aside() {
            // Right before it goes away, since an editor may save at any time.
            if Kept::read(&git.root().join(path)).ok().as_ref() != kept.get(path) {
                return Err(old());
            }
            delete_file(git.root(), path)?;
        }
        for (path, _) in self.aside().filter(|(path, _)| is_folder(git, path)) {
            // One with something in it stays, and Git refuses it.
            let _ = fs::remove_dir(git.root().join(path));
        }
        Ok(())
    }

    fn advance(&self, git: &Git, commit: &str) -> AppResult<()> {
        let in_base = self.aside().filter(|(_, file)| file.base.is_some());
        let in_base = changes::nul(in_base.map(|(path, _)| path));
        // Unlike `git restore`, it refuses to write over a file that was saved meanwhile.
        let args = ["checkout-index", "-u", "-z", "--stdin"];
        git.run_with(&args, &in_base, None)?;
        let args = [
            "merge",
            "--quiet",
            "--ff-only",
            "--no-overwrite-ignore",
            commit,
        ];
        git.run(&args).map(drop)
    }

    /// Answers the files that are not as they were, and whether the index is.
    fn put_back(
        &self,
        git: &Git,
        at: &At,
        saved: &Path,
        kept: &BTreeMap<&String, Kept>,
    ) -> (Vec<String>, bool) {
        // First, because it tells Git how to read the files.
        let index_back = change_index(git, at, |_, lock| {
            Ok(copy_with_time(fs::File::open(saved)?, lock)?)
        });
        // Read before Git compares them: one that is not the same later was saved meanwhile too.
        let read = |path: &String| Kept::read(&git.root().join(path)).ok();
        let seen: BTreeMap<_, _> = self.files.keys().map(|path| (path, read(path))).collect();
        let delete =
            |path: &String| read(path) == seen[path] && delete_file(git.root(), path).is_ok();
        let now = on_disk(git, self.files.keys()).ok();
        // Anything but what this or Git left there was written meanwhile, and stays.
        let moved: Vec<(&String, &File)> = self
            .files
            .iter()
            .filter(|(path, file)| {
                let Some(now) = &now else {
                    return found_at(git.root(), path).is_none();
                };
                let now = now.get(*path).cloned();
                now != file.now && (now.is_none() || now == file.base || now == file.result)
            })
            .collect();
        for (path, _) in moved.iter().filter(|(_, file)| file.now.is_none()) {
            delete(path);
        }
        for (path, _) in moved {
            if let Some(kept) = kept.get(path).filter(|_| delete(path)) {
                let _ = kept.write(&git.root().join(path));
            }
        }
        let left = match on_disk(git, self.files.keys()) {
            Ok(now) => {
                let files = self.files.iter();
                let left = files.filter(|(path, file)| now.get(*path) != file.now.as_ref());
                left.map(|(path, _)| path.clone()).collect()
            }
            Err(_) => self.files.keys().cloned().collect(),
        };
        (left, index_back.is_ok())
    }
}

/// Where the folder has to stay until the conclusion moves it.
struct At<'a> {
    /// The base.
    branch: &'a str,
    commit: &'a str,
}

impl At<'_> {
    fn is_there(&self, git: &Git) -> AppResult<bool> {
        Ok(current_branch(git)?.as_deref() == Some(self.branch) && git.head()? == self.commit)
    }

    /// Why the branch did not advance. `left` are the files that are not as they were.
    fn stopped(&self, git: &Git, branch: &str, left: &[String], index_back: bool) -> AppError {
        let base = self.branch;
        let moved = self.is_there(git).is_ok_and(|there| !there);
        let mut text = if moved {
            format!("Outro programa mudou a branch ou fez um commit na pasta do projeto durante a conclusão, e “{base}” não recebeu a tarefa.")
        } else {
            format!("O Git não conseguiu avançar a branch “{base}”.")
        };
        if !left.is_empty() {
            text += &format!(
                " Estes arquivos da pasta do projeto não ficaram como estavam: {}. A versão da tarefa está na branch “{branch}”. Confira os arquivos antes de concluir de novo.",
                listed(left)
            );
        } else if moved {
            text += " Seus arquivos estão como antes. Confira a tarefa de novo.";
        }
        if !moved && !index_back {
            text += " O que estava preparado para o próximo commit (“git add”) pode ter mudado. Confira com “git status”.";
        } else if !moved && left.is_empty() {
            text += " Nada mudou na pasta do projeto. Feche outros programas que usem o Git nela e tente de novo.";
        }
        invalid(&text)
    }
}

/// Lets `change` make the next index in the second path, from the one in the first. It is the lock
/// of Git itself, so that no other program changes the index or commits it meanwhile. Only while
/// the folder is still `at` the base: the index of another commit is not ours.
fn change_index(
    git: &Git,
    at: &At,
    change: impl FnOnce(&Path, &Path) -> AppResult<()>,
) -> AppResult<()> {
    let (index, lock) = (git.git_path("index")?, git.git_path("index.lock")?);
    let mut create = fs::OpenOptions::new();
    drop(create.write(true).create_new(true).open(&lock)?);
    let changed = at.is_there(git).and_then(|there| {
        if !there {
            return Err(old());
        }
        change(&index, &lock)?;
        Ok(fs::rename(&lock, &index)?)
    });
    if changed.is_err() {
        let _ = fs::remove_file(&lock);
    }
    changed
}

fn is_folder(git: &Git, path: &str) -> bool {
    found_at(git.root(), path).is_some_and(|found| found.is_dir())
}

/// What is a file now, among `paths`.
fn on_disk<'a>(
    git: &Git,
    paths: impl Iterator<Item = &'a String>,
) -> AppResult<BTreeMap<String, Entry>> {
    let there = |path: &&String| found_at(git.root(), path).is_some_and(|at| !at.is_dir());
    changes::on_disk(git, &paths.filter(there).cloned().collect())
}

/// A file of the folder, in memory.
#[derive(PartialEq)]
enum Kept {
    File(Vec<u8>, fs::Permissions),
    Link(PathBuf),
}

impl Kept {
    fn read(file: &Path) -> AppResult<Self> {
        let found = file.symlink_metadata()?;
        Ok(if found.is_symlink() {
            Self::Link(fs::read_link(file)?)
        } else {
            Self::File(fs::read(file)?, found.permissions())
        })
    }

    /// Whatever is at `file` stays, and is an error.
    fn write(&self, file: &Path) -> AppResult<()> {
        if let Some(folder) = file.parent() {
            fs::create_dir_all(folder)?;
        }
        match self {
            Self::File(content, permissions) => {
                create_file(file, content)?;
                fs::set_permissions(file, permissions.clone())?;
            }
            Self::Link(target) => {
                #[cfg(unix)]
                std::os::unix::fs::symlink(target, file)?;
                #[cfg(windows)]
                std::os::windows::fs::symlink_file(target, file)?;
            }
        }
        Ok(())
    }
}

/// One commit in the base, in the folder of the project. The copy stays for `clean_up`. Again on a
/// task that is done, it only checks the review. The second answer is the warning of the update.
pub(crate) fn conclude(
    store: &Store,
    task: Task,
    revision: &str,
) -> AppResult<(Task, Option<String>)> {
    if task.state == TaskState::Done && task.copy.is_none() {
        return Ok((task, None));
    }
    conclude_in(&Places::open(&task.project, &task)?, store, task, revision)
}

fn conclude_in(
    places: &Places,
    store: &Store,
    task: Task,
    revision: &str,
) -> AppResult<(Task, Option<String>)> {
    let (_, branch) = own(store, &task)?;
    if !matches!(task.state, TaskState::Active | TaskState::Done) {
        return Err(invalid("Só uma tarefa em andamento pode ser concluída."));
    }
    let review = review_in(places, &task)?;
    check(&review, revision)?;
    if task.state == TaskState::Done {
        return Ok((task, None));
    }
    let folder = &places.folder;
    let copy = places.copy.as_ref().ok_or_else(|| {
        invalid("A cópia desta tarefa foi apagada. Abra a tarefa de novo para recriá-la antes de concluir.")
    })?;
    if unfinished(copy)? {
        return Err(invalid(
            "Há uma atualização em andamento. Resolva os conflitos ou cancele a atualização antes de concluir.",
        ));
    }
    let base = task.base.as_ref().map_or("", |base| &base.branch);
    if let Some(blocker) = &review.blocker {
        return Err(blocker.refusal(base));
    }
    let mut moved = None;
    if review.base_advanced {
        let since = copy.head()?;
        let left = update(copy, &task)?;
        note_base(store, copy, &task.id, &since)?;
        if !left.is_empty() {
            let names: Vec<&str> = left.iter().map(|conflict| conflict.path.as_str()).collect();
            return Err(invalid(&format!(
                "“{base}” mudou, e estes arquivos ficaram em conflito com a tarefa: {}. Resolva os conflitos e conclua de novo.",
                listed(&names)
            )));
        }
        moved = left_behind(copy, &since);
    } else {
        save(copy, &task, "Save manual edits")?;
    }
    let tip = copy.head()?;
    let parent = commit_of_reference(folder, &format!("refs/heads/{base}"))?;
    let parent = parent.ok_or_else(|| Blocker::BaseGone.refusal(base))?;
    let (tree, _) = keep_base(folder, &parent, &tip)?;
    // Nothing to bring, or a conclusion that stopped right after its commit.
    let result = if tree_of(folder, &parent)? == tree {
        parent
    } else {
        // Again, with what the branch has now: the update may have taken a while.
        if let Some(blocker) = blocker(folder, base)? {
            return Err(blocker.refusal(base));
        }
        if !is_ancestor(folder, &parent, &tip)? {
            return Err(invalid(&format!(
                "“{base}” mudou de novo enquanto a tarefa era atualizada. Conclua de novo."
            )));
        }
        let plan = Plan::new(folder, &task, &parent, &tree)?;
        if let Some(blocker) = &plan.blocker {
            return Err(blocker.refusal(base));
        }
        let args = ["commit-tree", &tree, "-p", &parent, "-m", &task.title];
        let commit = folder.text(&args)?;
        plan.apply(folder, &commit, base, branch)?;
        commit
    };
    let done = store.change(&task.id, |task| {
        task.state = TaskState::Done;
        task.result = Some(result);
        task.files = review.files;
        task.tip = Some(tip);
        task.updated_at = Utc::now();
    });
    let done = done.map_err(|error| {
        invalid(&format!(
            "O resultado já está em “{base}”, mas a tarefa não foi marcada como concluída. Conclua de novo. {error}"
        ))
    })?;
    Ok((done, moved))
}

/// Marks the task as discarded. A draft goes away with whatever a crash left of its start; of the
/// others, the copy stays for `clean_up`. Only a draft goes without the `revision` of a review.
pub(crate) fn discard(store: &Store, task: Task, revision: &str) -> AppResult<Task> {
    match task.state {
        TaskState::Draft => discard_draft(store, &task, || Git::open(&task.project)),
        TaskState::Discarded if task.copy.is_none() => Ok(task),
        _ => discard_in(&Places::open(&task.project, &task)?, store, task, revision),
    }
}

fn discard_in(places: &Places, store: &Store, task: Task, revision: &str) -> AppResult<Task> {
    own(store, &task)?;
    if !matches!(task.state, TaskState::Active | TaskState::Discarded) {
        return Err(invalid("Só uma tarefa em andamento pode ser descartada."));
    }
    check(&review_in(places, &task)?, revision)?;
    let tip = commit_of_reference(&places.folder, &reference_of(&task)?)?;
    store.change(&task.id, |task| {
        task.state = TaskState::Discarded;
        task.tip = tip;
        task.updated_at = Utc::now();
    })
}

fn discard_draft(
    store: &Store,
    task: &Task,
    open: impl FnOnce() -> AppResult<Git>,
) -> AppResult<Task> {
    let mut left = Vec::new();
    for entry in fs::read_dir(store.folder(&task.id)?)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            left.push(entry.path());
        }
    }
    let git = if left.is_empty() { None } else { open().ok() };
    let listed = git
        .as_ref()
        .map(Git::worktrees)
        .transpose()?
        .unwrap_or_default();
    for path in left {
        let of_this = |at: &&Worktree| at.path == path && is_own(&task.id, &at.branch);
        match (&git, listed.iter().find(of_this)) {
            (Some(git), Some(at)) => undo(git, &path, &at.branch, &at.head),
            _ => fs::remove_dir_all(&path)?,
        }
        if path.symlink_metadata().is_ok() {
            return Err(invalid(&format!(
                "Não foi possível apagar o que ficou desta tarefa em {}.",
                path.display()
            )));
        }
    }
    store.change(&task.id, |task| {
        task.state = TaskState::Discarded;
        task.updated_at = Utc::now();
    })
}

/// Takes to the project the origins of the components that a concluded task installed.
pub(crate) fn take_origins(store: &Store, task: &Task) -> AppResult<()> {
    match store.base.parent() {
        Some(data) if task.state == TaskState::Done => {
            library_store::merge_origins(data, &task.project, &store.folder(&task.id)?)
        }
        _ => Ok(()),
    }
}

/// What goes away with the copy and is not in the folder, by name. Refuses a `keep` that is not
/// part of it, or that cannot be copied.
pub(crate) fn leftovers(task: &Task, keep: &[String]) -> AppResult<Vec<Leftover>> {
    if task.copy.is_none() {
        return Ok(Vec::new());
    }
    leftovers_in(&Places::open(&task.project, task)?, task, keep)
}

fn leftovers_in(places: &Places, task: &Task, keep: &[String]) -> AppResult<Vec<Leftover>> {
    let Places { folder, copy } = places;
    let lost = match copy {
        Some(copy) => {
            let (changes, _) = changes_of(places, task)?;
            local_files::left(copy, &changes, folder.root(), task.state)?
        }
        None => Lost::default(),
    };
    let shown = shown(lost.files);
    if !keep.iter().all(|path| shown.contains_key(path)) {
        return Err(old());
    }
    if let Some(copy) = copy {
        local_files::check_back(copy.root(), folder.root(), &chosen(&shown, keep))?;
    }
    Ok(named(&shown))
}

/// The files of `keep`, which has names as the person sees them.
fn chosen(shown: &BTreeMap<String, Vec<Left>>, keep: &[String]) -> Vec<String> {
    let files = keep.iter().flat_map(|path| match shown.get(path) {
        Some(inside) => inside.iter().map(|left| left.path.clone()).collect(),
        None => vec![path.clone()],
    });
    files.collect()
}

/// Runs `conclude` with the documents of the open folder saved, and reads them again: the result
/// changes files of the project, and the update files of the copy. After the conclusion, a failure
/// to read is only a warning, in the second answer with the one of `conclude`.
pub(crate) fn with_documents(
    ws: &mut WorkspaceState,
    task: &Task,
    conclude: impl FnOnce() -> AppResult<(Task, Option<String>)>,
) -> AppResult<(Task, Vec<String>)> {
    // Also those that were opened by hand while a task is open.
    switch::check_saved(ws, &task.project)?;
    if ws.task.as_ref().is_some_and(|open| open.id != task.id) {
        let (done, warning) = conclude()?;
        return Ok((done, Vec::from_iter(warning)));
    }
    let mut done = None;
    let read = switch::reload(ws, "concluir a tarefa", || {
        done = Some(conclude()?);
        Ok(())
    });
    let Some((done, warning)) = done else {
        return Err(read.expect_err("`reload` runs `conclude` or fails"));
    };
    let of_read = match read {
        Ok(((), warning)) => warning,
        // With the task open, the folder of the project opens next, and all of it is read then.
        Err(error) => ws.task.is_none().then(|| {
            format!("O resultado está na pasta do projeto, mas os documentos abertos não foram lidos de novo. {error}")
        }),
    };
    Ok((done, warning.into_iter().chain(of_read).collect()))
}

/// Takes `keep` to the folder, and of a concluded task also the files of Braid, and then removes
/// the copy and the branch. Only for a finished task that is not open.
pub(crate) fn clean_up(store: &Store, task: Task, keep: &[String]) -> AppResult<Task> {
    if task.copy.is_none() {
        return Ok(task);
    }
    clean_up_in(&Places::open(&task.project, &task)?, store, task, keep)
}

fn clean_up_in(places: &Places, store: &Store, task: Task, keep: &[String]) -> AppResult<Task> {
    let (path, branch) = own(store, &task)?;
    if !matches!(task.state, TaskState::Done | TaskState::Discarded) {
        return Err(invalid(
            "Só a cópia de uma tarefa que terminou pode ser removida.",
        ));
    }
    let folder = &places.folder;
    if let Some(copy) = &places.copy {
        let (changes, _) = changes_of(places, &task)?;
        let Lost { files, .. } = local_files::left(copy, &changes, folder.root(), task.state)?;
        let mut taken = Vec::new();
        if task.state == TaskState::Done {
            let returning = files.iter().filter(|left| left.returns);
            taken.extend(returning.map(|left| left.path.clone()));
        }
        let folders = files.iter().filter_map(|left| left.path.strip_suffix('/'));
        let folders: Vec<String> = folders.map(str::to_owned).collect();
        taken.extend(chosen(&shown(files), keep));
        local_files::bring_back(copy.root(), folder.root(), &taken)?;
        folders
            .iter()
            .for_each(|path| make_readable(copy.root(), path));
    } else if !keep.is_empty() {
        return Err(invalid(
            "A cópia desta tarefa não existe mais, e nada pode ser copiado dela.",
        ));
    }
    let listed = || AppResult::Ok(folder.worktrees()?.iter().any(|at| at.path == path));
    if listed()? {
        let text = path.to_str().unwrap_or_default();
        let removed = folder.run(&["worktree", "remove", "--force", text]);
        if removed.is_err() && listed()? {
            return Err(invalid(&format!(
                "O Git não removeu a cópia desta tarefa. Se ela estiver travada com “git worktree lock”, destrave e tente de novo: {text}"
            )));
        }
        // A file created meanwhile stops Git halfway, when it already forgot the copy.
        if path.exists() && fs::remove_dir_all(path).is_err() {
            return Err(invalid(&format!(
                "O Braid não conseguiu apagar tudo o que está na cópia desta tarefa. Apague a pasta e tente de novo: {text}"
            )));
        }
    }
    let reference = format!("refs/heads/{branch}");
    let used = folder
        .worktrees()?
        .iter()
        .any(|at| at.branch == reference && !at.gone);
    let kept = match commit_of_reference(folder, &reference)? {
        None => false,
        // Only where it was when the person confirmed.
        Some(now) if !used && task.tip.as_ref() == Some(&now) => {
            folder.run(&["update-ref", "-d", &reference, &now]).is_err()
        }
        Some(_) => true,
    };
    let clean = store.change(&task.id, |task| {
        task.copy = None;
        task.updated_at = Utc::now();
    })?;
    if kept {
        return Err(invalid(&format!(
            "A cópia foi removida, mas a branch “{branch}” ficou no repositório: ela mudou depois que a tarefa terminou, ou está em uso."
        )));
    }
    Ok(clean)
}

/// Git stops halfway through a removal at a folder that it cannot read.
fn make_readable(copy: &Path, path: &str) {
    #[cfg(unix)]
    if fs::read_dir(copy.join(path)).is_err()
        // The change of mode follows a link.
        && found_at(copy, path).is_some_and(|found| found.is_dir())
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(copy.join(path), fs::Permissions::from_mode(0o700));
    }
    #[cfg(not(unix))]
    let _ = (copy, path);
}

/// The copy and the branch of a task, which get deleted: `task.json` is a file, and nothing of it
/// is used for that unchecked.
fn own<'a>(store: &Store, task: &'a Task) -> AppResult<(&'a Path, &'a str)> {
    let copy = task.copy_path()?;
    let branch = task.branch.as_deref().unwrap_or_default();
    let folder = store.folder(&task.id)?;
    let inside = copy.parent() == Some(folder.as_path()) && copy.file_name().is_some();
    if !inside || !is_own(&task.id, &format!("refs/heads/{branch}")) {
        return Err(invalid("O registro desta tarefa não é válido."));
    }
    Ok((copy, branch))
}

/// Whether `start` made the branch for this task.
fn is_own(id: &str, reference: &str) -> bool {
    let id = id.get(..8).unwrap_or(id);
    reference.starts_with("refs/heads/braid/") && reference.ends_with(&format!("-{id}"))
}

fn reference_of(task: &Task) -> AppResult<String> {
    let branch = task.branch.as_deref();
    let branch = branch.ok_or_else(|| invalid("Esta tarefa não tem uma branch."))?;
    Ok(format!("refs/heads/{branch}"))
}

fn check(review: &Review, revision: &str) -> AppResult<()> {
    if review.revision == revision {
        return Ok(());
    }
    Err(old())
}

fn old() -> AppError {
    invalid("Nada foi feito: a tarefa ou a pasta do projeto mudou depois que você conferiu. Confira de novo.")
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        acp::turn::Mode,
        design_systems::library_store,
        workspace::{
            git::{
                changes,
                tests::{commit, Project},
            },
            task::{finish, start, turn, OpenTask, FOLDER},
        },
        ManagedAppState,
    };
    use std::{collections::BTreeMap, fs, path::PathBuf};

    const PAGE: &str = "one\n\ntwo\n\nthree\n";
    const MARK: &str = ".braid/baselines/a.json";

    fn write(folder: &Path, name: &str, content: &str) {
        let path = folder.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    fn read(folder: &Path, name: &str) -> String {
        fs::read_to_string(folder.join(name)).unwrap()
    }

    /// HEAD, index, branches, what Git says of the files, and the files themselves.
    type Snapshot = (String, String, String, String, BTreeMap<String, Vec<u8>>);

    /// A project on a branch, and a started task.
    struct Fix {
        project: Project,
        store: Store,
        id: String,
        copy: PathBuf,
    }

    impl Fix {
        fn new() -> Self {
            Self::with(false, |_| {})
        }

        /// `edit` changes the folder after its first commit and before the task starts.
        fn with(carry: bool, edit: impl FnOnce(&Path)) -> Self {
            let project = Project::new();
            let root = &project.root;
            write(root, "page.txt", PAGE);
            write(root, "gone.txt", "gone\n");
            write(root, "other.txt", "other\n");
            write(root, "key.pem", "key\n");
            write(root, "lib/a.txt", "a\n");
            let ignored = "*.local\n*.log\nnotes/\nnode_modules/\n.vscode/\n.braid/baselines/\n";
            write(root, ".gitignore", ignored);
            commit(&project.open().unwrap(), "first");
            write(root, ".env.local", "SECRET=1\n");
            write(root, MARK, "start");
            edit(root);
            let data = root.parent().unwrap().join("data");
            fs::create_dir_all(&data).unwrap();
            let store = Store::at(data.join(FOLDER));
            let task = Task::draft(root.clone(), "Login".into(), String::new(), vec![]);
            store.save(&task).unwrap();
            let git = project.open().unwrap();
            let choice = start::Choice {
                carry,
                local_files: vec![".env.local".into()],
                revision: start::offer_in(&git).unwrap().revision,
            };
            let task = start::start_in(&git, &store, task, choice).unwrap();
            Self {
                id: task.id.clone(),
                copy: task.copy.unwrap(),
                project,
                store,
            }
        }

        fn root(&self) -> &Path {
            &self.project.root
        }

        fn task(&self) -> Task {
            self.store.load(&self.id).unwrap()
        }

        fn folder(&self) -> Git {
            self.project.open().unwrap()
        }

        fn in_copy(&self) -> Git {
            self.task().open_copy_with_home(&self.project.home).unwrap()
        }

        fn places(&self) -> AppResult<Places> {
            Places::with(&self.task(), self.folder(), |task| {
                task.open_copy_with_home(&self.project.home)
            })
        }

        fn review(&self) -> Review {
            review_in(&self.places().unwrap(), &self.task()).unwrap()
        }

        fn conclude_at(&self, revision: &str) -> AppResult<Task> {
            let places = self.places()?;
            Ok(conclude_in(&places, &self.store, self.task(), revision)?.0)
        }

        fn conclude(&self) -> AppResult<Task> {
            self.conclude_at(&self.review().revision)
        }

        fn discard(&self) -> AppResult<Task> {
            let revision = self.review().revision;
            discard_in(&self.places()?, &self.store, self.task(), &revision)
        }

        fn clean_up(&self, keep: &[&str]) -> AppResult<Task> {
            let keep: Vec<String> = keep.iter().map(|path| (*path).into()).collect();
            clean_up_in(&self.places()?, &self.store, self.task(), &keep)
        }

        fn head(&self) -> String {
            self.folder().text(&["rev-parse", "HEAD"]).unwrap()
        }

        fn commits(&self) -> usize {
            let count = self.folder().text(&["rev-list", "--count", "HEAD"]);
            count.unwrap().parse().unwrap()
        }

        /// A commit in the base, made in the folder.
        fn in_base(&self, name: &str, content: &str) {
            write(self.root(), name, content);
            let git = self.folder();
            git.run(&["add", name]).unwrap();
            git.run(&["commit", "--quiet", "-m", "base", "--", name])
                .unwrap();
        }

        /// A commit in the copy that Braid did not make, also of what Git ignores.
        fn by_hand(&self, files: &[&str]) {
            let git = self.in_copy();
            git.run(&[&["add", "-A", "-f", "--"], files].concat())
                .unwrap();
            // Not `commit`, which `Git` refuses with a repository inside.
            let tree = git.text(&["write-tree"]).unwrap();
            let args = ["commit-tree", &tree, "-p", "HEAD", "-m", "by hand"];
            let commit = git.text(&args).unwrap();
            git.run(&["update-ref", "HEAD", &commit]).unwrap();
        }

        /// A rename in the base, and nothing else.
        fn moved(&self, from: &str, to: &str) {
            let git = self.folder();
            git.run(&["mv", from, to]).unwrap();
            git.run(&["commit", "--quiet", "-m", "moved"]).unwrap();
        }

        fn update(&self) -> Vec<finish::Conflict> {
            finish::update(&self.in_copy(), &self.task()).unwrap()
        }

        /// Takes one side of the only file in conflict, whose path it answers, and ends the update.
        fn settle(&self, side: finish::Side) -> String {
            let (git, task) = (self.in_copy(), self.task());
            let left = finish::conflicts(&git, &task).unwrap().unwrap();
            let [conflict] = &left[..] else {
                panic!("{left:?}");
            };
            let accepted = [conflict.path.clone()];
            let lost = finish::choose(&git, &task, &conflict.path, side, &accepted).unwrap();
            assert!(lost.is_empty(), "{lost:?}");
            assert!(finish::settle(&git, &task).unwrap().is_empty());
            conflict.path.clone()
        }

        /// Undoes a request, and answers the files that it names.
        fn go_back(&self, request: turn::Finished) -> Vec<String> {
            let request = request.request.unwrap();
            let git = self.in_copy();
            let back = finish::go_back(&self.store, &git, &self.task(), &request);
            back.unwrap().0
        }

        /// No commit of the base and no file of the folder has the secret.
        fn has_no(&self, secret: &str, files: &[&str]) {
            let log = self.folder().text(&["log", "-p", "--format="]).unwrap();
            assert!(!log.contains(secret), "{log}");
            for file in files {
                assert!(!read(self.root(), file).contains(secret), "{file}");
            }
        }

        /// A request in which the agent does `work`.
        fn request(&self, work: impl FnOnce(&Git)) -> turn::Finished {
            let mut ws = WorkspaceState::empty();
            ws.target_repo_path = Some(self.copy.clone());
            ws.task = Some(OpenTask {
                id: self.id.clone(),
                title: "Login".into(),
                project_path: self.root().into(),
            });
            let mut state = ManagedAppState::for_tests(ws, None);
            state.tasks = Some((self.store.base.clone(), self.project.home.clone()));
            let before = turn::begin(&state, Mode::Code).unwrap().unwrap();
            work(&self.in_copy());
            turn::finish(&state, before, Mode::Code, "").unwrap()
        }

        /// What the conclusion changed in the base, whose version of the files is the one on disk.
        fn conclusion(&self) -> Vec<String> {
            let before = self.head();
            let task = self.conclude().unwrap();
            let git = self.folder();
            assert_eq!(git.text(&["status", "--porcelain"]).unwrap(), "");
            let changed = between(&git, &before, "HEAD").unwrap();
            assert_eq!(names(&changed), names(&task.files));
            changed.into_iter().map(|change| change.path).collect()
        }

        fn has_branch(&self) -> bool {
            let reference = format!("refs/heads/{}", self.task().branch.unwrap());
            let args = ["rev-parse", "--verify", "--quiet", &reference];
            self.folder().ask(&args).unwrap().is_some()
        }

        fn state(&self, folder: &Path) -> Snapshot {
            let mut files = BTreeMap::new();
            let walk = walkdir::WalkDir::new(folder).into_iter();
            for entry in walk.filter_entry(|entry| entry.file_name() != ".git") {
                let entry = entry.unwrap();
                let name = entry.path().display().to_string();
                if entry.file_type().is_file() {
                    files.insert(name, fs::read(entry.path()).unwrap());
                } else if entry.path_is_symlink() {
                    let target = fs::read_link(entry.path()).unwrap();
                    files.insert(name, target.as_os_str().as_encoded_bytes().to_vec());
                }
            }
            let git = self.project.open_at(folder).unwrap();
            (
                git.text(&["rev-parse", "HEAD"]).unwrap(),
                git.text(&["ls-files", "-s", "-v"]).unwrap(),
                git.text(&["for-each-ref"]).unwrap(),
                git.text(&["status", "--porcelain", "--ignored"]).unwrap(),
                files,
            )
        }

        /// The folder and the copy.
        fn both(&self) -> (Snapshot, Snapshot) {
            (self.state(self.root()), self.state(&self.copy))
        }

        /// The conclusion is refused with `names` in the message, and nothing changes.
        fn refused(&self, names: &[&str]) -> String {
            let before = self.both();
            let error = self.conclude().err().expect("it should refuse").to_string();
            for name in names {
                assert!(error.contains(name), "{name}: {error}");
            }
            assert!(self.both() == before, "it changed something: {error}");
            assert!(self.task().state == TaskState::Active);
            error
        }

        fn blocked_by(&self, files: &[&str]) {
            let files: Vec<String> = files.iter().map(|file| (*file).into()).collect();
            let blocker = self.review().blocker;
            let missing = Vec::new();
            assert_eq!(blocker, Some(Blocker::FolderChanges { files, missing }));
        }
    }

    fn names(changes: &[Change]) -> Vec<&str> {
        changes.iter().map(|change| change.path.as_str()).collect()
    }

    fn left(review: &Review) -> Vec<(&str, bool)> {
        let leftovers = review.leftovers.iter();
        leftovers.map(|l| (l.path.as_str(), l.replaces)).collect()
    }

    #[test]
    fn concluding_makes_one_commit_with_the_title_in_the_base() {
        let fix = Fix::new();
        let base = fix.head();
        write(&fix.copy, "page.txt", "task\n");
        changes::commit(&fix.in_copy(), "request").unwrap();
        write(&fix.copy, "src/new.txt", "new\n");
        fs::remove_file(fix.copy.join("gone.txt")).unwrap();
        let review = fix.review();
        assert_eq!(
            names(&review.files),
            ["gone.txt", "page.txt", "src/new.txt"]
        );
        assert_eq!(names(&review.pending), ["gone.txt", "src/new.txt"]);
        assert!(review.diff.contains("+task") && review.diff.contains("-gone"));
        assert!(!review.base_advanced && review.blocker.is_none());
        let task = fix.conclude().unwrap();
        let git = fix.folder();
        let log = git.text(&["log", "-1", "--format=%P %an %s"]).unwrap();
        assert_eq!(log, format!("{base} Ada Login"));
        let tree = |git: &Git| git.text(&["rev-parse", "HEAD^{tree}"]).unwrap();
        assert_eq!(tree(&git), tree(&fix.in_copy()));
        assert_eq!(git.text(&["status", "--porcelain"]).unwrap(), "");
        assert_eq!(read(fix.root(), "src/new.txt"), "new\n");
        assert!(!fix.root().join("gone.txt").exists());
        assert!(task.state == TaskState::Done);
        assert_eq!(task.result, Some(fix.head()));
        assert_eq!(names(&fix.task().files), names(&review.files));
    }

    #[test]
    fn other_changes_of_the_folder_stay_equal() {
        let fix = Fix::new();
        let root = fix.root();
        write(root, "other.txt", "edited\n");
        write(root, "lib/a.txt", "staged\n");
        fix.folder().run(&["add", "lib/a.txt"]).unwrap();
        write(root, "lib/a.txt", "and edited again\n");
        write(root, "untracked.txt", "mine\n");
        write(root, "x.log", "ignored\n");
        let before = fix.state(root);
        write(&fix.copy, "page.txt", "task\n");
        fix.conclude().unwrap();
        let after = fix.state(root);
        assert_eq!(read(root, "page.txt"), "task\n");
        assert_eq!(after.3, before.3);
        for (name, content) in &before.4 {
            if !name.ends_with("page.txt") {
                assert_eq!(after.4.get(name), Some(content), "{name}");
            }
        }
        let staged = |state: &Snapshot| {
            let mut lines = state.1.lines();
            let line = lines.find(|line| line.ends_with("lib/a.txt"));
            line.map(str::to_owned)
        };
        assert_eq!(staged(&after), staged(&before));
    }

    #[test]
    fn a_carried_file_that_did_not_change_is_replaced() {
        let fix = Fix::with(true, |root| {
            write(root, "page.txt", "carried\n");
            write(root, "new.txt", "carried\n");
            fs::remove_file(root.join("gone.txt")).unwrap();
            write(root, "same.txt", "carried\n");
        });
        write(&fix.copy, "page.txt", "result\n");
        write(&fix.copy, "new.txt", "result\n");
        write(&fix.copy, "gone.txt", "back\n");
        fix.conclude().unwrap();
        for (name, content) in [
            ("page.txt", "result\n"),
            ("new.txt", "result\n"),
            ("gone.txt", "back\n"),
            ("same.txt", "carried\n"),
        ] {
            assert_eq!(read(fix.root(), name), content, "{name}");
        }
        let status = fix.folder().text(&["status", "--porcelain"]).unwrap();
        assert_eq!(status, "");
        assert_eq!(fix.commits(), 2);
    }

    #[test]
    fn a_carried_file_edited_again_stops_and_is_named() {
        let fix = Fix::with(true, |root| {
            write(root, "page.txt", "carried\n");
            write(root, "new.txt", "carried\n");
        });
        write(&fix.copy, "page.txt", "result\n");
        write(&fix.copy, "new.txt", "result\n");
        write(fix.root(), "new.txt", "and again\n");
        fix.blocked_by(&["new.txt"]);
        let error = fix.refused(&["new.txt"]);
        assert!(!error.contains("page.txt"), "{error}");
        fs::remove_file(fix.root().join("page.txt")).unwrap();
        let (files, missing) = (vec!["new.txt".into()], vec!["page.txt".into()]);
        let blocker = fix.review().blocker;
        assert_eq!(blocker, Some(Blocker::FolderChanges { files, missing }));
        fix.refused(&["só essa pasta", "new.txt", "git restore", "page.txt"]);
    }

    #[test]
    fn a_file_already_equal_to_the_result_does_not_stop() {
        let fix = Fix::new();
        for folder in [fix.root(), &fix.copy] {
            write(folder, "page.txt", "result\n");
            write(folder, "new.txt", "result\n");
            write(folder, ".braid/design-systems.json", "{}");
            fs::remove_file(folder.join("gone.txt")).unwrap();
        }
        fix.folder().run(&["add", "new.txt", "gone.txt"]).unwrap();
        fix.conclude().unwrap();
        let status = fix.folder().text(&["status", "--porcelain"]).unwrap();
        assert_eq!(status, "");
        assert_eq!(read(fix.root(), "new.txt"), "result\n");
    }

    #[test]
    fn a_version_only_in_the_index_stops_and_is_named() {
        let fix = Fix::with(true, |root| write(root, "page.txt", "carried\n"));
        write(&fix.copy, "page.txt", "result\n");
        write(fix.root(), "page.txt", "only staged\n");
        fix.folder().run(&["add", "page.txt"]).unwrap();
        write(fix.root(), "page.txt", "carried\n");
        fix.blocked_by(&["page.txt"]);
        fix.refused(&["page.txt"]);

        // `git add -N` stages nothing that could be lost.
        let fix = Fix::with(true, |root| write(root, "new.txt", "carried\n"));
        write(&fix.copy, "new.txt", "result\n");
        fix.folder().run(&["add", "-N", "new.txt"]).unwrap();
        fix.conclude().unwrap();
        assert_eq!(read(fix.root(), "new.txt"), "result\n");
    }

    #[test]
    fn an_ignored_file_in_the_way_is_not_overwritten() {
        let fix = Fix::new();
        write(&fix.copy, ".gitignore", "");
        write(&fix.copy, "x.log", "of the task\n");
        write(&fix.copy, "notes", "a file\n");
        write(fix.root(), "x.log", "SECRET\n");
        write(fix.root(), "notes/mine.txt", "SECRET\n");
        fix.blocked_by(&["notes/mine.txt", "x.log"]);
        let error = fix.refused(&["x.log", "notes/mine.txt"]);
        assert!(!error.contains("SECRET"), "{error}");
    }

    #[test]
    fn a_folder_and_a_file_that_take_the_place_of_each_other_follow_the_same_rules() {
        let swap = |root: &Path| {
            fs::remove_dir_all(root.join("lib")).unwrap();
            write(root, "lib", "a file\n");
            fs::remove_file(root.join("page.txt")).unwrap();
            write(root, "page.txt/index.txt", "a folder\n");
        };
        // Untouched, carried, and already as the result.
        for (carry, in_folder) in [(false, false), (true, true), (false, true)] {
            let fix = Fix::with(carry, |root| {
                if in_folder {
                    swap(root);
                }
            });
            if !carry {
                swap(&fix.copy);
            }
            fix.conclude().unwrap();
            assert_eq!(read(fix.root(), "lib"), "a file\n");
            assert_eq!(read(fix.root(), "page.txt/index.txt"), "a folder\n");
            let status = fix.folder().text(&["status", "--porcelain"]).unwrap();
            assert_eq!(status, "");
        }
        // Only on disk, and only in the index.
        let fix = Fix::new();
        swap(&fix.copy);
        write(fix.root(), "lib/mine.txt", "mine\n");
        write(fix.root(), "lib/staged.txt", "mine\n");
        fix.folder().run(&["add", "lib/staged.txt"]).unwrap();
        fs::remove_file(fix.root().join("lib/staged.txt")).unwrap();
        fix.blocked_by(&["lib/mine.txt", "lib/staged.txt"]);
        fix.refused(&["lib/mine.txt", "lib/staged.txt"]);
        // The repository of someone else is no file, but there is work in it.
        let fix = Fix::new();
        swap(&fix.copy);
        let other = fix.root().join("lib/other");
        write(&other, "a.txt", "mine\n");
        fix.folder()
            .run(&["init", "--quiet", other.to_str().unwrap()])
            .unwrap();
        fix.blocked_by(&["lib/other/"]);
        fix.refused(&["lib/other/"]);
    }

    #[cfg(unix)]
    #[test]
    fn links_and_modes_follow_the_same_rules() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let executable = |path: PathBuf| {
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        };
        // Only the mode changed in the folder.
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        executable(fix.root().join("page.txt"));
        fix.blocked_by(&["page.txt"]);
        fix.refused(&["page.txt"]);

        // A link where the result has a folder: nothing is written where it points.
        let fix = Fix::new();
        let outside = fix.root().with_file_name("outside");
        write(&outside, "new.txt", "outside\n");
        symlink(&outside, fix.root().join("dir")).unwrap();
        write(&fix.copy, "dir/new.txt", "task\n");
        fix.blocked_by(&["dir"]);
        fix.refused(&["dir"]);
        assert_eq!(read(&outside, "new.txt"), "outside\n");

        // Carried and changed by the task: the link itself is replaced, and a mode arrives.
        let fix = Fix::with(true, |root| {
            symlink("page.txt", root.join("link")).unwrap();
            executable(root.join("other.txt"));
        });
        fs::remove_file(fix.copy.join("link")).unwrap();
        write(&fix.copy, "link/new.txt", "task\n");
        write(&fix.copy, "other.txt", "task\n");
        fix.conclude().unwrap();
        assert_eq!(read(fix.root(), "link/new.txt"), "task\n");
        assert_eq!(read(fix.root(), "page.txt"), PAGE);
        let mode = fs::metadata(fix.root().join("other.txt")).unwrap();
        assert_eq!(mode.permissions().mode() & 0o111, 0o111);
        let status = fix.folder().text(&["status", "--porcelain"]).unwrap();
        assert_eq!(status, "");
    }

    #[test]
    fn folder_on_another_branch_and_base_in_another_worktree() {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        let git = fix.folder();
        let base = fix.task().base.unwrap().branch;
        git.run(&["checkout", "--quiet", "-b", "side"]).unwrap();
        let current = Some("side".to_owned());
        assert_eq!(fix.review().blocker, Some(Blocker::OtherBranch { current }));
        fix.refused(&["side", &base]);
        git.run(&["checkout", "--quiet", "--detach"]).unwrap();
        let current = None;
        assert_eq!(fix.review().blocker, Some(Blocker::OtherBranch { current }));
        fix.refused(&[&base]);
        let other = fix.root().with_file_name("elsewhere");
        let path = other.to_str().unwrap();
        git.run(&["worktree", "add", "--quiet", path, &base])
            .unwrap();
        let blocker = Blocker::OtherWorktree { path: path.into() };
        assert_eq!(fix.review().blocker, Some(blocker));
        fix.refused(&[path, &base]);
        // One that was deleted holds nothing.
        fs::remove_dir_all(&other).unwrap();
        git.run(&["symbolic-ref", "HEAD", &format!("refs/heads/{base}")])
            .unwrap();
        fix.conclude().unwrap();
    }

    #[test]
    fn a_base_that_is_gone_stops() {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        let base = fix.task().base.unwrap().branch;
        let git = fix.folder();
        git.run(&["checkout", "--quiet", "-b", "side"]).unwrap();
        git.run(&["update-ref", "-d", &format!("refs/heads/{base}")])
            .unwrap();
        let review = fix.review();
        assert_eq!(review.blocker, Some(Blocker::BaseGone));
        assert_eq!(names(&review.files), ["page.txt"]);
        fix.refused(&[&base]);
        fix.discard().unwrap();
    }

    #[test]
    fn a_base_without_a_common_commit_stops_with_a_reason_that_is_true() {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        let base = fix.task().base.unwrap().branch;
        let git = fix.folder();
        let tree = git.text(&["rev-parse", "HEAD^{tree}"]).unwrap();
        let other = git.text(&["commit-tree", &tree, "-m", "other"]).unwrap();
        git.run(&["update-ref", &format!("refs/heads/{base}"), &other])
            .unwrap();
        assert_eq!(fix.review().blocker, Some(Blocker::BaseGone));
        fix.refused(&[&base, "ou não tem um commit em comum com a tarefa"]);
    }

    #[test]
    fn an_unfinished_merge_in_the_folder_stops() {
        for name in ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"] {
            let fix = Fix::new();
            write(&fix.copy, "page.txt", "task\n");
            write(fix.root(), &format!(".git/{name}"), &fix.head());
            assert_eq!(fix.review().blocker, Some(Blocker::Unfinished));
            fix.refused(&["pela metade"]);
        }
    }

    #[test]
    fn markers_that_the_agent_committed_stop_the_conclusion_and_are_told_once() {
        let fix = Fix::new();
        // The base has a line of these of its own, which stops nothing.
        let own = format!(">>>>>>> {}\n", "a".repeat(40));
        fix.in_base("notes.txt", &own);
        fix.in_base("page.txt", "base\n");
        write(&fix.copy, "page.txt", "task\n");
        assert_eq!(fix.update().len(), 1);
        let end = |git: &Git| {
            git.run(&["add", "-A"]).unwrap();
            git.run(&["commit", "--quiet", "--no-edit"]).unwrap();
        };
        let warning = fix.request(end).warning.unwrap();
        assert!(
            warning.contains("marcas de conflito: page.txt."),
            "{warning}"
        );
        let files = vec!["page.txt".to_owned()];
        assert_eq!(fix.review().blocker, Some(Blocker::Markers { files }));
        fix.refused(&["page.txt", "marcas de conflito"]);

        let other = fix.request(|_| write(&fix.copy, "notes.txt", &format!("more\n{own}")));
        assert_eq!(other.warning, None);
        let solved = fix.request(|_| write(&fix.copy, "page.txt", "both\n"));
        assert_eq!(solved.warning, None);
        assert_eq!(fix.conclusion(), ["notes.txt", "page.txt"]);
    }

    #[test]
    fn markers_stop_the_conclusion_wherever_they_are() {
        let fix = Fix::new();
        // Names would come with the codes of the colours.
        fix.folder().run(&["config", "color.ui", "always"]).unwrap();
        let end = format!("x\r\n>>>>>>> {}:old\r\n", "a".repeat(64));
        write(&fix.copy, "lib/é a.txt", &end);
        fix.by_hand(&["lib"]);
        // Not saved in a commit.
        write(&fix.copy, "other.txt", &end);
        // Not the end of a conflict of Git.
        write(&fix.copy, "page.txt", ">>>>>>> theirs\n");
        let files = ["lib/é a.txt", "other.txt"].map(str::to_owned).to_vec();
        assert_eq!(fix.review().blocker, Some(Blocker::Markers { files }));
        fix.refused(&["lib/é a.txt, other.txt"]);
    }

    #[test]
    fn an_advanced_base_goes_to_the_copy_first() {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        fix.in_base("other.txt", "base\n");
        let base = fix.head();
        let review = fix.review();
        assert!(review.base_advanced);
        assert_eq!(names(&review.files), ["page.txt"]);
        fix.conclude().unwrap();
        let parent = fix.folder().text(&["rev-parse", "HEAD^"]).unwrap();
        assert_eq!((parent, fix.commits()), (base.clone(), 3));
        assert_eq!(read(fix.root(), "other.txt"), "base\n");
        assert_eq!(read(fix.root(), "page.txt"), "task\n");
        assert_eq!(fix.task().base.unwrap().commit, base);

        // With a conflict, the person has to choose first.
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        fix.in_base("page.txt", "base\n");
        let before = fix.state(fix.root());
        let error = fix.conclude().err().unwrap().to_string();
        assert!(error.contains("page.txt"), "{error}");
        let after = fix.state(fix.root());
        assert_eq!((&after.0, &after.1), (&before.0, &before.1));
        assert_eq!((&after.3, &after.4), (&before.3, &before.4));
        assert!(fix.task().state == TaskState::Active);
        assert_eq!(
            finish::conflicts(&fix.in_copy(), &fix.task())
                .unwrap()
                .unwrap()
                .len(),
            1
        );
        fix.refused(&["atualização em andamento"]);
        write(&fix.copy, "page.txt", "both\n");
        finish::settle(&fix.in_copy(), &fix.task()).unwrap();
        fix.conclude().unwrap();
        assert_eq!(read(fix.root(), "page.txt"), "both\n");
    }

    #[test]
    fn a_conclusion_names_what_the_task_changed_and_the_base_moved() {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", &PAGE.replace("one", "of the task"));
        fix.moved("page.txt", "new.txt");
        let revision = fix.review().revision;
        let places = fix.places().unwrap();
        let (_, moved) = conclude_in(&places, &fix.store, fix.task(), &revision).unwrap();
        let moved = moved.unwrap();
        assert!(
            moved.contains("a tarefa mudou: page.txt. Confira"),
            "{moved}"
        );
        assert!(read(fix.root(), "new.txt").contains("of the task"));
    }

    #[test]
    fn changes_in_the_folder_stop_before_the_base_goes_to_the_copy() {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        fix.in_base("other.txt", "base\n");
        write(fix.root(), "page.txt", "mine\n");
        fix.blocked_by(&["page.txt"]);
        fix.refused(&["page.txt"]);
    }

    #[test]
    fn a_failure_after_setting_files_aside_puts_them_back() {
        // The first makes Git fail at the end, with the files of the result already in the folder.
        for lock in ["branch", "index.lock"] {
            let fix = Fix::with(true, |root| {
                write(root, "page.txt", "carried\r\n");
                write(root, "new/new.txt", "carried\n");
                fs::remove_file(root.join("gone.txt")).unwrap();
                fs::remove_dir_all(root.join("lib")).unwrap();
                write(root, "lib", "a file\n");
            });
            let git = fix.folder();
            git.run(&["add", "new/new.txt", "lib", "lib/a.txt"])
                .unwrap();
            for name in ["page.txt", "new/new.txt", "gone.txt", "lib", "other.txt"] {
                write(&fix.copy, name, "result\n");
            }
            write(&fix.copy, "added.txt", "result\n");
            let base = fix.task().base.unwrap().branch;
            let lock = match lock {
                "branch" => format!("refs/heads/{base}.lock"),
                other => other.into(),
            };
            let lock = git.git_path(&lock).unwrap();
            let review = fix.review();
            let before = fix.state(fix.root());
            fs::write(&lock, "").unwrap();
            let error = fix.conclude_at(&review.revision).err().unwrap();
            fs::remove_file(&lock).unwrap();
            let after = fix.state(fix.root());
            assert_eq!((&after.0, &after.1), (&before.0, &before.1), "{error}");
            assert_eq!((&after.3, &after.4), (&before.3, &before.4), "{error}");
            assert!(error.to_string().contains("Nada mudou"), "{error}");
            assert!(fix.task().state == TaskState::Active);
            fix.conclude().unwrap();
            assert_eq!(fix.commits(), 2);
            assert_eq!(read(fix.root(), "lib"), "result\n");
        }
    }

    #[test]
    fn an_edit_that_git_was_told_not_to_see_stops_by_name() {
        for flag in ["--skip-worktree", "--assume-unchanged"] {
            let files = ["gone.txt", "lib/a.txt", "page.txt"];
            let task = |fix: &Fix| {
                fs::remove_file(fix.copy.join("gone.txt")).unwrap();
                fs::remove_dir_all(fix.copy.join("lib")).unwrap();
                write(&fix.copy, "lib", "a file\n");
                write(&fix.copy, "page.txt", "task\n");
                let args = [&["update-index", flag][..], &files].concat();
                fix.folder().run(&args).unwrap();
            };
            let fix = Fix::new();
            task(&fix);
            for name in files {
                write(fix.root(), name, "mine\n");
            }
            fix.blocked_by(&files);
            fix.refused(&files);

            let fix = Fix::new();
            task(&fix);
            fix.conclude().unwrap();
            assert!(!fix.root().join("gone.txt").exists());
            assert_eq!(read(fix.root(), "lib"), "a file\n");
            assert_eq!(read(fix.root(), "page.txt"), "task\n");
        }
    }

    /// Files that the conclusion sets aside: replaced, deleted and made again.
    fn carried() -> (Fix, String, String) {
        let fix = Fix::with(true, |root| {
            write(root, "page.txt", "carried\n");
            write(root, "new.txt", "carried\n");
            write(root, "lib/a.txt", "carried\n");
            fs::remove_file(root.join("gone.txt")).unwrap();
        });
        for name in ["page.txt", "other.txt", "gone.txt", "new.txt"] {
            write(&fix.copy, name, "result\n");
        }
        fs::remove_file(fix.copy.join("lib/a.txt")).unwrap();
        let git = fix.in_copy();
        let commit = changes::commit(&git, "request").unwrap().unwrap();
        let base = fix.task().base.unwrap();
        let tree = tree_of(&git, &commit).unwrap();
        let args = ["commit-tree", &tree, "-p", &base.commit, "-m", "Login"];
        let commit = git.text(&args).unwrap();
        (fix, base.branch, commit)
    }

    #[test]
    fn an_edit_saved_during_the_conclusion_stops_by_name() {
        for name in ["page.txt", "new.txt", "gone.txt", "lib/a.txt", "other.txt"] {
            let (fix, base, commit) = carried();
            let git = fix.folder();
            let plan = Plan::new(&git, &fix.task(), "HEAD", &commit).unwrap();
            write(fix.root(), name, "mine\n");
            let before = fix.state(fix.root());
            let error = plan.apply(&git, &commit, &base, "braid/x").err();
            let error = error.expect(name).to_string();
            assert!(error.contains(name), "{error}");
            assert!(fix.state(fix.root()) == before, "{name}: {error}");

            // Even right before the files go away, or right after.
            for gone in [false, true] {
                let (fix, base, commit) = carried();
                let git = fix.folder();
                let plan = Plan::new(&git, &fix.task(), "HEAD", &commit).unwrap();
                let kept = plan.keep(&git).unwrap();
                let at = At {
                    branch: &base,
                    commit: &fix.head(),
                };
                let saved = fix.root().with_file_name("index");
                plan.set_index_aside(&git, &at, &saved).unwrap();
                if gone {
                    plan.take_out(&git, &kept).unwrap();
                    write(fix.root(), name, "mine\n");
                    plan.advance(&git, &commit).expect_err(name);
                } else {
                    write(fix.root(), name, "mine\n");
                    let _ = plan
                        .take_out(&git, &kept)
                        .and_then(|()| plan.advance(&git, &commit))
                        .expect_err(name);
                }
                let (left, index_back) = plan.put_back(&git, &at, &saved, &kept);
                assert_eq!((left, index_back), (vec![name.to_owned()], true));
                assert_eq!(read(fix.root(), name), "mine\n");
                fs::remove_file(saved).unwrap();
                // The same as after the first one, in another folder.
                let contents = |state: &Snapshot| {
                    let files = state.4.values().cloned();
                    (state.1.clone(), files.collect::<Vec<_>>())
                };
                let after = fix.state(fix.root());
                assert_eq!(contents(&after), contents(&before), "{name}");
            }
        }
    }

    #[test]
    fn a_file_that_is_missing_is_named_apart() {
        // As a crash leaves the folder, with the files deleted and not yet written again.
        let (fix, base, commit) = carried();
        let git = fix.folder();
        let plan = Plan::new(&git, &fix.task(), "HEAD", &commit).unwrap();
        let at = At {
            branch: &base,
            commit: &fix.head(),
        };
        let saved = fix.root().with_file_name("index");
        plan.set_index_aside(&git, &at, &saved).unwrap();
        plan.take_out(&git, &plan.keep(&git).unwrap()).unwrap();
        fs::remove_file(saved).unwrap();
        let error = fix.refused(&["page.txt", "git restore"]);
        assert!(!error.contains("só essa pasta"), "{error}");
        git.run(&["restore", "page.txt"]).unwrap();
        fix.conclude().unwrap();
        assert_eq!(read(fix.root(), "page.txt"), "result\n");

        // Deleted during the conclusion.
        let (fix, base, commit) = carried();
        let git = fix.folder();
        let plan = Plan::new(&git, &fix.task(), "HEAD", &commit).unwrap();
        fs::remove_file(fix.root().join("page.txt")).unwrap();
        let error = plan.apply(&git, &commit, &base, "braid/x").err().unwrap();
        assert!(error.to_string().contains("git restore"), "{error}");

        // What took the place of a file would go away with that command.
        let (file, folder) = ("lib/a.txt", "page.txt");
        let fix = Fix::new();
        write(&fix.copy, file, "task\n");
        write(&fix.copy, folder, "task\n");
        fs::remove_dir_all(fix.root().join("lib")).unwrap();
        write(fix.root(), "lib", "mine\n");
        fs::remove_file(fix.root().join(folder)).unwrap();
        write(fix.root(), "page.txt/mine.txt", "mine\n");
        fix.blocked_by(&["lib", file, folder, "page.txt/mine.txt"]);
        let error = fix.refused(&[file, folder]);
        assert!(!error.contains("git restore"), "{error}");
    }

    #[test]
    fn putting_a_file_back_never_writes_over_another() {
        let fix = Fix::new();
        let file = fix.root().join("page.txt");
        let kept = Kept::read(&file).unwrap();
        write(fix.root(), "page.txt", "mine\n");
        assert!(kept.write(&file).is_err());
        assert_eq!(read(fix.root(), "page.txt"), "mine\n");
        fs::remove_file(&file).unwrap();
        kept.write(&file).unwrap();
        assert_eq!(read(fix.root(), "page.txt"), PAGE);
    }

    #[test]
    fn a_failure_puts_the_index_back_as_it_was() {
        let (fix, base, commit) = carried();
        let git = fix.folder();
        git.run(&["add", "--intent-to-add", "new.txt"]).unwrap();
        git.run(&["update-index", "--assume-unchanged", "other.txt"])
            .unwrap();
        let before = fix.state(fix.root());
        let plan = Plan::new(&git, &fix.task(), "HEAD", &commit).unwrap();
        let lock = git.git_path(&format!("refs/heads/{base}.lock")).unwrap();
        fs::write(&lock, "").unwrap();
        let error = plan.apply(&git, &commit, &base, "braid/x").err().unwrap();
        fs::remove_file(&lock).unwrap();
        assert!(error.to_string().contains("Nada mudou"), "{error}");
        let after = fix.state(fix.root());
        assert_eq!((&after.0, &after.1), (&before.0, &before.1));
        assert_eq!((&after.3, &after.4), (&before.3, &before.4));
    }

    #[test]
    fn an_empty_folder_in_the_place_of_a_file_does_not_stop() {
        for name in ["gone.txt", "lib/a.txt"] {
            for again in [false, true] {
                // The person deleted the file, and that went to the task.
                let fix = Fix::with(true, |root| fs::remove_file(root.join(name)).unwrap());
                if again {
                    write(&fix.copy, name, "task\n");
                    changes::commit(&fix.in_copy(), "request").unwrap();
                }
                let folder = fix.root().join(name);
                fs::create_dir_all(&folder).unwrap();
                let git = fix.folder();
                let lock = format!("refs/heads/{}.lock", fix.task().base.unwrap().branch);
                let lock = git.git_path(&lock).unwrap();
                fs::write(&lock, "").unwrap();
                fix.refused(&["Nada mudou"]);
                fs::remove_file(&lock).unwrap();
                assert!(folder.is_dir(), "{name}");

                assert_eq!(fix.conclusion(), [name]);
                assert_eq!(folder.is_file(), again, "{name}");
            }
        }
    }

    #[test]
    fn a_commit_made_during_the_conclusion_stays_whole() {
        let (fix, base, commit) = carried();
        let git = fix.folder();
        let plan = Plan::new(&git, &fix.task(), "HEAD", &commit).unwrap();
        git.run(&["commit", "--quiet", "-m", "other", "--", "page.txt"])
            .unwrap();
        let before = fix.state(fix.root());
        let error = plan.apply(&git, &commit, &base, "braid/x").err().unwrap();
        let error = error.to_string();
        assert!(error.contains("Outro programa"), "{error}");
        assert!(!error.contains("Nada mudou"), "{error}");
        assert!(fix.state(fix.root()) == before, "{error}");

        // With the files already set aside.
        let (fix, base, commit) = carried();
        let git = fix.folder();
        let plan = Plan::new(&git, &fix.task(), "HEAD", &commit).unwrap();
        let kept = plan.keep(&git).unwrap();
        let at = At {
            branch: &base,
            commit: &fix.head(),
        };
        let saved = fix.root().with_file_name("index");
        plan.set_index_aside(&git, &at, &saved).unwrap();
        write(fix.root(), "unrelated.txt", "other\n");
        git.run(&["add", "unrelated.txt"]).unwrap();
        git.run(&["commit", "--quiet", "-m", "other"]).unwrap();
        let before = fix.state(fix.root());
        plan.take_out(&git, &kept).unwrap();
        plan.advance(&git, &commit).unwrap_err();
        assert!(plan.put_back(&git, &at, &saved, &kept).0.is_empty());
        assert!(fix.state(fix.root()) == before);
    }

    #[test]
    fn a_braid_file_that_only_the_task_changed_does_not_stop() {
        let name = ".braid/notes.json";
        let changed = || {
            let fix = Fix::with(false, |root| write(root, name, "start\n"));
            write(&fix.copy, name, "task\n");
            fix
        };
        let fix = changed();
        fix.conclude().unwrap();
        assert_eq!(read(fix.root(), name), "task\n");
        assert_eq!(fix.folder().text(&["status", "--porcelain"]).unwrap(), "");
        // The person changed it too.
        let fix = changed();
        write(fix.root(), name, "mine\n");
        fix.blocked_by(&[name]);
        fix.refused(&[name]);
    }

    #[test]
    fn concluding_again_after_a_crash_makes_no_second_commit() {
        let edited = || {
            let fix = Fix::with(true, |root| write(root, "new.txt", "carried\n"));
            write(&fix.copy, "page.txt", "task\n");
            fix
        };
        // After the commit, before `state: done`.
        let fix = edited();
        fix.conclude().unwrap();
        let undone = |task: &mut Task| {
            task.state = TaskState::Active;
            (task.result, task.tip) = (None, None);
        };
        fix.store.change(&fix.id, undone).unwrap();
        let head = fix.head();
        let review = fix.review();
        assert!(!review.base_advanced && review.files.is_empty());
        let task = fix.conclude().unwrap();
        assert_eq!((task.result, fix.head()), (Some(head.clone()), head));
        // After `state: done`.
        let task = fix.conclude().unwrap();
        assert!(task.state == TaskState::Done && fix.commits() == 2);
        assert!(fix.clean_up(&[]).unwrap().copy.is_none());
        assert!(!fix.copy.exists() && !fix.has_branch());

        // With a file in the branch that the conclusion left out.
        let fix = edited();
        write(&fix.copy, "new.key", "x\n");
        fix.by_hand(&["new.key"]);
        fix.conclude().unwrap();
        fix.store.change(&fix.id, undone).unwrap();
        let tip = fix.in_copy().text(&["rev-parse", "HEAD"]).unwrap();
        let review = fix.review();
        assert!(!review.base_advanced && review.files.is_empty());
        assert_eq!(review.withheld, ["new.key"]);
        let task = fix.conclude().unwrap();
        assert_eq!((task.result, task.tip), (Some(fix.head()), Some(tip)));
        assert_eq!(fix.commits(), 2);

        // With the files set aside, and with the files of the result but not its commit.
        let fix = edited();
        fs::remove_file(fix.root().join("new.txt")).unwrap();
        write(fix.root(), "page.txt", "task\n");
        fix.folder().run(&["add", "page.txt"]).unwrap();
        fix.conclude().unwrap();
        assert_eq!(fix.commits(), 2);
        assert_eq!(read(fix.root(), "new.txt"), "carried\n");
    }

    #[test]
    fn a_review_that_got_old_does_nothing() {
        type Edit = fn(&Fix);
        let edits: [Edit; 6] = [
            |fix| write(&fix.copy, "page.txt", "newer\n"),
            |fix| drop(changes::commit(&fix.in_copy(), "agent").unwrap()),
            |fix| write(fix.root(), "page.txt", "task\n"),
            |fix| fix.in_base("other.txt", "base\n"),
            |fix| write(&fix.copy, "new.log", "new\n"),
            |fix| fs::remove_file(fix.root().join("x.log")).unwrap(),
        ];
        for (at, edit) in edits.into_iter().enumerate() {
            let fix = Fix::new();
            write(&fix.copy, "page.txt", "task\n");
            write(&fix.copy, "x.log", "a\n");
            write(fix.root(), "x.log", "b\n");
            let revision = fix.review().revision;
            // A log that grows is still the same leftover.
            write(&fix.copy, "x.log", "longer\n");
            write(fix.root(), "x.log", "other\n");
            assert_eq!(fix.review().revision, revision);
            edit(&fix);
            let before = fix.both();
            let discarded = discard_in(&fix.places().unwrap(), &fix.store, fix.task(), &revision);
            for error in [fix.conclude_at(&revision).err(), discarded.err()] {
                let error = error.unwrap_or_else(|| panic!("{at}")).to_string();
                assert!(error.contains("mudou"), "{at}: {error}");
            }
            assert!(fix.both() == before, "{at}");
            assert!(fix.task().state == TaskState::Active, "{at}");
        }
    }

    #[test]
    fn the_diff_has_no_secret_and_ends_at_a_line() {
        let fix = Fix::new();
        write(&fix.copy, "Página.txt", "text\n");
        write(&fix.copy, "image.bin", "\0binary");
        write(&fix.copy, ".env", "TOKEN=1\n");
        write(&fix.copy, "key.pem", "SECRET\n");
        // As an agent could do by itself, against what it is told.
        let git = fix.project.open_at(&fix.copy).unwrap();
        git.run(&["add", "--force", ".env"]).unwrap();
        git.run(&["commit", "--quiet", "-m", "agent"]).unwrap();
        let review = fix.review();
        assert_eq!(names(&review.files), ["Página.txt", "image.bin"]);
        assert_eq!(review.withheld, [".env", "key.pem"]);
        let diff = &review.diff;
        assert!(diff.contains("+text") && diff.contains("Página.txt"));
        assert!(diff.contains("image.bin") && !diff.contains("binary\n"));
        assert!(!review.diff_cut);
        assert!(
            !diff.contains("TOKEN") && !diff.contains("SECRET"),
            "{diff}"
        );
        write(&fix.copy, "z.txt", &"0123456789\n".repeat(100_000));
        let review = fix.review();
        let diff = &review.diff;
        assert!(review.diff_cut);
        assert!(diff.len() <= 512 * 1024 && diff.len() > 500 * 1024);
        assert!(diff.ends_with("0123456789\n"));
    }

    #[test]
    fn the_diff_never_has_the_content_of_npmrc() {
        let token = "//registry.example/:_authToken=SECRET\n";
        let with_token = |edit: fn(&Fix)| {
            let fix = Fix::with(false, |root| write(root, "app/.npmrc", "a=1\n"));
            write(&fix.copy, "page.txt", "task\n");
            write(&fix.copy, "app/.npmrc", token);
            // As the person or an agent could do in a terminal.
            let git = fix.project.open_at(&fix.copy).unwrap();
            git.run(&["add", "--force", "app/.npmrc"]).unwrap();
            git.run(&["commit", "--quiet", "-m", "token"]).unwrap();
            edit(&fix);
            let diff = fix.review().diff;
            assert!(diff.contains("+task") || !fix.copy.exists(), "{diff}");
            assert!(!diff.contains("SECRET"), "{diff}");
        };
        with_token(|fix| write(&fix.copy, "app/.npmrc", "a=2\n"));
        with_token(|fix| fs::remove_dir_all(&fix.copy).unwrap());
        // In the base: the task takes the token out, and deletes the file.
        for edit in [
            |copy: &Path| write(copy, ".npmrc", "a=2\n"),
            |copy: &Path| fs::remove_file(copy.join(".npmrc")).unwrap(),
        ] {
            let fix = Fix::new();
            write(fix.root(), ".npmrc", token);
            let git = fix.folder();
            git.run(&["add", "--force", ".npmrc"]).unwrap();
            git.run(&["commit", "--quiet", "-m", "token"]).unwrap();
            finish::update(&fix.in_copy(), &fix.task()).unwrap();
            edit(&fix.copy);
            let review = fix.review();
            assert_eq!(names(&review.files), [".npmrc"]);
            assert!(!review.diff.contains("SECRET"), "{}", review.diff);
        }
    }

    #[test]
    fn a_folder_with_many_leftovers_is_one_of_them() {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        for at in 0..25 {
            write(&fix.copy, &format!("notes/deep/{at}.txt"), "task\n");
            write(&fix.copy, &format!("{at}.log"), "task\n");
            write(&fix.copy, &format!("page{at}.txt"), "task\n");
            write(fix.root(), &format!("page{at}.txt"), "mine\n");
        }
        write(&fix.copy, ".vscode/settings.json", "{}");
        let review = fix.review();
        let shown = left(&review);
        assert_eq!(shown.len(), 27);
        assert!(shown.contains(&("notes/", false)) && shown.contains(&("3.log", false)));
        assert!(shown.contains(&(".vscode/settings.json", false)));
        write(fix.root(), "notes/deep/3.txt", "mine\n");
        assert!(left(&fix.review()).contains(&("notes/", true)));
        // A message has the first 20 names.
        let error = fix.refused(&["page0.txt", "page3.txt", "e mais 5"]);
        assert!(!error.contains("page9.txt"), "{error}");
        for at in 0..25 {
            fs::remove_file(fix.root().join(format!("page{at}.txt"))).unwrap();
        }
        fix.conclude().unwrap();
        fix.clean_up(&["notes/"]).unwrap();
        for at in 0..25 {
            let name = format!("notes/deep/{at}.txt");
            assert_eq!(read(fix.root(), &name), "task\n");
        }
        assert!(!fix.root().join("3.log").exists() && !fix.copy.exists());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_folder_that_cannot_be_read_is_named_and_does_not_stop() {
        use std::os::unix::{ffi::OsStrExt, fs::PermissionsExt};
        let mode = |path: &Path, mode| {
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
        };
        let odd = std::ffi::OsStr::from_bytes(b"caf\xe9.log");
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        write(&fix.copy, "notes/ok.txt", "a\n");
        write(&fix.copy, "notes/odd/a.txt", "a\n");
        fs::write(fix.copy.join("notes/odd").join(odd), "a\n").unwrap();
        write(&fix.copy, "notes/shut/a.txt", "a\n");
        mode(&fix.copy.join("notes/shut"), 0);
        write(&fix.copy, "logs/a.txt", "a\n");
        fs::write(fix.copy.join("logs").join(odd), "a\n").unwrap();
        let expected = ["logs/", "notes/odd/", "notes/ok.txt", "notes/shut/"];
        assert_eq!(left(&fix.review()), expected.map(|path| (path, false)));
        fix.conclude().unwrap();
        for path in ["logs/", "notes/odd/", "notes/shut/"] {
            let error = fix.clean_up(&[path]).err().unwrap().to_string();
            assert!(error.contains(path), "{error}");
        }
        fix.clean_up(&["notes/ok.txt"]).unwrap();
        assert_eq!(read(fix.root(), "notes/ok.txt"), "a\n");
        assert!(!fix.copy.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_place_of_a_folder_leaves_the_mode_of_the_other_one() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let fix = Fix::new();
        let outside = fix.root().with_file_name("outside");
        let folder = outside.join("in");
        fs::create_dir_all(&folder).unwrap();
        symlink(&folder, fix.copy.join("link")).unwrap();
        symlink(&outside, fix.copy.join("above")).unwrap();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0)).unwrap();
        for path in ["link", "above/in"] {
            make_readable(&fix.copy, path);
            let mode = folder.symlink_metadata().unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0, "{path}");
        }
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn leftovers_are_named_and_only_the_chosen_ones_go_to_the_folder() {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        // In Git, and changed out of its commits.
        write(&fix.copy, "key.pem", "of the task\n");
        write(&fix.copy, "x.log", "a\n");
        write(&fix.copy, "notes/one.txt", "1\n");
        write(&fix.copy, "notes/two.txt", "2\n");
        write(&fix.copy, "node_modules/lib/index.js", "");
        write(&fix.copy, "notes/dist/index.js", "");
        write(&fix.copy, "Só aqui.local", "a\n");
        write(fix.root(), "x.log", "b\n");
        write(fix.root(), "notes/two.txt", "2\n");
        let review = fix.review();
        assert_eq!(
            left(&review),
            [
                ("Só aqui.local", false),
                ("key.pem", true),
                ("notes/one.txt", false),
                ("x.log", true)
            ]
        );
        let generated = ["node_modules/", "notes/dist/"].map(String::from);
        assert_eq!(review.generated, BTreeSet::from(generated));
        let asked = |keep: &str| {
            let keep = [keep.to_owned()];
            leftovers_in(&fix.places().unwrap(), &fix.task(), &keep)
        };
        assert_eq!(asked("x.log").unwrap(), review.leftovers);
        for other in ["page.txt", "notes/two.txt", "../x.log"] {
            assert!(asked(other).is_err());
        }
        fix.conclude().unwrap();
        assert_eq!(left(&fix.review()), left(&review));
        fix.clean_up(&["key.pem", "notes/one.txt"]).unwrap();
        assert_eq!(read(fix.root(), "key.pem"), "of the task\n");
        assert_eq!(read(fix.root(), "notes/one.txt"), "1\n");
        assert_eq!(read(fix.root(), "x.log"), "b\n");
        assert!(!fix.root().join("Só aqui.local").exists());
        assert!(!fix.root().join("node_modules").exists());
        assert!(!fix.copy.exists());
    }

    #[test]
    fn a_conclusion_never_changes_a_file_that_braid_keeps_out() {
        for discard in [false, true] {
            let fix = Fix::new();
            fix.in_base(".env", "A=1\n");
            fix.in_base("old.key", "old\n");
            finish::update(&fix.in_copy(), &fix.task()).unwrap();
            // Only the choice of the person tells that this one is local.
            let choose = |task: &mut Task| {
                task.local_files.insert("mine.local".into(), String::new());
            };
            fix.store.change(&fix.id, choose).unwrap();
            write(&fix.copy, "page.txt", "task\n");
            let kept = [
                (".env", "A=2\n"),
                (".env.local", "SECRET=2\n"),
                ("app/.npmrc", "_auth=x\n"),
                ("key.pem", "of the task\n"),
                ("mine.local", "mine\n"),
                ("new.key", "new\n"),
            ];
            for (name, content) in kept {
                write(&fix.copy, name, content);
            }
            fs::remove_file(fix.copy.join("old.key")).unwrap();
            write(&fix.copy, "nested/a.txt", "a\n");
            let nested = fix.copy.join("nested");
            let path = nested.to_str().unwrap();
            fix.in_copy().run(&["init", "--quiet", path]).unwrap();
            commit(&fix.project.open_at(&nested).unwrap(), "inside");
            // Of the agent or of the person: nothing tells them apart.
            fix.by_hand(&[
                ".env",
                ".env.local",
                "app",
                "key.pem",
                "mine.local",
                "nested",
                "new.key",
                "old.key",
                "page.txt",
            ]);
            write(&fix.copy, "nested/a.txt", "again\n");
            commit(&fix.project.open_at(&nested).unwrap(), "inside, later");

            let review = fix.review();
            assert_eq!(names(&review.files), ["page.txt"]);
            let withheld = [
                ".env",
                ".env.local",
                "app/.npmrc",
                "key.pem",
                "mine.local",
                "nested/",
                "new.key",
                "old.key",
            ];
            assert_eq!(review.withheld, withheld);
            let on_disk = [
                (".env", true),
                (".env.local", true),
                ("app/.npmrc", false),
                ("key.pem", true),
                ("mine.local", false),
                ("nested/", false),
                ("new.key", false),
            ];
            assert_eq!(left(&review), on_disk);
            let asked = || {
                let keep = [".env", "new.key"].map(String::from);
                leftovers_in(&fix.places().unwrap(), &fix.task(), &keep).unwrap()
            };
            assert_eq!(asked(), review.leftovers);
            if discard {
                fix.discard().unwrap();
            } else {
                assert_eq!(fix.conclusion(), ["page.txt"]);
            }
            for (name, content) in kept {
                assert_eq!(read(&fix.copy, name), content);
            }
            // Git no longer shows them as pending, and they are still there to choose.
            assert_eq!(left(&fix.review()), on_disk);
            assert_eq!(asked(), review.leftovers);
            fix.clean_up(&[".env", "new.key"]).unwrap();
            assert!(!fix.copy.exists() && !fix.has_branch());
            for (name, content) in [
                (".env", "A=2\n"),
                (".env.local", "SECRET=1\n"),
                ("key.pem", "key\n"),
                ("new.key", "new\n"),
                ("old.key", "old\n"),
            ] {
                assert_eq!(read(fix.root(), name), content);
            }
        }
    }

    #[test]
    fn a_secret_stays_out_whatever_was_checked_out_when_its_request_ended() {
        for away in [&["--detach"][..], &["-c", "other"]] {
            let fix = Fix::new();
            let branch = fix.task().branch.unwrap();
            let finished = fix.request(|git| {
                write(&fix.copy, "new.key", "x\n");
                write(&fix.copy, "page.txt", "task\n");
                fix.by_hand(&["new.key", "page.txt"]);
                git.run(&[&["switch", "--quiet"], away].concat()).unwrap();
            });
            assert_eq!(finished.withheld, ["new.key"]);
            assert!(finished.warning.unwrap().contains("new.key"));
            // This one starts from a branch that already has it.
            let finished = fix.request(|git| {
                git.run(&["switch", "--quiet", &branch]).unwrap();
                write(&fix.copy, "gone.txt", "task\n");
            });
            assert!(finished.warning.is_none() && finished.withheld.is_empty());
            assert_eq!(fix.review().withheld, ["new.key"]);
            assert_eq!(fix.conclusion(), ["gone.txt", "page.txt"]);
            assert!(!fix.root().join("new.key").exists());
        }
    }

    #[test]
    fn what_the_base_has_is_never_undone_by_a_conclusion() {
        let git_of = |fix: &Fix, args: &[&str]| drop(fix.folder().run(args).unwrap());
        // Another branch, which the task merges and the base gets later.
        let fix = Fix::new();
        let base = fix.task().base.unwrap().branch;
        fix.in_base(".env", "A=1\n");
        finish::update(&fix.in_copy(), &fix.task()).unwrap();
        git_of(&fix, &["switch", "--quiet", "-c", "feature"]);
        fix.in_base(".env", "A=2\n");
        fix.in_base("ca.crt", "cert\n");
        git_of(&fix, &["switch", "--quiet", &base]);
        let finished = fix.request(|git| {
            write(&fix.copy, "page.txt", "task\n");
            fix.by_hand(&["page.txt"]);
            git.run(&["merge", "--quiet", "--no-edit", "feature"])
                .unwrap();
        });
        assert_eq!(finished.withheld, [".env", "ca.crt"]);
        assert_eq!(fix.review().withheld, [".env", "ca.crt"]);
        git_of(&fix, &["merge", "--quiet", "--ff-only", "feature"]);
        assert!(fix.review().withheld.is_empty());
        assert_eq!(fix.conclusion(), ["page.txt"]);
        assert_eq!(read(fix.root(), ".env"), "A=2\n");
        assert_eq!(read(fix.root(), "ca.crt"), "cert\n");

        // The version of the base alone, and then a merge that stops at another file.
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "ours\n");
        fix.by_hand(&["page.txt"]);
        fix.in_base("key.pem", "newer\n");
        fix.in_base("page.txt", "theirs\n");
        fix.request(|git| {
            git.run(&["checkout", &base, "--", "key.pem"]).unwrap();
            fix.by_hand(&["key.pem"]);
            assert!(git.run(&["merge", &base]).is_err());
        });
        assert!(fix.review().withheld.is_empty());
        fix.request(|_| write(&fix.copy, "page.txt", "both\n"));
        assert_eq!(fix.conclusion(), ["page.txt"]);
        assert_eq!(read(fix.root(), "key.pem"), "newer\n");

        // The files of the base without its commits, as `merge --squash` leaves them.
        let fix = Fix::new();
        fix.in_base("key.pem", "newer\n");
        fix.in_base("new.env", "A=1\n");
        let finished = fix.request(|git| {
            let source = format!("--source={base}");
            git.run(&["restore", &source, "--staged", "--worktree", "."])
                .unwrap();
            fix.by_hand(&["key.pem", "new.env"]);
            write(&fix.copy, "page.txt", "task\n");
        });
        assert!(finished.withheld.is_empty() && finished.warning.is_none());
        assert_eq!(fix.conclusion(), ["page.txt"]);
        assert_eq!(read(fix.root(), "key.pem"), "newer\n");
        assert_eq!(read(fix.root(), "new.env"), "A=1\n");
    }

    #[test]
    fn a_rename_in_the_base_never_takes_a_secret_to_an_ordinary_name() {
        for (old, new) in [(".env", ".env.example"), ("key.pem", "key.txt")] {
            let fix = Fix::new();
            fix.in_base(old, "A=1\nB=2\nC=3\n");
            fix.update();
            fix.request(|_| {
                write(&fix.copy, old, "A=1\nB=2\nC=3\nTOKEN=x9\n");
                fix.by_hand(&[old]);
            });
            let second = fix.request(|_| write(&fix.copy, "page.txt", "task\n"));
            fix.moved(old, new);
            // The new name, as the base has it, and the other file.
            let check = |withheld: &[&str]| {
                let review = fix.review();
                assert_eq!(names(&review.files), ["page.txt"]);
                assert_eq!(review.withheld, withheld);
                assert!(!review.diff.contains("x9"), "{}", review.diff);
                assert_eq!(left(&review).len(), withheld.len());
            };
            check(&[old]);
            fix.refused(&[&format!(": {old}.")]);
            fs::remove_file(fix.copy.join(old)).unwrap();
            assert!(fix.update().is_empty());
            assert_eq!(read(&fix.copy, new), "A=1\nB=2\nC=3\n");
            check(&[]);

            // Undoing a request puts together the files before it and the base.
            assert!(fix.go_back(second).is_empty());
            assert_eq!(read(&fix.copy, new), "A=1\nB=2\nC=3\n");
            assert_eq!(read(&fix.copy, "page.txt"), PAGE);
            assert!(!fix.copy.join(old).exists());

            write(&fix.copy, "page.txt", "again\n");
            assert_eq!(fix.conclusion(), ["page.txt"]);
            fix.has_no("x9", &[new, "page.txt"]);
            assert!(!fix.root().join(old).exists());
        }

        // An ordinary file to a name that is withheld, where the base keeps its own.
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "one\n\ntwo\n\nthree\ntask\n");
        fix.moved("page.txt", "page.key");
        let review = fix.review();
        assert!(review.files.is_empty());
        assert_eq!(review.withheld, ["page.key"]);
        assert!(fix.conclusion().is_empty());
        assert_eq!(read(fix.root(), "page.key"), PAGE);
        assert_eq!(left(&fix.review()), [("page.key", true)]);
    }

    #[test]
    fn an_update_brings_what_the_review_showed() {
        for key in [false, true] {
            let start = || {
                let fix = Fix::new();
                if key {
                    write(&fix.copy, "new.key", "x9\n");
                    fix.by_hand(&["new.key"]);
                }
                fix
            };
            let page = |end: &str| format!("{PAGE}{end}\n");
            // One side renames what the other one edits.
            let fix = start();
            write(&fix.copy, "page.txt", &page("task"));
            fix.moved("page.txt", "moved.txt");
            assert_eq!(fix.conclusion(), ["moved.txt"]);
            assert_eq!(read(fix.root(), "moved.txt"), page("task"));
            let fix = start();
            fs::rename(fix.copy.join("page.txt"), fix.copy.join("moved.txt")).unwrap();
            fix.in_base("page.txt", &page("base"));
            assert_eq!(fix.conclusion(), ["moved.txt", "page.txt"]);
            assert_eq!(read(fix.root(), "moved.txt"), page("base"));

            // The person has Git take a new file to the folder that the base renamed.
            let fix = start();
            let args = ["config", "merge.directoryRenames", "true"];
            fix.folder().run(&args).unwrap();
            write(&fix.copy, "lib/new.txt", "task\n");
            fix.moved("lib", "src");
            assert_eq!(fix.conclusion(), ["src/new.txt"]);
        }
    }

    #[test]
    fn a_file_and_a_folder_of_one_name_can_be_settled_next_to_a_key() {
        use finish::Side;
        for (ours, theirs) in [("out", "out/o.txt"), ("out/o.txt", "out")] {
            for side in [Side::Task, Side::Base] {
                let fix = Fix::new();
                write(&fix.copy, ours, "task\n");
                write(&fix.copy, "new.key", "x9\n");
                fix.by_hand(&["new.key", "out"]);
                fix.in_base(theirs, "base\n");
                assert_eq!(fix.update().len(), 1);
                // The name that Git gives to the file.
                let file = fix.settle(side);
                assert!(file.starts_with("out~"), "{file}");
                let expected: &[&str] = match (ours, side) {
                    ("out", Side::Task) => &[&file],
                    ("out", _) => &[],
                    (_, Side::Task) => &["out", "out/o.txt"],
                    _ => &["out", "out/o.txt", &file],
                };
                assert_eq!(fix.conclusion(), expected);
                fix.has_no("x9", &[]);
                assert_eq!(read(&fix.copy, "new.key"), "x9\n");
            }
        }
    }

    #[test]
    fn a_key_where_the_base_has_a_folder_or_a_file_never_gets_another_name() {
        for (name, theirs) in [
            ("credentials", "credentials/a.txt"),
            ("n.key", "n.key/a.txt"),
            ("certs/n.key", "certs"),
        ] {
            for tracked in [false, true] {
                let fix = Fix::new();
                if tracked {
                    fix.in_base(name, "base\n");
                    fix.update();
                    finish::delete_file(fix.root(), name).unwrap();
                }
                write(&fix.copy, name, "x9\n");
                write(&fix.copy, "page.txt", "task\n");
                fix.by_hand(&[name, "page.txt"]);
                fix.in_base(theirs, "base\n");
                fix.refused(&[&format!(": {name}.")]);
                assert_eq!(read(&fix.copy, name), "x9\n");
                fs::remove_file(fix.copy.join(name)).unwrap();
                assert_eq!(fix.conclusion(), ["page.txt"]);
                fix.has_no("x9", &["page.txt", theirs]);
            }
        }
    }

    #[test]
    fn a_key_that_both_sides_changed_stops_until_it_is_moved_away() {
        for by_hand in [false, true] {
            let fix = Fix::new();
            write(&fix.copy, "page.txt", "task\n");
            write(&fix.copy, "key.pem", "of the task\n");
            if by_hand {
                fix.by_hand(&["key.pem"]);
            }
            fix.in_base("key.pem", "newer\n");
            fix.refused(&[": key.pem."]);
            fs::remove_file(fix.copy.join("key.pem")).unwrap();
            assert_eq!(fix.conclusion(), ["page.txt"]);
            for folder in [fix.root(), &fix.copy] {
                assert_eq!(read(folder, "key.pem"), "newer\n");
            }

            // In a folder that is a file in the base.
            let fix = Fix::new();
            fix.in_base("certs/a.pem", "a\n");
            fix.in_base("certs/readme", "a\n");
            fix.update();
            write(&fix.copy, "page.txt", "task\n");
            write(&fix.copy, "certs/a.pem", "of the task\n");
            if by_hand {
                fix.by_hand(&["certs/a.pem"]);
            }
            fs::remove_dir_all(fix.root().join("certs")).unwrap();
            fix.in_base("certs", "file\n");
            fix.refused(&[": certs/a.pem."]);
            fs::remove_file(fix.copy.join("certs/a.pem")).unwrap();
            assert_eq!(fix.conclusion(), ["page.txt"]);
            assert_eq!(read(&fix.copy, "certs"), "file\n");
        }
    }

    /// The keys are on disk as `with_keys` wrote them, and the review names and offers them.
    fn has_keys(fix: &Fix) {
        assert_eq!(read(&fix.copy, "key.pem"), "of the task\n");
        assert_eq!(read(&fix.copy, "new.key"), "x9\n");
        let review = fix.review();
        assert_eq!(review.withheld, ["key.pem", "new.key"]);
        assert_eq!(left(&review), [("key.pem", true), ("new.key", false)]);
    }

    /// A task with a change, and then two keys that the agent commits.
    fn with_keys() -> Fix {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        fix.request(|_| {
            write(&fix.copy, "key.pem", "of the task\n");
            write(&fix.copy, "new.key", "x9\n");
            fix.by_hand(&["key.pem", "new.key"]);
        });
        has_keys(&fix);
        fix
    }

    #[test]
    fn a_key_that_the_base_did_not_touch_stays_in_the_copy() {
        let made = |fix: &Fix| -> usize {
            let count = || {
                let count = fix.in_copy().text(&["rev-list", "--count", "HEAD"]);
                count.unwrap().parse::<usize>().unwrap()
            };
            let before = count();
            fix.in_base("other.txt", "base\n");
            assert!(fix.update().is_empty());
            count() - before
        };
        // The one of the base, and the merge.
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        fix.by_hand(&["page.txt"]);
        assert_eq!(made(&fix), 2);

        // And the one that leaves the keys out.
        let fix = with_keys();
        assert_eq!(made(&fix), 3);
        has_keys(&fix);
        let brought = between(&fix.folder(), "HEAD", &fix.task().branch.unwrap()).unwrap();
        assert_eq!(names(&brought), ["page.txt"]);
        assert_eq!(fix.conclusion(), ["page.txt"]);
    }

    #[test]
    fn a_cancelled_update_leaves_the_keys_in_the_copy() {
        let fix = with_keys();
        let last = fix.request(|_| write(&fix.copy, "gone.txt", "task\n"));
        fix.in_base("page.txt", "base\n");
        assert_eq!(fix.update().len(), 1);
        let (git, task) = (fix.in_copy(), fix.task());
        let lost = finish::cancel_update(&git, &task, &[]).unwrap();
        assert!(lost.is_empty(), "{lost:?}");
        has_keys(&fix);
        assert_eq!(read(&fix.copy, "page.txt"), "task\n");
        // The request did not touch them, and undoing it does not name them.
        assert_eq!(fix.go_back(last), [""; 0]);
        has_keys(&fix);
        assert_eq!(read(&fix.copy, "gone.txt"), "gone\n");
    }

    #[test]
    fn undoing_a_request_changes_only_its_files_next_to_a_key() {
        for cleaned in [false, true] {
            let fix = Fix::new();
            fix.request(|_| {
                write(&fix.copy, ".npmrc", "_auth=x9\n");
                write(&fix.copy, "page.txt", &format!("{PAGE}task\n"));
                fix.by_hand(&[".npmrc", "page.txt"]);
            });
            let second = fix.request(|_| {
                write(&fix.copy, "gone.txt", "task\n");
                if cleaned {
                    write(&fix.copy, ".npmrc", "a=1\n");
                }
            });
            fix.moved("page.txt", "moved.txt");
            assert!(fix.update().is_empty());
            let mut before = fix.state(&fix.copy).4;
            // The credential does not come back, and the person is told so.
            let named: &[&str] = if cleaned { &[".npmrc"] } else { &[] };
            assert_eq!(fix.go_back(second), named);
            let gone = fix.copy.join("gone.txt").display().to_string();
            assert_eq!(before.insert(gone, b"gone\n".to_vec()).unwrap(), b"task\n");
            assert!(before == fix.state(&fix.copy).4);
        }
    }

    #[test]
    fn a_local_file_that_is_equal_in_the_folder_is_named_only_when_the_task_committed_it() {
        let fix = Fix::new();
        // Git does not ignore it.
        write(&fix.copy, ".gitignore", ".braid/baselines/\n");
        let env = [".env.local"];
        assert_eq!(read(&fix.copy, env[0]), "SECRET=1\n");
        let nothing = fix.request(|_| ());
        assert!(fix.review().withheld.is_empty() && nothing.withheld.is_empty());

        write(&fix.copy, env[0], "SECRET=2\n");
        assert_eq!(fix.review().withheld, env);
        assert_eq!(left(&fix.review()), [(env[0], true)]);
        assert_eq!(fix.request(|_| ()).withheld, env);
        fs::remove_file(fix.root().join(env[0])).unwrap();
        assert_eq!(fix.review().withheld, env);

        write(fix.root(), env[0], "SECRET=2\n");
        assert!(fix.review().withheld.is_empty() && left(&fix.review()).is_empty());
        assert_eq!(fix.request(|_| fix.by_hand(&env)).withheld, env);
        assert_eq!(fix.review().withheld, env);
    }

    #[test]
    fn a_review_names_a_withheld_file_as_the_copy_has_it() {
        for (old, new) in [("long.pem", "moved.pem"), ("certs", "tls")] {
            let own = if old == "certs" { "certs/new.key" } else { old };
            for discard in [false, true] {
                let fix = Fix::new();
                for name in ["long.pem", "certs/1", "certs/2", "certs/3"] {
                    fix.in_base(name, &format!("a\nb\nc\n{name}\n"));
                }
                finish::update(&fix.in_copy(), &fix.task()).unwrap();
                write(&fix.copy, own, "a\nb\nc\nof the task\n");
                fix.by_hand(&[own]);
                fix.moved(old, new);
                let check = || {
                    let review = fix.review();
                    let names: Vec<&str> = left(&review).iter().map(|left| left.0).collect();
                    assert_eq!(names, [own]);
                    review.withheld
                };
                assert_eq!(check(), [own]);
                if discard {
                    fix.discard().unwrap();
                    assert_eq!(check(), [own]);
                } else {
                    assert!(fix.conclusion().is_empty());
                    check();
                }
                fix.clean_up(&[own]).unwrap();
                assert_eq!(read(fix.root(), own), "a\nb\nc\nof the task\n");
            }
        }
    }

    #[test]
    fn a_review_of_a_file_that_is_a_folder_in_the_base_is_the_same_later() {
        let fixes = [".env.x", "out"].map(|name| {
            let fix = Fix::new();
            write(&fix.copy, name, "task\n");
            fix.by_hand(&[name]);
            fix.in_base(&format!("{name}/a.txt"), "base\n");
            let review = fix.review();
            (fix, name, review)
        });
        // A draft of another second.
        std::thread::sleep(std::time::Duration::from_millis(1_100));
        for (fix, name, review) in fixes {
            let withheld: &[&str] = if name == "out" { &[] } else { &[name] };
            assert_eq!(review.withheld, withheld);
            assert_eq!(fix.review().revision, review.revision, "{name}");
            let places = fix.places().unwrap();
            discard_in(&places, &fix.store, fix.task(), &review.revision).unwrap();
            fix.clean_up(&[]).unwrap();
        }
    }

    #[test]
    fn a_kept_file_never_comes_back_over_one_of_the_task() {
        for by_hand in [false, true] {
            // A folder with a key becomes a file.
            let fix = Fix::new();
            fix.in_base("certs/a.pem", "a\n");
            fix.in_base("certs/readme", "a\n");
            finish::update(&fix.in_copy(), &fix.task()).unwrap();
            fs::remove_dir_all(fix.copy.join("certs")).unwrap();
            write(&fix.copy, "certs", "task\n");
            if by_hand {
                fix.by_hand(&["certs"]);
            }
            let review = fix.review();
            let files = ["certs", "certs/a.pem", "certs/readme"];
            assert_eq!(names(&review.files), files);
            assert!(review.withheld.is_empty() && review.leftovers.is_empty());
            assert_eq!(fix.conclusion(), files);
            assert_eq!(read(fix.root(), "certs"), "task\n");

            // A key becomes a folder: with a file of the task in it, and with only another key.
            for more in [false, true] {
                let fix = Fix::new();
                fix.in_base("x.key", "x\n");
                finish::update(&fix.in_copy(), &fix.task()).unwrap();
                fs::remove_file(fix.copy.join("x.key")).unwrap();
                write(&fix.copy, "x.key/b.pem", "b\n");
                if more {
                    write(&fix.copy, "x.key/a.txt", "task\n");
                }
                if by_hand {
                    fix.by_hand(&["x.key"]);
                }
                let review = fix.review();
                assert_eq!(left(&review), [("x.key/b.pem", true)]);
                if more {
                    assert_eq!(review.withheld, ["x.key/b.pem"]);
                    assert_eq!(fix.conclusion(), ["x.key", "x.key/a.txt"]);
                    assert_eq!(read(fix.root(), "x.key/a.txt"), "task\n");
                    assert!(!fix.root().join("x.key/b.pem").exists());
                } else {
                    assert_eq!(review.withheld, ["x.key", "x.key/b.pem"]);
                    assert!(fix.conclusion().is_empty());
                    assert_eq!(read(fix.root(), "x.key"), "x\n");
                }
            }
        }
    }

    #[test]
    fn a_review_names_a_key_apart_also_when_the_task_cannot_end() {
        let fix = Fix::new();
        write(&fix.copy, "new.key", "x\n");
        write(&fix.copy, "page.txt", "ours\n");
        fix.by_hand(&["new.key", "page.txt"]);
        let check = || {
            let review = fix.review();
            assert_eq!(names(&review.files), ["page.txt"]);
            assert_eq!(review.withheld, ["new.key"]);
            review.blocker
        };
        // In conflict with the base, and then without it.
        fix.in_base("page.txt", "theirs\n");
        assert_eq!(check(), None);
        let args = ["branch", "--quiet", "-m", "another"];
        fix.folder().run(&args).unwrap();
        assert_eq!(check(), Some(Blocker::BaseGone));
    }

    #[test]
    fn a_renamed_key_stays_and_the_new_name_arrives() {
        let fix = Fix::new();
        fs::rename(fix.copy.join("key.pem"), fix.copy.join("notes.txt")).unwrap();
        fix.by_hand(&["key.pem", "notes.txt"]);
        assert_eq!(fix.review().withheld, ["key.pem"]);
        assert_eq!(fix.conclusion(), ["notes.txt"]);
        assert_eq!(read(fix.root(), "key.pem"), "key\n");
        assert!(fix.review().leftovers.is_empty());
        fix.clean_up(&[]).unwrap();
    }

    #[test]
    fn a_local_file_that_the_task_took_is_named_only_when_it_differs() {
        let fix = Fix::new();
        assert_eq!(left(&fix.review()), []);
        write(&fix.copy, ".env.local", "SECRET=2\n");
        assert_eq!(left(&fix.review()), [(".env.local", true)]);
        fs::remove_file(fix.root().join(".env.local")).unwrap();
        assert_eq!(left(&fix.review()), [(".env.local", false)]);
    }

    #[cfg(unix)]
    #[test]
    fn what_braid_cannot_copy_is_named_and_stays_with_the_copy() {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        write(&fix.copy, ".vscode/settings.json", "{}");
        write(&fix.copy, "nested/a.txt", "a\n");
        let nested = fix.copy.join("nested");
        let git = fix.project.open().unwrap();
        git.run(&["init", "--quiet", nested.to_str().unwrap()])
            .unwrap();
        std::os::unix::fs::symlink("page.txt", fix.copy.join("a.log")).unwrap();
        let paths = [".vscode/settings.json", "a.log", "nested/"];
        assert_eq!(left(&fix.review()), paths.map(|path| (path, false)));
        fix.conclude().unwrap();
        for path in paths {
            let error = fix.clean_up(&["page.txt", path]).err().unwrap().to_string();
            assert!(error.contains(path), "{error}");
            // The same answer, before the conclusion.
            let keep = [path.to_owned()];
            let error = leftovers_in(&fix.places().unwrap(), &fix.task(), &keep);
            assert!(error.err().unwrap().to_string().contains(path));
            assert!(fix.copy.join(path).symlink_metadata().is_ok());
            assert!(fix.task().copy.is_some());
        }
        fix.clean_up(&[]).unwrap();
        assert!(!fix.copy.exists());
    }

    #[test]
    fn baselines_return_without_a_question() {
        let other = ".braid/baselines/b.json";
        let fix = Fix::with(false, |root| write(root, other, "start"));
        write(&fix.copy, "page.txt", "task\n");
        // Changed only here, made here, and changed only in the folder.
        write(&fix.copy, MARK, "task");
        write(&fix.copy, ".braid/baselines/new.json", "task");
        write(fix.root(), other, "folder");
        assert_eq!(left(&fix.review()), []);
        fix.conclude().unwrap();
        fix.clean_up(&[]).unwrap();
        assert_eq!(read(fix.root(), MARK), "task");
        assert_eq!(read(fix.root(), ".braid/baselines/new.json"), "task");
        assert_eq!(read(fix.root(), other), "folder");

        // Changed in both.
        for (keep, result) in [(&[][..], "folder"), (&[MARK][..], "task")] {
            let fix = Fix::new();
            write(&fix.copy, MARK, "task");
            write(fix.root(), MARK, "folder");
            assert_eq!(left(&fix.review()), [(MARK, true)]);
            fix.conclude().unwrap();
            fix.clean_up(keep).unwrap();
            assert_eq!(read(fix.root(), MARK), result);
        }
    }

    #[test]
    fn the_files_of_braid_that_a_discard_loses_are_named() {
        let (new, other) = (".braid/baselines/new.json", ".braid/baselines/b.json");
        let fix = Fix::with(false, |root| write(root, other, "start"));
        let earlier = fix.review();
        assert!(earlier.of_braid.is_empty());
        // Changed only here, made here, and changed only in the folder.
        write(&fix.copy, MARK, "task");
        write(&fix.copy, new, "task");
        write(fix.root(), other, "folder");
        let review = fix.review();
        assert_eq!(review.of_braid, [MARK, new]);
        assert_eq!(left(&review), []);
        let places = fix.places().unwrap();
        assert!(discard_in(&places, &fix.store, fix.task(), &earlier.revision).is_err());
        // Changed in both, it is asked about, and named once.
        write(fix.root(), MARK, "folder");
        let review = fix.review();
        assert_eq!(review.of_braid, [new]);
        assert_eq!(left(&review), [(MARK, true)]);
        fix.discard().unwrap();
        // Until the copy is removed.
        assert_eq!(fix.review().of_braid, [new]);
    }

    #[test]
    fn what_was_edited_after_the_end_is_named_and_a_branch_that_moved_stays() {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        fix.conclude().unwrap();
        write(&fix.copy, "page.txt", "later\n");
        write(&fix.copy, "later.txt", "later\n");
        let review = fix.review();
        assert_eq!(left(&review), [("later.txt", false), ("page.txt", true)]);
        assert!(review.files.is_empty() && review.pending.is_empty());
        changes::commit(&fix.in_copy(), "later").unwrap();
        assert_eq!(left(&fix.review()), []);
        let branch = fix.task().branch.unwrap();
        let error = fix.clean_up(&[]).err().unwrap().to_string();
        assert!(error.contains(&branch), "{error}");
        assert!(fix.task().copy.is_none() && !fix.copy.exists());
        assert!(fix.has_branch());
    }

    #[test]
    fn only_branches_of_braid_are_deleted() {
        let fix = Fix::new();
        let base = fix.task().base.unwrap().branch;
        let git = fix.folder();
        git.run(&["branch", "braid/other-00000000"]).unwrap();
        write(&fix.copy, "page.txt", "task\n");
        let good = fix.task();
        let outside = fix.root().with_file_name("outside");
        write(&outside, "a.txt", "a\n");
        for (branch, copy) in [
            (base.as_str(), &fix.copy),
            ("braid/other-00000000", &fix.copy),
            (good.branch.as_deref().unwrap(), &outside),
        ] {
            let edit = |task: &mut Task| {
                (task.branch, task.copy) = (Some(branch.into()), Some(copy.clone()));
            };
            let places = fix.places().unwrap();
            let revision = fix.review().revision;
            fix.store.change(&fix.id, edit).unwrap();
            for state in [TaskState::Active, TaskState::Done, TaskState::Discarded] {
                fix.store
                    .change(&fix.id, |task| task.state = state)
                    .unwrap();
                let before = fix.both();
                let results = [
                    conclude_in(&places, &fix.store, fix.task(), &revision).map(|done| done.0),
                    discard_in(&places, &fix.store, fix.task(), &revision),
                    clean_up_in(&places, &fix.store, fix.task(), &[]),
                ];
                assert!(results.iter().all(Result::is_err), "{branch}");
                assert!(fix.both() == before, "{branch}");
            }
            let back = |task: &mut Task| *task = good.clone();
            fix.store.change(&fix.id, back).unwrap();
        }
        assert_eq!(read(&outside, "a.txt"), "a\n");
        // One that is still in progress keeps everything.
        assert!(fix.clean_up(&[]).is_err() && fix.copy.exists());
    }

    #[test]
    fn a_folder_that_is_not_the_copy_is_never_removed() {
        // Without its link to the repository, and no longer listed by it.
        for forget in [false, true] {
            let fix = Fix::new();
            write(&fix.copy, "page.txt", "task\n");
            fix.conclude().unwrap();
            fs::remove_file(fix.copy.join(".git")).unwrap();
            if forget {
                let git = fix.folder();
                let admin = git.git_path("worktrees").unwrap();
                fs::remove_dir_all(admin).unwrap();
                write(&fix.copy, ".git", "gitdir: /nowhere");
            }
            let error = fix.clean_up(&[]).err().unwrap().to_string();
            assert!(error.contains(fix.copy.to_str().unwrap()), "{error}");
            assert_eq!(read(&fix.copy, "page.txt"), "task\n");
            // The way out that the message gives.
            fs::remove_dir_all(&fix.copy).unwrap();
            assert!(fix.clean_up(&[]).unwrap().copy.is_none());
            assert!(!fix.has_branch());
        }
    }

    #[test]
    fn discarding_removes_copy_and_branch_and_leaves_the_folder() {
        let fix = Fix::with(true, |root| write(root, "page.txt", "carried\n"));
        write(&fix.copy, "page.txt", "task\n");
        write(&fix.copy, "x.log", "a\n");
        write(&fix.copy, MARK, "task");
        let review = fix.review();
        assert_eq!(names(&review.files), ["page.txt"]);
        assert_eq!(left(&review), [("x.log", false)]);
        let before = fix.state(fix.root());
        let task = fix.discard().unwrap();
        assert!(task.state == TaskState::Discarded && task.result.is_none());
        let task = fix.clean_up(&[]).unwrap();
        assert!(task.copy.is_none() && !fix.copy.exists() && !fix.has_branch());
        let after = fix.state(fix.root());
        assert_eq!((&after.0, &after.1), (&before.0, &before.1));
        assert_eq!((&after.3, &after.4), (&before.3, &before.4));
        assert_eq!(read(fix.root(), MARK), "start");
        let listed = fix.folder().text(&["worktree", "list"]).unwrap();
        assert_eq!(listed.lines().count(), 1);
        // It cannot be concluded after that.
        assert!(conclude(&fix.store, fix.task(), "").is_err());
    }

    #[test]
    fn a_task_whose_copy_is_gone_can_be_discarded_and_cleaned() {
        let fix = Fix::new();
        write(&fix.copy, "page.txt", "task\n");
        changes::commit(&fix.in_copy(), "request").unwrap();
        fs::remove_dir_all(&fix.copy).unwrap();
        let review = fix.review();
        assert_eq!(names(&review.files), ["page.txt"]);
        let error = fix.conclude().err().unwrap().to_string();
        assert!(error.contains("Abra a tarefa de novo"), "{error}");
        fix.discard().unwrap();
        assert!(fix.clean_up(&[]).unwrap().copy.is_none());
        assert!(!fix.has_branch());
        let listed = fix.folder().text(&["worktree", "list"]).unwrap();
        assert_eq!(listed.lines().count(), 1);
    }

    #[test]
    fn discarding_a_draft_touches_no_git() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::at(temp.path().join(FOLDER));
        let project = temp.path().join("not a repository");
        let task = Task::draft(project, "t".into(), String::new(), vec![]);
        store.save(&task).unwrap();
        let task = discard_draft(&store, &task, || panic!("Git was opened")).unwrap();
        assert!(task.state == TaskState::Discarded);
        assert!(store.load(&task.id).unwrap().state == TaskState::Discarded);
    }

    #[test]
    fn discarding_a_draft_removes_what_a_crash_left() {
        let fix = Fix::new();
        // Before the record knew of the copy, which stays locked.
        let started = fix.task();
        let path = fix.copy.to_str().unwrap();
        let git = fix.folder();
        git.run(&["worktree", "lock", "--reason", "initializing", path])
            .unwrap();
        git.run(&["branch", "braid/other-00000000"]).unwrap();
        let undone = |task: &mut Task| {
            task.state = TaskState::Draft;
            (task.branch, task.copy, task.base) = (None, None, None);
        };
        let draft = fix.store.change(&fix.id, undone).unwrap();
        let before = fix.state(fix.root());
        discard_draft(&fix.store, &draft, || fix.project.open()).unwrap();
        assert!(!fix.copy.exists());
        let after = fix.state(fix.root());
        assert_eq!((&after.1, &after.4), (&before.1, &before.4));
        let branches = git.text(&["branch", "--format=%(refname:short)"]).unwrap();
        assert!(!branches.contains(&started.branch.unwrap()), "{branches}");
        assert!(branches.contains("braid/other-00000000"), "{branches}");

        // A folder that Git does not know, such as the one of a project that is gone.
        let left = fix.store.folder(&fix.id).unwrap().join("project");
        write(&left, ".env.local", "SECRET=1\n");
        let reset = |task: &mut Task| task.state = TaskState::Draft;
        let draft = fix.store.change(&fix.id, reset).unwrap();
        discard_draft(&fix.store, &draft, || Err(invalid("gone"))).unwrap();
        assert!(!left.exists());
        assert!(fix.store.load(&fix.id).unwrap().state == TaskState::Discarded);
    }

    #[test]
    fn concluding_takes_the_origins_of_the_components_to_the_project() {
        let fix = Fix::new();
        let data = fix.store.base.parent().unwrap().to_path_buf();
        let own = fix.copy.with_file_name("origins.json");
        let shared = library_store::origins_of(&data, fix.root());
        write(
            shared.parent().unwrap(),
            "origins.json",
            r#"{"a":"@x/a","b":"@x/b"}"#,
        );
        let saved = || -> BTreeMap<String, String> {
            serde_json::from_slice(&fs::read(&shared).unwrap()).unwrap()
        };
        let before = saved();
        // A copy that recorded nothing uses the ones of the project.
        take_origins(&fix.store, &fix.task()).unwrap();
        assert_eq!(saved(), before);
        fs::write(&own, r#"{"b":"@y/b","c":"@y/c"}"#).unwrap();
        fix.discard().unwrap();
        take_origins(&fix.store, &fix.task()).unwrap();
        assert_eq!(saved(), before);
        let done = |task: &mut Task| task.state = TaskState::Done;
        fix.store.change(&fix.id, done).unwrap();
        take_origins(&fix.store, &fix.task()).unwrap();
        let entries = [("a", "@x/a"), ("b", "@y/b"), ("c", "@y/c")];
        let expected = entries.map(|(key, item)| (key.to_owned(), item.to_owned()));
        assert_eq!(saved(), BTreeMap::from(expected));
        // Only once: the project goes on from there.
        fs::write(&shared, r#"{"b":"@z/b"}"#).unwrap();
        take_origins(&fix.store, &fix.task()).unwrap();
        assert_eq!(saved()["b"], "@z/b");
    }

    #[test]
    fn the_open_documents_follow_the_conclusion() {
        use crate::workspace::{
            project::ProjectRequest,
            task::switch::tests::{edit, in_task, name_in},
        };
        let (project, store, mut ws, task, copy) = in_task();
        let places = || {
            let open = |task: &Task| task.open_copy_with_home(&project.home);
            Places::with(&task, project.open().unwrap(), open).unwrap()
        };
        let revision = || review_in(&places(), &task).unwrap().revision;
        let conclude = |revision: &str| conclude_in(&places(), &store, task.clone(), revision);
        let root = &project.root;
        let open = || {
            let path = root.clone();
            ProjectRequest::Open { path }
                .load(&Default::default())
                .unwrap()
        };

        // Edited after the review: it is saved, and the review got old.
        let old = revision();
        edit(&mut ws, 0);
        let error = with_documents(&mut ws, &task, || conclude(&old))
            .err()
            .unwrap();
        assert!(error.to_string().contains("mudou"), "{error}");
        assert_eq!(name_in(&copy.join("A.fig")), "Edited");
        // Opened by hand from the folder of the project.
        crate::workspace::project::load_document(
            &mut ws,
            &root.join("B.fig"),
            crate::figma::parser::DocumentRole::Screen,
        )
        .unwrap();
        let last = ws.documents.len() - 1;
        edit(&mut ws, last);
        let refused = |ws: &mut WorkspaceState| {
            let error = with_documents(ws, &task, || panic!("it went on"));
            let error = error.err().unwrap().to_string();
            assert!(error.contains("B.fig"), "{error}");
        };
        refused(&mut ws);

        // With the folder of the project open.
        let mut ws = open();
        edit(&mut ws, 1);
        refused(&mut ws);
        let mut ws = open();
        let kept = ws.documents[1].id.clone();
        assert_ne!(ws.documents[0].pages[0].children[0].name, "Edited");
        let revision = revision();
        let (done, warnings) = with_documents(&mut ws, &task, || conclude(&revision)).unwrap();
        assert!(done.state == TaskState::Done && warnings.is_empty());
        assert_eq!(ws.documents[0].pages[0].children[0].name, "Edited");
        assert_eq!(ws.documents[1].id, kept);
        assert_eq!(ws.target_repo_path.as_ref(), Some(root));

        // The conclusion counts even when the documents cannot be read.
        let (_, warnings) = with_documents(&mut ws, &task, || {
            fs::write(root.join("A.fig"), "damaged").unwrap();
            Ok((done, Some("moved".into())))
        })
        .unwrap();
        assert!(warnings.len() == 2 && warnings[0] == "moved");
    }
}
