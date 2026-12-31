//! Local preferences belong to a canonical project and profile, never to a scanner generation.
pub(crate) mod examples;
use crate::error::{AppError, AppResult};
use crate::storybook::Role;
use crate::workspace::{task, web_app, WorkspaceState};
use crate::ManagedAppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use tauri::State;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    Include,
    Hide,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogInput {
    id: String,
    kind: String,
    description: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct LibraryItem {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    parts: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    destinations: Vec<String>,
    id: String,
    kind: String,
    description: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SourceIndex {
    source: String,
    items: Vec<LibraryItem>,
    updated_at: u64,
    stale: bool,
}

pub(super) fn preview_revision(ws: &WorkspaceState, scope: &str, item: &str) -> AppResult<String> {
    let store = Store::open(&crate::dev_server::data_dir()?, ws)?;
    if store.scope == scope
        && qualified_item(item)
        && store
            .read()?
            .sources
            .iter()
            .flat_map(|s| &s.items)
            .any(|entry| entry.id == item)
    {
        Ok(store.config_revision)
    } else {
        Err(AppError::InvalidInput(
            "O item ou o projeto mudou. Atualize os registries.".into(),
        ))
    }
}

pub(super) fn record_preview(
    ws: &WorkspaceState,
    scope: &str,
    revision: &str,
    id: &str,
    parts: Vec<String>,
    evidence: &[Evidence<'_>],
) -> AppResult<()> {
    let store = Store::open(&crate::dev_server::data_dir()?, ws)?;
    if store.scope != scope || revision != store.config_revision {
        return Err(storage_error());
    }
    let mut library = store.reconcile(ws, evidence)?;
    let item = library
        .sources
        .iter_mut()
        .flat_map(|s| &mut s.items)
        .find(|i| i.id == id)
        .ok_or_else(storage_error)?;
    item.parts = parts;
    item.destinations = evidence
        .iter()
        .filter(|e| e.item == id)
        .map(|e| e.path.to_owned())
        .collect();
    store.save(&library)
}

fn validate_items(source: &str, items: &mut [LibraryItem]) -> bool {
    static PRIVATE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(concat!(
            r"(?i)[:/\\<>$=@]|[\p{Cc}\p{Cf}]",
            r"|\b(token|secret|password|bearer|authorization|api[_-]?key|localhost)\b",
            r"|\b[A-Z0-9_-]{32,}\b|\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b",
            r"|\b[a-z0-9-]+\.[a-z]{2,}\b|\benv\s*[.\[]|%[a-z0-9_]+%",
            r"|(?-i:\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b)",
        ))
        .unwrap()
    });
    let mut ids = BTreeSet::new();
    items.len() <= 50_000
        && items.iter_mut().all(|item| {
            if item.description.chars().count() > 300 || PRIVATE.is_match(&item.description) {
                item.description.clear();
            }
            matches!(item.kind.as_str(), "ui" | "component")
                && qualified_item(&item.id)
                && item
                    .id
                    .split_once('/')
                    .is_some_and(|(name, _)| name == source)
                && ids.insert(&item.id)
        })
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LibraryState {
    #[serde(skip_deserializing)]
    scope: String,
    choices: BTreeMap<String, Choice>,
    #[serde(skip_deserializing)]
    config_revision: String,
    sources: Vec<SourceIndex>,
    #[serde(skip_serializing)]
    revisions: BTreeMap<String, String>,
    #[serde(skip_deserializing)]
    installs: BTreeMap<String, String>,
}

struct Store {
    path: PathBuf,
    origins: PathBuf,
    /// The project's origins, which a copy reads until it writes its own.
    inherited: Option<PathBuf>,
    config_revision: String,
    revisions: BTreeMap<String, String>,
    scope: String,
}

fn storage_error() -> AppError {
    AppError::InvalidInput(
        "Não foi possível acessar os dados locais da biblioteca de componentes.".into(),
    )
}

pub(super) fn qualified_item(item: &str) -> bool {
    item.split_once('/').is_some_and(|(source, slug)| {
        super::registry::namespace(source)
            && item.len() <= 200
            && slug
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            && !slug.contains("..")
            && !slug.ends_with(".json")
            && slug
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    })
}

pub(super) fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Backend-only evidence for a direct, unambiguous TSX destination.
#[derive(Clone, Copy)]
pub(super) struct Evidence<'a> {
    pub item: &'a str,
    pub path: &'a str,
    pub origin: Origin<'a>,
}

#[derive(Clone, Copy)]
pub(super) enum Origin<'a> {
    /// The CLI wrote this file and the post-install scan has completed.
    Installed,
    /// Require exact source equality with the scanner revision before associating any exports.
    Resolved(&'a str),
}

pub(super) fn record_origins(
    ws: &WorkspaceState,
    evidence: &[Evidence<'_>],
    changed_paths: &BTreeSet<String>,
) -> AppResult<LibraryState> {
    let store = Store::open(&crate::dev_server::data_dir()?, ws)?;
    let mut library = store.reconcile_install(ws, evidence, changed_paths)?;
    let mut changed = false;
    for item in library
        .sources
        .iter_mut()
        .flat_map(|source| &mut source.items)
    {
        let destinations: Vec<_> = evidence
            .iter()
            .filter(|proof| proof.item == item.id)
            .map(|proof| proof.path.to_owned())
            .collect();
        if !destinations.is_empty() && item.destinations != destinations {
            item.destinations = destinations;
            changed = true;
        }
    }
    if changed {
        store.save(&library)?;
    }
    Ok(library)
}

/// Where `data` keeps what is of a project.
fn folder(data: &Path, project: &Path) -> PathBuf {
    data.join("component-library-v1")
        .join(digest(project.as_os_str().as_encoded_bytes()))
}

pub(crate) fn origins_of(data: &Path, project: &Path) -> PathBuf {
    folder(data, project).join("origins.json")
}

/// `None` when nothing was recorded.
fn read_origins(file: &Path) -> AppResult<Option<BTreeMap<String, String>>> {
    match std::fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| storage_error()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(storage_error()),
    }
}

fn write_origins(file: &Path, origins: &BTreeMap<String, String>) -> AppResult<()> {
    std::fs::create_dir_all(file.parent().ok_or_else(storage_error)?)
        .map_err(|_| storage_error())?;
    crate::fs_atomic::write_atomic(file, &serde_json::to_vec(origins)?).map_err(|_| storage_error())
}

/// Takes to the project the origins that the copy next to `task` recorded, once its files are in
/// the project. The ones of the copy win, and are taken only once.
pub(crate) fn merge_origins(data: &Path, project: &Path, task: &Path) -> AppResult<()> {
    let own = task.join("origins.json");
    let Some(of_copy) = read_origins(&own)? else {
        return Ok(());
    };
    let shared = origins_of(data, project);
    let mut origins = read_origins(&shared)?.unwrap_or_default();
    origins.extend(of_copy);
    write_origins(&shared, &origins)?;
    std::fs::remove_file(own).map_err(|_| storage_error())
}

impl Store {
    fn open(data: &Path, ws: &WorkspaceState) -> AppResult<Self> {
        let repo = ws
            .target_repo_path
            .as_ref()
            .ok_or_else(|| {
                AppError::InvalidInput("Abra um projeto para acessar a biblioteca.".into())
            })?
            .canonicalize()
            .map_err(|_| storage_error())?;
        // A copy shares the choices and the index of its project. The origins tell where each file
        // on disk came from, so a copy has its own, next to its task.
        let of = task::project_of_in(&data.join(task::FOLDER), &repo);
        let project = digest(of.as_os_str().as_encoded_bytes());
        let scope = digest(format!("{project}:{}", ws.active_ds().id).as_bytes());
        let path = folder(data, &of);
        let shared = path.join("origins.json");
        let (origins, inherited) = match repo.parent() {
            Some(task) if *of != *repo => (task.join("origins.json"), Some(shared)),
            _ => (shared, None),
        };
        let mut revisions = BTreeMap::new();
        let mut config_revision = String::new();
        if let Some(mut config) =
            super::registry::read_config(&repo).filter(|_| ws.active_ds().spec == "shadcn-registry")
        {
            config_revision = digest(&serde_json::to_vec(&config)?);
            let names = super::registry::project_config(&config).registries;
            // Changing one endpoint must not invalidate the other registries.
            let registries = config["registries"].take();
            let base = digest(&serde_json::to_vec(&config)?);
            for name in names.into_iter().chain(std::iter::once("@shadcn".into())) {
                let revision = digest(&serde_json::to_vec(&(&base, &registries[&name]))?);
                revisions.insert(name, revision);
            }
        }
        Ok(Self {
            revisions,
            config_revision,
            path: path.join(format!("{scope}.json")),
            origins,
            inherited,
            scope,
        })
    }

    fn read(&self) -> AppResult<LibraryState> {
        let mut library = match std::fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| storage_error())?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => LibraryState::default(),
            Err(_) => return Err(storage_error()),
        };
        library.scope.clone_from(&self.scope);
        library.config_revision.clone_from(&self.config_revision);
        let mut seen = BTreeSet::new();
        library.sources.retain_mut(|entry| {
            self.revisions.get(&entry.source).is_some_and(|revision| {
                library.revisions.get(&entry.source) == Some(revision)
                    && validate_items(&entry.source, &mut entry.items)
                    && seen.insert(entry.source.clone())
            })
        });
        Ok(library)
    }

    fn update(
        &self,
        ws: &WorkspaceState,
        scope: &str,
        revision: &str,
        source: &str,
        items: Option<Vec<LibraryItem>>,
    ) -> AppResult<LibraryState> {
        if self.scope != scope
            || self.config_revision != revision
            || !self.revisions.contains_key(source)
        {
            return Err(AppError::InvalidInput(
                "O projeto ou a configuração mudou. Reabra a biblioteca.".into(),
            ));
        }
        let mut library = self.state(ws)?;
        let entry = match library.sources.iter().position(|s| s.source == source) {
            Some(index) => &mut library.sources[index],
            None => {
                library.sources.push(SourceIndex {
                    source: source.into(),
                    items: vec![],
                    updated_at: 0,
                    stale: true,
                });
                library.sources.last_mut().unwrap()
            }
        };
        if let Some(mut items) = items {
            if !validate_items(source, &mut items) {
                return Err(AppError::InvalidInput(
                    "Índice de componentes inválido.".into(),
                ));
            }
            // Only the resolver can supply evidence. Keep verified details across searches.
            let mut old: BTreeMap<_, _> = std::mem::take(&mut entry.items)
                .into_iter()
                .map(|item| (item.id.clone(), item))
                .collect();
            for item in &mut items {
                let previous = old.remove(&item.id);
                item.parts = previous
                    .as_ref()
                    .map(|i| i.parts.clone())
                    .unwrap_or_default();
                item.destinations = previous.map(|i| i.destinations).unwrap_or_default();
            }
            entry.items = items;
            entry.updated_at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            entry.stale = false;
        } else {
            entry.stale = true;
        }
        self.save(&library)?;
        Ok(library)
    }

    fn state(&self, ws: &WorkspaceState) -> AppResult<LibraryState> {
        self.reconcile(ws, &[])
    }

    fn reconcile(&self, ws: &WorkspaceState, evidence: &[Evidence<'_>]) -> AppResult<LibraryState> {
        self.reconcile_install(ws, evidence, &BTreeSet::new())
    }

    fn reconcile_install(
        &self,
        ws: &WorkspaceState,
        evidence: &[Evidence<'_>],
        changed_paths: &BTreeSet<String>,
    ) -> AppResult<LibraryState> {
        let mut library = self.read()?;
        let origins = match &self.inherited {
            Some(shared) if matches!(self.origins.try_exists(), Ok(false)) => shared,
            _ => &self.origins,
        };
        let saved = read_origins(origins)?.unwrap_or_default();
        let template = ws
            .detected_shadcn
            .as_ref()
            .and_then(|config| config.base.as_deref())
            .filter(|_| {
                ws.target_repo_path
                    .as_deref()
                    .is_some_and(web_app::is_braid_app)
            })
            .and_then(web_app::template_components);
        // Only matching revisions can compete for a destination. A verified write
        // takes precedence over all inferred origins regardless of batch order.
        let mut installed = BTreeMap::<_, BTreeSet<_>>::new();
        let mut resolved = BTreeMap::<_, BTreeSet<_>>::new();
        for proof in evidence.iter().filter(|proof| qualified_item(proof.item)) {
            match proof.origin {
                Origin::Installed => {
                    installed.entry(proof.path).or_default().insert(proof.item);
                }
                Origin::Resolved(source) => {
                    resolved
                        .entry((proof.path, digest(source.as_bytes())))
                        .or_default()
                        .insert(proof.item);
                }
            }
        }
        let unique = |items: &BTreeSet<&str>| {
            items
                .first()
                .filter(|_| items.len() == 1)
                .map(|item| (*item).to_owned())
        };
        let mut next = BTreeMap::new();
        for c in &ws.repo_scanned_components {
            let Some(facts) = ws.component_discovery.by_id.get(&c.id).filter(|f| f.react) else {
                continue;
            };
            let key = serde_json::to_string(&[&c.file_path, &c.name, &c.export_type])?;
            let changed = changed_paths.contains(&c.file_path);
            let previous = saved
                .get(&key)
                .filter(|item| !changed && qualified_item(item));
            // An empty marker prevents the known template from reclaiming an unverified replacement.
            let suppressed = changed || saved.get(&key).is_some_and(String::is_empty);
            let template_item = template.and_then(|items| items.get(&key));
            let generated = template_item.filter(|_| !suppressed);
            let owner = if let Some(items) = installed.get(c.file_path.as_str()) {
                unique(items)
            } else if previous.is_none() && generated.is_none() {
                resolved
                    .get(&(c.file_path.as_str(), facts.revision.clone()))
                    .and_then(unique)
            } else {
                previous.cloned()
            };
            if let Some(item) = owner {
                next.insert(key.clone(), item.clone());
                library.installs.insert(key, item);
            } else if let Some(item) = generated {
                library.installs.insert(key, item.clone());
            } else if suppressed && template_item.is_some() {
                next.insert(key, String::new());
            }
        }
        if ws.component_discovery.partial {
            for (key, item) in &saved {
                if !next.contains_key(key)
                    && serde_json::from_str::<[String; 3]>(key).is_ok_and(|[path, _, _]| {
                        !changed_paths.contains(&path)
                            && ws.component_discovery.is_inconclusive(&path)
                    })
                {
                    next.insert(key.clone(), item.clone());
                }
            }
        }
        if next != saved {
            write_origins(&self.origins, &next)?;
        }
        Ok(library)
    }

    fn choose(
        &self,
        ws: &WorkspaceState,
        scope: &str,
        key: &str,
        choice: Option<Choice>,
    ) -> AppResult<LibraryState> {
        if self.scope != scope
            || !ws.repo_scanned_components.iter().any(|c| {
                ws.component_discovery
                    .by_id
                    .get(&c.id)
                    .is_some_and(|facts| {
                        facts.react
                            && !matches!(facts.role, Role::Page | Role::Provider | Role::Part)
                    })
                    && serde_json::to_string(&[&c.file_path, &c.name, &c.export_type])
                        .is_ok_and(|k| k == key)
            })
        {
            return Err(AppError::InvalidInput(
                "O componente ou o projeto mudou. Reabra a biblioteca.".into(),
            ));
        }
        let mut library = self.state(ws)?;
        if let Some(value) = choice {
            library.choices.insert(key.to_owned(), value);
        } else {
            library.choices.remove(key);
        }
        self.save(&library)?;
        Ok(library)
    }

    fn save(&self, library: &LibraryState) -> AppResult<()> {
        std::fs::create_dir_all(self.path.parent().ok_or_else(storage_error)?)
            .map_err(|_| storage_error())?;
        let mut profile = serde_json::to_value(library)?;
        profile["revisions"] = serde_json::to_value(&self.revisions)?;
        profile
            .as_object_mut()
            .ok_or_else(storage_error)?
            .remove("installs");
        crate::fs_atomic::write_atomic(&self.path, &serde_json::to_vec(&profile)?)
            .map_err(|_| storage_error())
    }
}

async fn with_store(
    state: State<'_, ManagedAppState>,
    run: impl FnOnce(&Store, &WorkspaceState) -> AppResult<LibraryState> + Send + 'static,
) -> AppResult<LibraryState> {
    let workspace = state.workspace.clone();
    tokio::task::spawn_blocking(move || {
        let data = crate::dev_server::data_dir()?;
        // Serialize read-modify-write with both catalog refreshes and project/profile switches.
        let ws = workspace.lock();
        run(&Store::open(&data, &ws)?, &ws)
    })
    .await
    .map_err(|_| storage_error())?
}

#[tauri::command]
pub async fn library_state(state: State<'_, ManagedAppState>) -> AppResult<LibraryState> {
    with_store(state, Store::state).await
}

#[tauri::command]
pub async fn save_library_source(
    state: State<'_, ManagedAppState>,
    scope: String,
    config_revision: String,
    source: String,
    items: Option<Vec<CatalogInput>>,
) -> AppResult<LibraryState> {
    with_store(state, move |store, ws| {
        let items = items.map(|items| {
            items
                .into_iter()
                .map(|input| LibraryItem {
                    id: input.id,
                    kind: input.kind,
                    description: input.description,
                    parts: vec![],
                    destinations: vec![],
                })
                .collect()
        });
        store.update(ws, &scope, &config_revision, &source, items)
    })
    .await
}

#[tauri::command]
pub async fn set_library_choice(
    state: State<'_, ManagedAppState>,
    scope: String,
    key: String,
    choice: Option<Choice>,
) -> AppResult<LibraryState> {
    with_store(state, move |store, ws| {
        store.choose(ws, &scope, &key, choice)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::Repository;
    use tempfile::tempdir;

    #[test]
    fn library_store_discards_environment_references_and_addresses() {
        let descriptions = [
            "Use process.env.REGISTRY_TOKEN",
            "Connect to 192.0.2.1",
            "Use EXAMPLE_CONFIG",
            "Visit example.test",
        ];
        let mut items = descriptions
            .iter()
            .enumerate()
            .map(|(i, text)| LibraryItem {
                parts: vec![],
                destinations: vec![],
                id: format!("@team/menu-{i}"),
                kind: "ui".into(),
                description: text.to_string(),
            })
            .collect::<Vec<_>>();
        assert!(validate_items("@team", &mut items));
        assert!(items.iter().all(|item| item.description.is_empty()));
    }

    #[test]
    fn library_store_accepts_only_catalog_metadata() {
        let mut item = LibraryItem {
            parts: vec![],
            destinations: vec![],
            id: "@team/menu".into(),
            kind: "component".into(),
            description: "<div>Menu</div>".into(),
        };
        assert!(validate_items("@team", std::slice::from_mut(&mut item)));
        assert!(item.description.is_empty());
        assert!(!validate_items("@other", std::slice::from_mut(&mut item)));
        item.kind = "block".into();
        assert!(!validate_items("@team", std::slice::from_mut(&mut item)));
    }

    #[test]
    fn a_copy_uses_the_library_of_its_project() {
        let temp = tempdir().unwrap();
        let data = temp.path().canonicalize().unwrap();
        let project = data.join("project");
        std::fs::create_dir(&project).unwrap();
        let copy = crate::workspace::task::copy_of(&data, &project);
        let open = |repo: &Path| {
            let mut ws = WorkspaceState::empty();
            Repository::load(repo.into()).unwrap().apply(&mut ws);
            let store = Store::open(&data, &ws).unwrap();
            (store.path, store.scope)
        };
        assert_eq!(open(&copy), open(&project));
    }

    #[test]
    fn a_copy_keeps_its_own_origins() {
        let temp = tempdir().unwrap();
        let data = temp.path().canonicalize().unwrap();
        let project = data.join("project");
        std::fs::create_dir(&project).unwrap();
        let copy = crate::workspace::task::copy_of(&data, &project);
        let path = "button.tsx";
        let key = r#"["button.tsx","Button","named"]"#;
        let code = "export function Button(){return <button/>}";
        let open = |repo: &Path, source: &str| {
            std::fs::write(repo.join(path), source).unwrap();
            let mut ws = WorkspaceState::empty();
            Repository::load(repo.into()).unwrap().apply(&mut ws);
            (Store::open(&data, &ws).unwrap(), ws)
        };
        let installed = |item| Evidence {
            item,
            path,
            origin: Origin::Installed,
        };

        let (of_project, ws) = open(&project, code);
        of_project
            .reconcile(&ws, &[installed("@shadcn/button")])
            .unwrap();
        let saved = std::fs::read(&of_project.origins).unwrap();

        let (of_copy, ws) = open(&copy, code);
        assert_eq!(of_copy.state(&ws).unwrap().installs[key], "@shadcn/button");

        of_copy
            .reconcile(&ws, &[installed("@team/button")])
            .unwrap();
        let (of_copy, ws) = open(&copy, "export function Switch(){return <button/>}");
        of_copy.state(&ws).unwrap();
        assert_eq!(std::fs::read(&of_project.origins).unwrap(), saved);

        let own = std::fs::read(&of_copy.origins).unwrap();
        assert_ne!(own, saved);
        let (of_project, ws) = open(&project, code);
        assert_eq!(
            of_project.state(&ws).unwrap().installs[key],
            "@shadcn/button"
        );
        assert_eq!(std::fs::read(&of_copy.origins).unwrap(), own);
    }

    #[test]
    fn library_store_drops_removed_sources() {
        let data = tempdir().unwrap();
        let repo = tempdir().unwrap();
        let file = repo.path().join("components.json");
        std::fs::write(&file, r#"{"registries":{"@team":"example"}}"#).unwrap();
        let mut ws = WorkspaceState::empty();
        Repository::load(repo.path().into()).unwrap().apply(&mut ws);
        let store = Store::open(data.path(), &ws).unwrap();
        let state = store.state(&ws).unwrap();
        let item = LibraryItem {
            parts: vec![],
            destinations: vec![],
            id: "@team/menu".into(),
            kind: "ui".into(),
            description: "Menu".into(),
        };
        store
            .update(
                &ws,
                &state.scope,
                &state.config_revision,
                "@team",
                Some(vec![item]),
            )
            .unwrap();
        let stale = store
            .update(&ws, &state.scope, &state.config_revision, "@team", None)
            .unwrap();
        assert_eq!(stale.sources[0].items[0].id, "@team/menu");
        assert!(stale.sources[0].stale);
        std::fs::write(&file, r#"{"registries":{}}"#).unwrap();
        let store = Store::open(data.path(), &ws).unwrap();
        assert!(store
            .update(&ws, &state.scope, &state.config_revision, "@shadcn", None)
            .is_err());
        let state = store.state(&ws).unwrap();
        assert!(state.sources.is_empty());
    }

    #[test]
    fn library_store_accepts_ambiguous_sections() {
        let data = tempdir().unwrap();
        let repo = tempdir().unwrap();
        std::fs::write(
            repo.path().join("Profile.tsx"),
            "export function ProfileSection(){return <section/>}",
        )
        .unwrap();
        let mut ws = WorkspaceState::empty();
        Repository::load(repo.path().into()).unwrap().apply(&mut ws);
        let store = Store::open(data.path(), &ws).unwrap();
        let key = r#"["Profile.tsx","ProfileSection","named"]"#;
        let scope = store.read().unwrap().scope;
        store.choose(&ws, &scope, key, Some(Choice::Include)).unwrap();
        assert_eq!(store.read().unwrap().choices[key], Choice::Include);
    }

    #[test]
    fn library_store_isolates_profiles() {
        let data = tempdir().unwrap();
        let repo = tempdir().unwrap();
        std::fs::write(
            repo.path().join("Box.tsx"),
            "export function Box(){return <div/>}",
        )
        .unwrap();
        let mut ws = WorkspaceState::empty();
        Repository::load(repo.path().into()).unwrap().apply(&mut ws);
        let store = Store::open(data.path(), &ws).unwrap();
        let key = r#"["Box.tsx","Box","named"]"#;
        let scope = store.read().unwrap().scope;
        store.choose(&ws, &scope, key, Some(Choice::Hide)).unwrap();
        ws.design_systems.set_active("shadcn-base-ui").unwrap();
        let alternate = Store::open(data.path(), &ws).unwrap();
        let other = alternate.read().unwrap();
        assert!(other.choices.is_empty());
        assert!(alternate
            .choose(&ws, &scope, key, Some(Choice::Include))
            .is_err());
        ws.design_systems.set_active("shadcn-ui").unwrap();
        let reopened = Store::open(data.path(), &ws).unwrap();
        assert_eq!(reopened.read().unwrap().choices[key], Choice::Hide);
        assert!(reopened
            .choose(&ws, &scope, "missing", Some(Choice::Include))
            .is_err());
        reopened.choose(&ws, &scope, key, None).unwrap();
        assert!(reopened.read().unwrap().choices.is_empty());
    }

    #[test]
    fn library_store_matches_generated_modules_in_both_bases() {
        for profile in ["shadcn-ui", "shadcn-base-ui"] {
            let data = tempdir().unwrap();
            let repo = tempdir().unwrap();
            let mut ws = WorkspaceState::empty();
            ws.design_systems.set_active(profile).unwrap();
            for file in crate::workspace::web_app::render("Example", ws.active_ds()).unwrap() {
                let path = repo.path().join(file.path);
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, file.bytes).unwrap();
            }
            std::fs::write(
                repo.path().join("src/other.tsx"),
                "export function Avatar(){ return <span/> }",
            )
            .unwrap();
            Repository::load(repo.path().into()).unwrap().apply(&mut ws);
            let state = Store::open(data.path(), &ws).unwrap().state(&ws).unwrap();
            let owner = state
                .installs
                .get(r#"["src/components/ui/avatar.tsx","Avatar","named"]"#)
                .cloned();
            let unrelated_owner = state.installs.get(r#"["src/other.tsx","Avatar","named"]"#);
            assert_eq!(owner.as_deref(), Some("@shadcn/avatar"));
            assert!(unrelated_owner.is_none());
        }
    }

    #[test]
    fn library_store_requires_proof_and_tracks_edits_across_profiles() {
        let data = tempdir().unwrap();
        let repo = tempdir().unwrap();
        let mut ws = WorkspaceState::empty();
        let path = "button.tsx";
        let key = r#"["button.tsx","Button","named"]"#;
        let code = "export function Button(){return <button/>}";
        let load = |ws: &mut WorkspaceState, source: &str| {
            std::fs::write(repo.path().join(path), source).unwrap();
            Repository::load(repo.path().into()).unwrap().apply(ws);
            Store::open(data.path(), ws).unwrap()
        };
        let store = load(&mut ws, code);
        let resolved = Evidence {
            item: "@shadcn/button",
            path,
            origin: Origin::Resolved(code),
        };
        assert!(store.state(&ws).unwrap().installs.is_empty());
        assert!(store
            .reconcile(
                &ws,
                &[Evidence {
                    path: "other.tsx",
                    ..resolved
                }]
            )
            .unwrap()
            .installs
            .is_empty());
        assert!(store
            .reconcile(
                &ws,
                &[Evidence {
                    origin: Origin::Resolved("changed"),
                    ..resolved
                }]
            )
            .unwrap()
            .installs
            .is_empty());
        assert!(store
            .reconcile(
                &ws,
                &[
                    Evidence {
                        item: "@team/button",
                        ..resolved
                    },
                    resolved
                ]
            )
            .unwrap()
            .installs
            .is_empty());
        assert_eq!(
            store.reconcile(&ws, &[resolved]).unwrap().installs[key],
            "@shadcn/button"
        );
        load(
            &mut ws,
            "export function Button(){return <button disabled/>}",
        );
        ws.design_systems.set_active("shadcn-base-ui").unwrap();
        let other = Store::open(data.path(), &ws).unwrap();
        assert_eq!(other.state(&ws).unwrap().installs[key], "@shadcn/button");
        let replacement = Evidence {
            item: "@team/button",
            path,
            origin: Origin::Installed,
        };
        assert_eq!(
            other.reconcile(&ws, &[replacement]).unwrap().installs[key],
            "@team/button"
        );
        assert_eq!(store.state(&ws).unwrap().installs[key], "@team/button");
        load(&mut ws, "export function Switch(){return <button/>}");
        assert!(store.state(&ws).unwrap().installs.is_empty());
        load(&mut ws, code);
        assert!(store.state(&ws).unwrap().installs.is_empty());
    }

    #[test]
    fn library_store_invalidates_removed_exports_during_partial_scan() {
        let data = tempdir().unwrap();
        let repo = tempdir().unwrap();
        let mut ws = WorkspaceState::empty();
        let path = "button.tsx";
        let code = "export function Button(){return <button/>}";
        let load = |ws: &mut WorkspaceState, source: &[u8]| {
            std::fs::write(repo.path().join(path), source).unwrap();
            Repository::load(repo.path().into()).unwrap().apply(ws);
            Store::open(data.path(), ws).unwrap()
        };
        let store = load(&mut ws, code.as_bytes());
        let installed = Evidence {
            item: "@team/button",
            path,
            origin: Origin::Installed,
        };
        assert_eq!(
            store.reconcile(&ws, &[installed]).unwrap().installs.len(),
            1
        );
        load(&mut ws, &[0xff]);
        assert!(ws.component_discovery.partial);
        assert!(store.state(&ws).unwrap().installs.is_empty());
        load(&mut ws, code.as_bytes());
        assert_eq!(store.state(&ws).unwrap().installs.len(), 1);
        std::fs::create_dir_all(repo.path().join("a/b/c/d/e/f/g/h")).unwrap();
        load(&mut ws, b"export function Switch(){return <button/>}");
        assert!(ws.component_discovery.partial);
        assert!(store.state(&ws).unwrap().installs.is_empty());
        load(&mut ws, code.as_bytes());
        assert!(store.state(&ws).unwrap().installs.is_empty());
    }

    #[test]
    fn library_store_matches_content_before_ambiguity_and_prioritizes_installs() {
        let data = tempdir().unwrap();
        let repo = tempdir().unwrap();
        let mut ws = WorkspaceState::empty();
        let path = "button.tsx";
        let code = "export function Button(){return <button/>}";
        std::fs::write(repo.path().join(path), code).unwrap();
        Repository::load(repo.path().into()).unwrap().apply(&mut ws);
        let store = Store::open(data.path(), &ws).unwrap();
        let matching = Evidence {
            item: "@team/button",
            path,
            origin: Origin::Resolved(code),
        };
        let other = Evidence {
            item: "@shadcn/button",
            path,
            origin: Origin::Resolved("export function Button(){return <button disabled/>}"),
        };
        let key = r#"["button.tsx","Button","named"]"#;
        assert_eq!(
            store.reconcile(&ws, &[other, matching]).unwrap().installs[key],
            matching.item
        );
        let installed = Evidence {
            origin: Origin::Installed,
            ..other
        };
        assert_eq!(
            store
                .reconcile(&ws, &[matching, installed])
                .unwrap()
                .installs[key],
            installed.item
        );
    }
    #[test]
    fn library_store_does_not_keep_a_stale_owner_after_an_ambiguous_replacement() {
        let data = tempdir().unwrap();
        let repo = tempdir().unwrap();
        let mut ws = WorkspaceState::empty();
        let path = "button.tsx";
        let code = "export function Button(){return <button/>}";
        std::fs::write(repo.path().join(path), code).unwrap();
        Repository::load(repo.path().into()).unwrap().apply(&mut ws);
        let store = Store::open(data.path(), &ws).unwrap();
        let key = r#"["button.tsx","Button","named"]"#;
        let original = Evidence {
            item: "@original/button",
            path,
            origin: Origin::Installed,
        };
        store.reconcile(&ws, &[original]).unwrap();
        let conflicting = Evidence {
            item: "@equipe/button",
            path,
            origin: Origin::Resolved("other"),
        };
        let kept = store.reconcile(&ws, &[conflicting]).unwrap();
        let owner = kept.installs.get(key).map(String::as_str);
        assert_ne!(owner, Some("@equipe/button"));
        assert_eq!(owner, Some(original.item));
        let batch = [
            Evidence {
                item: "@a/button",
                ..original
            },
            Evidence {
                item: "@b/button",
                ..original
            },
        ];
        assert!(store.reconcile(&ws, &batch).unwrap().installs.is_empty());
        assert!(store.state(&ws).unwrap().installs.is_empty());
    }
    #[test]
    fn library_store_forgets_unverified_replacement_with_the_same_export() {
        let data = tempdir().unwrap();
        let repo = tempdir().unwrap();
        let mut ws = WorkspaceState::empty();
        let path = "button.tsx";
        std::fs::write(
            repo.path().join(path),
            "export function Button(){return <button/>}",
        )
        .unwrap();
        Repository::load(repo.path().into()).unwrap().apply(&mut ws);
        let store = Store::open(data.path(), &ws).unwrap();
        let original = Evidence {
            item: "@old/button",
            path,
            origin: Origin::Installed,
        };
        assert_eq!(store.reconcile(&ws, &[original]).unwrap().installs.len(), 1);
        std::fs::write(
            repo.path().join(path),
            "export function Button(){return <button disabled/>}",
        )
        .unwrap();
        Repository::load(repo.path().into()).unwrap().apply(&mut ws);
        let changed = BTreeSet::from([path.to_owned()]);
        assert!(store
            .reconcile_install(&ws, &[], &changed)
            .unwrap()
            .installs
            .is_empty());
        assert!(store.state(&ws).unwrap().installs.is_empty());
    }
}
