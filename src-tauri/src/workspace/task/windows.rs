//! Each task window runs its own ACP clients, MCP bridges and editor. The OS closes
//! these file locks even if the window's process dies in the middle of a turn.
use super::{invalid, OpenTask, Store, TaskState};
use crate::{
    error::{AppError, AppResult},
    workspace::{git::Git, project::ProjectRequest, WorkspaceState},
};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions, TryLockError},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

const FLAG: &str = "--braid-task-window";
const OPENING: &str = ".opening-";

pub(crate) struct Lease(File);

impl Drop for Lease {
    fn drop(&mut self) {
        // A concurrently spawned Git process may still have a descriptor between
        // fork and exec. Unlock explicitly before closing our descriptor.
        let _ = self.0.unlock();
    }
}

fn lock(path: &Path) -> AppResult<Lease> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    file.try_lock().map_err(|error| match error {
        TryLockError::WouldBlock => invalid("Esta cópia está em uso em outra janela do Braid."),
        TryLockError::Error(error) => AppError::Io(error),
    })?;
    Ok(Lease(file))
}

impl Store {
    pub(super) fn lock_task(&self, id: &str) -> AppResult<Lease> {
        lock(&self.folder(id)?.join("window.lock"))
    }

    pub(super) fn task_lease(&self, id: &str, ws: &WorkspaceState) -> AppResult<Arc<Lease>> {
        if ws.task.as_ref().is_some_and(|task| task.id == id) {
            if let Some(lease) = &ws.task_window {
                return Ok(lease.clone());
            }
        }
        self.lock_task(id).map(Into::into)
    }

    /// A managed worktree opened by its path still belongs to its task.
    pub(crate) fn lock_worktree(&self, path: &Path) -> AppResult<Lease> {
        let path = path.canonicalize()?;
        if let Some(id) = self.copy_id(&path) {
            return self.lock_task(id);
        }
        let key = Sha256::digest(path.as_os_str().as_encoded_bytes());
        let name: String = key.iter().map(|b| format!("{b:02x}")).collect();
        lock(&self.base.join(format!("{name}.lock")))
    }
}

/// A free conversation can also run in a project opened in two processes.
/// A task window already owns its lease for the entire duration of the turn.
pub(crate) fn lock_turn(state: &crate::ManagedAppState) -> AppResult<Option<Lease>> {
    let ws = state.workspace.lock();
    if ws.task_window.is_some() {
        return Ok(None);
    }
    let Some(root) = &ws.target_repo_path else {
        return Ok(None);
    };
    #[cfg(test)]
    let store = match &state.tasks {
        Some((base, _)) => Store::at(base.clone()),
        None => return Ok(None), // Fixtures without a store never touch desktop data.
    };
    #[cfg(not(test))]
    let store = Store::local()?;
    store.lock_worktree(root).map(Some)
}

pub(super) fn load(store: &Store, id: &str, desktop: WorkspaceState) -> AppResult<WorkspaceState> {
    let lease = store.lock_task(id)?;
    let task = store.load(id)?;
    let path = task.copy_path()?.canonicalize()?;
    if task.state != TaskState::Active
        || store.copy_id(&path) != Some(id)
        || !Git::open(&task.project)?
            .worktrees()?
            .iter()
            .any(|tree| tree.path == path && !tree.half_made && !tree.gone)
    {
        return Err(invalid("A cópia desta tarefa não está disponível."));
    }
    let mut ws = ProjectRequest::Open { path }.load_reporting(&desktop.design_systems, &|_| ())?;
    ws.acp_config = desktop.acp_config;
    ws.acp_config.reset_bypass();
    ws.detected_agents = desktop.detected_agents;
    ws.task = Some(OpenTask {
        id: task.id,
        title: task.title,
        project_path: task.project,
    });
    ws.task_window = Some(lease.into());
    Ok(ws)
}

fn new_signal(store: &Store, id: &str) -> AppResult<tempfile::TempPath> {
    Ok(tempfile::Builder::new()
        .prefix(OPENING)
        .rand_bytes(24)
        .tempfile_in(store.folder(id)?)?
        .into_temp_path())
}

