//! The commands of tasks. The project is the open one, also while a copy of it is open.

use super::{
    finish::{self, Conflict, Side},
    start::{self, Choice, Offer},
    switch::{self, open_folder},
    ContextRef, OpenTask, Store, Task, TaskState,
};
use crate::{
    error::{AppError, AppResult},
    figma::parser::ParsedFigDocument,
    workspace::{
        git::Git,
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

fn project(state: &ManagedAppState) -> AppResult<PathBuf> {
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

#[tauri::command]
pub(crate) async fn list_tasks(state: State<'_, ManagedAppState>) -> AppResult<Vec<Task>> {
    let project = project(&state)?;
    blocking(move || {
        if no_experiment(&base()?, &project).is_err() {
            return Ok(Vec::new());
        }
        Store::local()?.list(&project)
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
    let task = blocking(move || {
        let draft = Task::draft(project, title, description, context);
        save(&Store::local()?, &base()?, id.as_deref(), draft)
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
    let task = blocking(move || {
        let store = Store::local()?;
        let task = of_project(&store, &id, &project)?;
        start::start(&store, task, choice)
    })
    .await?;
    let warnings = enter(&app, &state, &task)
        .await
        .map_err(|error| invalid(&format!("A tarefa começou, mas não foi aberta. {error}")))?;
    Ok(Opened {
        workspace: state.workspace.lock().to_update(),
        warning: joined(warnings),
    })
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
            let (task, restored) = blocking(move || {
                no_experiment(&base()?, &project)?;
                let store = Store::local()?;
                let task = openable(&store, &id, &project)?;
                let restored = switch::recover(&Git::open(&project)?, &store, &task, &workspace)?;
                if let (Some(_), Some(copy)) = (&restored, &task.copy) {
                    // Without them the person is asked again, which is safe.
                    let _ = crate::dev_server::carry_approvals(&project, copy);
                }
                Ok((task, restored))
            })
            .await?;
            if restored.is_some() || open.as_ref() != Some(&task.id) {
                warnings = enter(&app, &state, &task)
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
    workspace: WorkspaceUpdate,
}

#[derive(Serialize)]
pub(crate) struct Resolved {
    conflicts: Vec<Conflict>,
    /// Work that the choice would discard. Not empty: nothing was done.
    lost: Vec<String>,
    workspace: WorkspaceUpdate,
}

#[derive(Serialize)]
pub(crate) struct Cancelled {
    lost: Vec<String>,
    workspace: WorkspaceUpdate,
}

#[derive(Serialize)]
pub(crate) struct FigVersions {
    task: ParsedFigDocument,
    base: ParsedFigDocument,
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

/// What only reads the copy of the open task. The project stays free while Git runs.
async fn read_copy<T: Send + 'static>(
    state: &ManagedAppState,
    work: impl FnOnce(&Git) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let _turn = state.reserve_turn()?;
    let id = open_id(&state.workspace.lock());
    blocking(move || work(&open_copy_of(id)?.2)).await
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
    let conflicts = in_copy(&state, |store, task, git, ws| {
        switch::reload(ws, "atualizar a tarefa", || {
            let since = git.text(&["rev-parse", "HEAD"])?;
            let conflicts = finish::update(git, task)?;
            // Before the documents are read: a failure there must not lose what was brought.
            finish::note_base(store, git, &task.id, &since)?;
            Ok(conflicts)
        })
    })
    .await?;
    Ok(Updated {
        conflicts,
        workspace: state.workspace.lock().to_update(),
    })
}

#[tauri::command]
pub(crate) async fn task_conflicts(state: State<'_, ManagedAppState>) -> AppResult<Vec<Conflict>> {
    read_copy(&state, finish::conflicts).await
}

#[tauri::command]
pub(crate) async fn resolve_task_conflict(
    path: String,
    side: Side,
    discard: bool,
    state: State<'_, ManagedAppState>,
) -> AppResult<Resolved> {
    let (lost, conflicts) = in_copy(&state, move |store, task, git, ws| {
        switch::reload(ws, "resolver o conflito", || {
            let lost = finish::choose(git, task, &path, side, discard)?;
            if !lost.is_empty() {
                return Ok((lost, finish::conflicts(git)?));
            }
            let since = git.text(&["rev-parse", "HEAD"])?;
            let conflicts = finish::settle(git, task)?;
            finish::note_base(store, git, &task.id, &since)?;
            Ok((lost, conflicts))
        })
    })
    .await?;
    Ok(Resolved {
        conflicts,
        lost,
        workspace: state.workspace.lock().to_update(),
    })
}

#[tauri::command]
pub(crate) async fn task_fig_versions(
    path: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<FigVersions> {
    read_copy(&state, move |git| {
        let (task, base) = finish::fig_versions(git, &path)?;
        Ok(FigVersions { task, base })
    })
    .await
}

#[tauri::command]
pub(crate) async fn cancel_task_update(
    discard: bool,
    state: State<'_, ManagedAppState>,
) -> AppResult<Cancelled> {
    let lost = in_copy(&state, move |_, task, git, ws| {
        switch::reload(ws, "cancelar a atualização", || {
            finish::cancel_update(git, task, discard)
        })
    })
    .await?;
    Ok(Cancelled {
        lost,
        workspace: state.workspace.lock().to_update(),
    })
}

#[tauri::command]
pub(crate) async fn go_back_in_task(
    request: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<Opened> {
    let (_, left) = in_copy(&state, move |_, task, git, ws| {
        switch::reload(ws, "voltar o pedido", || {
            finish::go_back(git, task, &request)
        })
    })
    .await?;
    let warning = (!left.is_empty()).then(|| {
        let names = left.join(", ");
        format!("Estes arquivos ficaram como estão no disco: {names}.")
    });
    Ok(Opened {
        workspace: state.workspace.lock().to_update(),
        warning,
    })
}

fn joined(warnings: Vec<String>) -> Option<String> {
    (!warnings.is_empty()).then(|| warnings.join(" "))
}

async fn enter(app: &AppHandle, state: &ManagedAppState, task: &Task) -> AppResult<Vec<String>> {
    let copy = task.copy.clone();
    let copy = copy.ok_or_else(|| invalid("Esta tarefa não tem uma cópia."))?;
    let open = OpenTask {
        id: task.id.clone(),
        title: task.title.clone(),
        project_path: task.project.clone(),
    };
    open_folder(app, state, copy, Some(open)).await
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidInput(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;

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
