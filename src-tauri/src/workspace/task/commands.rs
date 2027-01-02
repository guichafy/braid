//! The commands of tasks. The project is the open one, also while a copy of it is open.

use super::{
    conclude::{self, Leftover, Review},
    finish::{self, Conflict, Side},
    start::{self, Choice, Offer},
    switch::{self, open_folder},
    windows, ContextRef, OpenTask, Store, Task, TaskState,
};
use crate::{
    error::{AppError, AppResult},
    figma::parser::ParsedFigDocument,
    workspace::{
        git::{changes::listed, Git},
        iteration::{
            blocking,
            experiment::{base, no_experiment},
        },
        sync::WorkspaceUpdate,
        WorkspaceState,
    },
    ManagedAppState,
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};

#[derive(Serialize)]
pub(crate) struct Opened {
    workspace: WorkspaceUpdate,
    warning: Option<String>,
}

pub(crate) fn project(state: &ManagedAppState) -> AppResult<PathBuf> {
    let project = state.workspace.lock().project().map(Path::to_path_buf);
    project.ok_or_else(|| invalid("Selecione um projeto."))
}

fn of_project(store: &Store, id: &str, project: &Path) -> AppResult<Task> {
    let task = store.load(id)?;
    if task.project != project {
        return Err(invalid("Esta tarefa é de outro projeto."));
    }
    Ok(task)
}

/// The task that **open** takes.
fn openable(store: &Store, id: &str, project: &Path) -> AppResult<Task> {
    let task = of_project(store, id, project)?;
    if task.state != TaskState::Active {
        return Err(invalid("Só uma tarefa em andamento pode ser aberta."));
    }
    Ok(task)
}