fn opening_signal(store: &Store, id: &str, name: &str) -> AppResult<PathBuf> {
    let valid = name
        .strip_prefix(OPENING)
        .is_some_and(|token| token.len() == 24 && token.bytes().all(|b| b.is_ascii_alphanumeric()));
    let folder = store.folder(id)?;
    if !valid || !folder.join(name).is_file() {
        return Err(invalid("Solicitação de abertura inválida."));
    }
    Ok(folder.join(name))
}

pub(crate) fn desktop() -> AppResult<(WorkspaceState, Option<PathBuf>)> {
    let ws = WorkspaceState::for_desktop();
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some(FLAG) {
        return Ok((ws, None));
    }
    let store = Store::local()?;
    let id = args.next().unwrap_or_default();
    let signal = opening_signal(&store, &id, &args.next().unwrap_or_default())?;
    Ok((load(&store, &id, ws)?, Some(signal)))
}

/// GUI builds on Windows can have no standard streams. A temporary marker
/// in the private task folder goes away when the child's desktop is ready.
/// Only the task ID and a random basename cross the process boundary.
pub(super) fn launch(store: &Store, id: &str) -> AppResult<()> {
    let signal = new_signal(store, id)?;
    let mut child = Command::new(std::env::current_exe()?)
        .args([FLAG, id])
        .arg(signal.file_name().unwrap())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let started = Instant::now();
    let result = loop {
        if child.try_wait()?.is_some() {
            return Err(invalid("Não foi possível abrir a tarefa em outra janela. Verifique se a cópia está disponível."));
        }
        if !signal.try_exists()? {
            break Ok(());
        }
        if started.elapsed() >= Duration::from_secs(60) {
            break Err(invalid(
                "A outra janela ainda não confirmou a abertura da tarefa.",
            ));
        }
        thread::sleep(Duration::from_millis(50));
    };
    thread::spawn(move || {
        let _ = child.wait();
    });
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::task::switch::tests::in_task;

    #[test]
    fn a_task_window_owns_its_copy_until_it_closes() {
        let (_project, store, _, task, copy) = in_task();
        let child = load(&store, &task.id, WorkspaceState::empty()).unwrap();
        assert_eq!(child.target_repo_path.as_ref(), Some(&copy));
        assert_eq!(child.project(), Some(task.project.as_path()));
        assert_eq!(child.documents.len(), 2);
        assert!(load(&store, &task.id, WorkspaceState::empty()).is_err());
        assert!(store.lock_task(&task.id).is_err());
        assert!(store.lock_worktree(&copy).is_err());
        let _parallel = store.lock_worktree(&task.project).unwrap();
        assert!(store.lock_worktree(&task.project.join(".")).is_err());
        drop(child);
        store.lock_task(&task.id).unwrap();
    }

    #[test]
    fn the_startup_signal_is_private_to_one_task_and_one_launch() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::at(temp.path().into());
        let id = uuid::Uuid::new_v4().to_string();
        let folder = store.folder(&id).unwrap();
        std::fs::create_dir(&folder).unwrap();
        let signal = new_signal(&store, &id).unwrap();
        let name = signal.file_name().unwrap().to_str().unwrap();
        assert!(opening_signal(&store, &id, "task.json").is_err());
        assert!(opening_signal(&store, &id, &format!("../{name}")).is_err());
        std::fs::remove_file(opening_signal(&store, &id, name).unwrap()).unwrap();
        assert!(opening_signal(&store, &id, name).is_err());
    }

    #[test]
    fn task_windows_reject_foreign_copies() {
        let (_project, store, _, task, _) = in_task();
        assert!(store.lock_task("../").is_err());
        let missing = store.folder(&task.id).unwrap().join("missing");
        store.change(&task.id, |t| t.copy = Some(missing)).unwrap();
        assert!(load(&store, &task.id, WorkspaceState::empty()).is_err());
        store
            .change(&task.id, |t| t.copy = Some(task.project.clone()))
            .unwrap();
        assert!(load(&store, &task.id, WorkspaceState::empty()).is_err());
    }
}
