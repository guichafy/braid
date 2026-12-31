//! Opens the copy of a task, or the project folder, in place of the open folder.

use super::{local_files, OpenTask, Store, Task};
use crate::{
    error::{AppError, AppResult},
    figma::parser::{resolve_cross_file_references, DocumentRole},
    storybook,
    workspace::{
        git::Git,
        iteration::{blocking, private},
        on_disk,
        project::{add_document, load_document, role_of, root_figs},
        save_document, OnDisk, Repository, WorkspaceState,
    },
    ManagedAppState,
};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};
use tauri::AppHandle;

/// Stops what belongs to the open folder and opens `next`. Who calls it holds the turn and the
/// `node_modules` lock. A failure before the stops keeps everything as it was; a refusal after
/// them keeps the folder and its documents.
pub(crate) async fn open_folder(
    app: &AppHandle,
    state: &ManagedAppState,
    next: PathBuf,
    task: Option<OpenTask>,
) -> AppResult<()> {
    let from = leaving(&state.workspace.lock())?;
    let candidate = next.clone();
    let staged = blocking(move || stage(from, candidate)).await?;
    let _server = state
        .dev_server
        .stop_for_repo_change(Some(&next), Some(app))
        .await;
    state.registry_preview.clear();
    let _preview = state
        .workbench_preview
        .stop_for_repo_change(Some(&next), Some(app))
        .await;
    state.reset_sessions().await;
    state.reference_cache.clear();
    let workspace = state.workspace.clone();
    blocking(move || apply(&mut workspace.lock(), staged, task)).await?;
    storybook::monitor::replace(app, Some(next));
    Ok(())
}

/// What the switch needs to know of the folder that is left.
pub(super) struct Leaving {
    folder: PathBuf,
    /// Relative path and role of each open document that belongs to it.
    documents: Vec<(PathBuf, DocumentRole)>,
}

/// Everything of the next folder, read before anything stops.
struct Stage {
    next: PathBuf,
    repository: Repository,
    loaded: WorkspaceState,
    /// The relative paths that were looked for in `next`.
    known: HashSet<PathBuf>,
    /// Files that the previous folder does not have.
    created: Vec<PathBuf>,
}

/// Refuses early what `apply` would refuse, since people can edit while a server stops.
pub(super) fn leaving(ws: &WorkspaceState) -> AppResult<Leaving> {
    let folder = ws.target_repo_path.clone();
    let folder = folder.ok_or_else(|| invalid("Selecione um projeto."))?;
    if ws.task.is_none() {
        check_saved(ws, &folder)?;
    } else {
        // The others are saved by `apply`.
        for index in unsaved(ws, &folder) {
            let doc = &ws.documents[index];
            let file = doc.file_path.as_deref().map(Path::new);
            if file.is_some_and(|file| on_disk(ws, index, file) == OnDisk::Changed) {
                return Err(invalid(&format!(
                    "“{}” mudou no disco e não foi salvo. Salve o documento antes de sair da tarefa.",
                    doc.name
                )));
            }
        }
    }
    let documents = ws
        .documents
        .iter()
        .filter_map(|doc| {
            Some((
                inside(&folder, doc.file_path.as_deref()?)?,
                doc.role.clone(),
            ))
        })
        .collect();
    Ok(Leaving { folder, documents })
}

fn stage(from: Leaving, next: PathBuf) -> AppResult<Stage> {
    let repository = Repository::load(next.clone())?;
    let mut loaded = WorkspaceState::empty();
    let mut known = HashSet::new();
    for (relative, role) in from.documents {
        let path = next.join(&relative);
        if path.is_file() {
            load_document(&mut loaded, &path, role)?;
        }
        known.insert(relative);
    }
    let mut created = Vec::new();
    for path in root_figs(&next)? {
        let Some(name) = path.file_name().map(PathBuf::from) else {
            continue;
        };
        if !known.contains(&name) && !from.folder.join(&name).exists() {
            load_document(&mut loaded, &path, role_of(&path))?;
            created.push(name);
        }
    }
    Ok(Stage {
        next,
        repository,
        loaded,
        known,
        created,
    })
}

