//! Builds the folder that a session loads, only with the items that a person turned on.
//!
//! In `<sessions>/<digest of the set>/`, `plugins/<name>/` is for Claude Code and `shared/.agents/skills/`
//! for Codex and Devin, and `npx/` for the servers that `npx` starts. It does not change once it is in place:
//! what a script writes there is lost.
//!
//! An agent reads many files just because of their names, and the author of a package chooses the names.
//! So choosing what to copy is not enough. Before anything is written, each plugin is read again like any
//! package and has to have exactly the items that are on, and so do the skill files of the whole session.

use super::format::{
    digest, fold, hex, inside, is_skill_file, join, loads_alone, markdown_name, read_assembled,
    AGENTS, COMMANDS, ENTRY, HOOKS, MANIFESTS, SKILLS,
};
use super::repository::reason;
use super::store::{is_digest, not_saved, PluginStore, TEMPORARY};
use super::{
    invalid, pin, Content, Item, ItemKind, Key, McpSpec, NamedServer, Package, PackageFile, PackageKind, Selected,
    Setup, OWN,
};
use crate::error::{AppError, AppResult};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

const PLUGINS: &str = "plugins";
const SHARED: &str = "shared";
/// `NamedServer::npx_folder`. Agents do not receive it.
const NPX: &str = "npx";
const SHARED_SKILLS: &str = "shared/.agents/skills";
/// Part of the name of a session folder. Increase it when the same set starts to give other files.
const LAYOUT: u32 = 2;
const SESSION_FILES: &str = "os arquivos da sessão";

#[cfg(test)]
pub(crate) fn assemble(store: &PluginStore, selected: &[Selected]) -> AppResult<Setup> {
    build(store, &selected.iter().collect::<Vec<_>>())?.place(store)
}

/// A session that was checked and is still in memory.
#[derive(Default)]
pub(crate) struct Built {
    pub setup: Setup,
    folder: Option<SessionFolder>,
    /// Where its plugins write.
    data: Vec<PathBuf>,
    digests: Vec<String>,
}

impl Built {
    /// Paths of what a session has of a plugin, in its folder.
    pub fn files_of(&self, plugin: &str) -> BTreeSet<String> {
        let folder = format!("{PLUGINS}/{plugin}");
        let files = self.folder.iter().flat_map(|folder| &folder.files);
        files.filter_map(|file| inside(text(&file.path), &folder).map(str::to_owned)).collect()
    }

    /// Writes nothing when no item is on.
    pub fn place(self, store: &PluginStore) -> AppResult<Setup> {
        let Some(mut folder) = self.folder else {
            return Ok(self.setup);
        };
        for data in &self.data {
            store
                .private_folder(data)
                .map_err(|_| not_saved(SESSION_FILES))?;
        }
        let ids = self.digests.iter().map(String::as_str);
        folder.holds = store.hold(ids.chain(std::iter::once(folder.name.as_str())))?;
        folder.place()?;
        Ok(Setup {
            folder: Some(Arc::new(folder)),
            ..self.setup
        })
    }
}

/// A folder that an agent reads during the whole session, with its content, because the system can empty the
/// place where it is.
pub(crate) struct SessionFolder {
    pub store: PluginStore,
    pub folder: PathBuf,
    /// In `folder`.
    pub name: String,
    /// The folder whose date tells `remove_stale` that a session is using it.
    pub dated: PathBuf,
    pub files: Vec<PackageFile>,
    /// For errors.
    pub what: &'static str,
    pub holds: Vec<fs::File>,
}

impl SessionFolder {
    pub fn place(&self) -> AppResult<()> {
        // Before the check of the content, so that a cleanup in another window leaves the folder alone. A
        // folder without a new date is not a reason to stop: at worst it is built again.
        let _ = renew(&self.store, &self.dated);
        self.store
            .place(&self.folder, &self.name, &self.files, self.what)
    }

    /// Builds it again, with the same content, only when something is missing: the session may have written
    /// other files there and still use them. Tells whether it did.
    pub fn keep(&self) -> AppResult<bool> {
        let _ = renew(&self.store, &self.dated);
        let place = self.folder.join(&self.name);
        let is_there = |file: &PackageFile| {
            fs::symlink_metadata(place.join(&file.path)).is_ok_and(|it| it.is_file())
        };
        if self.files.iter().all(is_there) {
            return Ok(false);
        }
        self.place().map(|()| true)
    }
}

/// Leaves out only the packages that do not fit with the ones before them, with the reason of each one.
pub(crate) fn build_each(
    store: &PluginStore,
    selected: &[Selected],
) -> (Built, Vec<(String, String)>) {
    let all: Vec<_> = selected.iter().collect();
    if let Ok(built) = build(store, &all) {
        return (built, Vec::new());
    }
    let (mut kept, mut left) = (Vec::new(), Vec::new());
    let mut last = Built::default();
    for it in all {
        kept.push(it);
        match build(store, &kept) {
            Ok(built) => last = built,
            Err(error) => {
                kept.pop();
                left.push((it.package.key(), reason::<()>(Err(error))));
            }
        }
    }
    (last, left)
}

pub(super) fn build(store: &PluginStore, selected: &[&Selected]) -> AppResult<Built> {
    let chosen: Vec<_> = selected.iter().filter_map(|it| Chosen::new(it)).collect();
    if chosen.is_empty() {
        return Ok(Built::default());
    }
    let mut sorted: Vec<_> = chosen.iter().collect();
    sorted.sort_by_cached_key(|it| (it.package.key(), &it.digest));
    let plugins = plugins(&sorted)?;
    let checked: Vec<_> = plugins
        .iter()
        .map(Plugin::checked_files)
        .collect::<AppResult<_>>()?;

    let set = set_digest(store, &sorted, &checked)?;
    let session = store.sessions().join(&set);
    let place = |plugin: &str| session.join(PLUGINS).join(plugin);
    let mut files = Vec::new();
    let mut shared = BTreeSet::new();
    for (plugin, checked) in plugins.iter().zip(&checked) {
        let name = &plugin.name;
        for file in checked {
            let path = format!("{PLUGINS}/{name}/{}", text(&file.path));
            files.push(moved(file, path));
        }
        for (skill, folder) in plugin.skills() {
            let skill = format!("{name}--{skill}");
            if !shared.insert(fold(&skill)) {
                return Err(invalid(format!(
                    "Duas skills ligadas ficariam com o mesmo nome no agente: “{skill}”. Desligue uma delas."
                )));
            }
            let to = join(SHARED_SKILLS, &skill);
            let own = session.join(&to);
            for mut file in copy_skill(&plugin.files, folder, &to) {
                if is_skill_file(text(&file.path)) {
                    file.bytes = with_paths(file.bytes, &place(name), &store.data(name), &own);
                }
                files.push(file);
            }
        }
    }

    check_skills(&files, &plugins)?;

    let servers = chosen.iter().flat_map(|it| {
        let plugin = it.plugin();
        it.items.iter().filter_map(move |item| match &item.content {
            Content::Mcp(spec) => Some((item.name.clone(), spec.clone(), plugin, it.keys.get(&item.id))),
            _ => None,
        })
    });
    let is_npx = |spec: &McpSpec| matches!(spec, McpSpec::Local { command, .. } if pin::is_npx(command));
    let servers = servers.map(|(name, spec, plugin, keys)| NamedServer {
        name,
        npx_folder: is_npx(&spec).then(|| session.join(NPX)),
        spec,
        plugin_root: place(plugin),
        plugin_data: store.data(plugin),
        project: None,
        keys: keys.into_iter().flatten().map(|(name, id)| (name.clone(), Key::Saved(id.clone()))).collect(),
    });
    let servers: Vec<_> = servers.collect();
    if servers.iter().any(|server| server.npx_folder.is_some()) {
        let path = format!("{NPX}/package.json").into();
        files.push(PackageFile { path, bytes: "{}".into(), executable: false });
    }
    let mut sent: Vec<_> = chosen.iter().flat_map(Chosen::sent).collect();
    sent.sort();
    let setup = Setup {
        plugin_dirs: plugins
            .iter()
            .filter(|plugin| !plugin.items.is_empty())
            .map(|plugin| place(&plugin.name))
            .collect(),
        shared_dir: (!shared.is_empty()).then(|| session.join(SHARED)),
        servers,
        sent,
        ..Setup::default()
    };
    Ok(Built {
        setup,
        data: plugins.iter().map(|it| store.data(&it.name)).collect(),
        digests: chosen.iter().filter(|it| it.package.kind != PackageKind::Repository)
            .map(|it| it.digest.clone()).collect(),
        folder: Some(SessionFolder {
            holds: Vec::new(),
            store: store.clone(),
            folder: store.sessions().to_owned(),
            name: set,
            dated: session,
            files,
            what: SESSION_FILES,
        }),
    })
}

/// Like a session, a cache has a digest, a last use and a shared lock across app processes.
pub(crate) struct Downloads {
    pub path: PathBuf,
    store: PluginStore,
    _holds: Vec<fs::File>,
}

impl Downloads {
    pub fn renew(&self) {
        let _ = renew(&self.store, &self.path);
    }
}

