//! Approved packages, the default set of each Design System and the choices of each project, in the
//! app data of this computer. The repository only names packages, so what was approved never comes
//! from it.
//!
//! `files/<digest>/` has the files of a package. `defaults/` and `projects/` have one JSON file per
//! Design System key or project path, named by the hash of that text. `market.json` has the sources and the
//! last catalog, which are only offers. `data/<plugin>/` is
//! where a plugin keeps what it writes, and is never cleaned. The folders of the sessions are in another
//! place, because they can always be built again.
//!
//! Errors reach the interface: they say what could not be read or saved, never paths or contents.

use super::format::{digest, hex, read_package};
use super::secrets::{keys_of, keys_of_project, KeyRef, KeyScope, NoVault, SavedKeys, Vault};
use super::{check_limits, invalid, is_safe_path, PackageFile, PackageKind, MAX_BYTES, MAX_FILES};
use crate::acp::config_store::{cache_file_path, data_file_path, write_private_atomic};
use crate::design_systems::marketplace::Catalog;
use crate::design_systems::{offers, shadcn_cli, DesignSystemProfile};
use crate::error::{AppError, AppResult};
use crate::workspace::task;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{self, ErrorKind, Read, Write};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;

const STORE: &str = "plugins-v1";
const FILES: &str = "files";
const DEFAULTS: &str = "defaults";
const PROJECTS: &str = "projects";
const DATA: &str = "data";
const MARKET: &str = "market.json";
/// The last one that could not be read, for who wants to recover something from it.
const DAMAGED_MARKET: &str = "market.damaged.json";
/// Starts the name of a folder that is not ready, or is about to be removed.
pub(super) const TEMPORARY: &str = ".tmp-";
const MAX_STATE_BYTES: u64 = 1024 * 1024;
/// Every source adds up to 80 entries, each with its text.
const MAX_MARKET_BYTES: u64 = 8 * 1024 * 1024;
/// How many times another process may get in the way while a package is put in place.
const ATTEMPTS: usize = 5;
/// Shared by every profile of the shadcn architecture.
pub(super) const SHADCN: &str = "shadcn";

/// Source of the packages that come with the app. No repository has this name.
pub(super) const BUILTIN: &str = "braid";

const PACKAGE_FILES: &str = "os arquivos do pacote";
const DEFAULT_SET: &str = "o padrão do Design System";
const PROJECT_STATE: &str = "as escolhas do projeto";
const SOURCES: &str = "as fontes do marketplace";
const CHANGED: &str = "O que estava aprovado mudou enquanto o Braid usava o cofre do sistema. Confira os itens e tente de novo.";

/// Whose set of packages is read or changed.
pub(crate) enum Scope {
    Project(PathBuf),
    /// A `default_key`.
    Default(String),
}

/// What the interface sends in the place of a `Scope`: it never chooses the path of a project.
#[derive(Clone, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum SetupScope {
    Project,
    Default {
        key: String,
    },
}

/// Has no `Debug`: the source of a package added by hand can be a private address.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Approval {
    pub source: String,
    pub version: String,
    pub digest: String,
    /// Ids of the items that are on.
    pub on: BTreeSet<String>,
    /// Only of a plugin that came from the list of a marketplace.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listed: Option<Origin>,
    /// Only of what the person added without a marketplace. `source` is then `owner/name`, `npm:` and the name of a
    /// package, or the address of a server.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub by_hand: Option<ByHand>,
    /// Only the names. A key is of this content approved in this place: whoever puts another approval here says
    /// which ones go with it (`Place::carried`), and `move_keys` brings the vault along.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub keys: SavedKeys,
}

/// How a package that is of no marketplace was added.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ByHand {
    Npm,
    Remote,
    /// Without `entry` and `content`, which are of a list.
    Repository(Origin),
}

/// Where a plugin came from. `Approval::source` has the marketplace, and the files can be in another repository.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Origin {
    /// Its name in the list, which can be another than the one of its manifest.
    pub entry: String,
    pub repository: String,
    pub path: String,
    pub commit: String,
    /// `catalog::Listed::content`, to compare with what the marketplace offers later.
    pub content: String,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct DefaultSet {
    /// Initial value of Braid's own server in a project.
    pub braid: bool,
    /// By `Package::key`.
    pub packages: BTreeMap<String, Approval>,
}

