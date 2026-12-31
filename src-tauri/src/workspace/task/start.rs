//! Starts a task in its own worktree of the project, leaving the person's folder as it is.

use super::{local_files, Base, Store, Task, TaskState};
use crate::{
    error::{AppError, AppResult},
    workspace::{
        git::{
            changes::{pending, working_tree, Change},
            setup, Git,
        },
        iteration::private,
    },
};
use chrono::Utc;
use sha2::{Digest, Sha256};
use std::path::Path;

const SLUG_LIMIT: usize = 40;

pub(crate) struct Offer {
    /// Branch where the folder is.
    pub base: String,
    pub changes: Vec<Change>,
    pub withheld: Vec<String>,
    /// Ignored by Git, that the person may take.
    pub local_files: Vec<String>,
    /// Hash of the base commit, the changes and their content.
    pub revision: String,
}

pub(crate) struct Choice {
    pub carry: bool,
    pub local_files: Vec<String>,
    pub revision: String,
}

#[cfg_attr(test, allow(dead_code))]
pub(crate) fn offer(project: &Path) -> AppResult<Offer> {
    offer_in(&Git::open(project)?)
}

fn offer_in(git: &Git) -> AppResult<Offer> {
    Ok(read(git)?.0)
}

/// The offer, with the base commit and the tree of the changes that it speaks of.
fn read(git: &Git) -> AppResult<(Offer, String, String)> {
    let (base, commit) = setup::task_base(git)?;
    let changes = pending(git)?;
    let tree = working_tree(git, &changes)?;
    let revision = Sha256::digest(format!("{base}\0{commit}\0{tree}"))
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let offer = Offer {
        base,
        local_files: local_files::offered(git)?,
        changes: changes.files,
        withheld: changes.withheld,
        revision,
    };
    Ok((offer, commit, tree))
}

#[cfg_attr(test, allow(dead_code))]
pub(crate) fn start(store: &Store, task: Task, choice: Choice) -> AppResult<Task> {
    let task = start_in(&Git::open(&task.project)?, store, task, choice)?;
    if let Some(copy) = &task.copy {
        // Without them the person is asked again, which is safe.
        let _ = crate::dev_server::carry_approvals(&task.project, copy);
    }
    Ok(task)
}

/// Creates the branch and the copy, and only then saves the task as active. A failure removes
/// what this call created.
fn start_in(git: &Git, store: &Store, mut task: Task, choice: Choice) -> AppResult<Task> {
    if task.state != TaskState::Draft {
        return Err(invalid("Esta tarefa já começou."));
    }
    let (offer, commit, tree) = read(git)?;
    if choice.revision != offer.revision {
        return Err(invalid(
            "A pasta do projeto mudou depois que você conferiu. Revise e comece de novo.",
        ));
    }
    let offered = |name: &String| offer.local_files.contains(name);
    if let Some(name) = choice.local_files.iter().find(|name| !offered(name)) {
        return Err(invalid(&format!(
            "“{name}” não está entre os arquivos oferecidos."
        )));
    }
    let branch = branch_name(&task.title, &task.id);
    let reference = format!("refs/heads/{branch}");
    let folder = store.folder(&task.id)?;
    let name = git.root().file_name();
    let copy = folder.join(name.ok_or_else(|| invalid("A pasta do projeto não tem nome."))?);
    // What is already there is not ours to remove after a failure.
    if copy.symlink_metadata().is_ok()
        || git
            .ask(&["rev-parse", "--verify", "--quiet", &reference])?
            .is_some()
    {
        return Err(invalid(
            "Já existe uma cópia ou um branch desta tarefa. Crie outra tarefa.",
        ));
    }
    let path = copy
        .to_str()
        .ok_or_else(|| invalid("O caminho da cópia precisa ser um texto UTF-8."))?;
    private(&store.base)?;
    private(&folder)?;
    let carried = if choice.carry && !offer.changes.is_empty() {
        let message = "Bring local changes";
        Some(git.text(&["commit-tree", &tree, "-p", &commit, "-m", message])?)
    } else {
        None
    };
    let tip = carried.as_deref().unwrap_or(&commit);
    let mut create = || {
        git.run(&["worktree", "add", "--quiet", "-b", &branch, path, tip])?;
        private(&copy)?;
        local_files::take_all(git.root(), &copy, &local_files::of_braid(git)?)?;
        task.local_files = local_files::take(git.root(), &copy, &choice.local_files)?;
        task.base = Some(Base {
            branch: offer.base.clone(),
            commit: commit.clone(),
        });
        task.branch = Some(branch.clone());
        task.copy = Some(copy.clone());
        task.carried.clone_from(&carried);
        task.state = TaskState::Active;
        task.updated_at = Utc::now();
        store.save(&task)
    };
    if let Err(error) = create() {
        // The first error matters more than a failure to clean up.
        let _ = git.run(&["worktree", "remove", "--force", path]);
        // Only if it still points where this call put it.
        let _ = git.run(&["update-ref", "-d", &reference, tip]);
        return Err(error);
    }
    Ok(task)
}