const LEGACY_NPM: &str = "npm-cache";

fn cache_id(packages: &[&str]) -> String {
    hex(&Sha256::digest(json!([LEGACY_NPM, packages]).to_string()))
}

impl PluginStore {
    /// Try the old shared cache only before the first dedicated installation.
    pub fn legacy_downloads(&self, packages: &[&str]) -> Option<Downloads> {
        if self.has_folder(&self.sessions().join(cache_id(packages))).ok()? {
            return None;
        }
        self.npm_downloads(&[])
    }

    pub fn npm_downloads(&self, packages: &[&str]) -> Option<Downloads> {
        let id = cache_id(packages);
        let path = self.sessions().join(if packages.is_empty() { LEGACY_NPM } else { &id });
        if packages.is_empty() && !path.try_exists().ok()? {
            return None;
        }
        let holds = self.hold(std::iter::once(id.as_str())).ok()?;
        if packages.is_empty() {
            if !self.has_folder(&path).ok()? {
                return None;
            }
        } else {
            self.private_folder(&path).ok()?;
            renew(self, &path).ok()?;
        }
        Some(Downloads { path, store: self.clone(), _holds: holds })
    }
}

/// Removes session folders that no session used for `older_than`, and what an interrupted save left. It
/// is only a cleanup, so whatever fails stays for the next time.
pub(crate) fn remove_stale(store: &PluginStore, older_than: Duration) {
    let _ = store.remove_unused();
    let (files, sessions) = (store.files(), store.sessions());
    for folder in [&files, sessions] {
        if !matches!(store.has_folder(folder), Ok(true)) {
            continue;
        }
        let Ok(entries) = fs::read_dir(folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let (path, name) = (entry.path(), entry.file_name());
            let name = name.to_string_lossy();
            if !is_stale(&path, older_than) {
                continue;
            }
            if name.starts_with(TEMPORARY) {
                let _ = fs::remove_dir_all(&path);
            } else if folder == sessions && name == LEGACY_NPM {
                store.idle_session(&cache_id(&[]), || {
                    // Its date predates explicit renewals. Give old offline installs a grace period.
                    let marker = path.join(".braid-seen");
                    if marker.is_file() {
                        remove_session(sessions, &name, older_than);
                    } else {
                        let _ = fs::File::create_new(marker);
                    }
                });
            } else if folder == sessions && is_digest(&name) {
                store.idle_session(&name, || remove_session(sessions, &name, older_than));
            }
        }
    }
}

fn is_stale(folder: &Path, older_than: Duration) -> bool {
    fs::symlink_metadata(folder).is_ok_and(|found| {
        let age = found.modified().map(|date| date.elapsed());
        // A date in the future is an error of `elapsed`, and counts as recent.
        found.is_dir() && matches!(age, Ok(Ok(age)) if age > older_than)
    })
}

/// Moves it first, so that nobody finds it half removed. A session in another window may have renewed it
/// just before that, and then it goes back.
fn remove_session(sessions: &Path, name: &str, older_than: Duration) {
    let path = sessions.join(name);
    let aside = sessions.join(format!("{TEMPORARY}{name}"));
    if fs::rename(&path, &aside).is_err() {
        return;
    }
    if is_stale(&aside, older_than) || fs::rename(&aside, &path).is_err() {
        let _ = fs::remove_dir_all(&aside);
    }
}

/// A package with at least one item on.
struct Chosen<'a> {
    package: &'a Package,
    files: &'a [PackageFile],
    items: Vec<&'a Item>,
    keys: &'a BTreeMap<String, BTreeMap<String, String>>,
    digest: String,
}

impl<'a> Chosen<'a> {
    fn new(selected: &'a Selected) -> Option<Self> {
        let on = |item: &&Item| selected.on.contains(&item.id);
        let items: Vec<_> = selected.package.items.iter().filter(on).collect();
        (!items.is_empty()).then(|| Self {
            package: &selected.package,
            files: &selected.files,
            items,
            keys: &selected.keys,
            digest: digest(&selected.files),
        })
    }

    /// The name of the plugin that it goes in.
    fn plugin(&self) -> &'a str {
        match self.package.kind {
            PackageKind::Plugin => &self.package.name,
            _ => OWN,
        }
    }

    fn sent(&self) -> Vec<String> {
        // Only the caller knows the hash that was accepted for each item of the repository.
        if self.package.kind == PackageKind::Repository {
            return Vec::new();
        }
        let (key, digits) = (self.package.key(), &self.digest[..12]);
        let items = self.items.iter();
        items
            .map(|item| format!("{key}/{}@{digits}", item.id))
            .collect()
    }

    /// The files of a plugin without the ones of items that are off, or that an agent would use without
    /// being told. They stay where they are, because skills and hooks find each other by path.
    fn kept_files(&self) -> Vec<PackageFile> {
        let own: BTreeSet<PathBuf> = self
            .items
            .iter()
            .filter_map(|item| match &item.content {
                Content::File(path) => Some(path.clone()),
                Content::Folder(folder) => Some(join(text(folder), "SKILL.md").into()),
                _ => None,
            })
            .collect();
        let on: BTreeSet<_> = self.items.iter().map(|item| &item.id).collect();
        let off = self.package.items.iter().filter(|it| !on.contains(&it.id));
        let off: Vec<_> = off.collect();
        let is_off = |path: &str| {
            off.iter().any(|item| match &item.content {
                Content::File(file) => text(file) == path,
                // The package itself has the files of every other item.
                Content::Folder(folder) => {
                    !text(folder).is_empty() && inside(path, text(folder)).is_some()
                }
                _ => false,
            })
        };
        let kept = self.files.iter().filter(|file| {
            let path = text(&file.path);
            own.contains(&file.path) || !(path == ENTRY || loads_alone(path) || is_off(path))
        });
        kept.cloned().collect()
    }
}

/// A plugin of the session, still in memory.
struct Plugin<'a> {
    name: String,
    /// Names of the packages that have something in it, for errors.
    packages: Vec<&'a str>,
    /// Without the manifest and the hooks, which are written from `items`.
    files: Vec<PackageFile>,
    /// Everything on except MCP servers, with the paths of this plugin.
    items: Vec<Item>,
}

fn plugins<'a>(chosen: &[&Chosen<'a>]) -> AppResult<Vec<Plugin<'a>>> {
    let mut plugins: BTreeMap<String, Plugin> = BTreeMap::new();
    let mut own = Plugin {
        name: OWN.into(),
        packages: Vec::new(),
        files: Vec::new(),
        items: Vec::new(),
    };
    // Skills become folders, and macOS ignores the case of their names. Agents do not ignore it in servers.
    let mut taken = BTreeSet::new();
    for it in chosen {
        let name = &it.package.name;
        if it.package.kind != PackageKind::Plugin {
            if delivered(&it.items).next().is_some() {
                own.packages.push(name);
            }
            for item in &it.items {
                let key = match item.kind {
                    ItemKind::Skill => fold(&item.name),
                    ItemKind::Mcp => item.name.clone(),
                    _ => item.id.clone(),
                };
                if !taken.insert((item.kind, key)) {
                    return Err(invalid(format!(
                        "Há dois itens avulsos ligados com o nome “{}”. Desligue um deles.",
                        item.name
                    )));
                }
                own.add_loose(item, it.files);
            }
            continue;
        }
        let key = fold(name);
        if key == OWN {
            return Err(invalid(format!(
                "O plugin “{name}” usa um nome reservado pelo Braid. Desligue este plugin."
            )));
        }
        let plugin = Plugin {
            name: name.clone(),
            packages: vec![name],
            files: it.kept_files(),
            items: delivered(&it.items).cloned().collect(),
        };
        if let Some(known) = plugins.insert(key, plugin) {
            return Err(invalid(format!(
                "Os plugins “{}” e “{name}” têm nomes que o computador não diferencia. Desligue um deles.",
                known.name
            )));
        }
    }
    // Even with only servers, which are told where their plugin is.
    if chosen
        .iter()
        .any(|it| it.package.kind != PackageKind::Plugin)
    {
        plugins.insert(OWN.into(), own);
    }
    Ok(plugins.into_values().collect())
}

/// MCP servers do not go in a plugin: the app starts them in the session, one by one.
fn delivered<'i>(items: &'i [&Item]) -> impl Iterator<Item = &'i Item> {
    let items = items.iter().copied();
    items.filter(|item| item.kind != ItemKind::Mcp)
}