/// Replaces the documents and the folder. A refusal changes neither.
fn apply(ws: &mut WorkspaceState, stage: Stage, task: Option<OpenTask>) -> AppResult<()> {
    let Stage {
        next,
        repository,
        mut loaded,
        known,
        created,
    } = stage;
    let folder = ws.target_repo_path.clone();
    let folder = folder.ok_or_else(|| invalid("Selecione um projeto."))?;
    if ws.task.is_none() {
        check_saved(ws, &folder)?;
    } else {
        let mut warnings = save_documents(ws)?;
        if !unsaved(ws, &folder).is_empty() {
            warnings.push("Salve o documento antes de sair da tarefa.".into());
            return Err(invalid(&warnings.join(" ")));
        }
    }
    let belongs = |file: &Option<String>| inside(&folder, file.as_deref()?);
    let opened_meanwhile = ws.documents.iter().any(|doc| {
        belongs(&doc.file_path)
            .is_some_and(|path| !known.contains(&path) && next.join(path).is_file())
    });
    if opened_meanwhile {
        return Err(invalid(
            "Os documentos abertos mudaram durante a troca. Tente de novo.",
        ));
    }
    // Never a second document of a file that stays open.
    let kept: HashSet<PathBuf> = ws
        .documents
        .iter()
        .filter(|doc| belongs(&doc.file_path).is_none())
        .filter_map(|doc| doc.file_path.as_deref().map(PathBuf::from))
        .collect();
    let mut add = |ws: &mut WorkspaceState, relative: &Path| {
        let path = next.join(relative);
        let at = loaded
            .documents
            .iter()
            .position(|doc| doc.file_path.as_deref().map(Path::new) == Some(path.as_path()));
        let Some(at) = at.filter(|_| !kept.contains(&path)) else {
            return;
        };
        let doc = loaded.documents.remove(at);
        if let Some(archive) = loaded.raw_archives.remove(&doc.id) {
            add_document(ws, doc, archive);
        }
    };
    for doc in std::mem::take(&mut ws.documents) {
        match belongs(&doc.file_path) {
            None => ws.documents.push(doc),
            Some(relative) => {
                ws.history.by_doc.remove(&doc.id);
                ws.forget_file(&doc.id);
                add(ws, &relative);
            }
        }
    }
    for relative in &created {
        add(ws, relative);
    }
    resolve_cross_file_references(&mut ws.documents);
    repository.apply(ws);
    ws.task = task;
    Ok(())
}

/// Where `file` is inside `folder`, also through a linked folder above it.
fn inside(folder: &Path, file: &str) -> Option<PathBuf> {
    let file = Path::new(file);
    let parent = file.parent().and_then(|parent| parent.canonicalize().ok());
    let real = parent
        .zip(file.file_name())
        .map(|(parent, name)| parent.join(name));
    let relative = real.as_deref().unwrap_or(file).strip_prefix(folder);
    relative.ok().map(Path::to_path_buf)
}

/// The documents of `folder` with changes that are not on disk.
fn unsaved(ws: &WorkspaceState, folder: &Path) -> Vec<usize> {
    let documents = ws.documents.iter().enumerate();
    documents
        .filter(|(_, doc)| {
            let file = doc.file_path.as_deref();
            file.is_some_and(|file| inside(folder, file).is_some())
                && ws
                    .history
                    .by_doc
                    .get(&doc.id)
                    .is_some_and(|edit| edit.dirty)
        })
        .map(|(index, _)| index)
        .collect()
}

/// Refuses while a document of `folder` has changes that the person did not save.
pub(crate) fn check_saved(ws: &WorkspaceState, folder: &Path) -> AppResult<()> {
    match unsaved(ws, folder).first() {
        Some(&index) => Err(invalid(&format!(
            "Salve “{}” antes: as alterações que não estão no arquivo ficariam de fora.",
            ws.documents[index].name
        ))),
        None => Ok(()),
    }
}

/// Saves in the copy every open document that belongs to it, and answers with what was not saved.
/// Without a task it saves nothing: in the project folder, saving is the person's.
pub(crate) fn save_documents(ws: &mut WorkspaceState) -> AppResult<Vec<String>> {
    let mut warnings = Vec::new();
    let (Some(_), Some(copy)) = (&ws.task, ws.target_repo_path.clone()) else {
        return Ok(warnings);
    };
    for index in unsaved(ws, &copy) {
        let doc = &ws.documents[index];
        let name = doc.name.clone();
        let Some(path) = doc.file_path.clone().map(PathBuf::from) else {
            continue;
        };
        if on_disk(ws, index, &path) == OnDisk::Changed {
            warnings.push(format!("“{name}” mudou no disco e não foi salvo."));
            continue;
        }
        match save_document(ws, index, &path, None) {
            Ok(saved) => warnings.extend(saved.warning.map(Into::into)),
            Err(_) => warnings.push(format!("Não foi possível salvar “{name}”.")),
        }
    }
    Ok(warnings)
}