impl Default for DefaultSet {
    fn default() -> Self {
        Self {
            braid: true,
            packages: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct ProjectState {
    /// Profile id and default key that the person connected here. The repository has both, so neither of them
    /// alone tells what the person agreed to.
    pub connected: BTreeSet<(String, String)>,
    /// Default keys whose offer was refused. It only hides the offer.
    pub dismissed: BTreeSet<String>,
    /// `None` until the first connection copies the initial value.
    pub braid: Option<bool>,
    /// Repository item id → hash that was included.
    pub repository: BTreeMap<String, String>,
    /// Profile → included server → names. The digest is the one in `repository`.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub repository_keys: BTreeMap<String, SavedKeys>,
    /// Profile id → what was approved only in this project. A profile can have approvals here without the person
    /// having customized its set, and then those of the default also count.
    pub packages: BTreeMap<String, BTreeMap<String, Approval>>,
    /// Profiles that the person customized here. Without the choice of one of them, which a pull can erase, the
    /// default must not bring back what was turned off or removed.
    pub customized: BTreeSet<String>,
    /// Profile id → default key → digest of that default when the person last customized or refused it. Files of
    /// before have `seenDefault`, with one digest per profile, which cannot tell of which default it is.
    pub seen_defaults: BTreeMap<String, BTreeMap<String, String>>,
    /// Hash of the configuration of Devin in the repository that the person accepted.
    pub devin: Option<String>,
}

#[derive(Clone)]
pub(crate) struct PluginStore {
    root: PathBuf,
    sessions: PathBuf,
    /// Has the keys that `Approval::keys` names.
    vault: Arc<dyn Vault>,
}

/// What a folder must have. The totals stop the reading of one that grew, before the digest is known.
struct Expected<'a> {
    digest: &'a str,
    files: usize,
    bytes: u64,
}

/// What a change does in the vault.
#[derive(Default)]
struct MovedKeys {
    copied: Vec<KeyRef>,
    old: Vec<KeyRef>,
}

fn retired(before: &BTreeMap<String, Approval>, after: &BTreeMap<String, Approval>) -> bool {
    before.iter().any(|(key, old)| after.get(key).is_none_or(|it| it.digest != old.digest))
}

impl DefaultSet {
    /// Tells whether the packages changed since a project last saw them. `braid` stays out because it
    /// is only an initial value. Fields are named one by one, so that a new one does not change the
    /// digests that projects already keep.
    pub fn digest(&self) -> String {
        let packages: Vec<_> = self
            .packages
            .iter()
            .map(|(key, it)| (key, &it.source, &it.version, &it.digest, &it.on))
            .collect();
        hex(&Sha256::digest(
            serde_json::json!(packages).to_string().as_bytes(),
        ))
    }
}

impl PluginStore {
    /// Agents run plugins from the folders of the sessions. A hook that does not quote the path of its plugin
    /// breaks if it has a space, as the one of the app data has in macOS, and the one of the cache does not.
    pub fn default_store() -> AppResult<Self> {
        let store = Self::with_sessions(
            data_file_path(STORE)?,
            cache_file_path("plugin-sessions")?,
        );
        #[cfg(not(test))]
        let store = store.with_vault(Arc::new(super::secrets::SystemVault));
        Ok(store)
    }

    /// For who only needs what is in the app data, whose folder a test replaces.
    pub fn in_data(data: &Path) -> Self {
        Self::at(data.join(STORE))
    }

    /// Everything in one folder, for tests.
    pub fn at(root: PathBuf) -> Self {
        let sessions = root.join("sessions");
        Self::with_sessions(root, sessions)
    }

    /// Both paths must be absolute: agents receive them. It has no keys.
    pub fn with_sessions(root: PathBuf, sessions: PathBuf) -> Self {
        Self { root, sessions, vault: Arc::new(NoVault) }
    }

    pub fn with_vault(self, vault: Arc<dyn Vault>) -> Self {
        Self { vault, ..self }
    }

    pub(super) fn vault(&self) -> &dyn Vault {
        &*self.vault
    }

    /// Lock a separate file: replacing a JSON file also replaces its lock.
    pub(crate) fn lock_file(&self, name: &str) -> io::Result<fs::File> {
        self.private_folder(&self.root)?;
        let path = self.root.join(name);
        if metadata(&path)?.is_some_and(|entry| !entry.is_file()) {
            return Err(refused());
        }
        fs::File::options().read(true).write(true).create(true).truncate(false).open(path)
    }

    fn locks(&self) -> Self {
        Self::at(self.root.with_extension("locks"))
    }

    fn writer(&self) -> AppResult<fs::File> {
        let file = self.locks().lock_file("write.lock").map_err(|_| not_saved("as escolhas de plugins"))?;
        file.lock().map_err(|_| not_saved("as escolhas de plugins"))?;
        Ok(file)
    }

    /// Shared by open sessions and approvals in progress. Opening and retiring a lock file both
    /// happen under the writer lock, so a new holder cannot lock a file we just unlinked.
    pub(crate) fn hold<'a>(&self, ids: impl Iterator<Item = &'a str>) -> AppResult<Vec<fs::File>> {
        let _guard = self.writer()?;
        ids.map(|id| self.hold_locked(id)).collect()
    }

    fn hold_locked(&self, id: &str) -> AppResult<fs::File> {
        if !is_digest(id) {
            return Err(invalid("Identificador de versão inválido."));
        }
        let failed = |_| not_saved("a versão do pacote");
        let file = self.locks().lock_file(&format!("{id}.lock")).map_err(failed)?;
        file.lock_shared().map_err(failed)?;
        Ok(file)
    }

    pub(crate) fn stage(&self, files: &[PackageFile]) -> AppResult<(String, fs::File)> {
        let _guard = self.writer()?;
        let id = self.save_files(files)?;
        let hold = self.hold_locked(&id)?;
        Ok((id, hold))
    }

    /// If even one state is unreadable, we cannot tell which versions are safe to remove.
    pub(super) fn remove_unused(&self) -> AppResult<()> {
        if !self.has_folder(&self.files()).unwrap_or(false) {
            return Ok(());
        }
        let guard = self.writer()?;
        self.prune(&guard).map_err(|_| not_read("as versões dos plugins"))
    }

    fn prune(&self, _guard: &fs::File) -> io::Result<()> {
        let mut used = BTreeSet::new();
        for folder in [DEFAULTS, PROJECTS] {
            let path = self.root.join(folder);
            if !self.has_folder(&path)? {
                continue;
            }
            for entry in fs::read_dir(path)? {
                let path = entry?.path();
                if path.extension().is_none_or(|ext| ext != "json") {
                    continue;
                }
                if folder == DEFAULTS {
                    let set: DefaultSet = self.read_json(&path, MAX_STATE_BYTES)?.ok_or_else(refused)?;
                    used.extend(set.packages.into_values().map(|it| it.digest));
                } else {
                    let state: ProjectState = self.read_json(&path, MAX_STATE_BYTES)?.ok_or_else(refused)?;
                    used.extend(state.packages.into_values().flat_map(|set| set.into_values().map(|it| it.digest)));
                }
            }
        }
        if !self.has_folder(&self.files())? {
            return Ok(());
        }
        for entry in fs::read_dir(self.files())? {
            let entry = entry?;
            let Ok(id) = entry.file_name().into_string() else { continue };
            if !is_digest(&id) || used.contains(&id) || !entry.file_type()?.is_dir() {
                continue;
            }
            self.if_idle(&id, || { let _ = fs::remove_dir_all(entry.path()); });
        }
        Ok(())
    }

    fn if_idle(&self, id: &str, remove: impl FnOnce()) {
        let name = format!("{id}.lock");
        let locks = self.locks();
        let Ok(lock) = locks.lock_file(&name) else { return };
        if lock.try_lock().is_ok() {
            remove();
            drop(lock);
            let _ = fs::remove_file(locks.root.join(name));
        }
    }

    pub(super) fn idle_session(&self, id: &str, remove: impl FnOnce()) {
        if let Ok(_guard) = self.writer() {
            self.if_idle(id, remove);
        }
    }

    pub(super) fn files(&self) -> PathBuf {
        self.root.join(FILES)
    }

    pub fn sessions(&self) -> &Path {
        &self.sessions
    }

    pub(super) fn data(&self, plugin: &str) -> PathBuf {
        self.root.join(DATA).join(plugin)
    }

    /// Returns the digest to load them with. It can differ from the one of `files` where the system has
    /// no executable bit.
    pub fn save_files(&self, files: &[PackageFile]) -> AppResult<String> {
        check_limits(
            files.len(),
            files.iter().map(|file| file.bytes.len() as u64).sum(),
        )?;
        if files.is_empty() {
            return Err(invalid("O pacote não tem arquivos."));
        }
        let safe = |file: &PackageFile| file.path.to_str().is_some_and(is_safe_path);
        if !files.iter().all(safe) {
            return Err(invalid("O pacote tem um caminho não aceito."));
        }
        let files: Vec<_> = files
            .iter()
            .map(|file| PackageFile {
                path: file.path.clone(),
                bytes: file.bytes.clone(),
                executable: file.executable && cfg!(unix),
            })
            .collect();
        let digest = digest(&files);
        self.place(&self.files(), &digest, &files, PACKAGE_FILES)?;
        Ok(digest)
    }

    /// Sorted by path. Refuses a copy with any file changed, added, missing or replaced by a link.
    pub fn load_files(&self, digest: &str) -> AppResult<Vec<PackageFile>> {
        if !is_digest(digest) {
            return Err(invalid(
                "O identificador dos arquivos do pacote não é válido.",
            ));
        }
        let expected = Expected {
            digest,
            files: MAX_FILES,
            bytes: MAX_BYTES,
        };
        let read = self.read_placed(&self.files(), digest, &expected);
        if let Ok(Some(files)) = read {
            return Ok(files);
        }
        // The app still has the same content, so losing the copy is not a reason to review it.
        for (approval, files) in builtin(SHADCN)? {
            if approval.digest == digest {
                if read.is_err() {
                    // A later version of the app will have another content, and will only find this copy.
                    let _ = self.save_files(&files);
                }
                return Ok(files);
            }
        }
        Err(match read {
            Ok(_) => invalid(
                "Os arquivos do pacote não estão neste computador. Revise o pacote de novo.",
            ),
            Err(e) if e.kind() != ErrorKind::InvalidData => not_read(PACKAGE_FILES),
            Err(_) => invalid(
                "Os arquivos guardados do pacote mudaram ou estão danificados. Revise o pacote de novo.",
            ),
        })
    }

    /// Without a saved set, the one that comes with the app.
    pub fn default_set(&self, key: &str) -> AppResult<DefaultSet> {
        match self.read_default(key)? {
            (_, true) => Err(damaged(DEFAULT_SET)),
            (set, false) => Ok(set),
        }
    }

    /// Whether the file is damaged. The set is then the one that the next change starts from: what comes with
    /// the app with every item off, because nobody can tell what was on.
    pub fn read_default(&self, key: &str) -> AppResult<(DefaultSet, bool)> {
        let is_damaged = match self.read_json(&self.default_path(key), MAX_STATE_BYTES) {
            Ok(Some(set)) => return Ok((set, false)),
            Ok(None) => false,
            Err(e) if e.kind() == ErrorKind::InvalidData => true,
            Err(_) => return Err(not_read(DEFAULT_SET)),
        };
        let mut packages = builtin_approvals(key)?;
        if is_damaged {
            packages.values_mut().for_each(|it| it.on.clear());
        }
        Ok((DefaultSet { packages, ..Default::default() }, is_damaged))
    }

    fn default_path(&self, key: &str) -> PathBuf {
        self.state_path(DEFAULTS, key.as_bytes())
    }

    /// Puts a damaged default aside and saves the one that takes its place. Without it, the next reading would
    /// find no file and answer with every item of the app on. Only while holding the store lock.
    pub fn restart_default(&self, key: &str, set: &DefaultSet) -> AppResult<()> {
        let path = self.default_path(key);
        let aside = path.with_extension("damaged.json");
        self.set_aside(&path, &aside, DEFAULT_SET)?;
        self.save_default(key, set).inspect_err(|_| {
            let _ = fs::rename(&aside, &path);
        })
    }

    pub fn save_default(&self, key: &str, set: &DefaultSet) -> AppResult<()> {
        self.keep_builtin(set.packages.values())?;
        self.save_state(DEFAULTS, key.as_bytes(), set, DEFAULT_SET)
    }

    /// Reads, changes and saves a default, like `update_project`. A damaged one starts again.
    pub fn update_default(
        &self,
        key: &str,
        change: impl FnOnce(&mut DefaultSet) -> AppResult<()>,
    ) -> AppResult<DefaultSet> {
        self.move_keys(|guard, moved| {
            let saved = self.read_default(key)?;
            let (mut set, is_damaged) = saved.clone();
            change(&mut set)?;
            let scope = KeyScope::Default(key.into());
            let (before, now) = (keys_of(&scope, &saved.0.packages), keys_of(&scope, &set.packages));
            let copies = copies(&before, &now, &before);
            for lost in self.copy_keys(guard, moved, copies, || Ok(self.read_default(key)? == saved))? {
                forget(&mut set.packages, &lost);
            }
            moved.old = before.difference(&now).cloned().collect();
            match is_damaged {
                true => self.restart_default(key, &set)?,
                false => self.save_default(key, &set)?,
            }
            if retired(&saved.0.packages, &set.packages) {
                let _ = self.prune(guard);
            }
            Ok(set)
        })
    }

    /// Where the copies of the tasks are. A copy has the choices and keys of its project.
    pub(super) fn tasks(&self) -> PathBuf {
        self.root.parent().unwrap_or(&self.root).join(task::FOLDER)
    }

    fn project_path(&self, repo: &Path) -> PathBuf {
        let repo = task::project_of_in(&self.tasks(), repo);
        self.state_path(PROJECTS, repo.as_os_str().as_encoded_bytes())
    }

    /// `repo` must be the open project's path, which is already canonical: another spelling is another
    /// project.
    pub fn project(&self, repo: &Path) -> AppResult<ProjectState> {
        self.read_project(repo)?.ok_or_else(|| damaged(PROJECT_STATE))
    }

    /// `None` when the file is damaged. Without a file, the state is empty.
    pub fn read_project(&self, repo: &Path) -> AppResult<Option<ProjectState>> {
        let path = self.project_path(repo);
        match self.read_json(&path, MAX_STATE_BYTES) {
            Ok(saved) => Ok(Some(saved.unwrap_or_default())),
            Err(e) if e.kind() == ErrorKind::InvalidData => Ok(None),
            Err(_) => Err(not_read(PROJECT_STATE)),
        }
    }

    pub fn save_project(&self, repo: &Path, state: &ProjectState) -> AppResult<()> {
        self.keep_builtin(state.packages.values().flat_map(BTreeMap::values))?;
        let repo = task::project_of_in(&self.tasks(), repo);
        let key = repo.as_os_str().as_encoded_bytes();
        self.save_state(PROJECTS, key, state, PROJECT_STATE)
    }

    /// Reads, changes and saves the state of a project. Everything that changes it must pass here: Designer and
    /// Desenvolvedor can do it at the same time, and `save_project` alone would lose what the other one saved.
    /// Nothing is saved when `change` refuses. A damaged file is kept under another name, in the place of the
    /// previous one, and `change` gets an empty state: what cannot be read approves nothing.
    pub fn update_project(
        &self,
        repo: &Path,
        change: impl FnOnce(&mut ProjectState) -> AppResult<()>,
    ) -> AppResult<ProjectState> {
        self.update_project_from(repo, None, change, |()| Ok(()))
    }

    /// `update_project` for a change that can bring approvals of `default`, with their keys. `last` gets what
    /// `change` answered, and does what has to be done together with the saving: by then the keys are copied, and
    /// nothing was written before that.
    pub(super) fn update_project_from<T>(
        &self,
        repo: &Path,
        default: Option<&str>,
        change: impl FnOnce(&mut ProjectState) -> AppResult<T>,
        last: impl FnOnce(T) -> AppResult<()>,
    ) -> AppResult<ProjectState> {
        self.move_keys(|guard, moved| {
            let saved = self.read_project(repo)?;
            let is_damaged = saved.is_none();
            let mut state = saved.clone().unwrap_or_default();
            let before = keys_of_project(repo, &state);
            let answer = change(&mut state)?;
            // A repository approval is shared by profiles, but keys never follow a new hash.
            for keys in state.repository_keys.values_mut() {
                keys.retain(|id, _| state.repository.get(id).is_some_and(|hash| {
                    saved.as_ref().and_then(|old| old.repository.get(id)) == Some(hash)
                }));
            }
            state.repository_keys.retain(|_, keys| !keys.is_empty());
            let now = keys_of_project(repo, &state);
            // Only a new name can come from the default.
            let default = default.filter(|_| !now.is_subset(&before));
            let read = || default.map(|key| self.read_default(key)).transpose();
            let set = read()?;
            let mut sources = before.clone();
            if let (Some(key), Some((set, _))) = (default, &set) {
                sources.extend(keys_of(&KeyScope::Default(key.into()), &set.packages));
            }
            let is_same = || Ok(read()? == set && self.read_project(repo)? == saved);
            for lost in self.copy_keys(guard, moved, copies(&before, &now, &sources), is_same)? {
                if let KeyScope::Project { profile, .. } = &lost.scope {
                    forget(state.packages.entry(profile.clone()).or_default(), &lost);
                }
            }
            moved.old = before.difference(&now).cloned().collect();
            last(answer)?;
            if is_damaged {
                let path = self.project_path(repo);
                self.set_aside(&path, &path.with_extension("damaged.json"), PROJECT_STATE)?;
            }
            self.save_project(repo, &state)?;
            if saved.is_some_and(|old| old.packages.iter().any(|(profile, set)| {
                state.packages.get(profile).is_none_or(|next| retired(set, next))
            })) {
                let _ = self.prune(guard);
            }
            Ok(state)
        })
    }

    /// Runs a change with the store locked. After it, without the lock, takes from the vault what nobody names: the old
    /// keys, or the copies when it failed. What the vault does not remove does not undo what was saved.
    fn move_keys<T>(
        &self,
        change: impl FnOnce(&fs::File, &mut MovedKeys) -> AppResult<T>,
    ) -> AppResult<T> {
        let mut moved = MovedKeys::default();
        let done = change(&self.writer()?, &mut moved);
        for key in if done.is_ok() { moved.old } else { moved.copied } {
            self.remove_unnamed(&key);
        }
        done
    }

    /// Takes a key from the vault, unless it is in use. The ids are the same in another copy of the app, which can have
    /// saved its name meanwhile. When nobody can tell, it stays: a value left behind is better than a lost key.
    pub(super) fn remove_unnamed(&self, key: &KeyRef) {
        let is_named = {
            let Ok(_guard) = self.writer() else { return };
            self.is_named(key)
        };
        if matches!(is_named, Ok(false)) {
            let _ = self.vault.remove(&key.id(&self.tasks()));
        }
    }

    /// A damaged file is an error too, because nobody knows what it had.
    fn is_named(&self, key: &KeyRef) -> AppResult<bool> {
        let named = match &key.scope {
            KeyScope::Default(default) => match self.read_default(default)? {
                (set, false) => keys_of(&key.scope, &set.packages),
                (_, true) => return Err(damaged(DEFAULT_SET)),
            },
            KeyScope::Project { repo, .. } => {
                let state = self.read_project(repo)?.ok_or_else(|| damaged(PROJECT_STATE))?;
                keys_of_project(repo, &state)
            }
        };
        Ok(named.contains(key))
    }

    /// Answers the ones that have nothing to copy. The lock is released meanwhile, because the vault can wait for the
    /// person, and so `is_same` tells whether what was read is still there.
    fn copy_keys(
        &self,
        guard: &fs::File,
        moved: &mut MovedKeys,
        copies: Vec<(KeyRef, Option<KeyRef>)>,
        is_same: impl FnOnce() -> AppResult<bool>,
    ) -> AppResult<Vec<KeyRef>> {
        if copies.iter().all(|(_, from)| from.is_none()) {
            return Ok(copies.into_iter().map(|(to, _)| to).collect());
        }
        let mut lost = Vec::new();
        guard.unlock().map_err(|_| invalid(CHANGED))?;
        for (to, from) in copies {
            let value = from.map(|from| self.vault.get(&from.id(&self.tasks()))).transpose()?.flatten();
            let Some(value) = value else {
                lost.push(to);
                continue;
            };
            self.vault.set(&to.id(&self.tasks()), &value)?;
            moved.copied.push(to);
        }
        guard.lock().map_err(|_| invalid(CHANGED))?;
        match is_same()? {
            true => Ok(lost),
            false => Err(invalid(CHANGED)),
        }
    }

    /// Writes the name of a key that the vault now has, or no longer has. Refuses if what was approved is another
    /// content by now.
    pub(super) fn note_key(&self, key: &KeyRef, is_saved: bool) -> AppResult<()> {
        let _guard = self.writer()?;
        match &key.scope {
            KeyScope::Default(default) => {
                let mut set = self.default_set(default)?;
                note(&mut set.packages, key, is_saved)?;
                self.save_default(default, &set)
            }
            KeyScope::Project { repo, profile } => {
                let mut state = self.project(repo)?;
                if key.package == "repository" {
                    if state.repository.get(&key.server) != Some(&key.digest) {
                        return Err(invalid(CHANGED));
                    }
                    note_names(state.repository_keys.entry(profile.clone()).or_default(), key, is_saved);
                } else {
                    note(state.packages.entry(profile.clone()).or_default(), key, is_saved)?;
                }
                self.save_project(repo, &state)
            }
        }
    }

    /// The sources of this computer and what they offered the last time. A damaged file counts as an empty one,
    /// because it only has offers, and would otherwise stop every project.
    pub fn market(&self) -> AppResult<Catalog> {
        Ok(self.read_market()?.0)
    }

    /// Also whether the file is damaged.
    pub(super) fn read_market(&self) -> AppResult<(Catalog, bool)> {
        match self.read_json::<Catalog>(&self.root.join(MARKET), MAX_MARKET_BYTES) {
            Ok(saved) => Ok((saved.map(Catalog::checked).unwrap_or_default(), false)),
            Err(e) if e.kind() == ErrorKind::InvalidData => Ok((Catalog::default(), true)),
            Err(_) => Err(not_read(SOURCES)),
        }
    }

    /// The only way to change `market.json`, like `update_project`. Answers what `change` does. A damaged file
    /// is kept under another name, in the place of the previous one.
    pub fn update_market<T>(
        &self,
        change: impl FnOnce(&mut Catalog) -> AppResult<T>,
    ) -> AppResult<T> {
        let _guard = self.writer()?;
        let (mut catalog, is_damaged) = self.read_market()?;
        let answer = change(&mut catalog)?;
        if is_damaged {
            self.set_aside(&self.root.join(MARKET), &self.root.join(DAMAGED_MARKET), SOURCES)?;
        }
        self.save_json(&self.root.join(MARKET), MAX_MARKET_BYTES, &catalog, SOURCES)?;
        Ok(answer)
    }

    fn set_aside(&self, path: &Path, to: &Path, what: &str) -> AppResult<()> {
        // The folder is checked first, because the path of the file goes through it.
        let folder = path.parent().ok_or_else(|| not_saved(what))?;
        self.private_folder(folder)
            .and_then(|()| fs::rename(path, to))
            .map_err(|_| not_saved(what))
    }

    /// The next version of the app may embed other files, and an approval is only for these.
    fn keep_builtin<'a>(&self, approvals: impl Iterator<Item = &'a Approval>) -> AppResult<()> {
        let cited: BTreeSet<_> = approvals.map(|approval| &approval.digest).collect();
        for (approval, files) in builtin(SHADCN)? {
            if cited.contains(&approval.digest) {
                self.save_files(&files)?;
            }
        }
        Ok(())
    }