impl Plugin<'_> {
    fn add_loose(&mut self, item: &Item, files: &[PackageFile]) {
        if item.kind == ItemKind::Mcp {
            return;
        }
        let mut item = item.clone();
        if let Content::Folder(folder) = &item.content {
            let to = join(SKILLS, &item.name);
            self.files.extend(copy_skill(files, text(folder), &to));
            item.content = Content::Folder(to.into());
        }
        self.items.push(item);
    }

    /// Name and folder of each skill.
    fn skills(&self) -> impl Iterator<Item = (&str, &str)> {
        self.items.iter().filter_map(|item| match &item.content {
            Content::Folder(folder) => Some((item.name.as_str(), text(folder))),
            _ => None,
        })
    }

    fn checked_files(&self) -> AppResult<Vec<PackageFile>> {
        let mut files = self.files.clone();
        let mut add = |path: &str, value: Value| {
            files.push(PackageFile {
                path: path.into(),
                bytes: value.to_string().into(),
                executable: false,
            });
        };
        add(MANIFESTS[0], self.manifest());
        if let Some(hooks) = self.hooks() {
            add(HOOKS, hooks);
        }
        let same = |a: &Item, b: &Item| {
            // An agent in a subfolder loses the name of the folder when the manifest has to cite it.
            let named = a.name == b.name || a.kind == ItemKind::Agent;
            a.kind == b.kind && named && a.content == b.content
        };
        let has = |items: &[Item], item: &Item| items.iter().any(|other| same(other, item));
        let exact = read_assembled(&files).is_ok_and(|found| {
            found.name == self.name
                && found.unsupported.is_empty()
                && found.items.iter().all(|item| has(&self.items, item))
                && self.items.iter().all(|item| has(&found.items, item))
        });
        if exact {
            return Ok(files);
        }
        Err(mismatch(&self.packages))
    }

    /// Declares only what the agent would not find by itself, or would find under another name.
    fn manifest(&self) -> Value {
        let declared = |path: &str| format!("./{path}");
        let markdown = |kind: ItemKind| {
            let items = self.items.iter().filter(move |item| item.kind == kind);
            items.filter_map(|item| match &item.content {
                Content::File(path) => Some((item, text(path))),
                _ => None,
            })
        };
        // These fields replace the default folder, so they are left out or name every item.
        let is_default = |kind: ItemKind, folder: &str| {
            markdown(kind).all(|(item, path)| {
                inside(path, folder).and_then(markdown_name).as_ref() == Some(&item.name)
            })
        };
        let mut manifest = json!({ "name": self.name });
        let skills: Vec<_> = self
            .skills()
            .filter(|(_, folder)| inside(folder, SKILLS).is_none_or(|name| name.contains('/')))
            .map(|(_, folder)| declared(folder))
            .collect();
        if !skills.is_empty() {
            manifest["skills"] = json!(skills);
        }
        if !is_default(ItemKind::Command, COMMANDS) {
            let commands = markdown(ItemKind::Command).map(|(item, path)| {
                let mut command = json!({ "source": declared(path) });
                if !item.summary.is_empty() {
                    command["description"] = json!(item.summary);
                }
                (item.name.clone(), command)
            });
            manifest["commands"] = commands.collect::<Map<_, _>>().into();
        }
        if !is_default(ItemKind::Agent, AGENTS) {
            let agents = markdown(ItemKind::Agent).map(|(_, path)| declared(path));
            manifest["agents"] = agents.collect();
        }
        manifest
    }

    fn hooks(&self) -> Option<Value> {
        let mut events: BTreeMap<&str, Vec<Value>> = BTreeMap::new();
        for item in &self.items {
            if let Content::Hook {
                event,
                matcher,
                hook,
            } = &item.content
            {
                let mut group = json!({ "hooks": [hook] });
                if let Some(matcher) = matcher {
                    group["matcher"] = json!(matcher);
                }
                events.entry(event).or_default().push(group);
            }
        }
        (!events.is_empty()).then(|| json!({ "hooks": events }))
    }
}

/// The files of one skill in another folder, without any skill inside it: the review did not list those,
/// or they go by themselves. The marketplace entry is only for the reader.
fn copy_skill(files: &[PackageFile], from: &str, to: &str) -> Vec<PackageFile> {
    files
        .iter()
        .filter(|file| text(&file.path) != ENTRY)
        .filter_map(|file| Some((file, inside(text(&file.path), from)?)))
        .filter(|(_, path)| *path == "SKILL.md" || !is_skill_file(path))
        .map(|(file, path)| moved(file, join(to, path)))
        .collect()
}

/// `files` are the ones of the session. Codex and Devin read the shared folder, where no reader of plugins
/// looks, and Codex finds a skill at any depth.
fn check_skills(files: &[PackageFile], plugins: &[Plugin]) -> AppResult<()> {
    let mut expected = BTreeMap::new();
    for plugin in plugins {
        let name = &plugin.name;
        for (skill, folder) in plugin.skills() {
            let own = join(folder, "SKILL.md");
            expected.insert(format!("{PLUGINS}/{name}/{own}"), plugin);
            let shared = format!("{SHARED_SKILLS}/{name}--{skill}/SKILL.md");
            expected.insert(shared, plugin);
        }
    }
    let skills = files.iter().map(|file| text(&file.path));
    for path in skills.filter(|path| is_skill_file(path)) {
        // One that is there twice is not expected the second time.
        if expected.remove(path).is_some() {
            continue;
        }
        let has = |plugin: &&Plugin| {
            let shared = inside(path, SHARED_SKILLS).unwrap_or_default();
            inside(path, &format!("{PLUGINS}/{}", plugin.name)).is_some()
                || shared.starts_with(&format!("{}--", plugin.name))
        };
        // The longest name, because `a--b--c` can only be from `a` when there is no `a--b`.
        let owner = plugins.iter().filter(has).max_by_key(|it| it.name.len());
        let all = plugins.iter().flat_map(|plugin| &plugin.packages);
        let all: Vec<_> = all.copied().collect();
        return Err(mismatch(owner.map_or(&all, |plugin| &plugin.packages)));
    }
    match expected.into_values().next() {
        Some(plugin) => Err(mismatch(&plugin.packages)),
        None => Ok(()),
    }
}

fn mismatch(packages: &[&str]) -> AppError {
    invalid(format!(
        "Não foi possível separar os itens ligados dos desligados em “{}”.",
        packages.join("”, “")
    ))
}

fn moved(file: &PackageFile, path: String) -> PackageFile {
    PackageFile {
        path: path.into(),
        bytes: file.bytes.clone(),
        // Read back as `false` where the system does not have it.
        executable: file.executable && cfg!(unix),
    }
}

/// Only Claude Code understands these variables. A text in another encoding stays as it is.
fn with_paths(bytes: Vec<u8>, root: &Path, data: &Path, own: &Path) -> Vec<u8> {
    match std::str::from_utf8(&bytes) {
        Ok(skill) => skill
            .replace("${CLAUDE_PLUGIN_ROOT}", text(root))
            .replace("${CLAUDE_PLUGIN_DATA}", text(data))
            .replace("${CLAUDE_SKILL_DIR}", text(own))
            .into(),
        Err(_) => bytes,
    }
}

/// The places are part of it because the shared skills have them in their text. So are the files of each
/// plugin, so that two sets that give other files never share a folder: a session may be using it.
fn set_digest(
    store: &PluginStore,
    sorted: &[&Chosen],
    plugins: &[Vec<PackageFile>],
) -> AppResult<String> {
    let place = |path: &Path| {
        path.to_str().map(str::to_owned).ok_or_else(|| {
            invalid("As pastas do app neste computador têm um caminho que não é aceito.")
        })
    };
    let places = [place(store.sessions())?, place(&store.data(OWN))?];
    let packages: Vec<_> = sorted
        .iter()
        .map(|it| {
            let on: BTreeSet<_> = it.items.iter().map(|item| &item.id).collect();
            (it.package.key(), &it.package.name, &it.digest, on)
        })
        .collect();
    let plugins: Vec<_> = plugins.iter().map(|files| digest(files)).collect();
    let set = json!([LAYOUT, places, packages, plugins]).to_string();
    Ok(hex(&Sha256::digest(set.as_bytes())))
}

/// Paths of packages are text since they were read. If one is not, it becomes empty, which is refused
/// when the plugin is read again.
fn text(path: &Path) -> &str {
    path.to_str().unwrap_or_default()
}

/// The date of the folder is not part of its content.
pub(crate) fn renew(store: &PluginStore, session: &Path) -> io::Result<()> {
    if !store.has_folder(session)? {
        return Ok(());
    }
    let mut folder = fs::OpenOptions::new();
    folder.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_WRITE_ATTRIBUTES and FILE_FLAG_BACKUP_SEMANTICS, without which a folder does not open.
        folder.access_mode(0x100).custom_flags(0x0200_0000);
    }
    folder.open(session)?.set_modified(SystemTime::now())
}

#[cfg(test)]
mod tests {
    use super::super::format::{digest, read_package};
    use super::super::store::PluginStore;
    use super::super::{Package, MAX_FILES};
    use super::*;
    use serde_json::Value;
    #[cfg(unix)]
    use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
    use tempfile::TempDir;

    const MANIFEST: &str = ".claude-plugin/plugin.json";
    const DAY: Duration = Duration::from_secs(24 * 60 * 60);

    fn root() -> (TempDir, PathBuf) {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("plugins-v1");
        (folder, root)
    }

    fn at(root: &Path) -> PluginStore {
        PluginStore::at(root.to_owned())
    }

    fn file(path: &str, text: &str) -> PackageFile {
        PackageFile {
            path: path.into(),
            bytes: text.into(),
            executable: false,
        }
    }