/// Makes a deleted copy again from the branch of the task, and tells what did not come back.
/// `None` when the copy is there.
pub(super) fn restore(git: &Git, store: &Store, task: &Task) -> AppResult<Option<String>> {
    let (Some(branch), Some(copy)) = (&task.branch, &task.copy) else {
        return Err(invalid("Esta tarefa não tem uma cópia."));
    };
    // `task.json` is a file: nothing of it goes to Git unchecked.
    let folder = store.folder(&task.id)?;
    let path = copy
        .to_str()
        .filter(|_| copy.parent() == Some(folder.as_path()) && copy.file_name().is_some());
    let Some(path) = path.filter(|_| branch.starts_with("braid/")) else {
        return Err(invalid("O registro desta tarefa não é válido."));
    };
    if copy.join(".git").is_file() {
        return Ok(None);
    }
    let reference = format!("refs/heads/{branch}");
    if git
        .ask(&["rev-parse", "--verify", "--quiet", &reference])?
        .is_none()
    {
        return Err(invalid(&format!(
            "O branch “{branch}” desta tarefa não existe mais no repositório. Sem ele, não há como recriar a cópia."
        )));
    }
    // `-f` would also check the branch out a second time.
    let listed = git.text(&["worktree", "list", "--porcelain"])?;
    let used = format!("branch {reference}");
    let mut at = None;
    for line in listed.lines() {
        if let Some(worktree) = line.strip_prefix("worktree ") {
            at = Some(Path::new(worktree));
        } else if line == used && at != Some(copy.as_path()) {
            return Err(invalid(&format!(
                "O branch “{branch}” está aberto em outra pasta. Troque de branch lá e tente de novo."
            )));
        }
    }
    private(&folder)?;
    git.run(&["worktree", "add", "--quiet", "-f", path, branch])?;
    let filled = private(copy)
        .and_then(|()| local_files::take_all(git.root(), copy, &local_files::of_braid(git)?));
    if let Err(error) = filled {
        // So that the next try makes it whole.
        let _ = fs::remove_dir_all(copy);
        return Err(error);
    }
    let mut warning = String::from(
        "A cópia desta tarefa tinha sido apagada e foi recriada a partir do branch. O que não estava em um commit se perdeu.",
    );
    if !task.local_files.is_empty() {
        let names: Vec<&str> = task.local_files.keys().map(String::as_str).collect();
        warning += &format!(" Arquivos locais que não voltaram: {}.", names.join(", "));
    }
    Ok(Some(warning))
}