/// `braid/<title in ASCII>-<start of the id>`.
fn branch_name(title: &str, id: &str) -> String {
    let mut slug = String::new();
    for letter in title.to_lowercase().chars() {
        let letter = match letter {
            'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            'ñ' => 'n',
            // Accents written apart from their letter.
            '\u{300}'..='\u{36f}' => continue,
            other => other,
        };
        if letter.is_ascii_alphanumeric() {
            slug.push(letter);
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    slug.truncate(SLUG_LIMIT);
    let slug = slug.trim_end_matches('-');
    let slug = if slug.is_empty() { "tarefa" } else { slug };
    let short: String = id.chars().take(8).collect();
    format!("braid/{slug}-{short}")
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::git::tests::{commit, Project};
    use std::{collections::BTreeMap, fs, path::Path};

    fn write(root: &Path, path: &str, text: &str) {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    /// A committed project with an edited, a staged, a new and two ignored files.
    fn project() -> Project {
        let project = Project::new();
        write(&project.root, ".gitignore", ".env*\n*.local\nlocal/\n");
        write(&project.root, "a", "one\n");
        write(&project.root, "gone", "bye\n");
        commit(&project.open().unwrap(), "first");
        write(&project.root, "a", "two\n");
        write(&project.root, "staged", "s\n");
        project.open().unwrap().run(&["add", "staged"]).unwrap();
        write(&project.root, "new", "n\n");
        fs::remove_file(project.root.join("gone")).unwrap();
        write(&project.root, ".env.local", "SECRET=1\n");
        write(&project.root, ".env.other", "SECRET=2\n");
        project
    }

    fn store(project: &Project) -> Store {
        let data = project.root.parent().unwrap().join("data");
        fs::create_dir_all(&data).unwrap();
        Store::at(data.join(super::super::FOLDER))
    }

    fn draft(store: &Store, project: &Project, title: &str) -> Task {
        let task: Task = serde_json::from_value(serde_json::json!({
            "id": uuid::Uuid::new_v4(),
            "project": project.root,
            "title": "t",
            "createdAt": Utc::now(),
            "updatedAt": Utc::now(),
        }))
        .unwrap();
        store.save(&task).unwrap();
        Task {
            title: title.into(),
            ..task
        }
    }

    fn choice(project: &Project, carry: bool, files: &[&str]) -> Choice {
        Choice {
            carry,
            local_files: files.iter().map(|file| (*file).into()).collect(),
            revision: offer_in(&project.open().unwrap()).unwrap().revision,
        }
    }

    fn begin(project: &Project, store: &Store, task: Task, choice: Choice) -> AppResult<Task> {
        start_in(&project.open().unwrap(), store, task, choice)
    }

    /// Every file of the folder, and what Git says of it.
    fn snapshot(project: &Project) -> (BTreeMap<String, Vec<u8>>, String, String, String) {
        let mut files = BTreeMap::new();
        for entry in walkdir::WalkDir::new(&project.root)
            .into_iter()
            .filter_entry(|entry| entry.file_name() != ".git")
        {
            let entry = entry.unwrap();
            if entry.file_type().is_file() {
                files.insert(
                    entry.path().display().to_string(),
                    fs::read(entry.path()).unwrap(),
                );
            }
        }
        let git = project.open().unwrap();
        (
            files,
            git.text(&["status", "--porcelain", "--ignored"]).unwrap(),
            git.text(&["ls-files", "-s"]).unwrap(),
            git.text(&["for-each-ref"]).unwrap(),
        )
    }

    fn in_copy(project: &Project, task: &Task, args: &[&str]) -> String {
        let copy = task.copy.as_ref().unwrap();
        project.open_at(copy).unwrap().text(args).unwrap()
    }

    #[test]
    fn starting_with_the_changes_leaves_the_folder_equal() {
        let project = project();
        let store = store(&project);
        let before = snapshot(&project);
        let base = project
            .open()
            .unwrap()
            .text(&["rev-parse", "HEAD"])
            .unwrap();
        let task = draft(&store, &project, "Login");
        let task = begin(&project, &store, task, choice(&project, true, &[])).unwrap();
        let after = snapshot(&project);
        assert_eq!(
            (&after.0, &after.1, &after.2),
            (&before.0, &before.1, &before.2)
        );
        assert!(task.state == TaskState::Active);
        assert_eq!(task.base.as_ref().unwrap().commit, base);
        let branch = task.branch.clone().unwrap();
        assert_eq!(
            in_copy(&project, &task, &["symbolic-ref", "--short", "HEAD"]),
            branch
        );
        assert_eq!(
            in_copy(&project, &task, &["log", "--format=%H %s", "-2"]),
            format!(
                "{} Bring local changes\n{base} first",
                task.carried.as_ref().unwrap()
            )
        );
        assert_eq!(
            in_copy(&project, &task, &["diff", "--name-status", "HEAD~1"]),
            "M\ta\nD\tgone\nA\tnew\nA\tstaged"
        );
        assert_eq!(in_copy(&project, &task, &["status", "--porcelain"]), "");
        let copy = task.copy.clone().unwrap();
        assert_eq!(copy, store.folder(&task.id).unwrap().join("project"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&copy).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700);
        }
        assert_eq!(store.load(&task.id).unwrap().copy, Some(copy));
    }

    #[test]
    fn starting_without_the_changes_takes_only_the_base() {
        let project = project();
        let store = store(&project);
        let task = draft(&store, &project, "Login");
        let task = begin(&project, &store, task, choice(&project, false, &[])).unwrap();
        assert!(task.carried.is_none());
        let copy = task.copy.as_ref().unwrap();
        assert_eq!(fs::read(copy.join("a")).unwrap(), b"one\n");
        assert!(copy.join("gone").exists() && !copy.join("new").exists());
        assert!(!copy.join(".env.local").exists());
        assert_eq!(
            in_copy(&project, &task, &["rev-parse", "HEAD"]),
            task.base.unwrap().commit
        );
    }

    /// Nothing but the draft is left.
    fn assert_nothing(store: &Store, id: &str) {
        let task = store.load(id).unwrap();
        assert!(task.state == TaskState::Draft && task.copy.is_none());
    }

    #[test]
    fn a_change_after_the_offer_is_refused() {
        let project = project();
        let store = store(&project);
        let choice = choice(&project, true, &[]);
        write(&project.root, "a", "three\n");
        let before = snapshot(&project);
        let task = draft(&store, &project, "Login");
        let id = task.id.clone();
        let error = begin(&project, &store, task, choice).err().unwrap();
        assert!(error.to_string().contains("mudou"), "{error}");
        assert_eq!(snapshot(&project), before);
        assert_nothing(&store, &id);
        assert!(!store.folder(&id).unwrap().join("project").exists());
    }

    #[test]
    fn detached_head_and_unfinished_operations_are_explained() {
        let project = project();
        let git = project.open().unwrap();
        let head = git.text(&["rev-parse", "HEAD"]).unwrap();
        let refused = |part: &str| {
            let error = offer_in(&project.open().unwrap())
                .err()
                .unwrap()
                .to_string();
            assert!(error.contains(part), "{error}");
        };
        for name in ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"] {
            let path = project.root.join(".git").join(name);
            fs::write(&path, format!("{head}\n")).unwrap();
            refused("Termine");
            fs::remove_file(path).unwrap();
        }
        for name in ["rebase-merge", "rebase-apply"] {
            let path = project.root.join(".git").join(name);
            fs::create_dir(&path).unwrap();
            refused("Termine");
            fs::remove_dir(path).unwrap();
        }
        git.run(&["update-ref", "--no-deref", "HEAD", &head])
            .unwrap();
        refused("branch");
        let empty = Project::new();
        let error = offer_in(&empty.open().unwrap()).err().unwrap().to_string();
        assert!(error.contains("commit"), "{error}");
        write(&empty.root, ".gitmodules", "");
        let error = offer_in(&empty.open().unwrap()).err().unwrap().to_string();
        assert!(error.contains("submódulos"), "{error}");
    }

    #[test]
    fn a_repository_without_a_git_identity_is_refused() {
        let project = project();
        let store = store(&project);
        let chosen = choice(&project, true, &[]);
        fs::write(project.root.parent().unwrap().join("home/.gitconfig"), "").unwrap();
        let before = snapshot(&project);
        let task = draft(&store, &project, "Login");
        let id = task.id.clone();
        for error in [
            offer_in(&project.open().unwrap()).err(),
            begin(&project, &store, task, chosen).err(),
        ] {
            let error = error.unwrap().to_string();
            assert!(error.contains("nome e o e-mail"), "{error}");
        }
        assert_eq!(snapshot(&project), before);
        assert_nothing(&store, &id);
        assert!(!store.folder(&id).unwrap().join("project").exists());
    }

    #[test]
    fn files_of_braid_have_no_limit() {
        let project = project();
        for name in 0..=5_000 {
            write(&project.root, &format!(".braid/baselines/{name}.json"), "x");
        }
        let store = store(&project);
        let task = draft(&store, &project, "Login");
        let task = begin(&project, &store, task, choice(&project, false, &[])).unwrap();
        let copy = task.copy.unwrap().join(".braid/baselines");
        assert_eq!(fs::read_dir(copy).unwrap().count(), 5_001);
    }

    #[test]
    fn a_failure_midway_leaves_no_branch_copy_or_state() {
        let project = project();
        let store = store(&project);

        let task = draft(&store, &project, "Login");
        let taken = store.folder(&task.id).unwrap().join("project");
        fs::write(&taken, "mine").unwrap();
        let before = snapshot(&project);
        let id = task.id.clone();
        assert!(begin(&project, &store, task, choice(&project, true, &[])).is_err());
        assert_eq!(snapshot(&project), before);
        assert_eq!(fs::read(taken).unwrap(), b"mine");
        assert_nothing(&store, &id);

        // Fails at the very end, when the copy and the branch already exist.
        let task = draft(&store, &project, &"a".repeat(121));
        let id = task.id.clone();
        let chosen = choice(&project, true, &[".env.local"]);
        assert!(begin(&project, &store, task, chosen).is_err());
        assert_eq!(snapshot(&project), before);
        assert_nothing(&store, &id);
        assert!(!store.folder(&id).unwrap().join("project").exists());
        let worktrees = project.open().unwrap().text(&["worktree", "list"]).unwrap();
        assert_eq!(worktrees.lines().count(), 1, "{worktrees}");
    }

    #[test]
    fn branch_names_are_short_and_safe() {
        let id = "0a1b2c3d-0000-4000-8000-000000000000";
        assert_eq!(
            branch_name("Corrigir login / ação!", id),
            "braid/corrigir-login-acao-0a1b2c3d"
        );
        assert_eq!(branch_name("🎉", id), "braid/tarefa-0a1b2c3d");
        assert_eq!(branch_name("..lock~^:?*[\\", id), "braid/lock-0a1b2c3d");
        let long = branch_name(&"palavra ".repeat(20), id);
        assert!(long.len() <= 56 && !long.contains("--"), "{long}");
    }

    #[test]
    fn chosen_local_files_go_with_the_copy_and_never_to_git() {
        let project = project();
        write(&project.root, "local/deep/config", "c");
        let store = store(&project);
        let offered = offer_in(&project.open().unwrap()).unwrap();
        assert_eq!(offered.local_files, [".env.local", ".env.other", "local/"]);
        let task = draft(&store, &project, "Login");
        let chosen = choice(&project, true, &[".env.local", "local/"]);
        let task = begin(&project, &store, task, chosen).unwrap();
        let copy = task.copy.as_ref().unwrap();
        assert_eq!(fs::read(copy.join(".env.local")).unwrap(), b"SECRET=1\n");
        assert_eq!(fs::read(copy.join("local/deep/config")).unwrap(), b"c");
        assert!(!copy.join(".env.other").exists());
        let names: Vec<&String> = task.local_files.keys().collect();
        assert_eq!(names, [".env.local", "local/deep/config"]);
        assert_eq!(task.local_files["local/deep/config"].len(), 64);
        let tracked = in_copy(&project, &task, &["ls-files"]);
        assert!(
            !tracked.contains("env.local") && !tracked.contains("local/"),
            "{tracked}"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(copy.join(".env.local"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn a_name_that_was_not_offered_is_refused() {
        let project = project();
        let store = store(&project);
        let before = snapshot(&project);
        for name in ["a", "../home/.gitconfig", "/etc/hostname", ".git/config"] {
            let task = draft(&store, &project, "Login");
            let id = task.id.clone();
            let error = begin(&project, &store, task, choice(&project, true, &[name]));
            assert!(error.err().unwrap().to_string().contains("oferecido"));
            assert_nothing(&store, &id);
        }
        assert_eq!(snapshot(&project), before);
    }

    #[cfg(unix)]
    #[test]
    fn a_symbolic_link_among_the_local_files_is_not_followed() {
        let project = project();
        let outside = project.root.parent().unwrap().join("outside");
        write(&outside, "secret", "s");
        fs::create_dir(project.root.join("local")).unwrap();
        fs::write(project.root.join("local/own"), "o").unwrap();
        std::os::unix::fs::symlink(&outside, project.root.join("local/folder")).unwrap();
        std::os::unix::fs::symlink(outside.join("secret"), project.root.join("local/file"))
            .unwrap();
        std::os::unix::fs::symlink(outside.join("secret"), project.root.join("link.local"))
            .unwrap();
        let store = store(&project);
        let offered = offer_in(&project.open().unwrap()).unwrap().local_files;
        assert!(!offered.contains(&"link.local".to_owned()), "{offered:?}");
        let task = draft(&store, &project, "Login");
        let task = begin(&project, &store, task, choice(&project, false, &["local/"])).unwrap();
        let local = task.copy.as_ref().unwrap().join("local");
        let names: Vec<_> = fs::read_dir(local)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, ["own"]);
    }

    #[test]
    fn files_of_braid_outside_git_always_go() {
        for ignored in [false, true] {
            let project = project();
            if ignored {
                write(&project.root, ".gitignore", ".env*\n.braid/\n");
            }
            write(&project.root, ".braid/baselines/k.json", "base");
            write(&project.root, ".braid/design-systems.json", "profiles");
            let store = store(&project);
            let offered = offer_in(&project.open().unwrap()).unwrap().local_files;
            assert!(
                !offered.iter().any(|name| name.starts_with(".braid")),
                "{offered:?}"
            );
            let task = draft(&store, &project, "Login");
            let task = begin(&project, &store, task, choice(&project, false, &[])).unwrap();
            let copy = task.copy.as_ref().unwrap().join(".braid");
            assert_eq!(fs::read(copy.join("baselines/k.json")).unwrap(), b"base");
            assert_eq!(
                fs::read(copy.join("design-systems.json")).unwrap(),
                b"profiles"
            );
            assert!(task.local_files.is_empty());
        }
    }

    #[test]
    fn dependencies_and_builds_are_not_offered() {
        let project = project();
        write(
            &project.root,
            ".gitignore",
            "*.local\nnode_modules/\ndist/\n.vite/\ncoverage/\n",
        );
        for path in [
            "node_modules/a/index.js",
            "app/node_modules/b.local",
            "dist/x.js",
            ".vite/y",
            "coverage/z",
            "keep.local",
        ] {
            write(&project.root, path, "x");
        }
        // Staged and not yet in `HEAD`, so the copy would lack it too.
        project.open().unwrap().run(&["add", ".env.other"]).unwrap();
        let offer = offer_in(&project.open().unwrap()).unwrap();
        // `.env.other` is untracked and not ignored: it is only kept out of commits.
        assert_eq!(offer.withheld, [".env.other"]);
        assert_eq!(
            offer.local_files,
            [".env.local", ".env.other", "keep.local"]
        );
    }
}