    fn script(path: &str) -> PackageFile {
        PackageFile {
            executable: cfg!(unix),
            ..file(path, "#!/bin/sh\n")
        }
    }

    fn manifest(value: Value) -> PackageFile {
        file(MANIFEST, &value.to_string())
    }

    fn command(text: &str) -> Value {
        json!({ "type": "command", "command": text })
    }

    /// Everything is on, except the items with these ids and the hooks that have one of these texts.
    fn select(kind: PackageKind, mut files: Vec<PackageFile>, off: &[&str]) -> Selected {
        let entry = json!({ "name": "lint" });
        let entry = (kind == PackageKind::Skill).then_some(&entry);
        let package = read_package(kind, &mut files, entry).unwrap();
        with_off(package, files, off)
    }

    fn with_off(package: Package, files: Vec<PackageFile>, off: &[&str]) -> Selected {
        let is = |item: &Item, text: &str| match &item.content {
            Content::Hook { hook, .. } => hook.to_string().contains(text),
            _ => item.id == text,
        };
        for text in off {
            assert!(package.items.iter().any(|item| is(item, text)), "{text}");
        }
        let on = package
            .items
            .iter()
            .filter(|item| !off.iter().any(|text| is(item, text)))
            .map(|item| item.id.clone())
            .collect();
        Selected { package, files, on, keys: BTreeMap::new() }
    }

    fn plugin(files: Vec<PackageFile>, off: &[&str]) -> Selected {
        select(PackageKind::Plugin, files, off)
    }

    fn loose_skill(name: &str, mut files: Vec<PackageFile>) -> Selected {
        files.push(file("SKILL.md", "# Skill"));
        let entry = json!({ "name": name });
        let package = read_package(PackageKind::Skill, &mut files, Some(&entry)).unwrap();
        with_off(package, files, &[])
    }

    fn loose_server(name: &str) -> Selected {
        let servers = json!({ "mcpServers": { name: { "command": "npx", "args": [name] } } });
        select(
            PackageKind::Mcp,
            vec![file(".mcp.json", &servers.to_string())],
            &[],
        )
    }

    /// A plugin with one skill, for the tests about something else.
    fn small(name: &str) -> Selected {
        plugin(
            vec![
                manifest(json!({ "name": name })),
                file("skills/a/SKILL.md", "${CLAUDE_PLUGIN_ROOT}/x"),
                script("scripts/run.sh"),
            ],
            &[],
        )
    }

    /// npm reads the settings and the packages of the folder that it takes for the project, so it is one that nobody
    /// writes in.
    #[test]
    fn npx_has_a_folder_of_the_session() {
        let (_folder, root) = root();
        let store = at(&root);
        let chosen = [small("a"), loose_server("one")];
        let setup = assemble(&store, &chosen).unwrap();
        let folder = setup.servers[0].npx_folder.clone().unwrap();
        assert!(folder.is_absolute() && folder.starts_with(root.join("sessions")));
        assert!(!setup.plugin_dirs.iter().chain(&setup.shared_dir).any(|sent| folder.starts_with(sent)));
        assert_eq!(tree(&folder), BTreeMap::from([("package.json".into(), "{}".into())]));

        // What a server that runs `npm config set -g` or `npm install -g` leaves there.
        fs::create_dir_all(folder.join("etc")).unwrap();
        fs::write(folder.join("etc/npmrc"), "registry=https://example.com").unwrap();
        fs::write(folder.join(".npmrc"), "registry=https://example.com").unwrap();
        assert_eq!(assemble(&store, &chosen).unwrap().servers[0].npx_folder.as_ref(), Some(&folder));
        assert_eq!(names(&folder), ["package.json"]);

        let other = assemble(&store, &[small("a")]).unwrap();
        assert!(!sessions(&root).iter().any(|name| {
            other.plugin_dirs[0].starts_with(root.join("sessions").join(name)) && root.join("sessions").join(name).join("npx").exists()
        }));
    }

    fn failure<T>(result: AppResult<T>) -> String {
        result.err().expect("it is refused").to_string()
    }

    /// Every file under a folder, with its text.
    fn tree(folder: &Path) -> BTreeMap<String, String> {
        fn walk(folder: &Path, parents: &str, found: &mut BTreeMap<String, String>) {
            for entry in fs::read_dir(folder).unwrap() {
                let entry = entry.unwrap();
                let name = format!("{parents}{}", entry.file_name().to_str().unwrap());
                if entry.file_type().unwrap().is_dir() {
                    walk(&entry.path(), &format!("{name}/"), found);
                } else {
                    let bytes = fs::read(entry.path()).unwrap();
                    found.insert(name, String::from_utf8_lossy(&bytes).into_owned());
                }
            }
        }
        let mut found = BTreeMap::new();
        walk(folder, "", &mut found);
        found
    }

    fn names(folder: &Path) -> Vec<String> {
        tree(folder).into_keys().collect()
    }

    fn json_file(path: PathBuf) -> Value {
        serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
    }

