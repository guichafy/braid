//! Opens the copy of a task, or the project folder, in place of the open folder.

use super::{local_files, OpenTask, Store, Task, TaskState};
use crate::{
    design_systems::{
        profiles_file,
        shadcn_theme::{has_unsaved_theme, PendingThemeReferences},
        DesignSystemStore,
    },
    error::{AppError, AppResult},
    figma::parser::{resolve_cross_file_references, DocumentRole},
    storybook,
    workspace::{
        git::Git,
        iteration::{blocking, private},
        on_disk,
        project::{add_document, load_document, project_figs, role_of},
        save_document, OnDisk, Repository, WorkspaceState,
    },
    ManagedAppState,
};
use parking_lot::Mutex;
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
    task: Option<(OpenTask, std::sync::Arc<super::windows::Lease>)>,
) -> AppResult<Vec<String>> {
    let from = leaving(&state.workspace.lock())?;
    let current = from.folder.clone();
    let candidate = next.clone();
    let staged = blocking(move || stage(from, candidate)).await?;
    let server = state
        .dev_server
        .stop_for_repo_change(Some(&next), Some(app))
        .await;
    state.registry_preview.clear();
    let preview = state
        .workbench_preview
        .stop_for_repo_change(Some(&next), Some(app))
        .await;
    state.reset_sessions().await;
    state.reference_cache.clear();
    let workspace = state.workspace.clone();
    let applied = blocking(move || {
        let mut ws = workspace.lock();
        let (task, lease) = task.unzip();
        let warnings = apply(&mut ws, staged, task)?;
        ws.task_window = lease;
        Ok(warnings)
    })
    .await;
    if applied.is_ok() {
        storybook::monitor::replace(app, Some(next));
    } else {
        // The managers already point to `next`: back to the folder that stays.
        drop((server, preview));
        drop(
            state
                .dev_server
                .stop_for_repo_change(Some(&current), Some(app))
                .await,
        );
        drop(
            state
                .workbench_preview
                .stop_for_repo_change(Some(&current), Some(app))
                .await,
        );
    }
    applied
}

const READ_AGAIN: &str = "Os perfis foram lidos de novo da pasta. Uma mudança neles que ainda não estava salva não ficou.";

/// The profiles of a folder that is not the open one, with something that only the memory has.
pub(crate) struct WaitingTheme {
    /// As it was when they were read or saved: another one wins.
    file: Option<Vec<u8>>,
    profiles: DesignSystemStore,
    pending: PendingThemeReferences,
    unsaved: Unsaved,
}

/// What reaches the profiles without being saved.
#[derive(Clone, Copy, Default)]
struct Unsaved {
    /// A theme that waits for the code.
    theme: bool,
    /// Links that the agent suggested in a conversion from code to Canvas.
    links: bool,
}

impl Unsaved {
    fn of(ws: &WorkspaceState) -> Self {
        Self {
            theme: has_unsaved_theme(ws),
            links: !unsaved_links(ws).is_empty(),
        }
    }
}

/// The ids of the suggested links that are not in the profiles file.
fn unsaved_links(ws: &WorkspaceState) -> Vec<String> {
    let file = ws.profiles_file.as_deref().map(String::from_utf8_lossy);
    let file = file.unwrap_or_default();
    let profiles = ws.design_systems.profiles.iter();
    profiles
        .flat_map(|profile| &profile.code_connect.entries)
        .filter(|link| link.source == "agent_suggested" && !file.contains(&link.id))
        .map(|link| link.id.clone())
        .collect()
}