/// For what would open another folder over the copy of a task.
pub(crate) fn no_open_task(ws: &WorkspaceState) -> AppResult<()> {
    match ws.task {
        Some(_) => Err(invalid(
            "Há uma tarefa aberta. Volte para a Conversa livre antes de fazer isso.",
        )),
        None => Ok(()),
    }
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        figma::{parser::DocumentRole, sample::generate_sample_screen_fig},
        workspace::{
            git::tests::{commit, Project},
            project::{load_document, ProjectRequest},
            task::{start, Store, Task},
            WorkspaceState,
        },
    };
    use chrono::Utc;
    use std::{fs, path::Path};

    /// A project with two committed `.fig` files, open in the workspace.
    fn opened() -> (Project, Store, WorkspaceState) {
        let project = Project::new();
        let bytes = generate_sample_screen_fig().unwrap();
        for name in ["A.fig", "B.fig"] {
            fs::write(project.root.join(name), &bytes).unwrap();
        }
        fs::write(project.root.join(".gitignore"), ".env*\n").unwrap();
        commit(&project.open().unwrap(), "first");
        let data = project.root.parent().unwrap().join("data");
        fs::create_dir_all(&data).unwrap();
        let store = Store::at(data.join(super::super::FOLDER));
        let ws = ProjectRequest::Open {
            path: project.root.clone(),
        }
        .load(&Default::default())
        .unwrap();
        (project, store, ws)
    }

    fn started(project: &Project, store: &Store, local_files: &[&str]) -> Task {
        let task = Task::draft(project.root.clone(), "Login".into(), String::new(), vec![]);
        store.save(&task).unwrap();
        let git = project.open().unwrap();
        let choice = start::Choice {
            carry: false,
            local_files: local_files.iter().map(|file| (*file).into()).collect(),
            revision: start::offer_in(&git).unwrap().revision,
        };
        start::start_in(&git, store, task, choice).unwrap()
    }

    fn open_task(task: &Task) -> Option<OpenTask> {
        Some(OpenTask {
            id: task.id.clone(),
            title: task.title.clone(),
            project_path: task.project.clone(),
        })
    }

    fn switch(ws: &mut WorkspaceState, next: &Path, task: Option<OpenTask>) -> AppResult<()> {
        let stage = stage(leaving(ws)?, next.to_owned())?;
        apply(ws, stage, task)
    }

    fn enter(ws: &mut WorkspaceState, task: &Task) {
        switch(ws, task.copy.as_ref().unwrap(), open_task(task)).unwrap();
    }

    fn edit(ws: &mut WorkspaceState, index: usize) {
        let id = ws.documents[index].id.clone();
        let node = &mut ws.documents[index].pages[0].children[0];
        node.name = "Edited".into();
        let node = node.id.clone();
        let state = ws.history.get_or_create(&id);
        state.mutated_node_ids.insert(node);
        state.dirty = true;
    }

    fn files(ws: &WorkspaceState) -> Vec<&str> {
        let documents = ws.documents.iter();
        documents
            .map(|doc| doc.file_path.as_deref().unwrap_or(""))
            .collect()
    }

    fn in_folder(folder: &Path, name: &str) -> String {
        folder.join(name).display().to_string()
    }

    #[test]
    fn open_documents_of_the_project_come_from_the_copy() {
        let (project, store, mut ws) = opened();
        let outside = project.root.parent().unwrap().join("Outside.fig");
        fs::copy(project.root.join("A.fig"), &outside).unwrap();
        load_document(&mut ws, &outside, DocumentRole::Screen).unwrap();
        edit(&mut ws, 2);
        let kept = ws.documents[2].id.clone();
        let task = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        // Made in the task, so it opens with it.
        fs::copy(project.root.join("A.fig"), copy.join("C.fig")).unwrap();
        enter(&mut ws, &task);
        assert_eq!(
            files(&ws),
            [
                in_folder(&copy, "A.fig"),
                in_folder(&copy, "B.fig"),
                outside.display().to_string(),
                in_folder(&copy, "C.fig"),
            ]
        );
        assert_eq!(ws.documents[2].id, kept);
        assert!(ws.history.by_doc[&kept].dirty);
        assert_eq!(ws.target_repo_path.as_deref(), Some(copy.as_path()));
        assert_eq!(ws.task.as_ref().unwrap().id, task.id);
        assert_eq!(ws.project(), Some(project.root.as_path()));
        let update = serde_json::to_value(ws.to_update()).unwrap();
        assert_eq!(
            update["sections"]["task"]["projectPath"],
            project.root.display().to_string()
        );
    }

    #[test]
    fn a_document_that_the_copy_lacks_is_closed() {
        let (project, store, mut ws) = opened();
        let new = project.root.join("New.fig");
        fs::copy(project.root.join("A.fig"), &new).unwrap();
        load_document(&mut ws, &new, DocumentRole::Screen).unwrap();
        // Closed by the person: it does not come back.
        let closed = ws.documents.remove(1);
        ws.forget_file(&closed.id);
        let task = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        enter(&mut ws, &task);
        assert_eq!(files(&ws), [in_folder(&copy, "A.fig")]);
    }

    #[test]
    fn leaving_a_task_saves_its_documents() {
        let (project, store, mut ws) = opened();
        let task = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        enter(&mut ws, &task);
        let head = || {
            let git = project.open_at(&copy).unwrap();
            git.text(&["rev-parse", "HEAD"]).unwrap()
        };
        let before = head();
        let original = fs::read(project.root.join("A.fig")).unwrap();
        edit(&mut ws, 0);
        switch(&mut ws, &project.root, None).unwrap();
        assert_ne!(fs::read(copy.join("A.fig")).unwrap(), original);
        assert_eq!(fs::read(project.root.join("A.fig")).unwrap(), original);
        assert_eq!(head(), before);
        assert!(ws.task.is_none());
        assert_eq!(files(&ws)[0], in_folder(&project.root, "A.fig"));
    }

    #[test]
    fn a_document_that_changed_on_disk_is_not_overwritten() {
        let (project, store, mut ws) = opened();
        let task = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        enter(&mut ws, &task);
        edit(&mut ws, 0);
        fs::write(copy.join("A.fig"), "other").unwrap();
        let warnings = save_documents(&mut ws).unwrap();
        assert!(warnings[0].contains("A.fig"), "{warnings:?}");
        let error = switch(&mut ws, &project.root, None)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("A.fig") && error.contains("Salve"),
            "{error}"
        );
        assert_eq!(fs::read(copy.join("A.fig")).unwrap(), b"other");
        assert!(ws.task.is_some());
        assert_eq!(ws.documents[0].pages[0].children[0].name, "Edited");
    }

    #[test]
    fn a_damaged_document_refuses_the_switch_by_name() {
        let (project, store, mut ws) = opened();
        let task = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        fs::write(copy.join("B.fig"), "broken").unwrap();
        let error = switch(&mut ws, &copy, open_task(&task)).unwrap_err();
        assert!(error.to_string().contains("B.fig"), "{error}");
        assert_eq!(ws.target_repo_path.as_deref(), Some(project.root.as_path()));
        assert_eq!(files(&ws)[1], in_folder(&project.root, "B.fig"));
    }

    #[test]
    fn unsaved_documents_of_the_folder_stop_the_start() {
        let (project, store, mut ws) = opened();
        check_saved(&ws, &project.root).unwrap();
        let task = started(&project, &store, &[]);
        let stage = stage(leaving(&ws).unwrap(), task.copy.clone().unwrap()).unwrap();
        // Edited while the server was stopping.
        edit(&mut ws, 0);
        let error = check_saved(&ws, &project.root).unwrap_err().to_string();
        assert!(error.contains("A.fig"), "{error}");
        assert!(leaving(&ws).is_err());
        assert!(apply(&mut ws, stage, open_task(&task)).is_err());
        assert_eq!(ws.target_repo_path.as_deref(), Some(project.root.as_path()));
        assert_eq!(files(&ws)[0], in_folder(&project.root, "A.fig"));
    }

    #[test]
    fn a_deleted_copy_is_made_again_from_the_branch() {
        let (project, store, _ws) = opened();
        fs::write(project.root.join(".env.local"), "SECRET=1").unwrap();
        let task = started(&project, &store, &[".env.local"]);
        let other = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        fs::remove_dir_all(&copy).unwrap();
        fs::remove_dir_all(other.copy.unwrap()).unwrap();
        fs::create_dir(project.root.join(".braid")).unwrap();
        fs::write(project.root.join(".braid/x.json"), "{}").unwrap();
        let git = project.open().unwrap();
        let warning = restore(&git, &store, &task).unwrap().unwrap();
        assert!(warning.contains(".env.local") && !warning.contains("SECRET"));
        assert!(copy.join("A.fig").is_file() && copy.join(".braid/x.json").is_file());
        let listed = git.text(&["worktree", "list", "--porcelain"]).unwrap();
        let other = other.branch.unwrap();
        assert!(listed.contains(&format!("branch refs/heads/{other}")));
        assert!(restore(&git, &store, &task).unwrap().is_none());
    }

    #[test]
    fn a_task_whose_branch_is_gone_is_explained() {
        let (project, store, _ws) = opened();
        let task = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        fs::remove_dir_all(&copy).unwrap();
        let git = project.open().unwrap();
        let branch = task.branch.clone().unwrap();
        let reference = format!("refs/heads/{branch}");
        git.run(&["update-ref", "-d", &reference]).unwrap();
        let error = restore(&git, &store, &task).unwrap_err().to_string();
        assert!(error.contains(&branch), "{error}");
        assert!(!copy.exists());
        // What `task.json` says is checked before Git hears it.
        for (branch, copy) in [("main", copy), (branch.as_str(), project.root.join("x"))] {
            let mut task = task.clone();
            task.branch = Some(branch.into());
            task.copy = Some(copy);
            assert!(restore(&git, &store, &task).is_err());
        }
    }

    #[test]
    fn another_repository_is_refused_while_a_task_is_open() {
        let (project, store, mut ws) = opened();
        no_open_task(&ws).unwrap();
        let task = started(&project, &store, &[]);
        enter(&mut ws, &task);
        assert!(no_open_task(&ws).is_err());
    }

    #[test]
    fn a_change_keeps_what_another_one_wrote() {
        let (project, store, _ws) = opened();
        let task = started(&project, &store, &[]);
        std::thread::scope(|scope| {
            scope.spawn(|| store.change(&task.id, |task| task.title = "New".into()));
            scope.spawn(|| store.change(&task.id, |task| task.result = Some("abc".into())));
        });
        let saved = store.load(&task.id).unwrap();
        assert_eq!(
            (saved.title.as_str(), saved.result.as_deref()),
            ("New", Some("abc"))
        );
        assert!(saved.updated_at <= Utc::now());
    }
}