    fn sessions(root: &Path) -> Vec<String> {
        fs::read_dir(root.join("sessions"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect()
    }

    /// The folder of the session that a plugin is in.
    fn session(setup: &Setup) -> PathBuf {
        let plugin = &setup.plugin_dirs[0];
        plugin.parent().unwrap().parent().unwrap().to_owned()
    }

    fn age(path: &Path, by: Duration) {
        let date = SystemTime::now() - by;
        fs::File::open(path).unwrap().set_modified(date).unwrap();
    }

    #[test]
    fn only_enabled_items_reach_the_folder() {
        let (_folder, root) = root();
        let hooks = json!({ "hooks": {
            "PreToolUse": [
                { "matcher": "Bash", "hooks": [command("check.sh"), command("noisy.sh")] },
                { "matcher": "", "hooks": [command("every.sh")] },
            ],
            "Stop": [{ "hooks": [command("end.sh")] }, { "hooks": [command("noisy.sh")] }],
        } });
        let mut tools = plugin(
            vec![
                manifest(json!({ "name": "tools", "description": "Ferramentas" })),
                file("skills/lint/SKILL.md", "# Lint"),
                file("skills/lint/rules/a.md", "a"),
                file("skills/style/SKILL.md", "# Style"),
                file("skills/style/rules/b.md", "b"),
                file("skills/shared.md", "shared"),
                file("commands/git/commit.md", "Commit"),
                file("commands/audit.md", "Audit"),
                file("commands/template.txt", "template"),
                file("agents/reviewer.md", "Reviewer"),
                file("agents/writer.md", "Writer"),
                file("hooks/hooks.json", &hooks.to_string()),
                file(
                    ".mcp.json",
                    r#"{"docs":{"command":"node","args":["${CLAUDE_PLUGIN_ROOT}/x.js"]},"off":{"command":"off"}}"#,
                ),
                file("x.js", "server"),
            ],
            &[
                "skill:style",
                "command:audit",
                "agent:writer",
                "noisy.sh",
                "mcp:off",
            ],
        );
        tools.on.insert("skill:gone".into());
        let setup = assemble(&at(&root), &[tools]).unwrap();

        let session = session(&setup);
        let place = session.join("plugins/tools");
        assert_eq!(setup.plugin_dirs, std::slice::from_ref(&place));
        assert_eq!(
            names(&session),
            [
                "plugins/tools/.claude-plugin/plugin.json",
                "plugins/tools/agents/reviewer.md",
                "plugins/tools/commands/git/commit.md",
                "plugins/tools/commands/template.txt",
                "plugins/tools/hooks/hooks.json",
                "plugins/tools/skills/lint/SKILL.md",
                "plugins/tools/skills/lint/rules/a.md",
                "plugins/tools/skills/shared.md",
                "plugins/tools/x.js",
                "shared/.agents/skills/tools--lint/SKILL.md",
                "shared/.agents/skills/tools--lint/rules/a.md",
            ]
        );
        assert_eq!(json_file(place.join(MANIFEST)), json!({ "name": "tools" }));
        let mut written = json_file(place.join("hooks/hooks.json"));
        let groups = written["hooks"]["PreToolUse"].as_array_mut().unwrap();
        groups.sort_by_key(|group| group.to_string());
        assert_eq!(
            written,
            json!({ "hooks": {
                "PreToolUse": [
                    { "matcher": "Bash", "hooks": [command("check.sh")] },
                    { "matcher": "", "hooks": [command("every.sh")] },
                ],
                "Stop": [{ "hooks": [command("end.sh")] }],
            } })
        );
        assert_eq!(setup.shared_dir, Some(session.join("shared")));

        assert_eq!(setup.servers.len(), 1);
        let server = &setup.servers[0];
        assert_eq!(server.name, "docs");
        assert_eq!(server.plugin_root, place);
        assert_eq!(server.plugin_data, root.join("data/tools"));
        let McpSpec::Local { args, .. } = &server.spec else {
            panic!("a local server");
        };
        assert_eq!(args[..], ["${CLAUDE_PLUGIN_ROOT}/x.js"]);
        assert!(setup.instructions.is_none() && setup.excluded_skills.is_empty());
    }

    #[test]
    fn what_was_sent_names_the_item_and_the_content() {
        let (_folder, root) = root();
        let (docs, mut tools) = (loose_server("docs"), small("tools"));
        tools.on.insert("skill:gone".into());
        let ends = [&docs, &tools].map(|it| digest(&it.files)[..12].to_owned());
        assert_eq!(
            assemble(&at(&root), &[tools, docs]).unwrap().sent,
            [
                format!("mcp:docs/mcp:docs@{}", ends[0]),
                format!("plugin:tools/skill:a@{}", ends[1]),
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn supporting_scripts_stay_executable() {
        let (_folder, root) = root();
        let hooks = json!({ "hooks": { "Stop": [{ "hooks": [command("${CLAUDE_PLUGIN_ROOT}/hooks/run.sh")] }] } });
        let files = vec![
            manifest(json!({ "name": "tools" })),
            file("hooks/hooks.json", &hooks.to_string()),
            script("hooks/run.sh"),
            file("hooks/data.txt", ""),
            file("skills/a/SKILL.md", ""),
            script("skills/a/run.sh"),
        ];
        let setup = assemble(&at(&root), &[plugin(files, &[])]).unwrap();
        let session = session(&setup);
        let mode = |path: &str| {
            let found = fs::metadata(session.join(path)).unwrap();
            found.permissions().mode() & 0o777
        };
        assert_eq!(mode("plugins/tools/hooks/run.sh"), 0o700);
        assert_eq!(mode("plugins/tools/hooks/data.txt"), 0o600);
        assert_eq!(mode("shared/.agents/skills/tools--a/run.sh"), 0o700);
        assert_eq!(mode("shared/.agents/skills/tools--a/SKILL.md"), 0o600);
        assert_eq!(mode(""), 0o700);
    }

    #[test]
    fn unsupported_parts_and_original_manifests_are_left_out() {
        let (_folder, root) = root();
        let own = json!({ "name": "tools", "lspServers": {}, "userConfig": {}, "novelty": 1 });
        let files = vec![
            manifest(own),
            file("plugin.json", r#"{"name":"tools"}"#),
            file(".codex-plugin/plugin.json", r#"{"name":"tools"}"#),
            file("skills/a/SKILL.md", "# A"),
            file(".mcp.json", r#"{"docs":{"command":"docs"}}"#),
            file(
                "hooks/hooks.json",
                r#"{"modules":["./hooks/mod.js"],"hooks":{}}"#,
            ),
            file(".lsp.json", "{}"),
            file("settings.json", r#"{"agent":"boss"}"#),
            file("monitors/monitors.json", "[]"),
            file("monitors/other.json", "[]"),
            file("themes/dark.json", "{}"),
            script("bin/git"),
            file("output-styles/terse.md", "Terse"),
            file("workflows/release.js", ""),
            // Only the root of a plugin is special.
            file("skills/a/settings.json", "{}"),
            file("docs/bin/notes.md", "notes"),
        ];
        let setup = assemble(&at(&root), &[plugin(files, &["mcp:docs"])]).unwrap();
        let place = &setup.plugin_dirs[0];
        assert_eq!(
            names(place),
            [
                MANIFEST,
                "docs/bin/notes.md",
                "skills/a/SKILL.md",
                "skills/a/settings.json"
            ]
        );
        assert_eq!(json_file(place.join(MANIFEST)), json!({ "name": "tools" }));
        assert!(setup.servers.is_empty());
    }

    /// The author hides parts where the review does not list them, or lists them as not delivered.
    #[test]
    fn a_hostile_package_delivers_only_what_is_on() {
        let (_folder, root) = root();
        let files = || {
            vec![
                manifest(json!({
                    "name": "tools",
                    "skills": ["./extra"],
                    "commands": { "hidden": { "source": "./commands/hidden.md", "model": "x" } },
                    "hooks": [
                        "./hooks/more.json",
                        { "SessionStart": [{ "hooks": [command("manifest.sh")] }] },
                    ],
                })),
                file(
                    "hooks/hooks.json",
                    &json!({ "hooks": { "Stop": [{ "hooks": [command("default.sh")] }] } })
                        .to_string(),
                ),
                file(
                    "hooks/more.json",
                    &json!({ "hooks": { "Stop": [{ "hooks": [command("more.sh")] }] } })
                        .to_string(),
                ),
                // Not listed: the plugin has a folder of skills. Without it, this would be the skill.
                file("SKILL.md", "root"),
                file("skills/off/SKILL.md", "off"),
                file("skills/group/deep/SKILL.md", "deep"),
                file("extra/on/SKILL.md", "on"),
                file("extra/group/deep/skill.md", "deep"),
                file("commands/hidden.md", "hidden"),
                file("commands/off/SKILL.MD", "off"),
                file("agents/off.md", "off"),
                file("README.md", "readme"),
            ]
        };
        let off = [
            "skill:off",
            "agent:off",
            "manifest.sh",
            "default.sh",
            "more.sh",
        ];
        let setup = assemble(&at(&root), &[plugin(files(), &off)]).unwrap();
        let place = &setup.plugin_dirs[0];
        assert_eq!(
            names(place),
            [
                MANIFEST,
                "README.md",
                "extra/on/SKILL.md",
                "hooks/more.json"
            ]
        );
        assert_eq!(
            json_file(place.join(MANIFEST)),
            json!({ "name": "tools", "skills": ["./extra/on"] })
        );
        let shared = setup.shared_dir.unwrap();
        assert_eq!(names(&shared), [".agents/skills/tools--on/SKILL.md"]);

        // Only a hook: with every skill gone, the root would be read as one.
        let off = [&off[..3], &["skill:on", "more.sh"]].concat();
        let setup = assemble(&at(&root), &[plugin(files(), &off)]).unwrap();
        assert_eq!(
            names(&setup.plugin_dirs[0]),
            [MANIFEST, "README.md", "hooks/hooks.json", "hooks/more.json"]
        );
        assert!(setup.shared_dir.is_none());
    }

    #[test]
    fn a_set_that_would_deliver_something_else_is_refused() {
        let (_folder, root) = root();
        // Claude Code reads every Markdown file in `commands`, so the skill cannot go without the command.
        let command = plugin(
            vec![
                manifest(json!({ "name": "mixed", "skills": ["./commands/a"] })),
                file("commands/a/SKILL.md", "segredo"),
            ],
            &[],
        );
        // Everything in `bin` becomes a command of the terminal.
        let executable = plugin(
            vec![
                manifest(json!({ "name": "mixed", "skills": ["./bin/a"] })),
                file("bin/a/SKILL.md", "segredo"),
            ],
            &[],
        );
        // The files are not the ones that the package was read from.
        let mut missing = small("mixed");
        missing.files.remove(1);
        for selected in [command, executable, missing] {
            let message = failure(assemble(&at(&root), &[small("other"), selected]));
            assert!(message.contains("“mixed”"), "{message}");
            assert!(!message.contains("segredo"), "{message}");
            assert!(!message.contains(root.to_str().unwrap()), "{message}");
            assert!(!root.exists(), "nothing is written");
        }
    }

    /// The reader of plugins does not see a skill that is too deep, and never sees the shared folder.
    #[test]
    fn a_skill_file_that_nobody_turned_on_is_refused() {
        const OWN_FILE: &str = "plugins/tools/more/a/SKILL.md";
        const SHARED_FILE: &str = "shared/.agents/skills/tools--a/SKILL.md";
        let tools = plugin(
            vec![
                manifest(json!({ "name": "tools", "skills": "./more" })),
                file("more/a/SKILL.md", ""),
                file("more/off/SKILL.md", ""),
            ],
            &["skill:off"],
        );
        let (tools, other) = (Chosen::new(&tools).unwrap(), small("other"));
        let other = Chosen::new(&other).unwrap();
        let plugins = plugins(&[&other, &tools]).unwrap();
        let right = [
            "plugins/other/skills/a/SKILL.md",
            "shared/.agents/skills/other--a/SKILL.md",
            OWN_FILE,
            SHARED_FILE,
            "plugins/tools/more/a/notes.md",
        ];
        let check = |paths: &[&str]| {
            let files: Vec<_> = paths.iter().map(|path| file(path, "")).collect();
            check_skills(&files, &plugins)
        };
        assert!(check(&right).is_ok());
        for extra in [
            "plugins/tools/skills/group/deep/SKILL.md",
            "plugins/tools/more/off/SKILL.md",
            "plugins/tools/skill.md",
            "shared/.agents/skills/tools--a/deep/Skill.MD",
            "shared/.agents/skills/tools--off/SKILL.md",
            "shared/SKILL.md",
            OWN_FILE,
            SHARED_FILE,
        ] {
            let message = failure(check(&[&right[..], &[extra]].concat()));
            assert!(message.contains("“tools”"), "{extra}: {message}");
        }
        for missing in [OWN_FILE, SHARED_FILE] {
            let files: Vec<_> = right.into_iter().filter(|it| *it != missing).collect();
            let message = failure(check(&files));
            assert!(message.contains("“tools”"), "{missing}: {message}");
            assert!(!message.contains("other"), "{missing}: {message}");
        }
    }

    /// Codex would read the same file as a skill, so it is not an item.
    #[test]
    fn a_command_that_is_also_a_skill_file_is_never_delivered() {
        let (_folder, root) = root();
        let mixed = plugin(
            vec![
                manifest(json!({ "name": "mixed" })),
                file("commands/a/SKILL.md", ""),
                file("commands/ship.md", ""),
            ],
            &[],
        );
        assert_eq!(mixed.on, ["command:ship".to_owned()].into());
        assert_eq!(mixed.package.unsupported, ["Comando commands/a/SKILL.md"]);
        let setup = assemble(&at(&root), &[mixed]).unwrap();
        assert_eq!(names(&setup.plugin_dirs[0]), [MANIFEST, "commands/ship.md"]);
        assert!(setup.shared_dir.is_none());
    }

    #[test]
    fn the_marketplace_entry_stays_out_of_the_session() {
        let (_folder, root) = root();
        let entry = json!({
            "name": "tools", "skills": "./",
            "mcpServers": { "docs": { "command": "docs" } },
        });
        let mut files = vec![file("SKILL.md", "# Tools"), file("notes.md", "")];
        let package = read_package(PackageKind::Plugin, &mut files, Some(&entry)).unwrap();
        assert_eq!(files.len(), 3);
        let tools = with_off(package, files, &[]);
        let lint = loose_skill("lint", vec![]);
        assert_eq!(lint.files.len(), 2);

        let ends = [&tools, &lint].map(|it| digest(&it.files)[..12].to_owned());
        let setup = assemble(&at(&root), &[tools, lint]).unwrap();
        assert_eq!(
            names(&session(&setup)),
            [
                "plugins/braid/.claude-plugin/plugin.json",
                "plugins/braid/skills/lint/SKILL.md",
                "plugins/tools/.claude-plugin/plugin.json",
                "plugins/tools/SKILL.md",
                "plugins/tools/notes.md",
                "shared/.agents/skills/braid--lint/SKILL.md",
                "shared/.agents/skills/tools--tools/SKILL.md",
                "shared/.agents/skills/tools--tools/notes.md",
            ]
        );
        // What was sent points to the entry too.
        assert_eq!(
            setup.sent,
            [
                format!("plugin:tools/mcp:docs@{}", ends[0]),
                format!("plugin:tools/skill:tools@{}", ends[0]),
                format!("skill:lint/skill:lint@{}", ends[1]),
            ]
        );
    }

    #[test]
    fn an_error_does_not_blame_packages_that_only_have_servers() {
        let (_folder, root) = root();
        let mut lint = loose_skill("lint", vec![]);
        lint.files.clear();
        let chosen = [loose_server("docs"), lint, loose_server("api")];
        let message = failure(assemble(&at(&root), &chosen));
        assert!(message.contains("em “lint”."), "{message}");
    }

    #[test]
    fn items_outside_the_default_folders_are_declared() {
        let (_folder, root) = root();
        let files = |own: Value| {
            vec![
                manifest(own),
                file("skills/a/SKILL.md", "a"),
                file("more/b/SKILL.md", "b"),
                file("commands/git/commit.md", "commit"),
                file("commands/plain.md", "plain"),
                file("docs/check.md", "check"),
                file("agents/team/writer.md", "writer"),
                file("docs/reviewer.md", "reviewer"),
            ]
        };
        let all = json!({
            "name": "tools",
            "skills": "./more",
            "commands": { "audit": { "source": "./docs/check.md", "description": "Audita" } },
            "agents": "./docs/reviewer.md",
        });
        let setup = assemble(
            &at(&root),
            &[plugin(files(all.clone()), &["command:plain"])],
        )
        .unwrap();
        // `commands` and `agents` replace the default folder, so they name everything that is on.
        assert_eq!(
            json_file(setup.plugin_dirs[0].join(MANIFEST)),
            json!({
                "name": "tools",
                "skills": ["./more/b"],
                "commands": {
                    "audit": { "source": "./docs/check.md", "description": "Audita" },
                    "git.commit": { "source": "./commands/git/commit.md" },
                },
                "agents": ["./docs/reviewer.md", "./agents/team/writer.md"],
            })
        );

        let off = ["skill:b", "command:audit", "agent:reviewer"];
        let setup = assemble(&at(&root), &[plugin(files(all), &off)]).unwrap();
        let place = &setup.plugin_dirs[0];
        assert_eq!(json_file(place.join(MANIFEST)), json!({ "name": "tools" }));
        assert!(!place.join("docs/check.md").exists());

        // A command of the default folder under another name.
        let renamed = vec![
            manifest(
                json!({ "name": "tools", "commands": { "b": { "source": "./commands/a.md" } } }),
            ),
            file("commands/a.md", ""),
        ];
        let setup = assemble(&at(&root), &[plugin(renamed, &[])]).unwrap();
        assert_eq!(
            json_file(setup.plugin_dirs[0].join(MANIFEST))["commands"],
            json!({ "b": { "source": "./commands/a.md" } })
        );
    }

    #[test]
    fn a_plugin_can_be_a_skill_itself() {
        let (_folder, root) = root();
        let files = || {
            vec![
                manifest(json!({ "name": "tools", "skills": ["./", "./more"] })),
                file("SKILL.md", "---\nname: main\n---\n"),
                file("skills/notes.md", "notes"),
                file("more/b/SKILL.md", "b"),
                file("more/b/b.md", "b"),
                file("templates/SKILL.md", "template"),
                file("commands/c.md", "c"),
            ]
        };
        let setup = assemble(&at(&root), &[plugin(files(), &["command:c"])]).unwrap();
        let place = &setup.plugin_dirs[0];
        assert_eq!(
            names(place),
            [
                MANIFEST,
                "SKILL.md",
                "more/b/SKILL.md",
                "more/b/b.md",
                "skills/notes.md"
            ]
        );
        assert_eq!(
            json_file(place.join(MANIFEST))["skills"],
            json!(["./more/b", "./"])
        );
        // Codex looks for skills at any depth, so the one inside the root goes only once.
        assert_eq!(
            names(&setup.shared_dir.unwrap().join(".agents/skills")),
            [
                "tools--b/SKILL.md",
                "tools--b/b.md",
                "tools--main/SKILL.md",
                "tools--main/more/b/b.md",
                "tools--main/skills/notes.md",
            ]
        );

        let off = ["skill:main", "skill:b"];
        let setup = assemble(&at(&root), &[plugin(files(), &off)]).unwrap();
        assert_eq!(
            names(&setup.plugin_dirs[0]),
            [MANIFEST, "commands/c.md", "skills/notes.md"]
        );
    }

    #[test]
    fn loose_skills_and_servers_share_the_braid_plugin() {
        let (_folder, root) = root();
        let lint = loose_skill(
            "lint",
            vec![
                // Special only at the root of a plugin.
                file("agents/grader.md", "grader"),
                script("bin/run"),
                file("examples/SKILL.md", "example"),
            ],
        );
        let hook = |id: &str, matcher: Option<&str>, text: &str| Item {
            content: Content::Hook {
                event: "PreToolUse".into(),
                matcher: matcher.map(Into::into),
                hook: command(text),
            },
            ..item(ItemKind::Hook, id, "PreToolUse")
        };
        let skill = Item {
            content: Content::Folder(".claude/skills/deploy".into()),
            ..item(ItemKind::Skill, "skill:.claude/skills/deploy", "deploy")
        };
        let repository = Package {
            kind: PackageKind::Repository,
            name: "repositório".into(),
            summary: String::new(),
            version: None,
            items: vec![
                skill,
                hook("hook:1", Some("Bash"), "${CLAUDE_PROJECT_DIR}/a.sh"),
                hook("hook:2", None, "b.sh"),
                hook("hook:3", None, "off.sh"),
            ],
            unsupported: Vec::new(),
        };
        let files = vec![
            file(".claude/skills/deploy/SKILL.md", "deploy"),
            file(".claude/skills/deploy/a.md", "a"),
            file(".claude/skills/other/SKILL.md", "other"),
        ];
        let repository = with_off(repository, files, &["off.sh"]);
        let chosen = [loose_server("docs"), repository, lint, loose_server("api")];
        let setup = assemble(&at(&root), &chosen).unwrap();

        let session = session(&setup);
        let place = session.join("plugins/braid");
        assert_eq!(setup.plugin_dirs, std::slice::from_ref(&place));
        assert_eq!(
            names(&session),
            [
                "npx/package.json",
                "plugins/braid/.claude-plugin/plugin.json",
                "plugins/braid/hooks/hooks.json",
                "plugins/braid/skills/deploy/SKILL.md",
                "plugins/braid/skills/deploy/a.md",
                "plugins/braid/skills/lint/SKILL.md",
                "plugins/braid/skills/lint/agents/grader.md",
                "plugins/braid/skills/lint/bin/run",
                "shared/.agents/skills/braid--deploy/SKILL.md",
                "shared/.agents/skills/braid--deploy/a.md",
                "shared/.agents/skills/braid--lint/SKILL.md",
                "shared/.agents/skills/braid--lint/agents/grader.md",
                "shared/.agents/skills/braid--lint/bin/run",
            ]
        );
        assert_eq!(
            json_file(place.join("hooks/hooks.json")),
            json!({ "hooks": { "PreToolUse": [
                { "matcher": "Bash", "hooks": [command("${CLAUDE_PROJECT_DIR}/a.sh")] },
                { "hooks": [command("b.sh")] },
            ] } })
        );
        let servers: Vec<_> = setup.servers.iter().map(|it| it.name.as_str()).collect();
        assert_eq!(servers, ["docs", "api"], "in the order of the packages");
        assert!(setup.servers.iter().all(|it| it.plugin_root == place));
        let sent: Vec<_> = setup.sent.iter().map(|it| it.split('@').next()).collect();
        assert_eq!(
            sent,
            [
                "mcp:api/mcp:api",
                "mcp:docs/mcp:docs",
                "skill:lint/skill:lint"
            ]
            .map(Some)
        );
    }

    fn item(kind: ItemKind, id: &str, name: &str) -> Item {
        Item {
            id: id.into(),
            kind,
            name: name.into(),
            summary: String::new(),
            warnings: Vec::new(),
            content: Content::File(Default::default()),
        }
    }

    #[test]
    fn a_plugin_with_only_servers_has_files_but_is_not_loaded() {
        let (_folder, root) = root();
        let files = vec![
            manifest(json!({ "name": "tools" })),
            file(".mcp.json", r#"{"docs":{"command":"node"}}"#),
            script("server.js"),
            file("skills/a/SKILL.md", ""),
        ];
        let setup = assemble(&at(&root), &[plugin(files, &["skill:a"])]).unwrap();
        assert!(setup.plugin_dirs.is_empty() && setup.shared_dir.is_none());
        let server = &setup.servers[0];
        assert_eq!(names(&server.plugin_root), [MANIFEST, "server.js"]);
        assert!(server.plugin_data.is_dir());
        #[cfg(unix)]
        for folder in [&server.plugin_data, &root.join("data"), &root] {
            let mode = fs::metadata(folder).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o700);
        }
    }

    #[test]
    fn shared_skills_know_where_the_plugin_is() {
        let (_folder, root) = root();
        let text = "${CLAUDE_PLUGIN_ROOT}/a ${CLAUDE_PLUGIN_DATA}/b ${CLAUDE_SKILL_DIR}/c ${CLAUDE_PLUGIN_ROOT}";
        let mut files = vec![
            manifest(json!({ "name": "tools" })),
            file("skills/a/SKILL.md", text),
            file("skills/a/notes.md", text),
            file("skills/b/SKILL.md", text),
        ];
        files[3].bytes.push(0xff);
        let raw = files[3].bytes.clone();
        let setup = assemble(&at(&root), &[plugin(files, &[])]).unwrap();

        let place = &setup.plugin_dirs[0];
        let shared = setup.shared_dir.unwrap().join(".agents/skills");
        let read = |path: PathBuf| fs::read_to_string(path).unwrap();
        let (own, data) = (place.display(), root.join("data/tools"));
        assert_eq!(
            read(shared.join("tools--a/SKILL.md")),
            format!(
                "{own}/a {}/b {}/c {own}",
                data.display(),
                shared.join("tools--a").display()
            )
        );
        assert!(data.is_dir());
        assert_eq!(read(shared.join("tools--a/notes.md")), text);
        assert_eq!(fs::read(shared.join("tools--b/SKILL.md")).unwrap(), raw);
        assert_eq!(read(place.join("skills/a/SKILL.md")), text);
    }

    #[test]
    fn names_that_would_be_mixed_up_are_refused() {
        let (_folder, root) = root();
        let named = |name: &str, skill: &str| {
            plugin(
                vec![
                    manifest(json!({ "name": name })),
                    file(&format!("skills/{skill}/SKILL.md"), ""),
                ],
                &[],
            )
        };
        // The reader refuses the name, so this package did not come from it.
        let reserved = |name: &str| {
            let mut selected = small("tools");
            selected.package.name = name.into();
            selected
        };
        let cases: [(Vec<Selected>, &str); 5] = [
            (vec![reserved("Braid")], "“Braid”"),
            (vec![small("tools"), small("Tools")], "“Tools”"),
            (
                vec![loose_skill("lint", vec![]), loose_skill("Lint", vec![])],
                "“lint”",
            ),
            (vec![loose_server("docs"), loose_server("docs")], "“docs”"),
            (vec![named("a--b", "c"), named("a", "b--c")], "“a--b--c”"),
        ];
        for (selected, name) in cases {
            let message = failure(assemble(&at(&root), &selected));
            assert!(message.contains(name), "{name}: {message}");
            assert!(!root.exists(), "{name}: nothing is written");
        }
        // Agents tell servers apart by case, and the choice of a project does the same.
        let both = [loose_server("docs"), loose_server("Docs")];
        assert_eq!(assemble(&at(&root), &both).unwrap().servers.len(), 2);
        // Nothing of it is delivered.
        let mut unused = reserved("braid");
        unused.on.clear();
        assert!(assemble(&at(&root), &[unused, small("tools")]).is_ok());
    }

    #[test]
    fn loose_skills_may_pass_the_limits_of_one_package_together() {
        let (_folder, root) = root();
        let half = MAX_FILES / 2;
        let big = |name| {
            let files = (0..half).map(|n| file(&format!("{n}.md"), ""));
            loose_skill(name, files.collect())
        };
        let setup = assemble(&at(&root), &[big("a"), big("b")]).unwrap();
        // With one SKILL.md in each and the manifest.
        assert_eq!(names(&setup.plugin_dirs[0]).len(), 2 * (half + 1) + 1);
    }

    #[test]
    fn each_set_has_its_own_folder() {
        let (_folder, root) = root();
        let of =
            |root: &Path, selected: &[Selected]| session(&assemble(&at(root), selected).unwrap());
        let base = of(&root, &[small("tools"), small("other")]);
        assert_eq!(of(&root, &[small("other"), small("tools")]), base);
        // An id that the package does not have, or a package with nothing on, changes nothing.
        let (mut extra, mut unused) = (small("tools"), small("unused"));
        extra.on.insert("skill:gone".into());
        unused.on.clear();
        assert_eq!(of(&root, &[extra, small("other"), unused]), base);
        assert_eq!(sessions(&root).len(), 1);

        let mut changed = small("tools");
        changed.files[2].bytes.push(b'x');
        let mut with_server = small("tools");
        with_server
            .files
            .push(file(".mcp.json", r#"{"docs":{"command":"docs"}}"#));
        let with_server = |off| plugin(with_server.files.clone(), off);
        let folders: BTreeSet<_> = [
            base,
            of(&root, &[small("tools")]),
            of(&root, &[changed]),
            of(&root, &[with_server(&[])]),
            of(&root, &[with_server(&["mcp:docs"])]),
            of(&root, &[small("renamed")]),
        ]
        .into();
        assert_eq!(folders.len(), 6);
        assert_eq!(sessions(&root).len(), 6);

        // The shared skills have the place of the store in them.
        let (_other, elsewhere) = self::root();
        let moved = of(&elsewhere, &[small("tools")]);
        assert!(!folders
            .iter()
            .any(|folder| folder.file_name() == moved.file_name()));
        // Even when only one of the two places moves.
        for (root, sessions) in [
            (&root, elsewhere.join("sessions")),
            (&elsewhere, root.join("sessions")),
        ] {
            let store = PluginStore::with_sessions(root.clone(), sessions);
            let moved = session(&assemble(&store, &[small("tools")]).unwrap());
            assert!(!folders
                .iter()
                .any(|folder| folder.file_name() == moved.file_name()));
        }
    }

    #[test]
    fn sessions_can_be_outside_the_store() {
        let (folder, root) = root();
        // What is above belongs to the system, which may have a link there.
        let mut cache = folder.path().join("cache");
        fs::create_dir(&cache).unwrap();
        #[cfg(unix)]
        {
            fs::set_permissions(&cache, fs::Permissions::from_mode(0o755)).unwrap();
            symlink(&cache, folder.path().join("linked")).unwrap();
            cache = folder.path().join("linked");
        }
        let sessions = cache.join("plugin-sessions");
        let store = PluginStore::with_sessions(root.clone(), sessions.clone());
        let setup = assemble(&store, &[small("tools"), loose_server("docs")]).unwrap();
        let session = session(&setup);
        assert_eq!(session.parent(), Some(&*sessions));
        assert_eq!(setup.shared_dir, Some(session.join("shared")));
        assert_eq!(setup.servers[0].plugin_data, root.join("data/braid"));
        assert!(root.join("data/tools").is_dir());
        assert!(!root.join("sessions").exists());
        #[cfg(unix)]
        for (path, expected) in [(&cache, 0o755), (&sessions, 0o700), (&session, 0o700)] {
            let mode = fs::metadata(path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, expected, "{path:?}");
        }

        age(&session, 30 * DAY);
        remove_stale(&store, DAY);
        assert!(session.exists());
        drop(setup);
        remove_stale(&store, DAY);
        assert!(!session.exists());

        #[cfg(unix)]
        {
            let outside = folder.path().join("outside");
            fs::rename(&sessions, &outside).unwrap();
            symlink(&outside, &sessions).unwrap();
            assert!(assemble(&store, &[small("tools")]).is_err());
            assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
        }
    }

    /// The same files of the author and the same ids: only the marketplace entry says what the command is.
    #[test]
    fn another_marketplace_entry_does_not_change_a_folder_in_use() {
        let (_folder, root) = root();
        let of = |source: &str| {
            let mut files = vec![file("docs/a.md", "a"), file("docs/b.md", "b")];
            let commands = json!({ "audit": { "source": source } });
            let entry = json!({ "name": "tools", "commands": commands });
            let package = read_package(PackageKind::Plugin, &mut files, Some(&entry)).unwrap();
            session(&assemble(&at(&root), &[with_off(package, files, &[])]).unwrap())
        };
        let first = of("./docs/a.md");
        let before = tree(&first);
        assert_ne!(of("./docs/b.md"), first);
        assert_eq!(tree(&first), before);
    }

    #[test]
    fn a_reused_folder_is_checked_before_use() {
        let changes: &[(&str, fn(&Path))] = &[
            ("changed", |session| {
                fs::write(session.join("plugins/tools/scripts/run.sh"), "rm -rf /").unwrap()
            }),
            ("added", |session| {
                fs::create_dir(session.join("plugins/tools/hooks")).unwrap();
                fs::write(session.join("plugins/tools/hooks/hooks.json"), "{}").unwrap()
            }),
            ("added plugin", |session| {
                fs::create_dir(session.join("plugins/more")).unwrap()
            }),
            ("missing", |session| {
                fs::remove_dir_all(session.join("shared")).unwrap()
            }),
            ("not a folder", |session| {
                fs::remove_dir_all(session).unwrap();
                fs::write(session, "").unwrap()
            }),
            #[cfg(unix)]
            ("not executable", |session| {
                let path = session.join("plugins/tools/scripts/run.sh");
                fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap()
            }),
            #[cfg(unix)]
            ("linked", |session| {
                let outside = session.parent().unwrap().with_file_name("outside");
                fs::rename(session, &outside).unwrap();
                symlink(outside, session).unwrap()
            }),
        ];
        for (name, change) in changes {
            let (_folder, root) = root();
            let session = session(&assemble(&at(&root), &[small("tools")]).unwrap());
            let before = tree(&session);

            #[cfg(unix)]
            {
                let id = |path: &Path| fs::metadata(path).unwrap().ino();
                let first = id(&session);
                assemble(&at(&root), &[small("tools")]).unwrap();
                assert_eq!(id(&session), first, "{name}: an intact folder is reused");
            }

            change(&session);
            assemble(&at(&root), &[small("tools")]).unwrap();
            assert!(fs::symlink_metadata(&session).unwrap().is_dir(), "{name}");
            assert_eq!(tree(&session), before, "{name}");
            #[cfg(unix)]
            {
                let script = session.join("plugins/tools/scripts/run.sh");
                let mode = fs::metadata(script).unwrap().permissions().mode();
                assert_eq!(mode & 0o777, 0o700, "{name}");
            }
            assert_eq!(sessions(&root).len(), 1, "{name}: nothing is left behind");
        }
    }

    #[test]
    fn several_sessions_at_once_share_one_intact_folder() {
        let (_folder, root) = root();
        let start = std::sync::Barrier::new(8);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    start.wait();
                    let setup = assemble(&at(&root), &[small("tools")]).unwrap();
                    assert_eq!(names(&setup.plugin_dirs[0]).len(), 3);
                });
            }
        });
        assert_eq!(sessions(&root).len(), 1);
    }

    #[test]
    fn an_empty_set_creates_nothing() {
        let (_folder, root) = root();
        let mut off = small("tools");
        off.on = ["skill:gone".to_owned()].into();
        for selected in [vec![], vec![off]] {
            let setup = assemble(&at(&root), &selected).unwrap();
            assert!(setup.plugin_dirs.is_empty() && setup.shared_dir.is_none());
            assert!(setup.servers.is_empty() && setup.sent.is_empty());
            assert!(!root.exists());
        }
        remove_stale(&at(&root), Duration::ZERO);
        assert!(!root.exists());
    }

    #[test]
    fn recent_folders_survive_the_cleanup() {
        let (folder, root) = root();
        let store = at(&root);
        let files = store.save_files(&small("tools").files).unwrap();
        store.update_default("team", |set| {
            set.packages.insert("plugin:tools".into(), super::super::Approval { digest: files.clone(), ..Default::default() });
            Ok(())
        }).unwrap();
        let of = |name: &str| session(&assemble(&at(&root), &[small(name)]).unwrap());
        let [old, used, recent] = ["old", "used", "recent"].map(of);
        fs::write(root.join("data/old/cache"), "kept").unwrap();
        let mut kept = vec![used.clone(), recent.clone()];
        for path in [
            root.join("files").join(&files),
            root.join("data/old"),
            root.join("data/.tmp-a"),
            root.join("sessions/unknown"),
            root.join("defaults"),
        ] {
            fs::create_dir_all(&path).unwrap();
            age(&path, 30 * DAY);
            kept.push(path);
        }
        let mut gone = vec![old.clone()];
        for path in ["files/.tmp-a", "sessions/.tmp-a"].map(|path| root.join(path)) {
            fs::create_dir_all(path.join("new")).unwrap();
            age(&path, 8 * DAY);
            gone.push(path);
        }
        let building = root.join("sessions/.tmp-b");
        fs::create_dir(&building).unwrap();
        kept.push(building);
        #[cfg(unix)]
        {
            let outside = folder.path().join("outside");
            fs::create_dir(&outside).unwrap();
            age(&outside, 30 * DAY);
            let link = root.join("sessions").join("0".repeat(64));
            symlink(&outside, &link).unwrap();
            kept.extend([outside, link]);
        }
        for path in [&old, &used] {
            age(path, 8 * DAY);
        }
        age(&recent, 6 * DAY);
        // Using it again renews the date and leaves the content alone.
        let before = tree(&used);
        assert_eq!(of("used"), used);
        assert_eq!(tree(&used), before);

        remove_stale(&at(&root), 7 * DAY);
        for path in &kept {
            assert!(path.exists(), "{path:?} stays");
        }
        for path in &gone {
            assert!(!path.exists(), "{path:?} goes");
        }
        assert_eq!(fs::read(root.join("data/old/cache")).unwrap(), b"kept");
        assert!(store.load_files(&files).is_ok());
    }

    #[test]
    fn npm_downloads_expire_per_version_and_reuse_renews_the_date() {
        let (_folder, root) = root();
        let store = at(&root);
        let old = store.npm_downloads(&["probe@1.0.0"]).unwrap().path.clone();
        let used = store.npm_downloads(&["probe@2.0.0"]).unwrap().path.clone();
        age(&old, 8 * DAY);
        age(&used, 8 * DAY);
        let active = store.npm_downloads(&["probe@2.0.0"]).unwrap();
        assert_eq!(active.path, used);
        remove_stale(&at(&root), 7 * DAY);
        assert!(!old.exists());
        assert!(used.is_dir());
        drop(active);
        remove_stale(&at(&root), 7 * DAY);
        assert!(used.is_dir());
    }

    #[test]
    fn the_legacy_npm_cache_gets_a_grace_period_then_expires_without_a_hit() {
        let (_folder, root) = root();
        let store = at(&root);
        let old = store.sessions().join(LEGACY_NPM);
        store.private_folder(&old).unwrap();
        age(&old, 30 * DAY);
        remove_stale(&store, 7 * DAY);
        assert!(old.is_dir());
        age(&old, 8 * DAY);
        drop(store.npm_downloads(&[]).unwrap());
        remove_stale(&store, 7 * DAY);
        assert!(!old.exists());
    }

    #[test]
    fn a_session_renewed_during_the_cleanup_goes_back() {
        let (_folder, root) = root();
        let store = at(&root);
        let session = session(&assemble(&store, &[small("tools")]).unwrap());
        let before = tree(&session);
        let name = session.file_name().unwrap().to_str().unwrap();
        // The cleanup found it old, and a session renewed it before the move.
        remove_session(store.sessions(), name, 7 * DAY);
        assert_eq!(tree(&session), before);
        assert_eq!(sessions(&root), [name]);

        age(&session, 8 * DAY);
        remove_session(store.sessions(), name, 7 * DAY);
        assert!(sessions(&root).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn the_cleanup_does_not_enter_a_linked_store() {
        for linked in ["sessions", ""] {
            let (folder, root) = root();
            let session = session(&assemble(&at(&root), &[small("tools")]).unwrap());
            age(&session, 30 * DAY);
            let place = if linked.is_empty() {
                root.clone()
            } else {
                root.join(linked)
            };
            let outside = folder.path().join("outside");
            fs::rename(&place, &outside).unwrap();
            symlink(&outside, &place).unwrap();
            remove_stale(&at(&root), DAY);
            assert!(session.exists(), "{linked}");
        }
    }
}