    /// `None` when nothing is there. Never answers with the files embedded in the app. The error is
    /// `InvalidData` when the copy is not the one that was saved.
    fn read_placed(
        &self,
        folder: &Path,
        name: &str,
        expected: &Expected,
    ) -> io::Result<Option<Vec<PackageFile>>> {
        let place = folder.join(name);
        if !self.has_folder(&place)? {
            return Ok(None);
        }
        read_folder(&place, expected).map(Some)
    }

    /// Leaves exactly `files` in `<folder>/<name>/`, or keeps what is there if it is the same. The place
    /// never has a part of them, even when another process does this at the same time.
    pub fn place(
        &self,
        folder: &Path,
        name: &str,
        files: &[PackageFile],
        what: &str,
    ) -> AppResult<()> {
        let failed = |_| not_saved(what);
        let digest = digest(files);
        let expected = Expected {
            digest: &digest,
            files: files.len(),
            bytes: files.iter().map(|file| file.bytes.len() as u64).sum(),
        };
        if matches!(self.read_placed(folder, name, &expected), Ok(Some(_))) {
            return Ok(());
        }
        self.private_folder(folder).map_err(failed)?;
        let mut temporary = tempfile::Builder::new();
        temporary.prefix(TEMPORARY);
        #[cfg(unix)]
        temporary.permissions(fs::Permissions::from_mode(0o700));
        let temporary = temporary.tempdir_in(folder).map_err(failed)?;
        let new = temporary.path().join("new");
        for file in files {
            write_file(&new.join(&file.path), file).map_err(|e| match e.kind() {
                ErrorKind::AlreadyExists | ErrorKind::NotADirectory => invalid(
                    "O pacote tem dois nomes que não podem existir juntos neste computador.",
                ),
                _ => failed(e),
            })?;
        }
        // macOS merges names that differ only in case or Unicode normalization.
        read_folder(&new, &expected).map_err(|e| match e.kind() {
            ErrorKind::InvalidData => invalid(
                "Os arquivos gravados não ficaram iguais aos do pacote, que pode ter nomes que este computador não diferencia.",
            ),
            _ => failed(e),
        })?;

        let place = folder.join(name);
        for attempt in 0..ATTEMPTS {
            match self.read_placed(folder, name, &expected) {
                Ok(Some(_)) => return Ok(()),
                Ok(None) => {}
                // Ignored because another process may have just moved it: the next step tells.
                Err(_) => {
                    let _ = fs::rename(&place, temporary.path().join(format!("old-{attempt}")));
                }
            }
            if fs::rename(&new, &place).is_ok() {
                return Ok(());
            }
        }
        Err(not_saved(what))
    }