/// Saves `draft`, or with `id` its title, description and context in that task.
fn save(store: &Store, experiments: &Path, id: Option<&str>, draft: Task) -> AppResult<Task> {
    no_experiment(experiments, &draft.project)?;
    let Some(id) = id else {
        store.save(&draft)?;
        return Ok(draft);
    };
    of_project(store, id, &draft.project)?;
    store.change(id, |task| {
        task.title = draft.title;
        task.description = draft.description;
        task.context = draft.context;
        task.updated_at = draft.updated_at;
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListedTask {
    #[serde(flatten)]
    task: Task,
    in_other_window: bool,
}

#[tauri::command]
pub(crate) async fn list_tasks(state: State<'_, ManagedAppState>) -> AppResult<Vec<ListedTask>> {
    let project = project(&state)?;
    let current = open_id(&state.workspace.lock());
    blocking(move || {
        if no_experiment(&base()?, &project).is_err() {
            return Ok(Vec::new());
        }
        let store = Store::local()?;
        Ok(store
            .list(&project)?
            .into_iter()
            .map(|task| {
                let in_other_window = task.state == TaskState::Active
                    && current.as_ref() != Some(&task.id)
                    && store.lock_task(&task.id).is_err();
                ListedTask {
                    task,
                    in_other_window,
                }
            })
            .collect())
    })
    .await
}

#[tauri::command]
pub(crate) async fn save_task(
    id: Option<String>,
    title: String,
    description: String,
    context: Vec<ContextRef>,
    state: State<'_, ManagedAppState>,
) -> AppResult<Task> {
    let project = project(&state)?;
    let workspace = state.workspace.clone();
    let task = blocking(move || {
        let draft = Task::draft(project, title, description, context);
        let store = Store::local()?;
        let _lease = id
            .as_ref()
            .map(|id| store.task_lease(id, &workspace.lock()))
            .transpose()?;
        save(&store, &base()?, id.as_deref(), draft)
    })
    .await?;
    if let Some(open) = &mut state.workspace.lock().task {
        if open.id == task.id {
            open.title.clone_from(&task.title);
        }
    }
    Ok(task)
}

#[tauri::command]
pub(crate) async fn task_start_offer(
    id: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<Offer> {
    let project = project(&state)?;
    blocking(move || {
        no_experiment(&base()?, &project)?;
        of_project(&Store::local()?, &id, &project)?;
        start::offer(&project)
    })
    .await
}

#[tauri::command]
pub(crate) async fn start_task(
    id: String,
    choice: Choice,
    app: AppHandle,
    state: State<'_, ManagedAppState>,
) -> AppResult<Opened> {
    let _turn = state.reserve_turn()?;
    let _install = state
        .node_modules
        .try_lock()
        .map_err(|_| AppError::InstallRunning)?;
    let project = project(&state)?;
    no_experiment(&base()?, &project)?;
    {
        // Before the copy exists: a refusal to leave the open folder comes now too.
        let ws = state.workspace.lock();
        switch::check_saved(&ws, &project)?;
        switch::leaving(&ws)?;
    }
    let (task, lease) = blocking(move || {
        let store = Store::local()?;
        let lease = store.lock_task(&id)?;
        let _base = store.lock_worktree(&project)?;
        let task = of_project(&store, &id, &project)?;
        Ok((start::start(&store, task, choice)?, lease))
    })
    .await?;
    let warnings = enter(&app, &state, &task, lease.into())
        .await
        .map_err(not_opened)?;
    Ok(Opened {
        workspace: state.workspace.lock().to_update(),
        warning: joined(warnings),
    })
}

/// Launching another runtime does not switch or reserve the current window.
#[tauri::command]
pub(crate) async fn open_task_window(
    id: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<()> {
    let project = project(&state)?;
    blocking(move || {
        let store = Store::local()?;
        no_experiment(&base()?, &project)?;
        let lease = store.lock_task(&id)?;
        let task = openable(&store, &id, &project)?;
        if !task.copy_path()?.is_dir() {
            return Err(invalid(
                "Abra a tarefa nesta janela primeiro para recuperar a cópia.",
            ));
        }
        drop(lease);
        windows::launch(&store, &id)
    })
    .await
}

/// Without `id`, the folder of the project.
#[tauri::command]
pub(crate) async fn open_task(
    id: Option<String>,
    app: AppHandle,
    state: State<'_, ManagedAppState>,
) -> AppResult<Opened> {
    let _turn = state.reserve_turn()?;
    let _install = state
        .node_modules
        .try_lock()
        .map_err(|_| AppError::InstallRunning)?;
    let project = project(&state)?;
    let open = state
        .workspace
        .lock()
        .task
        .as_ref()
        .map(|task| task.id.clone());
    let mut warnings = Vec::new();
    match id {
        Some(id) => {
            let workspace = state.workspace.clone();
            let (task, restored, lease) = blocking(move || {
                no_experiment(&base()?, &project)?;
                let store = Store::local()?;
                let lease = store.task_lease(&id, &workspace.lock())?;
                let task = openable(&store, &id, &project)?;
                let restored = switch::recover(&Git::open(&project)?, &store, &task, &workspace)?;
                if let (Some(_), Some(copy)) = (&restored, &task.copy) {
                    // Without them the person is asked again, which is safe.
                    let _ = crate::dev_server::carry_approvals(&project, copy);
                }
                Ok((task, restored, lease))
            })
            .await?;
            if restored.is_some() || open.as_ref() != Some(&task.id) {
                warnings = enter(&app, &state, &task, lease)
                    .await
                    // Only this answer tells what did not come back with the copy.
                    .map_err(|error| match &restored {
                        Some(restored) => invalid(&format!("{restored} {error}")),
                        None => error,
                    })?;
            }
            warnings.splice(0..0, restored);
        }
        None if open.is_some() => warnings = open_folder(&app, &state, project, None).await?,
        None => {}
    }
    Ok(Opened {
        workspace: state.workspace.lock().to_update(),
        warning: joined(warnings),
    })
}

#[derive(Serialize)]
pub(crate) struct Updated {
    conflicts: Vec<Conflict>,
    /// `false` without conflicts: the task already had all of the base.
    brought: bool,
    workspace: WorkspaceUpdate,
    warning: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Resolved {
    conflicts: Vec<Conflict>,
    /// Work that the choice would discard. Not empty: nothing was done.
    lost: Vec<String>,
    workspace: WorkspaceUpdate,
    warning: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Cancelled {
    lost: Vec<String>,
    workspace: WorkspaceUpdate,
    warning: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FigVersions {
    /// `None`: it cannot be opened.
    task: Option<ParsedFigDocument>,
    base: Option<ParsedFigDocument>,
    /// In bytes.
    task_size: usize,
    base_size: usize,
}

fn open_copy_of(id: Option<String>) -> AppResult<(Store, Task, Git)> {
    let id = id.ok_or_else(|| invalid("Abra uma tarefa antes."))?;
    let store = Store::local()?;
    let task = store.load(&id)?;
    let git = task.open_copy()?;
    Ok((store, task, git))
}

fn open_id(ws: &WorkspaceState) -> Option<String> {
    ws.task.as_ref().map(|task| task.id.clone())
}

/// What only reads the copy of the open task. The agent and the project stay free while Git runs,
/// so a change at the same time can make it fail.
async fn read_copy<T: Send + 'static>(
    state: &ManagedAppState,
    work: impl FnOnce(&Git, &Task) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let workspace = state.workspace.clone();
    blocking(move || {
        // Here and not outside: a change of the copy holds the project until it ends.
        let id = open_id(&workspace.lock());
        let (_, task, git) = open_copy_of(id)?;
        work(&git, &task)
    })
    .await
}

/// The open task, its record and Git in its copy, with the turn and `node_modules` held.
async fn in_copy<T: Send + 'static>(
    state: &ManagedAppState,
    work: impl FnOnce(&Store, &Task, &Git, &mut WorkspaceState) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let _turn = state.reserve_turn()?;
    let _install = state
        .node_modules
        .try_lock()
        .map_err(|_| AppError::InstallRunning)?;
    let workspace = state.workspace.clone();
    blocking(move || {
        // Held to the end: an edit meanwhile would be lost when the files are read again.
        let mut ws = workspace.lock();
        let (store, task, git) = open_copy_of(open_id(&ws))?;
        work(&store, &task, &git, &mut ws)
    })
    .await
}

#[tauri::command]
pub(crate) async fn update_task(state: State<'_, ManagedAppState>) -> AppResult<Updated> {
    let ((conflicts, brought, moved), warning) = in_copy(&state, |store, task, git, ws| {
        switch::reload(ws, "atualizar a tarefa", || {
            let since = git.head()?;
            let conflicts = finish::update(git, task)?;
            // Before the documents are read: a failure there must not lose what was brought.
            let brought = finish::note_base(store, git, &task.id, &since)?;
            Ok((conflicts, brought, finish::left_behind(git, &since)))
        })
    })
    .await?;
    Ok(Updated {
        conflicts,
        brought,
        workspace: state.workspace.lock().to_update(),
        warning: joined(moved.into_iter().chain(warning).collect()),
    })
}

/// `None` without an update in progress. Empty: nothing is left to choose, and `update_task` ends it.
#[tauri::command]
pub(crate) async fn task_conflicts(
    state: State<'_, ManagedAppState>,
) -> AppResult<Option<Vec<Conflict>>> {
    read_copy(&state, finish::conflicts).await
}

#[tauri::command]
pub(crate) async fn resolve_task_conflict(
    path: String,
    side: Side,
    discard: Vec<String>,
    state: State<'_, ManagedAppState>,
) -> AppResult<Resolved> {
    let ((lost, conflicts, moved), warning) = in_copy(&state, move |store, task, git, ws| {
        switch::reload(ws, "resolver o conflito", || {
            let lost = finish::choose(git, task, &path, side, &discard)?;
            if !lost.is_empty() {
                let left = finish::conflicts(git, task)?.unwrap_or_default();
                return Ok((lost, left, None));
            }
            let since = git.head()?;
            let conflicts = finish::settle(git, task)?;
            finish::note_base(store, git, &task.id, &since)?;
            Ok((lost, conflicts, finish::left_behind(git, &since)))
        })
    })
    .await?;
    Ok(Resolved {
        conflicts,
        lost,
        workspace: state.workspace.lock().to_update(),
        warning: joined(moved.into_iter().chain(warning).collect()),
    })
}

#[tauri::command]
pub(crate) async fn task_fig_versions(
    path: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<FigVersions> {
    read_copy(&state, move |git, task| {
        let ((task, task_size), (base, base_size)) = finish::fig_versions(git, task, &path)?;
        Ok(FigVersions {
            task,
            base,
            task_size,
            base_size,
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn cancel_task_update(
    discard: Vec<String>,
    state: State<'_, ManagedAppState>,
) -> AppResult<Cancelled> {
    let (lost, warning) = in_copy(&state, move |_, task, git, ws| {
        switch::reload(ws, "cancelar a atualização", || {
            finish::cancel_update(git, task, &discard)
        })
    })
    .await?;
    Ok(Cancelled {
        lost,
        workspace: state.workspace.lock().to_update(),
        warning,
    })
}

#[tauri::command]
pub(crate) async fn go_back_in_task(
    request: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<Opened> {
    let ((left, unnoted), warning) = in_copy(&state, move |store, task, git, ws| {
        switch::reload(ws, "voltar o pedido", || {
            finish::go_back(store, git, task, &request)
        })
    })
    .await?;
    let mut warnings = Vec::from_iter(warning);
    if let Some(error) = unnoted {
        warnings.push(format!(
            "Os arquivos voltaram, mas a tarefa não registrou que o pedido saiu. Volte o mesmo pedido de novo. {error}"
        ));
    }
    if !left.is_empty() {
        let names = listed(&left);
        warnings.push(format!(
            "Estes arquivos ficaram como estão no disco: {names}."
        ));
    }
    Ok(Opened {
        workspace: state.workspace.lock().to_update(),
        warning: joined(warnings),
    })
}

/// Saves the documents of the copy when the task is the open one.
fn save_open(ws: &mut WorkspaceState, task: &Task, action: &str) -> AppResult<()> {
    match &task.copy {
        Some(copy) if open_id(ws).as_ref() == Some(&task.id) => {
            switch::save_all(ws, copy, action).map(drop)
        }
        _ => Ok(()),
    }
}

/// Also of a finished task that still has a copy: what goes away with it.
#[tauri::command]
pub(crate) async fn review_task(
    id: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<Review> {
    let _turn = state.reserve_turn()?;
    let project = project(&state)?;
    let workspace = state.workspace.clone();
    blocking(move || {
        let store = Store::local()?;
        let _lease = store.task_lease(&id, &workspace.lock())?;
        let task = of_project(&store, &id, &project)?;
        save_open(&mut workspace.lock(), &task, "conferir a tarefa")?;
        conclude::review(&project, &task)
    })
    .await
}

/// `keep` are the leftovers of the review that go to the folder of the project.
#[tauri::command]
pub(crate) async fn conclude_task(
    id: String,
    revision: String,
    keep: Vec<String>,
    app: AppHandle,
    state: State<'_, ManagedAppState>,
) -> AppResult<Opened> {
    end(&app, &state, id, keep, move |store, task, ws| {
        let of = task.clone();
        conclude::with_documents(ws, &of, || conclude::conclude(store, task, &revision))
    })
    .await
}

/// Only a draft goes without the `revision` of a review.
#[tauri::command]
pub(crate) async fn discard_task(
    id: String,
    revision: Option<String>,
    app: AppHandle,
    state: State<'_, ManagedAppState>,
) -> AppResult<Opened> {
    end(&app, &state, id, Vec::new(), move |store, task, ws| {
        if revision.is_none() && task.state != TaskState::Draft {
            return Err(invalid(
                "Confira o que será perdido antes de descartar a tarefa.",
            ));
        }
        save_open(ws, &task, "descartar a tarefa")?;
        let task = conclude::discard(store, task, revision.as_deref().unwrap_or_default())?;
        Ok((task, Vec::new()))
    })
    .await
}

/// Ends a task with `finish`, which refuses with everything as it was, and removes its copy. Once
/// the task has ended a failure is a warning, and the same command tries the rest again. The
/// second answer of `finish` are warnings too.
async fn end(
    app: &AppHandle,
    state: &ManagedAppState,
    id: String,
    keep: Vec<String>,
    finish: impl FnOnce(&Store, Task, &mut WorkspaceState) -> AppResult<(Task, Vec<String>)>
        + Send
        + 'static,
) -> AppResult<Opened> {
    let _turn = state.reserve_turn()?;
    let _install = state
        .node_modules
        .try_lock()
        .map_err(|_| AppError::InstallRunning)?;
    let project = project(state)?;
    let (folder, chosen) = (project.clone(), keep.clone());
    let workspace = state.workspace.clone();
    let (task, asked, open, mut warnings, mut failed, _lease, _base) = blocking(move || {
        // Held to the end, as in `in_copy`.
        let mut ws = workspace.lock();
        let store = Store::local()?;
        let lease = store.task_lease(&id, &ws)?;
        let base = store.lock_worktree(&folder)?;
        let task = of_project(&store, &id, &folder)?;
        let asked = conclude::leftovers(&task, &chosen)?;
        let (task, mut warnings) = finish(&store, task, &mut ws)?;
        warnings.extend(switch::forget_unsaved(&mut ws, &task));
        // Before the library reads the folder of the project.
        let failed = conclude::take_origins(&store, &task).err();
        Ok((
            task,
            asked,
            open_id(&ws) == Some(id),
            warnings,
            failed,
            lease,
            base,
        ))
    })
    .await?;
    if open {
        match open_folder(app, state, project, None).await {
            Ok(more) => warnings.extend(more),
            Err(error) => failed = failed.or(Some(error)),
        }
    }
    if failed.is_none() {
        let removed = blocking(move || {
            check_asked(&asked, &conclude::leftovers(&task, &keep)?)?;
            conclude::clean_up(&Store::local()?, task, &keep)
        });
        failed = removed.await.err();
    }
    if let Some(error) = failed {
        warnings.push(format!(
            "A tarefa terminou, mas a limpeza dela parou. {error}"
        ));
    }
    Ok(Opened {
        workspace: state.workspace.lock().to_update(),
        warning: joined(warnings),
    })
}

/// Refuses while the copy has something that the person was not asked about, or that would now
/// write over a file of the folder.
fn check_asked(asked: &[Leftover], now: &[Leftover]) -> AppResult<()> {
    let new: Vec<&str> = now
        .iter()
        .filter(|now| {
            !asked.iter().any(|asked| {
                let inside = asked.path.ends_with('/') && now.path.starts_with(&asked.path);
                (asked.path == now.path || inside) && (asked.replaces || !now.replaces)
            })
        })
        .map(|now| now.path.as_str())
        .collect();
    if new.is_empty() {
        return Ok(());
    }
    Err(invalid(&format!(
        "Estes arquivos surgiram ou mudaram, na cópia ou na pasta do projeto, depois que você conferiu: {}. Confira a tarefa de novo.",
        listed(&new)
    )))
}

/// The copy exists, and the folder could not be opened.
fn not_opened(error: AppError) -> AppError {
    // Without the English prefix, which would be in the middle of the sentence.
    let reason = match error {
        AppError::InvalidInput(reason) => reason,
        other => other.to_string(),
    };
    invalid(&format!("A tarefa começou, mas não foi aberta. {reason}"))
}

fn joined(warnings: Vec<String>) -> Option<String> {
    (!warnings.is_empty()).then(|| warnings.join(" "))
}

async fn enter(
    app: &AppHandle,
    state: &ManagedAppState,
    task: &Task,
    lease: std::sync::Arc<windows::Lease>,
) -> AppResult<Vec<String>> {
    let copy = task.copy.clone();
    let copy = copy.ok_or_else(|| invalid("Esta tarefa não tem uma cópia."))?;
    let open = OpenTask {
        id: task.id.clone(),
        title: task.title.clone(),
        project_path: task.project.clone(),
    };
    open_folder(app, state, copy, Some((open, lease))).await
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::task::switch::tests::{edit, in_task, name_in};

    #[test]
    fn a_start_that_does_not_open_says_why_in_one_sentence() {
        let said = not_opened(invalid("Salve o documento.")).to_string();
        assert_eq!(
            said,
            "Invalid input: A tarefa começou, mas não foi aberta. Salve o documento."
        );
    }

    #[test]
    fn only_an_active_task_of_the_project_opens() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::at(temp.path().into());
        let project = Path::new("/projects/a");
        let task = Task::draft(project.into(), "t".into(), String::new(), vec![]);
        store.save(&task).unwrap();
        let refused = |project: &str| {
            let error = openable(&store, &task.id, Path::new(project));
            error.err().unwrap().to_string()
        };
        assert!(refused("/projects/a").contains("em andamento"));
        store
            .change(&task.id, |task| task.state = TaskState::Active)
            .unwrap();
        openable(&store, &task.id, project).unwrap();
        assert!(refused("/projects/b").contains("outro projeto"));
    }

    #[test]
    fn only_the_open_task_has_its_documents_saved() {
        let (_project, _store, mut ws, task, copy) = in_task();
        edit(&mut ws, 0);
        let other = Task::draft(task.project.clone(), "t".into(), String::new(), vec![]);
        save_open(&mut ws, &other, "conferir").unwrap();
        assert_ne!(name_in(&copy.join("A.fig")), "Edited");
        save_open(&mut ws, &task, "conferir").unwrap();
        assert_eq!(name_in(&copy.join("A.fig")), "Edited");
    }

    #[tokio::test]
    async fn reading_the_copy_does_not_wait_for_the_agent() {
        let state = ManagedAppState::for_tests(WorkspaceState::empty(), None);
        let _turn = state.reserve_turn().unwrap();
        // Without an open task it gets as far as looking for one.
        let error = read_copy(&state, |_, _| Ok(())).await.unwrap_err();
        assert!(error.to_string().contains("Abra uma tarefa"), "{error}");
    }

    #[test]
    fn a_copy_with_something_new_is_not_removed() {
        let left = |path: &str, replaces| Leftover {
            path: path.into(),
            replaces,
        };
        let files = [left("a.log", false), left("b.log", true)];
        check_asked(&files, &files[1..]).unwrap();
        let folder = [left("logs/", true)];
        check_asked(&folder, &[left("logs/a.log", true)]).unwrap();
        check_asked(&folder, &[left("logs/", false)]).unwrap();
        let refused = |asked: &[Leftover], now: &[Leftover]| {
            let error = check_asked(asked, now).err().unwrap().to_string();
            assert!(!error.contains("b.log"), "{error}");
            error
        };
        assert!(refused(&files[1..], &files).contains("a.log"));
        // The folder of the project got one in its place, which the copy would write over.
        let now = [left("a.log", true), left("b.log", true)];
        assert!(refused(&files, &now).contains("a.log"));
        let folder = [left("logs/", false)];
        assert!(refused(&folder, &[left("logs/", true)]).contains("logs/"));
        assert!(refused(&folder, &[left("logs/a.log", true)]).contains("logs/a.log"));
    }

    #[test]
    fn a_task_is_not_saved_in_the_copy_of_an_experiment() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::at(temp.path().join("tasks"));
        let experiments = temp.path().join("experiments");
        let draft = |project: PathBuf| Task::draft(project, "t".into(), String::new(), vec![]);
        let copy = draft(experiments.join("x/checkout"));
        let error = save(&store, &experiments, None, copy.clone())
            .err()
            .unwrap();
        assert!(error.to_string().contains("experimento"), "{error}");
        assert!(store.load(&copy.id).is_err());
        let task = draft("/projects/a".into());
        save(&store, &experiments, None, task.clone()).unwrap();
        let mut renamed = draft("/projects/a".into());
        renamed.title = "new".into();
        let saved = save(&store, &experiments, Some(&task.id), renamed).unwrap();
        assert_eq!((saved.id, saved.title.as_str()), (task.id, "new"));
    }
}