/// Forgets what only the memory has of a task that is over, with warnings when the task was
/// concluded.
pub(super) fn forget_unsaved(ws: &mut WorkspaceState, task: &Task) -> Vec<String> {
    let unsaved = if ws.task.as_ref().is_some_and(|open| open.id == task.id) {
        let unsaved = Unsaved::of(ws);
        ws.pending_theme_references.clear();
        for id in unsaved_links(ws) {
            for profile in &mut ws.design_systems.profiles {
                profile.code_connect.remove_entry(&id);
            }
        }
        unsaved
    } else {
        let copy = task.copy.as_ref();
        let theme = copy.and_then(|copy| ws.waiting_themes.remove(copy));
        theme.map(|theme| theme.unsaved).unwrap_or_default()
    };
    let mut warnings = Vec::new();
    if task.state == TaskState::Done && unsaved.theme {
        warnings.push("O tema que ainda não estava no código da tarefa não entrou no resultado.".into());
    }
    if task.state == TaskState::Done && unsaved.links {
        warnings.push("Os vínculos sugeridos que não foram salvos na tarefa não entraram no resultado.".into());
    }
    warnings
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
        check_copy(&folder)?;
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
        let path = crate::acp::files::scoped_entry(&next, &relative.to_string_lossy())
            .map_err(|_| invalid("Arquivo de design indisponível na cópia de destino."))?;
        if path.is_file() {
            load_document(&mut loaded, &path, role)?;
        }
        known.insert(relative);
    }
    let mut created = Vec::new();
    for path in project_figs(&next)? {
        let Ok(name) = path.strip_prefix(&next).map(PathBuf::from) else {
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
fn apply(ws: &mut WorkspaceState, stage: Stage, task: Option<OpenTask>) -> AppResult<Vec<String>> {
    let Stage {
        next,
        repository,
        mut loaded,
        known,
        created,
    } = stage;
    let folder = ws.target_repo_path.clone();
    let folder = folder.ok_or_else(|| invalid("Selecione um projeto."))?;
    let mut warnings = Vec::new();
    if ws.task.is_none() {
        check_saved(ws, &folder)?;
    } else {
        warnings = save_all(ws, &folder, "sair da tarefa")?;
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
        .filter_map(|doc| inside(&next, doc.file_path.as_deref()?))
        .collect();
    let mut add = |ws: &mut WorkspaceState, relative: &Path| {
        let path = next.join(relative);
        let at = loaded
            .documents
            .iter()
            .position(|doc| doc.file_path.as_deref().map(Path::new) == Some(path.as_path()));
        let Some(at) = at.filter(|_| !kept.contains(relative)) else {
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
    // Out of the way of `apply`, which forgets them: the project is still the same.
    let mut waiting = std::mem::take(&mut ws.waiting_themes);
    let unsaved = Unsaved::of(ws);
    if unsaved.theme || unsaved.links {
        // A copy that was made again is both folders.
        if folder != next {
            let place = match &ws.task {
                Some(task) => format!("na tarefa “{}”", task.title),
                None => "na pasta do projeto".into(),
            };
            if unsaved.theme {
                warnings.push(format!(
                    "O tema que ainda não está no código ficou {place} e volta com ela."
                ));
            }
            if unsaved.links {
                warnings.push(format!(
                    "Os vínculos sugeridos que ainda não foram salvos ficaram {place} e voltam com ela."
                ));
            }
        }
        let theme = WaitingTheme {
            file: ws.profiles_file.clone(),
            profiles: ws.design_systems.clone(),
            pending: std::mem::take(&mut ws.pending_theme_references),
            unsaved,
        };
        waiting.insert(folder, theme);
    }
    repository.apply(ws);
    if let Some(theme) = waiting.remove(&next) {
        if theme.file == profiles_file(&next) {
            ws.design_systems = theme.profiles;
            ws.pending_theme_references = theme.pending;
        } else {
            warnings.push(READ_AGAIN.into());
        }
    }
    ws.waiting_themes = waiting;
    ws.unsaved_by_request.clear();
    ws.task = task;
    Ok(warnings)
}

/// `save_documents`, refusing when something of `folder` stays unsaved before `action`.
pub(super) fn save_all(
    ws: &mut WorkspaceState,
    folder: &Path,
    action: &str,
) -> AppResult<Vec<String>> {
    let mut warnings = save_documents(ws)?;
    if let Some(&index) = unsaved(ws, folder).first() {
        let name = &ws.documents[index].name;
        warnings.push(format!("Salve “{name}” antes de {action}."));
        return Err(invalid(&warnings.join(" ")));
    }
    Ok(warnings)
}

/// Saves the open documents of the copy, lets `change` work on its files, and reads them again.
/// In the project folder, refuses instead of saving. Who calls it holds the turn, and the project
/// for the whole of it, so that no edit is lost. The second answer is a warning.
pub(super) fn reload<T>(
    ws: &mut WorkspaceState,
    action: &str,
    change: impl FnOnce() -> AppResult<T>,
) -> AppResult<(T, Option<String>)> {
    let folder = ws.target_repo_path.clone();
    let folder = folder.ok_or_else(|| invalid("Selecione um projeto."))?;
    if ws.task.is_none() {
        check_saved(ws, &folder)?;
    } else {
        check_copy(&folder)?;
        save_all(ws, &folder, action)?;
    }
    let figs = project_figs(&folder)?;
    let profiles = profiles_file(&folder);
    let saved = DesignSystemStore::load_from_path(&folder);
    // Also after a failure, which may have changed part of the files.
    let changed = change();
    // With a conflict in their file, or without it, the ones in memory stay.
    let arrived = profiles_file(&folder).is_some_and(|now| Some(now) != profiles)
        && DesignSystemStore::load_from_path(&folder).is_ok();
    let unsaved = arrived && has_unsaved_profiles(ws, saved);
    let read = read_again(ws, &folder, &figs, arrived);
    let warning = (unsaved && read.is_ok()).then(|| READ_AGAIN.to_owned());
    let changed = changed.map_err(|error| match (&warning, error) {
        (None, error) => error,
        (Some(warning), AppError::InvalidInput(text)) => invalid(&format!("{text} {warning}")),
        (Some(warning), error) => invalid(&format!("{error} {warning}")),
    })?;
    read?;
    Ok((changed, warning))
}

/// Whether the profiles in memory may have something that is not in `saved`, their file. One that
/// had a conflict does not tell.
fn has_unsaved_profiles(ws: &WorkspaceState, saved: AppResult<Option<DesignSystemStore>>) -> bool {
    let Ok(saved) = saved else {
        return true;
    };
    let saved = saved.unwrap_or_else(|| DesignSystemStore {
        active_id: ws.design_systems.active_id.clone(),
        ..Default::default()
    });
    let same = serde_json::to_value(saved).ok() == serde_json::to_value(&ws.design_systems).ok();
    !same || !ws.pending_theme_references.is_empty()
}

/// Reads again the documents whose file changed, and opens the `.fig` that `earlier` did not
/// have. The others keep their undo history. The profiles only when their file changed: they may
/// have changes that are only in memory, and those that arrived would be undone by the next save.
fn read_again(
    ws: &mut WorkspaceState,
    folder: &Path,
    earlier: &[PathBuf],
    profiles: bool,
) -> AppResult<()> {
    let changed: Vec<(String, PathBuf, DocumentRole)> = ws
        .documents
        .iter()
        .enumerate()
        .filter_map(|(index, doc)| {
            let file = Path::new(doc.file_path.as_deref()?);
            inside(folder, file.to_str()?)?;
            let stale = on_disk(ws, index, file) != OnDisk::Unchanged;
            stale.then(|| (doc.id.clone(), file.to_path_buf(), doc.role.clone()))
        })
        .collect();
    let new: Vec<PathBuf> = project_figs(folder)?
        .into_iter()
        .filter(|path| !earlier.contains(path))
        .filter(|path| {
            let mut open = ws.documents.iter();
            !open.any(|doc| doc.file_path.as_deref().map(Path::new) == Some(path.as_path()))
        })
        .collect();
    if changed.is_empty() && new.is_empty() && !profiles {
        return Ok(());
    }
    // All of it is read before one is replaced.
    let mut repository = match Repository::load(folder.to_path_buf()) {
        Ok(repository) => Some(repository),
        Err(_) if DesignSystemStore::load_from_path(folder).is_err() => None,
        Err(error) => return Err(error),
    };
    if let Some(repository) = repository.as_mut().filter(|_| !profiles) {
        (repository.profiles, repository.mappings) = (None, None);
        repository.profiles_file = ws.profiles_file.clone();
    }
    let mut loaded = WorkspaceState::empty();
    let mut replaced = Vec::new();
    for (id, path, role) in changed {
        let there = path.is_file();
        if there {
            load_document(&mut loaded, &path, role)?;
        }
        replaced.push((id, there.then(|| loaded.documents.len() - 1)));
    }
    for path in &new {
        load_document(&mut loaded, path, role_of(path))?;
    }
    let mut read: Vec<_> = std::mem::take(&mut loaded.documents)
        .into_iter()
        .map(|doc| {
            let archive = loaded.raw_archives.remove(&doc.id);
            Some((doc, archive))
        })
        .collect();
    for (id, at) in replaced {
        let Some(index) = ws.documents.iter().position(|doc| doc.id == id) else {
            continue;
        };
        ws.documents.remove(index);
        ws.history.by_doc.remove(&id);
        ws.forget_file(&id);
        if let Some((doc, Some(archive))) = at.and_then(|at| read[at].take()) {
            add_document(ws, doc, archive);
            let doc = ws.documents.pop().into_iter();
            ws.documents.splice(index..index, doc);
        }
    }
    for (doc, archive) in read.into_iter().flatten() {
        if let Some(archive) = archive {
            add_document(ws, doc, archive);
        }
    }
    resolve_cross_file_references(&mut ws.documents);
    if let Some(repository) = repository {
        repository.apply(ws);
    }
    Ok(())
}

/// Where `file` is inside `folder`, also through a linked folder above it.
pub(super) fn inside(folder: &Path, file: &str) -> Option<PathBuf> {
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
    check_copy(&copy)?;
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
            Err(error) => warnings.push(format!("Não foi possível salvar “{name}”. {error}")),
        }
    }
    Ok(warnings)
}

/// A copy deleted while its task is open: saving would create a folder with only the `.fig`,
/// which could never be made a copy again. `COPY_GONE` in `src/lib/tasks.ts` is how the refusal
/// starts.
fn check_copy(copy: &Path) -> AppResult<()> {
    if copy.join(".git").is_file() {
        return Ok(());
    }
    Err(invalid(
        "A cópia desta tarefa foi apagada. Abra a tarefa de novo para recriá-la antes de salvar ou sair.",
    ))
}

/// Writes the open documents of the recreated copy into it: what is in memory is newer than the
/// branch, so this is the one write that does not ask what is on disk.
fn write_back(ws: &mut WorkspaceState, copy: &Path) -> AppResult<Vec<String>> {
    let mut warnings = Vec::new();
    for index in 0..ws.documents.len() {
        let file = ws.documents[index].file_path.clone();
        let Some(file) = file.filter(|file| inside(copy, file).is_some()) else {
            continue;
        };
        let file = PathBuf::from(file);
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent)?;
        }
        warnings.extend(
            save_document(ws, index, &file, None)?
                .warning
                .map(String::from),
        );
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
    let reference = format!("refs/heads/{branch}");
    // `-f` would also check the branch out a second time.
    let (mut half_made, mut elsewhere) = (false, false);
    for at in git.worktrees()? {
        if at.path == *copy {
            half_made |= at.half_made;
        } else {
            elsewhere |= at.branch == reference;
        }
    }
    let linked = copy.join(".git").is_file();
    if linked && !half_made {
        return Ok(None);
    }
    // Without the `.git` of `worktree add`, what is there is not ours to remove.
    if !linked && fs::read_dir(copy).is_ok_and(|mut entries| entries.next().is_some()) {
        return Err(invalid(&format!(
            "A pasta da cópia tem arquivos, mas não é mais uma cópia do repositório: {path}. Guarde o que quiser em outro lugar, apague a pasta e abra a tarefa de novo."
        )));
    }
    if git
        .ask(&["rev-parse", "--verify", "--quiet", &reference])?
        .is_none()
    {
        return Err(invalid(&format!(
            "A branch “{branch}” desta tarefa não existe mais no repositório. Sem ela, não há como recriar a cópia."
        )));
    }
    if elsewhere {
        return Err(invalid(&format!(
            "A branch “{branch}” está aberta em outra pasta. Troque de branch lá e tente de novo."
        )));
    }
    private(&folder)?;
    if half_made && copy.exists() {
        fs::remove_dir_all(copy)?;
    }
    // Twice for the locked one.
    let force: &[&str] = if half_made { &["-f", "-f"] } else { &["-f"] };
    git.run(&[&["worktree", "add", "--quiet"], force, &[path, branch]].concat())?;
    let filled = private(copy).and_then(|()| local_files::take_of_braid(git, copy));
    if let Err(error) = filled {
        // So that the next try makes it whole.
        let _ = fs::remove_dir_all(copy);
        return Err(error);
    }
    let mut warning = String::from(
        "A cópia desta tarefa tinha sido apagada e foi recriada a partir da branch. O que não estava em um commit se perdeu.",
    );
    if !task.local_files.is_empty() {
        let names: Vec<&str> = task.local_files.keys().map(String::as_str).collect();
        warning += &format!(" Arquivos locais que não voltaram: {}.", names.join(", "));
    }
    Ok(Some(warning))
}

/// `restore`, and then, when the task is the open one, its documents go to the new copy.
pub(super) fn recover(
    git: &Git,
    store: &Store,
    task: &Task,
    workspace: &Mutex<WorkspaceState>,
) -> AppResult<Option<String>> {
    let Some(mut warning) = restore(git, store, task)? else {
        return Ok(None);
    };
    let mut ws = workspace.lock();
    let open = ws.task.as_ref().is_some_and(|open| open.id == task.id);
    if let Some(copy) = task.copy.as_deref().filter(|_| open) {
        match write_back(&mut ws, copy) {
            Ok(more) => warning.extend(more.iter().map(|more| format!(" {more}"))),
            Err(error) => {
                // What was just written goes away with the copy: it counts as unsaved again.
                let WorkspaceState {
                    documents, history, ..
                } = &mut *ws;
                for doc in documents.iter() {
                    let file = doc.file_path.as_deref();
                    if file.is_some_and(|file| inside(copy, file).is_some()) {
                        history.get_or_create(&doc.id).dirty = true;
                    }
                }
                // Nothing of it is only there: the next try makes it again and writes all.
                let _ = fs::remove_dir_all(copy);
                return Err(error);
            }
        }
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
pub(super) mod tests {
    use super::*;
    use crate::{
        code_connect::CodeConnectRegistry,
        design_systems::{
            shadcn_theme::{apply_theme_to_workspace, ShadcnThemeInput, ThemeScope},
            PROFILES_FILE,
        },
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

    pub(in crate::workspace::task) fn started(
        project: &Project,
        store: &Store,
        local_files: &[&str],
    ) -> Task {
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

    fn switch(
        ws: &mut WorkspaceState,
        next: &Path,
        task: Option<OpenTask>,
    ) -> AppResult<Vec<String>> {
        let stage = stage(leaving(ws)?, next.to_owned())?;
        apply(ws, stage, task)
    }

    fn enter(ws: &mut WorkspaceState, task: &Task) {
        switch(ws, task.copy.as_ref().unwrap(), open_task(task)).unwrap();
    }

    /// A project with a task open in its copy.
    pub(in crate::workspace::task) fn in_task() -> (Project, Store, WorkspaceState, Task, PathBuf) {
        let (project, store, mut ws) = opened();
        let task = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        enter(&mut ws, &task);
        (project, store, ws, task, copy)
    }

    pub(in crate::workspace::task) fn name_in(path: &Path) -> String {
        let mut ws = WorkspaceState::empty();
        load_document(&mut ws, path, DocumentRole::Screen).unwrap();
        ws.documents[0].pages[0].children[0].name.clone()
    }

    pub(in crate::workspace::task) fn edit(ws: &mut WorkspaceState, index: usize) {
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
    fn reading_again_follows_the_files_of_the_copy() {
        let (_project, _store, mut ws, _task, copy) = in_task();
        // Nothing changed on disk: the undo history of the documents stays.
        let id = ws.documents[0].id.clone();
        reload(&mut ws, "atualizar", || Ok(())).unwrap();
        assert_eq!(ws.documents[0].id, id);
        reload(&mut ws, "atualizar", || {
            fs::rename(copy.join("B.fig"), copy.join("C.fig"))?;
            Ok(())
        })
        .unwrap();
        let expected = [in_folder(&copy, "A.fig"), in_folder(&copy, "C.fig")];
        assert_eq!(files(&ws), expected);
    }

    #[test]
    fn reading_again_takes_the_profiles_only_when_their_file_changed() {
        let (_project, _store, mut ws, _task, copy) = in_task();
        // The first file, with nothing that is only in memory.
        let first = ws.design_systems.clone();
        let read = reload(&mut ws, "atualizar", || first.save_to_path(&copy));
        assert!(read.unwrap().1.is_none());
        // Only in memory: a theme for the Canvas, with what waits for the profile, and a link.
        ws.active_ds_mut().name = "Canvas".into();
        let links = CodeConnectRegistry::sample_acme_registry();
        ws.active_ds_mut().code_connect = links.clone();
        let owner = (Some(copy.clone()), ws.design_systems.active_id.clone());
        ws.pending_theme_references.entry(owner).or_default();
        let kept = |ws: &WorkspaceState| {
            let profile = ws.active_ds();
            profile.name == "Canvas"
                && profile.code_connect.entries.len() == links.entries.len()
                && ws.pending_theme_references.len() == 1
        };
        reload(&mut ws, "atualizar", || Ok(())).unwrap();
        assert!(kept(&ws));
        // Also when a document changed.
        reload(&mut ws, "atualizar", || {
            fs::rename(copy.join("B.fig"), copy.join("C.fig"))?;
            Ok(())
        })
        .unwrap();
        assert!(kept(&ws));

        let mut newer = DesignSystemStore::load_from_path(&copy).unwrap().unwrap();
        newer.active_mut().name = "Newer".into();
        let read = reload(&mut ws, "atualizar", || newer.save_to_path(&copy));
        let (_, warning) = read.unwrap();
        assert_eq!(ws.active_ds().name, "Newer");
        assert!(ws.pending_theme_references.is_empty());
        assert!(warning.unwrap().contains("ainda não estava salva"));
        // Nothing was only in memory.
        newer.active_mut().name = "Newest".into();
        let read = reload(&mut ws, "atualizar", || newer.save_to_path(&copy));
        assert!(read.unwrap().1.is_none());
        assert_eq!(ws.active_ds().name, "Newest");

        // A conflict in the file does not hide the answer, and what is in memory waits for the choice.
        let file = copy.join(PROFILES_FILE);
        let conflict = || {
            fs::write(&file, "<<<<<<< HEAD\n")?;
            fs::rename(copy.join("C.fig"), copy.join("D.fig"))?;
            Ok("conflict")
        };
        let read = reload(&mut ws, "atualizar", conflict).unwrap();
        assert_eq!(read, ("conflict", None));
        assert_eq!(ws.active_ds().name, "Newest");
        assert_eq!(files(&ws)[1], in_folder(&copy, "D.fig"));
        newer.active_mut().name = "Chosen".into();
        let chosen = serde_json::to_vec(&newer).unwrap();
        reload(&mut ws, "atualizar", || Ok(fs::write(&file, chosen)?)).unwrap();
        assert_eq!(ws.active_ds().name, "Chosen");
        let read = reload(&mut ws, "atualizar", || Ok(fs::remove_file(&file)?));
        assert!(read.unwrap().1.is_none());
        assert_eq!(ws.active_ds().name, "Chosen");
    }

    #[test]
    fn a_failure_also_says_that_the_profiles_were_read_again() {
        let (_project, _store, mut ws, _task, copy) = in_task();
        let mut newer = ws.design_systems.clone();
        newer.active_mut().name = "Newer".into();
        ws.active_ds_mut().name = "Canvas".into();
        let mut failed = |arrives: bool| {
            let error = reload(&mut ws, "concluir a tarefa", || {
                if arrives {
                    newer.save_to_path(&copy)?;
                }
                Err::<(), _>(invalid("Em conflito: page.txt."))
            });
            let name = ws.active_ds().name.clone();
            (error.err().unwrap().to_string(), name)
        };
        let (error, name) = failed(false);
        assert!(error.ends_with("Em conflito: page.txt."), "{error}");
        assert_eq!(name, "Canvas");
        let (error, name) = failed(true);
        let expected = "Invalid input: Em conflito: page.txt. Os perfis foram lidos de novo";
        assert!(error.starts_with(expected), "{error}");
        assert_eq!(name, "Newer");
    }

    #[test]
    fn reading_again_keeps_the_history_of_what_did_not_change() {
        let (_project, _store, mut ws, _task, copy) = in_task();
        let kept = ws.documents[0].id.clone();
        ws.history.get_or_create(&kept);
        reload(&mut ws, "atualizar", || {
            fs::copy(copy.join("A.fig"), copy.join("B.fig"))?;
            let mut other = WorkspaceState::empty();
            load_document(&mut other, &copy.join("B.fig"), DocumentRole::Screen)?;
            edit(&mut other, 0);
            save_document(&mut other, 0, &copy.join("B.fig"), None)?;
            Ok(())
        })
        .unwrap();
        assert_eq!(ws.documents[0].id, kept);
        assert!(ws.history.by_doc.contains_key(&kept));
        assert_eq!(ws.documents[1].pages[0].children[0].name, "Edited");
    }

    #[test]
    fn a_refusal_to_save_names_the_document_and_the_action() {
        let (_project, _store, mut ws, _task, copy) = in_task();
        edit(&mut ws, 0);
        fs::write(copy.join("A.fig"), "other").unwrap();
        let error = reload(&mut ws, "cancelar a atualização", || Ok(()));
        let error = error.err().unwrap().to_string();
        assert!(
            error.contains("A.fig") && error.contains("antes de cancelar a atualização"),
            "{error}"
        );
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

    #[test]
    fn a_restored_copy_keeps_the_braid_files_of_the_branch() {
        // Untracked, and in a folder that Git reports as ignored as a whole.
        for ignored in [false, true] {
            let (project, store, _ws) = opened();
            if ignored {
                fs::write(project.root.join(".gitignore"), ".env*\n.braid/\n").unwrap();
                commit(&project.open().unwrap(), "ignore");
            }
            fs::create_dir(project.root.join(".braid")).unwrap();
            fs::write(project.root.join(".braid/design-systems.json"), "project").unwrap();
            fs::write(project.root.join(".braid/other.json"), "other").unwrap();
            let task = started(&project, &store, &[]);
            let copy = task.copy.clone().unwrap();
            let file = copy.join(".braid/design-systems.json");
            fs::write(&file, "task").unwrap();
            let git = project.open_at(&copy).unwrap();
            git.run(&["add", "--force", ".braid/design-systems.json"])
                .unwrap();
            git.run(&["commit", "--quiet", "-m", "theme"]).unwrap();
            fs::remove_dir_all(&copy).unwrap();
            restore(&project.open().unwrap(), &store, &task).unwrap();
            assert_eq!(fs::read_to_string(&file).unwrap(), "task", "{ignored}");
            let other = fs::read_to_string(copy.join(".braid/other.json")).unwrap();
            assert_eq!(other, "other");
        }
    }

    #[test]
    fn a_deleted_copy_refuses_to_be_left() {
        let (project, _store, mut ws, _task, copy) = in_task();
        edit(&mut ws, 0);
        fs::remove_dir_all(&copy).unwrap();
        for error in [
            save_documents(&mut ws).err(),
            switch(&mut ws, &project.root, None).err(),
        ] {
            let error = error.unwrap().to_string();
            assert!(error.contains("Abra a tarefa de novo"), "{error}");
        }
        assert!(!copy.exists());
        assert!(ws.task.is_some());
    }

    #[test]
    fn reopening_the_open_task_writes_its_documents_into_the_new_copy() {
        let (project, store, ws, task, copy) = in_task();
        let ws = Mutex::new(ws);
        let head = name_in(&copy.join("A.fig"));
        {
            let mut ws = ws.lock();
            // Saved and not committed: the open document is the last place with the edit.
            edit(&mut ws, 0);
            save_documents(&mut ws).unwrap();
        }
        fs::remove_dir_all(&copy).unwrap();
        let git = project.open().unwrap();
        assert!(recover(&git, &store, &task, &ws).unwrap().is_some());
        let mut ws = ws.lock();
        assert_ne!(name_in(&copy.join("A.fig")), head);
        switch(&mut ws, &copy, open_task(&task)).unwrap();
        assert_eq!(ws.documents[0].pages[0].children[0].name, "Edited");
    }

    #[test]
    fn a_folder_that_is_no_longer_a_copy_is_explained_with_its_path() {
        let (project, store, _ws) = opened();
        let task = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        fs::remove_dir_all(&copy).unwrap();
        fs::create_dir(&copy).unwrap();
        fs::write(copy.join("A.fig"), "kept").unwrap();
        let git = project.open().unwrap();
        let error = restore(&git, &store, &task).unwrap_err().to_string();
        assert!(error.contains(copy.to_str().unwrap()), "{error}");
        assert_eq!(fs::read(copy.join("A.fig")).unwrap(), b"kept");
    }

    #[test]
    fn a_half_made_copy_is_made_again() {
        let (project, store, _ws) = opened();
        let task = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        let git = project.open().unwrap();
        let path = copy.to_str().unwrap();
        // As a killed `worktree add` leaves it.
        git.run(&["worktree", "lock", "--reason", "initializing", path])
            .unwrap();
        fs::remove_file(copy.join("B.fig")).unwrap();
        assert!(restore(&git, &store, &task).unwrap().is_some());
        assert!(copy.join("B.fig").is_file());
        let listed = git.text(&["worktree", "list", "--porcelain"]).unwrap();
        assert!(!listed.contains("locked"), "{listed}");
    }

    #[test]
    fn a_failed_write_back_leaves_every_document_of_the_copy_unsaved() {
        let (project, store, mut ws, task, copy) = in_task();
        edit(&mut ws, 0);
        edit(&mut ws, 1);
        // Under a file of the branch, so the second one cannot be written.
        ws.documents[1].file_path = Some(in_folder(&copy, ".gitignore/B.fig"));
        let ws = Mutex::new(ws);
        fs::remove_dir_all(&copy).unwrap();
        let git = project.open().unwrap();
        assert!(recover(&git, &store, &task, &ws).is_err());
        assert!(!copy.exists());
        {
            let mut ws = ws.lock();
            for index in 0..2 {
                assert!(ws.history.by_doc[&ws.documents[index].id].dirty, "{index}");
            }
            ws.documents[1].file_path = Some(in_folder(&copy, "B.fig"));
        }
        recover(&git, &store, &task, &ws).unwrap();
        for name in ["A.fig", "B.fig"] {
            assert_eq!(name_in(&copy.join(name)), "Edited");
        }
    }

    #[test]
    fn a_half_made_copy_without_its_git_file_keeps_its_files() {
        let (project, store, _ws) = opened();
        let task = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        let git = project.open().unwrap();
        let path = copy.to_str().unwrap();
        git.run(&["worktree", "lock", "--reason", "initializing", path])
            .unwrap();
        fs::remove_file(copy.join(".git")).unwrap();
        let error = restore(&git, &store, &task).unwrap_err().to_string();
        assert!(error.contains(path), "{error}");
        assert!(copy.join("A.fig").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn a_document_opened_through_a_link_is_not_opened_twice() {
        let (project, store, mut ws) = opened();
        let task = started(&project, &store, &[]);
        let copy = task.copy.clone().unwrap();
        let link = project.root.with_file_name("link");
        std::os::unix::fs::symlink(&copy, &link).unwrap();
        load_document(&mut ws, &link.join("A.fig"), DocumentRole::Screen).unwrap();
        enter(&mut ws, &task);
        assert_eq!(
            files(&ws),
            [in_folder(&copy, "B.fig"), in_folder(&link, "A.fig")]
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_document_that_cannot_be_saved_says_why() {
        use std::os::unix::fs::PermissionsExt;
        let (_project, _store, mut ws, _task, copy) = in_task();
        edit(&mut ws, 0);
        let mode = |mode| fs::set_permissions(&copy, fs::Permissions::from_mode(mode)).unwrap();
        mode(0o500);
        let warnings = save_documents(&mut ws);
        mode(0o700);
        let warnings = warnings.unwrap();
        assert!(warnings[0].contains("denied"), "{warnings:?}");
    }

    /// A theme applied without the code.
    fn choose_theme(ws: &mut WorkspaceState, color: &str) {
        let input = ShadcnThemeInput {
            scope: ThemeScope::Library,
            style: Some("Nova".into()),
            edits: vec!["css".into()],
            css: Some(format!(":root {{ --primary: {color}; }}")),
            ..Default::default()
        };
        apply_theme_to_workspace(ws, &input, false).unwrap();
        assert!(has_unsaved_theme(ws));
    }

    fn primary(ws: &WorkspaceState) -> Option<&str> {
        let tokens = &ws.active_ds().reference_tokens;
        let token = tokens.iter().find(|token| token.css_var == "--primary")?;
        token.mode_values.get("Light").map(String::as_str)
    }

    #[test]
    fn a_theme_that_waits_for_the_code_stays_with_its_folder() {
        let (project, _store, mut ws, task, copy) = in_task();
        let root = &project.root;
        let first = primary(&ws).map(str::to_owned);
        assert!(switch(&mut ws, root, None).unwrap().is_empty());
        choose_theme(&mut ws, "#112233");
        let pending = ws.pending_theme_references.len();
        // From the project to the task and back.
        let warnings = switch(&mut ws, &copy, open_task(&task)).unwrap();
        assert!(
            warnings.len() == 1 && warnings[0].contains("na pasta do projeto"),
            "{warnings:?}"
        );
        assert_eq!(primary(&ws), first.as_deref());
        assert!(!has_unsaved_theme(&ws));
        assert!(switch(&mut ws, root, None).unwrap().is_empty());
        assert_eq!(primary(&ws), Some("#112233"));
        assert!(has_unsaved_theme(&ws));
        assert_eq!(ws.pending_theme_references.len(), pending);
        // From the task to the project and back, with a theme in each one.
        switch(&mut ws, &copy, open_task(&task)).unwrap();
        choose_theme(&mut ws, "#445566");
        let warnings = switch(&mut ws, root, None).unwrap();
        assert!(
            warnings.len() == 1 && warnings[0].contains("na tarefa “Login”"),
            "{warnings:?}"
        );
        assert_eq!(primary(&ws), Some("#112233"));
        switch(&mut ws, &copy, open_task(&task)).unwrap();
        assert_eq!(primary(&ws), Some("#445566"));
        // The copy that is made again is still the open folder.
        assert!(switch(&mut ws, &copy, open_task(&task)).unwrap().is_empty());
        assert_eq!(primary(&ws), Some("#445566"));
        // Saved: from here on the file has it.
        ws.design_systems.save_to_path(&copy).unwrap();
        ws.pending_theme_references.clear();
        let warnings = switch(&mut ws, root, None).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
    }

    #[test]
    fn a_profile_file_that_changed_meanwhile_wins_over_a_theme_that_waits() {
        let (project, _store, mut ws, task, copy) = in_task();
        choose_theme(&mut ws, "#112233");
        switch(&mut ws, &project.root, None).unwrap();
        let mut newer = DesignSystemStore::with_builtin_presets();
        newer.active_mut().name = "Newer".into();
        newer.save_to_path(&copy).unwrap();
        let warnings = switch(&mut ws, &copy, open_task(&task)).unwrap();
        assert_eq!(warnings, [READ_AGAIN]);
        assert_eq!(ws.active_ds().name, "Newer");
        assert!(ws.pending_theme_references.is_empty());
        // Only once.
        switch(&mut ws, &project.root, None).unwrap();
        assert!(switch(&mut ws, &copy, open_task(&task)).unwrap().is_empty());
    }

    #[test]
    fn a_profile_file_that_changed_before_the_switch_also_wins() {
        let (project, _store, mut ws, task, copy) = in_task();
        switch(&mut ws, &project.root, None).unwrap();
        choose_theme(&mut ws, "#112233");
        // A pull, for example, with the folder open.
        let mut newer = DesignSystemStore::with_builtin_presets();
        newer.active_mut().name = "Newer".into();
        newer.save_to_path(&project.root).unwrap();
        switch(&mut ws, &copy, open_task(&task)).unwrap();
        let warnings = switch(&mut ws, &project.root, None).unwrap();
        assert_eq!(warnings, [READ_AGAIN]);
        assert_eq!(ws.active_ds().name, "Newer");
        // The next save starts from it.
        let next = ws.design_systems.clone();
        crate::commit_design_systems(&mut ws, next).unwrap();
        let saved = DesignSystemStore::load_from_path(&project.root).unwrap().unwrap();
        assert_eq!(saved.active().name, "Newer");
    }

    #[test]
    fn a_save_refused_in_a_task_says_how_to_read_the_profiles_again() {
        let (project, _store, mut ws, task, copy) = in_task();
        let mut newer = DesignSystemStore::with_builtin_presets();
        newer.active_mut().name = "Newer".into();
        newer.save_to_path(&copy).unwrap();
        let save = |ws: &mut WorkspaceState| {
            let next = ws.design_systems.clone();
            crate::commit_design_systems(ws, next)
        };
        let refused = save(&mut ws).unwrap_err().to_string();
        assert!(refused.contains("abra a tarefa de novo"), "{refused}");
        switch(&mut ws, &project.root, None).unwrap();
        switch(&mut ws, &copy, open_task(&task)).unwrap();
        assert_eq!(ws.active_ds().name, "Newer");
        save(&mut ws).unwrap();
    }

    /// What a conversion from code to Canvas leaves in the profile. Only the person saves it.
    fn suggest_link(ws: &mut WorkspaceState) {
        let mut entry = CodeConnectRegistry::sample_acme_registry().entries.remove(0);
        (entry.id, entry.source) = ("suggested".into(), "agent_suggested".into());
        ws.active_ds_mut().code_connect.upsert_entry(entry);
    }

    fn suggested(ws: &WorkspaceState) -> usize {
        let links = ws.active_ds().code_connect.entries.iter();
        links.filter(|link| link.source == "agent_suggested").count()
    }

    #[test]
    fn a_suggested_link_stays_with_its_folder_until_it_is_saved() {
        let (project, _store, mut ws, task, copy) = in_task();
        suggest_link(&mut ws);
        let warnings = switch(&mut ws, &project.root, None).unwrap();
        assert!(
            warnings.len() == 1 && warnings[0].contains("vínculos") && warnings[0].contains("na tarefa “Login”"),
            "{warnings:?}"
        );
        assert_eq!(suggested(&ws), 0);
        assert!(switch(&mut ws, &copy, open_task(&task)).unwrap().is_empty());
        assert_eq!(suggested(&ws), 1);
        // Saved by the person: the file has it.
        let next = ws.design_systems.clone();
        crate::commit_design_systems(&mut ws, next).unwrap();
        assert!(switch(&mut ws, &project.root, None).unwrap().is_empty());
        switch(&mut ws, &copy, open_task(&task)).unwrap();
        assert_eq!(suggested(&ws), 1);
    }

    #[test]
    fn a_suggested_link_of_a_task_that_was_concluded_is_named() {
        for leaves in [false, true] {
            let (project, _store, mut ws, mut task, _copy) = in_task();
            suggest_link(&mut ws);
            if leaves {
                switch(&mut ws, &project.root, None).unwrap();
            }
            task.state = TaskState::Done;
            let warnings = forget_unsaved(&mut ws, &task);
            assert!(warnings.len() == 1 && warnings[0].contains("vínculos"), "{warnings:?}");
            assert!(forget_unsaved(&mut ws, &task).is_empty());
        }
    }

    #[test]
    fn a_theme_that_waits_leaves_with_its_project() {
        let (project, _store, mut ws, task, copy) = in_task();
        choose_theme(&mut ws, "#112233");
        switch(&mut ws, &project.root, None).unwrap();
        let other = tempfile::tempdir().unwrap();
        let open = |ws: &mut WorkspaceState, path: &Path| {
            Repository::load(path.into()).unwrap().apply(ws);
        };
        open(&mut ws, other.path());
        open(&mut ws, &project.root);
        assert!(switch(&mut ws, &copy, open_task(&task)).unwrap().is_empty());
        assert_ne!(primary(&ws), Some("#112233"));
    }

    #[test]
    fn a_theme_that_waits_for_a_task_that_ended_is_forgotten() {
        for state in [TaskState::Done, TaskState::Discarded] {
            let (project, _store, mut ws, mut task, copy) = in_task();
            let concluded = state == TaskState::Done;
            task.state = state;
            let forgets = |ws: &mut WorkspaceState| {
                let warnings = forget_unsaved(ws, &task);
                assert_eq!(warnings.len(), usize::from(concluded), "{warnings:?}");
                assert!(forget_unsaved(ws, &task).is_empty());
            };
            // With the task open, and with the folder of the project.
            choose_theme(&mut ws, "#112233");
            forgets(&mut ws);
            assert!(switch(&mut ws, &project.root, None).unwrap().is_empty());
            switch(&mut ws, &copy, open_task(&task)).unwrap();
            choose_theme(&mut ws, "#112233");
            switch(&mut ws, &project.root, None).unwrap();
            choose_theme(&mut ws, "#445566");
            forgets(&mut ws);
            assert_eq!(primary(&ws), Some("#445566"));
        }
    }

    #[test]
    fn a_switch_keeps_the_warnings_of_the_save() {
        let (project, _store, mut ws, _task, _copy) = in_task();
        edit(&mut ws, 0);
        // A milestone of another project cannot follow the document.
        let other = [project.root.with_file_name("other")].into();
        let id = ws.documents[0].id.clone();
        ws.pending_baseline_roots.insert(id, other);
        let warnings = switch(&mut ws, &project.root, None).unwrap();
        assert!(warnings[0].contains("baselines"), "{warnings:?}");
    }
}
