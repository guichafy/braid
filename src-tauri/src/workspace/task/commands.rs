//! The commands of tasks. The project is the open one, also while a copy of it is open.

use super::{
    start::{self, Choice, Offer},
    switch::{self, open_folder},
    ContextRef, OpenTask, Store, Task, TaskState,
};
use crate::{
    error::{AppError, AppResult},
    workspace::{
        git::Git,
        iteration::{
            blocking,
            experiment::{base, no_experiment},
        },
        sync::WorkspaceUpdate,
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
        let store = Store::local()?;
        let Some(id) = id else {
            let task = Task::draft(project, title, description, context);
            store.save(&task)?;
            return Ok(task);
        };
        of_project(&store, &id, &project)?;
        store.change(&id, |task| {
            task.title = title;
            task.description = description;
            task.context = context;
            task.updated_at = chrono::Utc::now();
        })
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
    enter(&app, &state, &task)
        .await
        .map_err(|error| invalid(&format!("A tarefa começou, mas não foi aberta. {error}")))?;
    Ok(Opened {
        workspace: state.workspace.lock().to_update(),
        warning: None,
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
    let mut warning = None;
    match id {
        Some(id) => {
            let (task, restored) = blocking(move || {
                no_experiment(&base()?, &project)?;
                let store = Store::local()?;
                let task = of_project(&store, &id, &project)?;
                if task.state != TaskState::Active {
                    return Err(invalid("Só uma tarefa em andamento pode ser aberta."));
                }
                let restored = switch::restore(&Git::open(&project)?, &store, &task)?;
                if let (Some(_), Some(copy)) = (&restored, &task.copy) {
                    // Without them the person is asked again, which is safe.
                    let _ = crate::dev_server::carry_approvals(&project, copy);
                }
                Ok((task, restored))
            })
            .await?;
            if restored.is_some() || open.as_ref() != Some(&task.id) {
                enter(&app, &state, &task)
                    .await
                    // Only this answer tells what did not come back with the copy.
                    .map_err(|error| match &restored {
                        Some(restored) => invalid(&format!("{restored} {error}")),
                        None => error,
                    })?;
            }
            warning = restored;
        }
        None if open.is_some() => open_folder(&app, &state, project, None).await?,
        None => {}
    }
    Ok(Opened {
        workspace: state.workspace.lock().to_update(),
        warning,
    })
}

async fn enter(app: &AppHandle, state: &ManagedAppState, task: &Task) -> AppResult<()> {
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