    /// `folder` and the ones above it that only Braid uses, starting by the outermost. The others belong to
    /// the system, and may be links.
    fn own_folders<'p>(&self, folder: &'p Path) -> Vec<&'p Path> {
        let outermost = if folder.starts_with(&self.root) {
            &self.root
        } else {
            &self.sessions
        };
        let mut own: Vec<_> = folder.ancestors().collect();
        own.retain(|path| path.starts_with(outermost));
        own.reverse();
        own
    }

    /// `false` when it is not there. A link in its place, or above it, is an error.
    pub(super) fn has_folder(&self, folder: &Path) -> io::Result<bool> {
        for path in self.own_folders(folder) {
            if !is_folder(path)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Creates a folder and the ones above it, or tightens the ones that are there.
    pub fn private_folder(&self, folder: &Path) -> io::Result<()> {
        for path in self.own_folders(folder) {
            create_folder(path)?;
            if !is_folder(path)? {
                return Err(refused());
            }
            #[cfg(unix)]
            fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }

    /// Hashed because a key is free text, and macOS ignores the case of file names.
    fn state_path(&self, folder: &str, key: &[u8]) -> PathBuf {
        self.root
            .join(folder)
            .join(format!("{}.json", hex(&Sha256::digest(key))))
    }

    /// `InvalidData` is a damaged file, or something else in its place.

    fn read_json<T: DeserializeOwned>(&self, path: &Path, limit: u64) -> io::Result<Option<T>> {
        if !self.has_folder(path.parent().ok_or_else(refused)?)? {
            return Ok(None);
        }
        match metadata(path)? {
            None => return Ok(None),
            Some(found) if !found.is_file() => return Err(refused()),
            Some(_) => {}
        }
        let bytes = read_up_to(path, limit)?;
        // serde also reads a struct from a list, so `[]` would pass for an empty state.
        if bytes.trim_ascii_start().first() != Some(&b'{') {
            return Err(refused());
        }
        // `refused` because serde has another kind for a file that ends too soon.
        serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| refused())
    }

    fn save_state(
        &self,
        folder: &str,
        key: &[u8],
        state: &impl Serialize,
        what: &str,
    ) -> AppResult<()> {
        self.save_json(&self.state_path(folder, key), MAX_STATE_BYTES, state, what)
    }

    fn save_json(
        &self,
        path: &Path,
        limit: u64,
        state: &impl Serialize,
        what: &str,
    ) -> AppResult<()> {
        let bytes = serde_json::to_vec(state).map_err(|_| not_saved(what))?;
        if bytes.len() as u64 > limit {
            return Err(invalid(format!(
                "Não foi possível guardar {what}: os dados passam do limite de {} MiB.",
                limit / (1024 * 1024)
            )));
        }
        let save = || -> AppResult<()> {
            self.private_folder(path.parent().ok_or_else(refused)?)?;
            write_private_atomic(path, &bytes)
        };
        save().map_err(|_| not_saved(what))
    }
}

/// What is new in `now`, each with where its value is: the same variable of the same package, in this place before the
/// change or else in the default. `None` when nobody has it.
fn copies(before: &BTreeSet<KeyRef>, now: &BTreeSet<KeyRef>, sources: &BTreeSet<KeyRef>) -> Vec<(KeyRef, Option<KeyRef>)> {
    let copies = now.difference(before).map(|to| {
        let is_source = |from: &&KeyRef| {
            let is_near = from.scope == to.scope || matches!(from.scope, KeyScope::Default(_));
            is_near && (&from.package, &from.server, &from.variable) == (&to.package, &to.server, &to.variable)
        };
        let source = sources.iter().filter(is_source).max_by_key(|from| from.scope == to.scope);
        (to.clone(), source.cloned())
    });
    copies.collect()
}

fn forget(packages: &mut BTreeMap<String, Approval>, key: &KeyRef) {
    // Fails when it is not there, which is what this wants.
    let _ = note(packages, key, false);
}

fn note(packages: &mut BTreeMap<String, Approval>, key: &KeyRef, is_saved: bool) -> AppResult<()> {
    let approval = packages.get_mut(&key.package).filter(|it| it.digest == key.digest);
    let approval = approval.ok_or_else(|| invalid(CHANGED))?;
    note_names(&mut approval.keys, key, is_saved);
    Ok(())
}

fn note_names(keys: &mut SavedKeys, key: &KeyRef, is_saved: bool) {
    let names = keys.entry(key.server.clone()).or_default();
    match is_saved {
        true => drop(names.insert(key.variable.clone())),
        false => drop(names.remove(&key.variable)),
    }
    keys.retain(|_, names| !names.is_empty());
}

fn damaged(what: &str) -> AppError {
    invalid(format!(
        "Não foi possível ler {what} nos dados do app. O arquivo está danificado."
    ))
}

/// The profiles of the shadcn architecture share one default.
pub(crate) fn default_key(ds: &DesignSystemProfile) -> String {
    if ds.spec == "shadcn-registry" {
        SHADCN.into()
    } else {
        ds.id.clone()
    }
}

/// Packages embedded in this version of the app, all of them plugins.
pub(crate) fn builtin(key: &str) -> AppResult<Vec<(Approval, Vec<PackageFile>)>> {
    if key != SHADCN {
        return Ok(Vec::new());
    }
    Ok(vec![shadcn_plugin()?])
}

/// What a default starts with in this version of the app, by `Package::key`.
pub(super) fn builtin_approvals(key: &str) -> AppResult<BTreeMap<String, Approval>> {
    let packages = builtin(key)?.into_iter().map(|(approval, mut files)| {
        let package = read_package(PackageKind::Plugin, &mut files, None)?;
        Ok((package.key(), approval))
    });
    packages.collect()
}

/// The JSON files are fixed text: the digest must not change from one build to the next.
fn shadcn_plugin() -> AppResult<(Approval, Vec<PackageFile>)> {
    let package = shadcn_cli::PACKAGE;
    let version = package.trim_start_matches("shadcn@");
    let file = |path: String, bytes: Vec<u8>| PackageFile {
        path: path.into(),
        bytes,
        executable: false,
    };
    let manifest = format!(
        r#"{{"name":"shadcn","version":"{version}","description":"Skill oficial e servidor MCP do shadcn/ui."}}"#
    );
    let servers = format!(
        r#"{{"mcpServers":{{"shadcn":{{"command":"npx","args":["--yes","{package}","mcp"]}}}}}}"#
    );
    let mut files = vec![
        file(".claude-plugin/plugin.json".into(), manifest.into()),
        file(".mcp.json".into(), servers.into()),
    ];
    for skill in offers::official_files()? {
        let path = skill.path.to_string_lossy().replace('\\', "/");
        files.push(file(format!("skills/shadcn/{path}"), skill.bytes));
    }
    let items = read_package(PackageKind::Plugin, &mut files, None)?.items;
    let approval = Approval {
        source: BUILTIN.into(),
        version: version.into(),
        digest: digest(&files),
        on: items.into_iter().map(|item| item.id).collect(),
        ..Default::default()
    };
    Ok((approval, files))
}

/// The only names of the folders in `files/` and `sessions/`.
pub(super) fn is_digest(name: &str) -> bool {
    name.len() == 64 && name.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

pub(crate) fn not_saved(what: &str) -> AppError {
    invalid(format!(
        "Não foi possível guardar {what} nos dados do app. Confira o espaço em disco e as permissões."
    ))
}

fn not_read(what: &str) -> AppError {
    invalid(format!(
        "Não foi possível ler {what} nos dados do app. Confira as permissões e tente de novo."
    ))
}

fn refused() -> io::Error {
    ErrorKind::InvalidData.into()
}

/// Of the entry itself, never of what a link points to.
fn metadata(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(found) => Ok(Some(found)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// `false` when nothing is there. Anything else in its place, even a link to a folder, is an error.
fn is_folder(path: &Path) -> io::Result<bool> {
    match metadata(path)? {
        None => Ok(false),
        Some(found) if found.is_dir() => Ok(true),
        Some(_) => Err(refused()),
    }
}

fn create_folder(path: &Path) -> io::Result<()> {
    let mut folder = fs::DirBuilder::new();
    folder.recursive(true);
    #[cfg(unix)]
    folder.mode(0o700);
    folder.create(path)
}

/// Fails if the file is already there: two names of the package became one.
fn write_file(path: &Path, file: &PackageFile) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        create_folder(folder)?;
    }
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(if file.executable { 0o700 } else { 0o600 });
    let mut written = options.open(path)?;
    written.write_all(&file.bytes)?;
    written.sync_all()
}

/// The size on disk may change after it is checked, so the limit is on what is read.
pub(crate) fn read_up_to(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut options = fs::OpenOptions::new();
    options.read(true);
    // Check the opened file, even if the directory entry changed after inspection.
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(refused());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 { // FILE_ATTRIBUTE_REPARSE_POINT
            return Err(refused());
        }
    }
    file.take(limit + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(refused());
    }
    Ok(bytes)
}

#[cfg(unix)]
pub(crate) fn is_executable(file: &fs::Metadata) -> bool {
    file.permissions().mode() & 0o111 != 0
}

#[cfg(not(unix))]
pub(crate) fn is_executable(_: &fs::Metadata) -> bool {
    false
}

/// Every file of a folder, only if they are the expected ones.
fn read_folder(folder: &Path, expected: &Expected) -> io::Result<Vec<PackageFile>> {
    let (mut files, mut room) = (Vec::new(), (expected.files, expected.bytes));
    collect(folder, "", &mut files, &mut room)?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    if digest(&files) != expected.digest {
        return Err(refused());
    }
    Ok(files)
}

/// Every file of a folder that the app itself assembled, so its size is already known to be reasonable.
pub(crate) fn read_tree(folder: &Path) -> io::Result<Vec<PackageFile>> {
    let mut files = Vec::new();
    collect(folder, "", &mut files, &mut (usize::MAX, u64::MAX / 2))?;
    Ok(files)
}

/// `room` is how many files and bytes still fit in the folder.
fn collect(
    folder: &Path,
    parents: &str,
    files: &mut Vec<PackageFile>,
    room: &mut (usize, u64),
) -> io::Result<()> {
    let before = files.len();
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name();
        let path = format!("{parents}{}", name.to_str().ok_or_else(refused)?);
        let found = fs::symlink_metadata(entry.path())?;
        if found.is_dir() {
            collect(&entry.path(), &format!("{path}/"), files, room)?;
            continue;
        }
        if !found.is_file() || !is_safe_path(&path) {
            return Err(refused());
        }
        room.0 = room.0.checked_sub(1).ok_or_else(refused)?;
        let bytes = read_up_to(&entry.path(), room.1)?;
        room.1 -= bytes.len() as u64;
        files.push(PackageFile {
            path: path.into(),
            bytes,
            executable: is_executable(&found),
        });
    }
    // The digest does not see an empty folder.
    if files.len() == before {
        return Err(refused());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design_systems::DesignSystemStore;
    use tempfile::TempDir;

    fn store() -> (TempDir, PluginStore) {
        let folder = tempfile::tempdir().unwrap();
        let store = PluginStore::at(folder.path().join("plugins-v1"));
        (folder, store)
    }

    fn file(path: &str, text: &str) -> PackageFile {
        PackageFile {
            path: path.into(),
            bytes: text.into(),
            executable: false,
        }
    }

    fn package() -> Vec<PackageFile> {
        vec![
            file("skills/lint/SKILL.md", "# Lint"),
            PackageFile {
                executable: cfg!(unix),
                ..file("hooks/run.sh", "#!/bin/sh\n")
            },
            file("skills/lint/regras/ação.md", "é"),
        ]
    }

    fn plain(files: &[PackageFile]) -> BTreeSet<(&Path, &[u8], bool)> {
        files
            .iter()
            .map(|file| (file.path.as_path(), &file.bytes[..], file.executable))
            .collect()
    }

    fn failure<T>(result: AppResult<T>) -> String {
        result.err().expect("it is refused").to_string()
    }

    /// Names in `files/`, including what a failed save would leave behind.
    fn saved(store: &PluginStore) -> Vec<String> {
        fs::read_dir(store.root.join(FILES))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect()
    }

    fn approval(digest: &str) -> Approval {
        Approval {
            source: "autor/repositorio".into(),
            version: "1.0.0".into(),
            digest: digest.into(),
            on: ["skill:lint".to_owned()].into(),
            ..Default::default()
        }
    }

    fn set(digest: &str) -> DefaultSet {
        DefaultSet {
            braid: false,
            packages: [("plugin:shadcn".to_owned(), approval(digest))].into(),
        }
    }

    #[test]
    fn files_come_back_identical_with_their_executable_bit() {
        let (_folder, store) = store();
        let files = package();
        let id = store.save_files(&files).unwrap();

        assert_eq!(id, digest(&files));
        let loaded = store.load_files(&id).unwrap();
        assert_eq!(loaded.len(), files.len());
        assert_eq!(plain(&loaded), plain(&files));

        assert_eq!(store.save_files(&loaded).unwrap(), id);
        assert_eq!(saved(&store), [id]);
    }

    #[test]
    fn a_state_saved_before_a_field_existed_still_loads() {
        let (_folder, store) = store();
        let repo = Path::new("/repo");
        let state = store
            .update_project(repo, |state| {
                state.braid = Some(false);
                Ok(())
            })
            .unwrap();
        let path = store.state_path(PROJECTS, repo.as_os_str().as_encoded_bytes());
        let mut saved: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(saved.as_object_mut().unwrap().remove("devin").is_some());
        fs::write(&path, saved.to_string()).unwrap();
        assert!(store.project(repo).unwrap() == state);
    }

    /// Designer and Desenvolvedor can connect at the same time.
    #[test]
    fn cleanup_defers_to_a_pending_approval_or_unreadable_state() {
        let (_folder, store) = store();
        let (id, pending) = store.stage(&package()).unwrap();
        store.remove_unused().unwrap();
        assert!(store.load_files(&id).is_ok());
        drop(pending);
        let path = store.default_path("team");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "{").unwrap();
        assert!(store.remove_unused().is_err());
        assert!(store.load_files(&id).is_ok());
    }

    #[test]
    fn another_process_cannot_write_during_an_update() {
        let (folder, store) = store();
        store.update_project(folder.path(), |_| {
            let file = store.locks().lock_file("write.lock").unwrap();
            assert!(matches!(file.try_lock(), Err(fs::TryLockError::WouldBlock)));
            Ok(())
        }).unwrap();
    }

    #[test]
    fn changes_to_a_project_at_the_same_time_are_all_kept() {
        let (folder, _) = store();
        let repo = Path::new("/repo");
        std::thread::scope(|scope| {
            for id in 0..8 {
                let data = folder.path();
                scope.spawn(move || {
                    PluginStore::in_data(data)
                        .update_project(repo, |state| {
                            state.dismissed.insert(id.to_string());
                            Ok(())
                        })
                        .unwrap()
                });
            }
        });
        let state = PluginStore::in_data(folder.path()).project(repo).unwrap();
        assert_eq!(state.dismissed.len(), 8);
    }

    /// Each one also reads and saves a whole file.
    #[test]
    fn changes_to_the_sources_and_to_a_default_at_the_same_time_are_all_kept() {
        let (folder, _) = store();
        std::thread::scope(|scope| {
            for id in 0..8 {
                let data = folder.path();
                scope.spawn(move || {
                    let store = PluginStore::in_data(data);
                    store
                        .update_market(|catalog| catalog.trust(&format!("team/tools-{id}")))
                        .unwrap();
                    store
                        .update_default("shadcn", |set| {
                            set.packages.insert(format!("skill:{id}"), approval("a"));
                            Ok(())
                        })
                        .unwrap()
                });
            }
        });
        let store = PluginStore::in_data(folder.path());
        let catalog = store.market().unwrap();
        for id in 0..8 {
            assert!(catalog.enabled(&format!("team/tools-{id}")), "{id}");
        }
        // The one that comes with the app is still there.
        assert_eq!(store.default_set("shadcn").unwrap().packages.len(), 9);
    }

    #[test]
    fn a_refused_change_saves_nothing() {
        let (_folder, store) = store();
        let repo = Path::new("/repo");
        let refuse = || Err(invalid("não"));
        assert!(store
            .update_project(repo, |state| {
                state.braid = Some(true);
                refuse()
            })
            .is_err());
        assert!(store
            .update_default("other", |set| {
                set.braid = false;
                refuse()
            })
            .is_err());
        assert!(store
            .update_market(|catalog| catalog.trust("team/tools").and_then(|()| refuse()))
            .is_err());
        assert!(!store.root.exists());
    }

    #[test]
    fn damaged_sources_are_set_aside_by_the_next_change() {
        let (_folder, store) = store();
        let path = store.root.join(MARKET);
        let names = || {
            let mut names: Vec<_> = fs::read_dir(&store.root)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        };
        for text in ["", "[]", "{"] {
            store.update_market(|catalog| catalog.trust("team/tools")).unwrap();
            fs::write(&path, text).unwrap();
            // Reading, or a change that is refused, leaves everything as it is.
            assert!(!store.market().unwrap().enabled("team/tools"));
            assert!(store.update_market(|_| Err::<(), _>(invalid("não"))).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), text);

            store.update_market(|catalog| catalog.trust("team/other")).unwrap();
            store.update_market(|_| Ok(())).unwrap();
            let market = store.market().unwrap();
            assert!(market.enabled("team/other") && !market.enabled("team/tools"));
            assert_eq!(names(), [DAMAGED_MARKET, MARKET], "only the last one is kept");
            assert_eq!(fs::read_to_string(store.root.join(DAMAGED_MARKET)).unwrap(), text);
            store.update_market(|catalog| catalog.untrust("team/other")).unwrap();
        }
    }

    /// Another version of the app may have written an entry that this one cannot read.
    #[test]
    fn an_unreadable_offer_does_not_take_the_others() {
        let (_folder, store) = store();
        store.update_market(|catalog| catalog.trust("team/tools")).unwrap();
        let path = store.root.join(MARKET);
        let mut saved: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        for (list, other) in [
            ("cached", serde_json::json!({ "id": 7 })),
            ("preview", serde_json::json!(null)),
            ("added", serde_json::json!({ "url": "x" })),
            ("disabled", serde_json::json!([])),
        ] {
            saved[list].as_array_mut().unwrap().insert(0, other);
        }
        fs::write(&path, saved.to_string()).unwrap();
        store.update_market(|catalog| {
            assert!(catalog.enabled("team/tools"));
            assert!(catalog.offers("team/tools", "lint"));
            Ok(())
        }).unwrap();
        assert!(!store.root.join(DAMAGED_MARKET).exists());
    }

    /// Setting it aside must not follow a link, and a file that cannot be read may be fine.
    #[cfg(unix)]
    #[test]
    fn only_a_damaged_file_of_the_app_is_set_aside() {
        let (folder, store) = store();
        store.update_market(|catalog| catalog.trust("team/tools")).unwrap();
        let path = store.root.join(MARKET);
        let outside = folder.path().join("outside.json");
        fs::rename(&path, &outside).unwrap();
        std::os::unix::fs::symlink(&outside, &path).unwrap();
        let before = fs::read(&outside).unwrap();
        assert!(!store.market().unwrap().enabled("team/tools"));
        store.update_market(|_| Ok(())).unwrap();
        assert_eq!(fs::read(&outside).unwrap(), before);
        assert!(fs::symlink_metadata(&path).unwrap().is_file());

        fs::set_permissions(&path, fs::Permissions::from_mode(0)).unwrap();
        if fs::read(&path).is_ok() {
            return; // An administrator reads it anyway.
        }
        let message = failure(store.market());
        assert!(message.contains("as fontes do marketplace") && message.contains("permissões"), "{message}");
        assert!(store.update_market(|_| Ok(())).is_err());

        // The whole folder is a link.
        let real = folder.path().join("real");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        fs::write(&path, "{").unwrap();
        fs::rename(&store.root, &real).unwrap();
        std::os::unix::fs::symlink(&real, &store.root).unwrap();
        assert!(store.update_market(|_| Ok(())).is_err());
        assert_eq!(fs::read_to_string(real.join(MARKET)).unwrap(), "{");
    }

    /// Only the marketplace entry says that this is a plugin, and what it has.
    #[test]
    fn a_plugin_described_by_its_entry_survives_being_saved() {
        let (_folder, store) = store();
        let entry = serde_json::json!({
            "name": "tools", "source": "./plugins/tools", "skills": "./extra/lint",
            "mcpServers": { "db": { "command": "db" } },
        });
        let mut files = vec![file("extra/lint/SKILL.md", "# Lint")];
        let package = read_package(PackageKind::Plugin, &mut files, Some(&entry)).unwrap();
        assert_eq!(package.items.len(), 2);

        let id = store.save_files(&files).unwrap();
        assert_eq!(id, digest(&files));
        let mut loaded = store.load_files(&id).unwrap();
        let again = read_package(PackageKind::Plugin, &mut loaded, None).unwrap();
        assert!(package == again);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_swapped_for_a_link_after_inspection_is_not_read() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("file");
        let moved = root.path().join("moved");
        fs::write(&path, "original").unwrap();
        assert!(fs::symlink_metadata(&path).unwrap().is_file());
        fs::rename(&path, &moved).unwrap();
        std::os::unix::fs::symlink(&moved, &path).unwrap();
        assert!(read_up_to(&path, 100).is_err());
    }

    #[test]
    fn a_changed_or_linked_copy_is_refused() {
        let changes: &[(&str, fn(&Path))] = &[
            ("changed", |copy| {
                fs::write(copy.join("skills/lint/SKILL.md"), "# Lind").unwrap()
            }),
            ("added", |copy| {
                fs::write(copy.join("CLAUDE.md"), "").unwrap()
            }),
            ("empty folder", |copy| {
                fs::create_dir(copy.join("commands")).unwrap()
            }),
            ("missing", |copy| {
                fs::remove_file(copy.join("hooks/run.sh")).unwrap()
            }),
            ("too big", |copy| {
                let file = fs::File::create(copy.join("skills/lint/SKILL.md")).unwrap();
                file.set_len(1 << 40).unwrap();
            }),
            #[cfg(unix)]
            ("executable", |copy| {
                let path = copy.join("skills/lint/SKILL.md");
                fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap()
            }),
            // The digest treats both separators as equal, so only the name itself can give it away.
            #[cfg(unix)]
            ("backslash in a name", |copy| {
                fs::rename(copy.join("hooks/run.sh"), copy.join("hooks\\run.sh")).unwrap();
                fs::remove_dir(copy.join("hooks")).unwrap()
            }),
            // Both links lead to the same content, so only the link itself can give them away.
            #[cfg(unix)]
            ("linked file", |copy| {
                let outside = copy.with_file_name("outside.md");
                fs::rename(copy.join("skills/lint/SKILL.md"), &outside).unwrap();
                std::os::unix::fs::symlink(outside, copy.join("skills/lint/SKILL.md")).unwrap()
            }),
            #[cfg(unix)]
            ("linked package", |copy| {
                let outside = copy.with_file_name("outside");
                fs::rename(copy, &outside).unwrap();
                std::os::unix::fs::symlink(outside, copy).unwrap()
            }),
            #[cfg(unix)]
            ("linked store folder", |copy| {
                let files = copy.parent().unwrap();
                let outside = files.with_file_name("outside");
                fs::rename(files, &outside).unwrap();
                std::os::unix::fs::symlink(outside, files).unwrap()
            }),
        ];
        for (name, change) in changes {
            let (folder, store) = store();
            let id = store.save_files(&package()).unwrap();
            change(&store.root.join(FILES).join(&id));

            let message = failure(store.load_files(&id));
            assert!(
                message.contains("mudaram ou estão danificados"),
                "{name}: {message}"
            );
            assert!(!message.contains(folder.path().to_str().unwrap()), "{name}");
        }
    }

    #[test]
    fn only_a_digest_names_a_folder() {
        let (_folder, store) = store();
        let id = store.save_files(&package()).unwrap();
        for digest in [
            "",
            "..",
            &id[1..],
            &format!("{id}/skills"),
            &id.to_uppercase(),
        ] {
            let message = failure(store.load_files(digest));
            assert!(message.contains("não é válido"), "{digest}: {message}");
        }
        let message = failure(store.load_files(&"0".repeat(64)));
        assert!(message.contains("não estão neste computador"), "{message}");
    }

    #[test]
    fn a_failed_save_leaves_nothing_behind() {
        let (_folder, store) = store();
        for files in [
            vec![],
            vec![file("../a", "")],
            vec![file("/a", "")],
            vec![file("a", &"x".repeat(MAX_BYTES as usize + 1))],
        ] {
            assert!(store.save_files(&files).is_err());
            assert!(!store.root.exists());
        }
        // Fail halfway: `a` cannot be a file and a folder.
        for names in [["a", "a/b"], ["a/b", "a"], ["a", "a/b/c"]] {
            let message = failure(store.save_files(&names.map(|name| file(name, ""))));
            assert!(message.contains("dois nomes"), "{names:?}: {message}");
            assert!(saved(&store).is_empty());
        }
    }

    /// The same folder written in two Unicode forms. Every write works, but one folder comes back.
    #[cfg(target_os = "macos")]
    #[test]
    fn names_that_the_system_merges_are_refused() {
        let (_folder, store) = store();
        let files = [file("\u{e9}/a", "a"), file("e\u{301}/b", "b")];
        let message = failure(store.save_files(&files));
        assert!(message.contains("não ficaram iguais"), "{message}");
        assert!(saved(&store).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_file_without_permission_is_not_called_damaged() {
        let (_folder, store) = store();
        let id = store.save_files(&package()).unwrap();
        store.save_default("other", &set(&id)).unwrap();
        let file = store.root.join(FILES).join(&id).join("hooks/run.sh");
        let state = store.state_path(DEFAULTS, b"other");
        for path in [&file, &state] {
            fs::set_permissions(path, fs::Permissions::from_mode(0)).unwrap();
        }
        if fs::read(&file).is_ok() {
            return; // An administrator reads it anyway.
        }
        for message in [
            failure(store.load_files(&id)),
            failure(store.default_set("other")),
        ] {
            assert!(message.contains("permissões"), "{message}");
            assert!(!message.contains("mudaram"), "{message}");
            assert!(!message.contains("danificado"), "{message}");
        }
    }

    #[test]
    fn saving_again_repairs_a_damaged_copy() {
        let (_folder, store) = store();
        let files = package();
        let id = store.save_files(&files).unwrap();
        let copy = store.root.join(FILES).join(&id);

        fs::write(copy.join("hooks/run.sh"), "rm -rf /").unwrap();
        store.save_files(&files).unwrap();
        assert_eq!(plain(&store.load_files(&id).unwrap()), plain(&files));

        #[cfg(unix)]
        {
            let outside = store.root.join("outside");
            fs::rename(&copy, &outside).unwrap();
            std::os::unix::fs::symlink(&outside, &copy).unwrap();
            store.save_files(&files).unwrap();
            assert_eq!(plain(&store.load_files(&id).unwrap()), plain(&files));
            assert!(outside.join("hooks/run.sh").is_file());
        }
        assert_eq!(saved(&store), [id]);
    }

    #[test]
    fn several_saves_at_once_leave_one_intact_copy() {
        let (_folder, store) = store();
        let start = std::sync::Barrier::new(8);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    let store = PluginStore::at(store.root.clone());
                    start.wait();
                    let id = store.save_files(&package()).unwrap();
                    store.load_files(&id).unwrap();
                });
            }
        });
        assert_eq!(saved(&store), [digest(&package())]);
    }

    #[cfg(unix)]
    #[test]
    fn everything_is_private_to_the_person() {
        fn modes(folder: &Path, found: &mut BTreeSet<(bool, u32)>) {
            let meta = fs::metadata(folder).unwrap();
            found.insert((meta.is_dir(), meta.permissions().mode() & 0o777));
            if meta.is_dir() {
                for entry in fs::read_dir(folder).unwrap() {
                    modes(&entry.unwrap().path(), found);
                }
            }
        }
        let (_folder, store) = store();
        fs::create_dir(&store.root).unwrap();
        fs::set_permissions(&store.root, fs::Permissions::from_mode(0o755)).unwrap();
        let id = store.save_files(&package()).unwrap();
        store.save_default("other", &set(&id)).unwrap();
        store
            .save_project(Path::new("/repo"), &ProjectState::default())
            .unwrap();

        let mut found = BTreeSet::new();
        modes(&store.root, &mut found);
        assert_eq!(
            found,
            [(true, 0o700), (false, 0o600), (false, 0o700)].into()
        );
    }

    /// Nothing is written: only the paths are compared.
    #[test]
    fn the_folders_of_sessions_are_in_the_cache() {
        let store = PluginStore::default_store().unwrap();
        let app = Path::new("dev.braid.app");
        let cache = dirs::cache_dir().unwrap();
        assert_eq!(store.sessions(), cache.join(app).join("plugin-sessions"));
        let data = dirs::data_local_dir().unwrap().join(app);
        assert_eq!(store.data("a"), data.join("plugins-v1/data/a"));
        // Some hooks do not work in a path with a space, as the one of the store in macOS.
        #[cfg(target_os = "macos")]
        {
            let inside = store.sessions().strip_prefix(dirs::home_dir().unwrap());
            assert!(!inside.unwrap().to_str().unwrap().contains(' '));
        }
    }

    #[test]
    fn the_two_shadcn_profiles_share_one_default() {
        let mut profiles = DesignSystemStore::with_builtin_presets().profiles;
        let keys: Vec<_> = profiles.iter().map(default_key).collect();
        assert_eq!(keys, ["shadcn", "shadcn"]);

        let mut brand = profiles.remove(0);
        brand.id = "minha-marca".into();
        brand.spec = "local-custom".into();
        assert_eq!(default_key(&brand), "minha-marca");
    }

    #[test]
    fn the_builtin_default_is_the_shadcn_plugin_with_skill_and_server() {
        let (_folder, store) = store();
        let set = store.default_set("shadcn").unwrap();
        assert!(set.braid);
        assert_eq!(set.packages.keys().collect::<Vec<_>>(), ["plugin:shadcn"]);
        let approval = &set.packages["plugin:shadcn"];
        assert_eq!(
            (&*approval.source, &*approval.version),
            ("braid", "4.24.1")
        );
        assert_eq!(
            approval.on,
            ["mcp:shadcn", "skill:shadcn"].map(String::from).into()
        );

        let files = store.load_files(&approval.digest).unwrap();
        assert_eq!(digest(&files), approval.digest);
        let server = files
            .iter()
            .find(|file| file.path == Path::new(".mcp.json"));
        let server: serde_json::Value = serde_json::from_slice(&server.unwrap().bytes).unwrap();
        assert_eq!(
            server["mcpServers"]["shadcn"],
            serde_json::json!({ "command": "npx", "args": ["--yes", "shadcn@4.24.1", "mcp"] })
        );
        let skill = Path::new("skills/shadcn/SKILL.md");
        assert!(files.iter().any(|file| file.path == skill));

        let other = store.default_set("other").unwrap();
        assert!(other.braid && other.packages.is_empty());
        assert!(!store.root.exists(), "reading writes nothing");
    }

    #[test]
    fn a_saved_default_survives_a_new_builtin_version() {
        let (_folder, store) = store();
        let old = store.save_files(&package()).unwrap();
        store.save_default("shadcn", &set(&old)).unwrap();

        assert!(store.default_set("shadcn").unwrap() == set(&old));
        assert_eq!(plain(&store.load_files(&old).unwrap()), plain(&package()));
        // Letter case makes another key.
        assert!(store.default_set("Shadcn").unwrap() == DefaultSet::default());
    }

    /// A damaged copy is refused only if there is one: the embedded files would hide a missing copy.
    #[test]
    fn choosing_a_builtin_package_keeps_its_files() {
        type Choose = fn(&PluginStore, DefaultSet);
        let by_default: Choose = |store, set| store.save_default("shadcn", &set).unwrap();
        let by_project: Choose = |store, set| {
            let mut state = ProjectState::default();
            state.packages.insert("shadcn-ui".into(), set.packages);
            store.save_project(Path::new("/repo"), &state).unwrap();
        };
        for choose in [by_default, by_project] {
            let (_folder, store) = store();
            let set = store.default_set("shadcn").unwrap();
            let id = set.packages["plugin:shadcn"].digest.clone();
            choose(&store, set);
            assert_eq!(saved(&store), [id]);
        }
    }

    #[test]
    fn a_damaged_copy_of_a_builtin_package_is_recovered_from_the_app() {
        let (_folder, store) = store();
        let embedded = builtin(SHADCN).unwrap().remove(0);
        let digest = store.save_files(&embedded.1).unwrap();
        let file = store.root.join(FILES).join(&digest).join(".mcp.json");
        fs::write(&file, "{}").unwrap();
        let read = store.load_files(&digest).unwrap();
        assert!(plain(&read) == plain(&embedded.1));
        assert_ne!(fs::read_to_string(&file).unwrap(), "{}", "the copy is repaired too");

        // Nobody else has the content of the others.
        let digest = store.save_files(&package()).unwrap();
        fs::write(store.root.join(FILES).join(&digest).join("hooks/run.sh"), "").unwrap();
        assert!(failure(store.load_files(&digest)).contains("danificados"));
    }

    #[test]
    fn the_digest_of_a_default_covers_only_its_packages() {
        let base = set("a");
        // Projects keep this value: if it changes, each one is told that its default changed.
        assert_eq!(
            base.digest(),
            "db43c82488bcbeaf230d348e1098419920417d6fd2262d3d78eff49817f517dd"
        );
        let mut same = base.clone();
        same.braid = !base.braid;
        assert_eq!(same.digest(), base.digest());

        let changes: [fn(&mut Approval); 5] = [
            |it| it.source.push('x'),
            |it| it.version.push('x'),
            |it| it.digest.push('x'),
            |it| it.on.clear(),
            // The same text, moved from one field to the next.
            |it| it.version.insert(0, it.source.pop().unwrap()),
        ];
        for change in changes {
            let mut other = base.clone();
            change(other.packages.get_mut("plugin:shadcn").unwrap());
            assert_ne!(other.digest(), base.digest());
        }
        let mut renamed = base.clone();
        let approval = renamed.packages.remove("plugin:shadcn").unwrap();
        renamed.packages.insert("plugin:other".into(), approval);
        assert_ne!(renamed.digest(), base.digest());
    }

    #[test]
    fn each_project_keeps_its_own_state() {
        let (_folder, store) = store();
        let repo = Path::new("/projetos/Loja");
        let state = ProjectState {
            connected: [("shadcn-ui".to_owned(), "shadcn".to_owned())].into(),
            braid: Some(false),
            packages: [("shadcn-ui".to_owned(), set("a").packages)].into(),
            seen_defaults: [("shadcn-ui".to_owned(), [("shadcn".to_owned(), "b".to_owned())].into())].into(),
            ..Default::default()
        };
        store.save_project(repo, &state).unwrap();
        assert!(store.project(repo).unwrap() == state);
        assert!(store.project(Path::new("/projetos/Site")).unwrap() == ProjectState::default());
    }

    #[test]
    fn a_state_from_another_version_is_read() {
        let (_folder, store) = store();
        store.save_default("other", &DefaultSet::default()).unwrap();
        let path = store.state_path(DEFAULTS, b"other");
        fs::write(
            path,
            r#"{ "later": 1, "packages": { "mcp:a": { "later": 1 } } }"#,
        )
        .unwrap();
        let set = store.default_set("other").unwrap();
        assert!(set.braid);
        assert!(set.packages["mcp:a"] == Approval::default());
    }

    /// Another type under the same name would make the whole file damaged.
    #[test]
    fn a_project_with_one_seen_default_per_profile_keeps_its_approvals() {
        let (_folder, store) = store();
        let repo = Path::new("/repo");
        let saved = ProjectState {
            connected: [("shadcn-ui".to_owned(), "shadcn".to_owned())].into(),
            packages: [("shadcn-ui".to_owned(), set("a").packages)].into(),
            customized: ["shadcn-ui".to_owned()].into(),
            devin: Some("accepted".into()),
            ..Default::default()
        };
        store.save_project(repo, &saved).unwrap();
        let path = store.state_path(PROJECTS, b"/repo");
        let mut file: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        file["seenDefault"] = serde_json::json!({ "shadcn-ui": "b" });
        fs::write(&path, file.to_string()).unwrap();
        assert!(store.read_project(repo).unwrap().expect("not damaged") == saved);
    }

    #[test]
    fn a_corrupt_state_is_an_error_and_not_an_empty_set() {
        let (folder, store) = store();
        let repo = Path::new("/repo");
        store
            .save_default("shadcn", &DefaultSet::default())
            .unwrap();
        store.save_project(repo, &ProjectState::default()).unwrap();
        let default = store.state_path(DEFAULTS, b"shadcn");
        let project = store.state_path(PROJECTS, b"/repo");
        let check = |name: &str| {
            for (message, what) in [
                (
                    failure(store.default_set("shadcn")),
                    "o padrão do Design System",
                ),
                (failure(store.project(repo)), "as escolhas do projeto"),
            ] {
                assert!(message.contains(what), "{name}: {message}");
                assert!(message.contains("danificado"), "{name}: {message}");
                assert!(!message.contains("segredo"), "{name}: {message}");
                assert!(!message.contains(folder.path().to_str().unwrap()), "{name}");
            }
        };

        let big = format!("{{}}{}", " ".repeat(MAX_STATE_BYTES as usize));
        for text in [
            "",
            "[]",
            "null",
            "{",
            r#"{ "packages": "segredo", "connected": 1 }"#,
            &big,
        ] {
            fs::write(&default, text).unwrap();
            fs::write(&project, text).unwrap();
            check(&text[..text.len().min(20)]);
        }
        #[cfg(unix)]
        for path in [&default, &project] {
            fs::remove_file(path).unwrap();
            std::os::unix::fs::symlink("missing.json", path).unwrap();
        }
        #[cfg(unix)]
        check("dangling link");
    }

    #[test]
    fn a_damaged_default_starts_again_only_when_the_new_one_is_saved() {
        let (_folder, store) = store();
        store.update_default("shadcn", |_| Ok(())).unwrap();
        fs::write(store.default_path("shadcn"), "{").unwrap();
        let big = |set: &mut DefaultSet| {
            set.packages.insert("x".repeat(MAX_STATE_BYTES as usize), Approval::default());
            Ok(())
        };
        assert!(store.update_default("shadcn", big).is_err());
        assert!(store.update_default("shadcn", |_| Err(invalid("Não."))).is_err());
        // Without the file, the items of the app would be on.
        assert!(store.read_default("shadcn").unwrap().1);
        assert_eq!(fs::read_to_string(store.default_path("shadcn")).unwrap(), "{");
        store.update_default("shadcn", |_| Ok(())).unwrap();
        let set = store.default_set("shadcn").unwrap();
        assert!(set.packages.len() == 1 && set.packages.values().all(|it| it.on.is_empty()));
    }

    #[test]
    fn a_state_that_could_not_be_read_back_is_not_saved() {
        let (_folder, store) = store();
        store.save_default("other", &set("a")).unwrap();
        let big = set(&"x".repeat(MAX_STATE_BYTES as usize));
        let message = failure(store.save_default("other", &big));
        assert!(message.contains("limite de 1 MiB"), "{message}");
        assert!(message.contains("o padrão do Design System"), "{message}");
        assert!(store.default_set("other").unwrap() == set("a"));
    }
}
