//! Discovery and local approvals are separate. The sources and what they offer belong to this computer, in
//! `PluginStore::market`, and what was approved is in the default or in the project, with its files.
//! A repository only refers to IDs. Neither project files nor the webview supply executable packages or
//! download URLs.
use super::offers::{self, offers};
use super::plugins::commands::{blocking, describe, resolve_scope, AgentSetup};
use super::plugins::{
    clean, download::{self, get, is_commit, tree},
    read_package, Approval, Content, Current, McpSpec, Package, PackageFile, PackageKind, Place,
    PluginStore, Scope, SetupScope,
};
use super::shadcn_cli::refuse;
use crate::error::{AppError, AppResult};
use crate::ManagedAppState;
use futures_util::{stream, StreamExt};
use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use tauri::State;

const SHADCN: &str = "shadcn-ui/ui";
const VERCEL: &str = "vercel-labs/agent-skills";
const ANTHROPIC: &str = "anthropics/skills";
const MCP: &str = "modelcontextprotocol/servers";
const UPSTASH: &str = "upstash/context7";
const SOURCES: [(&str, &str); 5] = [
    (SHADCN, "shadcn/ui"),
    (VERCEL, "Vercel"),
    (ANTHROPIC, "Anthropic"),
    (MCP, "Model Context Protocol"),
    (UPSTASH, "Upstash"),
];

fn repository(input: &str) -> Option<String> {
    let raw = input.trim().trim_end_matches('/');
    let name = raw.strip_prefix("https://github.com/").unwrap_or(raw);
    let name = name.strip_suffix(".git").unwrap_or(name);
    let (owner, repo) = name.split_once('/')?;
    if owner.is_empty()
        || owner.len() > 39
        || !owner
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        || owner.starts_with('-')
        || owner.ends_with('-')
        || repo.is_empty()
        || repo.len() > 100
        || repo.starts_with('.')
        || repo.ends_with('.')
        || !repo
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._".contains(&c))
    {
        return None;
    }
    Some(name.to_ascii_lowercase())
}

fn custom(id: &str) -> bool {
    repository(id).as_deref() == Some(id) && !SOURCES.iter().any(|s| s.0 == id)
}

fn mcp_id(package: &str) -> Option<String> {
    let name = if let Some(scoped) = package.strip_prefix('@') {
        let (scope, name) = scoped.split_once('/')?;
        if !slug(scope) {
            return None;
        }
        if name == "mcp" {
            let id = format!("{scope}-mcp");
            return slug(&id).then_some(id);
        }
        name
    } else {
        package
    };
    (slug(name) && package.split(['-', '/', '@']).any(|s| s == "mcp")).then(|| name.to_owned())
}

fn invalid() -> AppError {
    download::failed()
}

/// The source has another version or package under the name that the person read.
fn changed() -> AppError {
    AppError::InvalidInput("Este recurso mudou em Explorar. Confira o conteúdo de novo.".into())
}

fn slug(name: &str) -> bool {
    // The limit of the name of a package, which is what an approval saves.
    (1..=64).contains(&name.len())
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

pub(super) fn version(value: &str) -> bool {
    value.len() < 40
        && value.split('.').count() == 3
        && value
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|c| c.is_ascii_digit()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct Entry {
    pub id: String,
    pub source: String,
    pub version: String,
    pub summary: String,
    folder: String,
    #[serde(default)]
    npm: Option<String>,
}

impl Entry {
    pub fn is_server(&self) -> bool {
        self.source == MCP || self.npm.is_some()
    }

    pub fn package(&self) -> String {
        if let Some(name) = &self.npm {
            return format!("{name}@{}", self.version);
        }
        format!("@modelcontextprotocol/server-{}@{}", self.id, self.version)
    }

    fn docs(&self) -> String {
        let root = format!("https://github.com/{}", self.source);
        if self.npm.is_some() {
            root
        } else if self.is_server() {
            format!("{root}/tree/main/src/{}", self.folder)
        } else {
            format!("{root}/tree/{}/skills/{}", self.version, self.folder)
        }
    }

    fn valid(&self) -> bool {
        if !slug(&self.id) || !slug(&self.folder) || self.summary.len() > 3200 {
            return false;
        }
        if self.is_server() {
            let valid_package = match &self.npm {
                Some(name) => {
                    custom(&self.source) && mcp_id(name).as_deref() == Some(self.id.as_str())
                }
                None => self.source == MCP,
            };
            return valid_package
                && version(&self.version)
                && !matches!(self.id.as_str(), "braid" | "chrome-devtools" | "filesystem")
                && !offers::is_reserved(&self.id, true);
        }
        (matches!(self.source.as_str(), SHADCN | VERCEL | ANTHROPIC) || custom(&self.source))
            && is_commit(&self.version)
            && !offers::is_reserved(&self.id, false)
    }
}

/// An approval with its saved files, under the rules of an offer again: the saved data does not prove that they
/// were followed. `None` for what does not come from here, such as plugins and the skills of the app itself.
fn approved(key: &str, approval: &Approval, store: &PluginStore) -> Option<Entry> {
    let kind = match key.split_once(':')?.0 {
        "skill" => PackageKind::Skill,
        "mcp" => PackageKind::Mcp,
        _ => return None,
    };
    let saved = read_saved(store, kind, approval)?;
    (saved.key() == key).then(|| entry(approval, &saved))?
}

/// Whether what was approved can still go to an agent. Plugins are not judged here.
pub(super) fn accepts(approval: &Approval, saved: &Package) -> bool {
    entry(approval, saved).is_some() || offers::is_offered(approval, saved)
}

/// Every source with this form is a public repository.
pub(super) fn is_public(source: &str) -> bool {
    repository(source).as_deref() == Some(source)
}

fn entry(approval: &Approval, saved: &Package) -> Option<Entry> {
    let id = &saved.name;
    let package = match saved.kind {
        PackageKind::Mcp => Some(npm_package(saved)?),
        PackageKind::Skill => None,
        _ => return None,
    };
    let entry = Entry {
        id: id.to_owned(),
        source: approval.source.clone(),
        version: approval.version.clone(),
        summary: String::new(),
        folder: id.to_owned(),
        // The packages of this source are named after their id.
        npm: package
            .filter(|_| approval.source != MCP)
            .and_then(|package| package.rsplit_once('@'))
            .map(|(name, _)| name.to_owned()),
    };
    let same = match package {
        Some(package) => entry.is_server() && entry.package() == package,
        None => !entry.is_server(),
    };
    (same && entry.valid()).then(|| Entry { summary: saved.summary.clone(), ..entry })
}

/// `market.json`. Only names what can be approved, so losing it approves nothing.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Catalog {
    #[serde(deserialize_with = "readable")]
    added: Vec<String>,
    #[serde(deserialize_with = "readable")]
    preview: Vec<Entry>,
    #[serde(deserialize_with = "readable")]
    disabled: Vec<String>,
    #[serde(deserialize_with = "readable")]
    cached: Vec<Entry>,
}

/// Drops the entries that this version of the app cannot read, and not the whole list with them.
fn readable<'de, D: Deserializer<'de>, T: DeserializeOwned>(list: D) -> Result<Vec<T>, D::Error> {
    let entries = Vec::<Value>::deserialize(list)?;
    Ok(entries.into_iter().filter_map(|entry| serde_json::from_value(entry).ok()).collect())
}

impl Catalog {
    /// Drops what this version of the app does not accept.
    pub fn checked(mut self) -> Self {
        self.added.retain(|id| custom(id));
        self.preview.retain(Entry::valid);
        self.cached.retain(Entry::valid);
        self
    }

    fn ids(&self) -> impl Iterator<Item = &str> {
        SOURCES
            .iter()
            .map(|s| s.0)
            .chain(self.added.iter().map(String::as_str))
    }

    pub(super) fn enabled(&self, source: &str) -> bool {
        self.ids().any(|id| id == source) && !self.disabled.iter().any(|id| id == source)
    }

    /// An offer of a source that is on, as the person saw it.
    fn offer(&self, source: &str, id: &str, version: &str, package: Option<&str>) -> AppResult<&Entry> {
        let mut same = self.cached.iter().filter(|e| e.source == source && e.id == id).peekable();
        if !self.enabled(source) || same.peek().is_none() {
            return Err(invalid());
        }
        let is_seen = |e: &&Entry| {
            e.version == version && e.is_server().then(|| e.package()).as_deref() == package
        };
        same.find(is_seen).ok_or_else(changed)
    }

    /// `approved` is by package key. One whose files changed counts as not approved.
    pub(super) fn view(
        self,
        is_active: &dyn Fn(&str) -> bool,
        approved: &BTreeMap<String, Approval>,
        store: &PluginStore,
    ) -> Market {
        let sources: Vec<_> = self
            .ids()
            .map(|id| Source {
                id: id.into(),
                name: SOURCES
                    .iter()
                    .find(|s| s.0 == id)
                    .map(|s| s.1)
                    .unwrap_or_else(|| id.split_once('/').unwrap().1)
                    .into(),
                enabled: self.enabled(id),
                custom: self.added.iter().any(|s| s == id),
            })
            .collect();
        // One that is hidden still owns its ID.
        let mut occupied = HashSet::new();
        let mut items = Vec::new();
        for (key, approval) in approved {
            let Some(item) = self.approved(key, approval, store) else {
                continue;
            };
            occupied.insert((item.server, item.id.clone()));
            let active = is_active(key);
            if active || self.enabled(&item.source) {
                items.push(Item { active, ..item });
            }
        }
        for entry in self.cached.iter().filter(|e| self.enabled(&e.source)) {
            let server = entry.is_server();
            if occupied.insert((server, entry.id.clone())) {
                items.push(Item {
                    id: entry.id.clone(),
                    source: entry.source.clone(),
                    version: entry.version.clone(),
                    summary: clean(&entry.summary, 600),
                    package: server.then(|| entry.package()),
                    docs: entry.docs(),
                    audit: None,
                    warning: None,
                    server,
                    pinned: false,
                    active: false,
                });
            }
        }
        Market { sources, items, damaged: false }
    }

    /// `view` with what the app itself offers, except the plugin that is always there.
    pub(super) fn view_all(
        self,
        is_active: &dyn Fn(&str) -> bool,
        approved: &BTreeMap<String, Approval>,
        store: &PluginStore,
    ) -> Market {
        let own: Vec<_> = offers().filter(|it| self.enabled(&it.source)).collect();
        let mut market = self.view(is_active, approved, store);
        for mut item in own {
            let key = format!("{}:{}", if item.server { "mcp" } else { "skill" }, item.id);
            item.active = is_active(&key);
            if let Some(approval) = approved.get(&key) {
                item.pinned = is_offer_approved(&item, approval, store);
            }
            market.items.push(item);
        }
        market
    }

    fn approved(&self, key: &str, approval: &Approval, store: &PluginStore) -> Option<Item> {
        let entry = approved(key, approval, store)?;
        let server = entry.is_server();
        // Only the offer knows the folder, and the source may not list it anymore.
        let offer = self.cached.iter().find(|e| {
            e.source == entry.source && e.id == entry.id && e.is_server() == server
        });
        let docs = match offer {
            Some(offer) => Entry { version: entry.version.clone(), ..offer.clone() }.docs(),
            None if server => format!("https://github.com/{}", entry.source),
            None => format!("https://github.com/{}/tree/{}", entry.source, entry.version),
        };
        Some(Item {
            package: server.then(|| entry.package()),
            id: entry.id,
            source: entry.source,
            version: entry.version,
            summary: entry.summary,
            docs,
            audit: None,
            warning: None,
            server,
            pinned: true,
            active: false,
        })
    }

    /// What was found in each source. One that the person turned off or removed meanwhile stays like that.
    /// Answers the sources that failed, which keep the last catalog.
    fn merge(&mut self, found: Vec<(String, Option<Vec<Entry>>)>) -> Vec<String> {
        let mut failed = Vec::new();
        for (id, entries) in found {
            if !self.enabled(&id) {
                continue;
            }
            if let Some(entries) = entries {
                self.cached.retain(|entry| entry.source != id);
                self.cached.extend(entries);
            } else {
                failed.push(id);
            }
        }
        failed
    }

    fn enable_only(&mut self, enabled: &[String]) -> AppResult<()> {
        if enabled.iter().any(|id| !self.ids().any(|s| s == id)) {
            return Err(invalid());
        }
        self.disabled = self
            .ids()
            .filter(|id| !enabled.iter().any(|s| s == id))
            .map(str::to_owned)
            .collect();
        Ok(())
    }

    #[cfg(test)]
    pub fn trust(&mut self, source: &str) -> AppResult<()> {
        self.preview = vec![tests::skill(source, "lint")];
        self.change_source(source.into(), true)
    }

    #[cfg(test)]
    pub fn untrust(&mut self, source: &str) -> AppResult<()> {
        self.change_source(source.into(), false)
    }

    #[cfg(test)]
    pub fn offers(&self, source: &str, id: &str) -> bool {
        self.cached.iter().any(|entry| entry.source == source && entry.id == id)
    }
}

fn is_offer_approved(item: &Item, approval: &Approval, store: &PluginStore) -> bool {
    let kind = if item.server { PackageKind::Mcp } else { PackageKind::Skill };
    let saved = read_saved(store, kind, approval);
    saved.is_some_and(|saved| offers::is_offered(approval, &saved))
}

#[derive(Debug, Serialize)]
pub(crate) struct Market {
    sources: Vec<Source>,
    items: Vec<Item>,
    /// The file with the sources of the person cannot be read, and the next change starts another one.
    pub(super) damaged: bool,
}

#[derive(Debug, Serialize)]
struct Source {
    id: String,
    name: String,
    custom: bool,
    enabled: bool,
}

#[derive(Debug, Serialize)]
pub(super) struct Item {
    pub id: String,
    pub source: String,
    /// Commit of a skill, or version of a package.
    pub version: String,
    pub summary: String,
    /// Of a server, with the exact version.
    pub package: Option<String>,
    pub docs: String,
    /// Security reports, of what the app offers.
    pub audit: Option<String>,
    pub warning: Option<String>,
    pub server: bool,
    /// Approved, with the saved files intact.
    pub pinned: bool,
    pub active: bool,
}

fn field<'a>(body: &'a str, name: &str) -> Option<&'a str> {
    let mut lines = body.lines();
    if lines.next()? != "---" {
        return None;
    }
    lines
        .take_while(|line| *line != "---")
        .find_map(|line| line.strip_prefix(name))
        .map(|value| value.trim().trim_matches(['"', '\'']))
}

async fn npm(
    client: &reqwest::Client,
    name: &str,
    release: &str,
    origin: Option<&str>,
) -> Option<(String, String)> {
    let url = format!(
        "https://registry.npmjs.org/{}/{release}",
        name.replace('/', "%2f")
    );
    let data: Value = serde_json::from_slice(&get(client, url, 512 * 1024).await?).ok()?;
    let published = data["version"].as_str()?;
    if data["name"] != name
        || !version(published)
        || (release != "latest" && published != release)
        || !data["bin"]
            .as_object()
            .is_some_and(|bin| bin.len() == 1 && bin.values().all(Value::is_string))
    {
        return None;
    }
    if let Some(origin) = origin {
        let repo = data["repository"]["url"]
            .as_str()
            .or_else(|| data["repository"].as_str())?;
        let repo = repo.strip_prefix("git+").unwrap_or(repo);
        if !repo.starts_with("https://github.com/") || repository(repo).as_deref() != Some(origin) {
            return None;
        }
    }
    Some((
        published.to_owned(),
        data["description"]
            .as_str()
            .unwrap_or(name)
            .chars()
            .take(600)
            .collect(),
    ))
}

async fn resource(
    client: &reqwest::Client,
    source: &str,
    revision: &str,
    path: &str,
) -> Option<Entry> {
    let folder = if path == "package.json" {
        "root"
    } else {
        path.split('/').nth(1)?
    };
    let mut package = None;
    let url = format!("https://raw.githubusercontent.com/{source}/{revision}/{path}");
    let body = String::from_utf8(get(client, url, 512 * 1024).await?).ok()?;
    let (id, release, summary) = if path.ends_with("package.json") {
        let data: Value = serde_json::from_str(&body).ok()?;
        let name = data["name"].as_str()?;
        let id = if source == MCP {
            name.strip_prefix("@modelcontextprotocol/server-")?
                .to_owned()
        } else {
            package = Some(name.to_owned());
            mcp_id(name)?
        };
        let release = if source == MCP {
            data["version"].as_str()?
        } else {
            "latest"
        };
        if !slug(&id) || (source == MCP && !version(release)) {
            return None;
        }
        let (published, description) =
            npm(client, name, release, package.as_ref().map(|_| source)).await?;
        (id, published, description)
    } else {
        let id = field(&body, "name:")?;
        let text = field(&body, "description:")
            .filter(|s| s.len() > 2)
            .unwrap_or(id);
        (
            id.to_owned(),
            revision.to_owned(),
            text.chars().take(600).collect(),
        )
    };
    let entry = Entry {
        id,
        version: release,
        summary,
        source: source.into(),
        folder: folder.into(),
        npm: package,
    };
    entry.valid().then_some(entry)
}

async fn discover(client: &reqwest::Client, source: &str) -> Option<Vec<Entry>> {
    if source == UPSTASH {
        let (name, release) = offers::SERVERS
            .iter()
            .find(|s| s.id == "context7")?
            .package
            .rsplit_once('@')?;
        npm(client, name, release, None).await?;
        return Some(vec![]);
    }
    let data = tree(client, source, "HEAD").await?;
    let revision = data["sha"].as_str()?;
    let paths: Vec<_> = data["tree"]
        .as_array()?
        .iter()
        .filter_map(|node| {
            let path = node["path"].as_str()?;
            if custom(source) && path == "package.json" {
                return Some(path.to_owned());
            }
            let parts: Vec<_> = path.split('/').collect();
            if parts.len() != 3 || !slug(parts[1]) {
                return None;
            }
            let wanted = if custom(source) && parts[2] == "package.json" {
                matches!(parts[0], "src" | "packages")
            } else if source == MCP {
                parts[0] == "src"
                    && parts[2] == "package.json"
                    && !matches!(parts[1], "filesystem" | "sequentialthinking")
            } else {
                parts[0] == "skills"
                    && parts[2] == "SKILL.md"
                    && !offers::has_folder(source, parts[1])
            };
            wanted.then(|| path.to_owned())
        })
        .take(80)
        .collect();
    let mut entries = stream::iter(paths)
        .map(|path| async move { resource(client, source, revision, &path).await })
        .buffer_unordered(6)
        .filter_map(std::future::ready)
        .collect::<Vec<_>>()
        .await;
    entries.sort_by(|a, b| a.id.cmp(&b.id));
    (!entries.is_empty()).then_some(entries)
}

/// Answers the sources that failed.
#[tauri::command]
pub async fn refresh_marketplace(state: State<'_, ManagedAppState>) -> AppResult<Vec<String>> {
    let store = state.plugins()?;
    let catalog = store.market()?;
    let client = download::client()?;
    let selected: Vec<_> = catalog
        .ids()
        .filter(|id| catalog.enabled(id))
        .map(str::to_owned)
        .collect();
    let results = stream::iter(selected)
        .map(|id| {
            let client = &client;
            async move {
                let items = discover(client, &id).await;
                (id, items)
            }
        })
        .buffered(3)
        .collect::<Vec<_>>()
        .await;
    store.update_market(|catalog| Ok(catalog.merge(results)))
}

#[tauri::command]
pub async fn set_marketplace_sources(
    enabled: Vec<String>,
    state: State<'_, ManagedAppState>,
) -> AppResult<()> {
    let _turn = state.reserve_turn()?;
    state
        .plugins()?
        .update_market(|catalog| catalog.enable_only(&enabled))
}

#[derive(Serialize)]
pub struct Preview {
    source: String,
    skills: Vec<String>,
    servers: Vec<String>,
}

#[tauri::command]
pub async fn preview_marketplace_source(
    input: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<Preview> {
    let store = state.plugins()?;
    let source = repository(&input).ok_or_else(|| {
        AppError::InvalidInput(
            "Informe um repositório público no formato autor/repositório ou um link do GitHub."
                .into(),
        )
    })?;
    if store.market()?.ids().any(|s| s == source) {
        return refuse("Esta fonte já está cadastrada neste computador.");
    }
    let entries = discover(&download::client()?, &source).await.ok_or_else(|| {
        AppError::InvalidInput(
            "Não foi possível localizar recursos compatíveis. Confira o repositório público e a conexão.".into(),
        )
    })?;
    let mut preview = Preview {
        source,
        skills: vec![],
        servers: vec![],
    };
    for item in &entries {
        if item.is_server() {
            preview.servers.push(item.package());
        } else {
            preview.skills.push(item.id.clone());
        }
    }
    // The webview can only confirm the selection discovered here.
    store.update_market(|catalog| {
        catalog.preview = entries;
        Ok(())
    })?;
    Ok(preview)
}

impl Catalog {
    fn change_source(&mut self, source: String, add: bool) -> AppResult<()> {
        if !custom(&source) || self.added.contains(&source) == add {
            return Err(invalid());
        }
        if add {
            if self.preview.is_empty()
                || !self
                    .preview
                    .iter()
                    .all(|item| item.source == source && item.valid())
            {
                return Err(invalid());
            }
            self.cached.append(&mut self.preview);
            self.added.push(source);
        } else {
            self.added.retain(|s| s != &source);
            self.cached.retain(|e| e.source != source);
            self.disabled.retain(|s| s != &source);
            self.preview.retain(|e| e.source != source);
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn change_marketplace_source(
    source: String,
    add: bool,
    state: State<'_, ManagedAppState>,
) -> AppResult<()> {
    let _turn = state.reserve_turn()?;
    state
        .plugins()?
        .update_market(|catalog| catalog.change_source(source, add))
}

/// The UI confirms an identity already discovered here. The default or the project keeps this exact commit or
/// npm version, even if the remote marketplace has changed.
#[tauri::command]
pub(crate) async fn approve_marketplace_item(
    source: String,
    id: String,
    version: String,
    package: Option<String>,
    scope: SetupScope,
    state: State<'_, ManagedAppState>,
) -> AppResult<AgentSetup> {
    approve_item(&state, source, id, version, package, scope).await
}

pub(super) async fn approve_item(
    state: &ManagedAppState,
    source: String,
    id: String,
    version: String,
    package: Option<String>,
    asked: SetupScope,
) -> AppResult<AgentSetup> {
    let _turn = state.reserve_turn()?;
    let (current, scope) = {
        let ws = state.workspace.lock();
        (Current::of(&ws), resolve_scope(&ws, asked.clone())?)
    };
    let store = state.plugins()?;
    current.require_connected(&store, &scope)?;
    let is_enabled = || Ok::<_, AppError>(store.market()?.enabled(&source));
    if !is_enabled()? {
        return Err(invalid());
    }
    // One of the app is known by its name, so that another version of it is not looked up in the sources.
    let is_own = |it: (&str, &str)| it == (&*source, &*id);
    let own_server = offers::SERVERS.iter().find(|it| is_own((it.source, it.id)));
    let own_skill = offers::SKILLS.iter().find(|it| is_own((it.source, it.id)));
    let own = own_server.map(|it| (it.version(), Some(it.package)));
    if own.or(own_skill.map(|it| (it.commit, None))).is_some_and(|own| own != (&*version, package.as_deref())) {
        return Err(changed());
    }
    let found = if let Some(it) = own_server {
        server(it.id, it.source, it.package, it.summary)?
    } else if let Some(it) = own_skill {
        skill(it.id, it.source, it.commit, Some(it.hash), fetch(it.source, it.commit, it.folder).await?)?
    } else {
        let entry = store.market()?.offer(&source, &id, &version, package.as_deref())?.clone();
        match entry.is_server() {
            true => server(&id, &source, &entry.package(), &entry.summary)?,
            false => skill(&id, &source, &version, None, fetch(&source, &version, &entry.folder).await?)?,
        }
    };
    // The source may have been turned off or removed meanwhile.
    if !is_enabled()? {
        return Err(invalid());
    }
    approve(state, current, scope, found).await?;
    describe(state, asked).await
}

async fn fetch(source: &str, commit: &str, folder: &str) -> AppResult<Vec<PackageFile>> {
    download::package(&download::client()?, source, commit, &format!("skills/{folder}")).await
}

/// What is about to be approved. The approval still has no digest.
struct Reviewed {
    package: Package,
    files: Vec<PackageFile>,
    approval: Approval,
}

impl Reviewed {
    fn new(kind: PackageKind, mut files: Vec<PackageFile>, entry: Option<Value>) -> AppResult<Self> {
        let package = read_package(kind, &mut files, entry.as_ref())?;
        let on = package.items.iter().map(|item| item.id.clone()).collect();
        Ok(Self { package, files, approval: Approval { on, ..Default::default() } })
    }

    fn from(mut self, source: &str, version: &str) -> Self {
        (self.approval.source, self.approval.version) = (source.into(), version.into());
        self
    }

    fn save(self, place: Place, scope: &Scope) -> AppResult<()> {
        let digest = place.store.save_files(&self.files)?;
        place.approve(scope, &self.package.key(), Approval { digest, ..self.approval })
    }
}

/// `files` came from `source` at that commit. They must have the skill that was offered and, for the ones of
/// the app, what was read before.
fn skill(
    id: &str,
    source: &str,
    commit: &str,
    hash: Option<&str>,
    files: Vec<PackageFile>,
) -> AppResult<Reviewed> {
    if hash.is_some_and(|hash| offers::digest(&files) != hash) {
        return refuse("A skill baixada não corresponde à versão conferida pelo Braid. Nada foi instalado.");
    }
    let found = Reviewed::new(PackageKind::Skill, files, None)?;
    if found.package.name != id {
        return refuse("A skill baixada não é a que foi oferecida. Em Explorar, use Atualizar online e tente novamente.");
    }
    Ok(found.from(source, commit))
}

/// `package` is a name of npm with its exact version. Nothing is downloaded: `npx` does it in a session.
fn server(id: &str, source: &str, package: &str, summary: &str) -> AppResult<Reviewed> {
    let servers = serde_json::json!({
        "mcpServers": { id: { "command": "npx", "args": ["--yes", package] } }
    });
    let files = vec![PackageFile {
        path: ".mcp.json".into(),
        bytes: servers.to_string().into(),
        executable: false,
    }];
    let entry = serde_json::json!({ "description": summary });
    let version = package.rsplit_once('@').map_or("", |(_, version)| version);
    Ok(Reviewed::new(PackageKind::Mcp, files, Some(entry))?.from(source, version))
}

/// The npm package of a server saved from here.
pub(super) fn npm_package(package: &Package) -> Option<&str> {
    let [item] = &package.items[..] else { return None };
    match &item.content {
        Content::Mcp(McpSpec::Local { command, args, .. }) if command == "npx" => match &args[..] {
            [yes, package] if yes == "--yes" => Some(package),
            _ => None,
        },
        _ => None,
    }
}

/// What was approved, only if the saved files are still the same.
fn read_saved(store: &PluginStore, kind: PackageKind, approval: &Approval) -> Option<Package> {
    let mut files = store.load_files(&approval.digest).ok()?;
    read_package(kind, &mut files, None).ok()
}

/// Approves for the project and the profile that the person saw, after the download.
async fn approve(
    state: &ManagedAppState,
    before: Current,
    scope: Scope,
    found: Reviewed,
) -> AppResult<()> {
    let now = Current::of(&state.workspace.lock());
    if matches!(scope, Scope::Project(_)) && (now.repo != before.repo || now.profile != before.profile) {
        return refuse("O projeto ou o Design System mudou. Confira o recurso e tente novamente.");
    }
    let (store, workspace) = (state.plugins()?, state.workspace.clone());
    blocking(move || {
        // The choice may have changed since the download started, and the approval does not depend on it.
        found.save(Place { workspace: &workspace, store: &store, current: &now }, &scope)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::super::plugins::{self, commands::tests::{file, tree as files_in}, NamedServer};
    use super::*;
    use crate::acp::protocol::{AcpHarnessConfig, AgentProvider};
    use crate::workspace::WorkspaceState;
    use std::fs;
    use std::path::PathBuf;

    const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";

    pub(super) fn skill(source: &str, id: &str) -> Entry {
        Entry {
            id: id.into(),
            source: source.into(),
            version: COMMIT.into(),
            summary: String::new(),
            folder: id.into(),
            npm: None,
        }
    }

    fn memory() -> Entry {
        Entry { version: "2.2.4".into(), ..skill(MCP, "memory") }
    }

    fn chosen(servers: &[&str]) -> plugins::Choice {
        let named = |id: &&str| (format!("mcp:{id}"), Vec::new());
        plugins::Choice { packages: servers.iter().map(named).collect() }
    }

    const NONE: &dyn Fn(&str) -> bool = &|_| false;

    /// A repository with a skill of its own, and an app data folder apart from it.
    struct Project {
        _folder: tempfile::TempDir,
        repo: PathBuf,
        store: PluginStore,
    }

    impl Project {
        fn new() -> Self {
            let folder = tempfile::tempdir().unwrap();
            let root = folder.path().canonicalize().unwrap();
            let repo = root.join("repo");
            fs::create_dir_all(repo.join(".agents/skills/lint")).unwrap();
            fs::write(repo.join(".agents/skills/lint/SKILL.md"), "of the project").unwrap();
            Self { store: PluginStore::in_data(&root), _folder: folder, repo }
        }

        fn open(&self, profile: &str) -> WorkspaceState {
            let mut ws = WorkspaceState::empty();
            ws.target_repo_path = Some(self.repo.clone());
            ws.design_systems.set_active(profile).unwrap();
            ws
        }

        /// The project follows the default in both profiles of shadcn/ui.
        fn connected() -> Self {
            let project = Self::new();
            for profile in ["shadcn-ui", "shadcn-base-ui"] {
                project.store.update_project(&project.repo, |state| {
                    state.connected.insert((profile.into(), "shadcn".into()));
                    Ok(())
                }).unwrap();
            }
            project
        }

        fn state(&self, ws: WorkspaceState) -> ManagedAppState {
            ManagedAppState::for_tests(ws, Some(self.store.clone()))
        }

        /// The state after it, with the choice that it wrote in the repository.
        async fn approve(&self, profile: &str, scope: Scope, found: Reviewed) -> AppResult<ManagedAppState> {
            let state = self.state(self.open(profile));
            let current = Current::of(&state.workspace.lock());
            super::approve(&state, current, scope, found).await.map(|()| state)
        }

        fn scope(&self) -> Scope {
            Scope::Project(self.repo.clone())
        }

        fn approved(&self) -> BTreeMap<String, Approval> {
            self.store.project(&self.repo).unwrap().packages.remove("shadcn-ui").unwrap_or_default()
        }
    }

    async fn market(state: &ManagedAppState) -> Value {
        let setup = describe(state, SetupScope::Project).await.unwrap();
        serde_json::to_value(setup).unwrap()["market"].take()
    }

    fn pinned(market: &Value, id: &str) -> bool {
        market["items"].as_array().unwrap().iter().any(|it| it["id"] == id && it["pinned"] == true)
    }

    fn lint() -> Vec<PackageFile> {
        vec![
            file("SKILL.md", "---\nname: lint\ndescription: Confere o código.\n---\n# Lint\n"),
            file("rules/a.md", "rule"),
        ]
    }

    fn lint_from(source: &str) -> Reviewed {
        super::skill("lint", source, COMMIT, None, lint()).unwrap()
    }

    fn server_of(item: &Entry) -> Reviewed {
        server(&item.id, &item.source, &item.package(), &item.summary).unwrap()
    }

    /// What `memory` leaves in the app data.
    async fn approve_memory(project: &Project) -> BTreeMap<String, Approval> {
        project.approve("shadcn-ui", project.scope(), server_of(&memory())).await.unwrap();
        let mut approved = project.approved();
        approved.retain(|key, _| key == "mcp:memory");
        approved
    }

    #[tokio::test]
    async fn disabled_sources_hide_offers_but_keep_active_pins() {
        let project = Project::connected();
        let mut item = memory();
        assert!(item.valid());
        let approved = approve_memory(&project).await;
        let disabled = || Catalog {
            disabled: vec![MCP.into()],
            cached: vec![item.clone()],
            ..Default::default()
        };
        let view = disabled().view(&|key| key == "mcp:memory", &approved, &project.store);
        assert_eq!(view.items.len(), 1);
        assert!(view.items[0].id == "memory" && view.items[0].pinned && view.items[0].active);
        assert!(!view.sources.iter().find(|s| s.id == MCP).unwrap().enabled);
        let view = disabled().view(NONE, &approved, &project.store);
        assert!(view.items.is_empty(), "approved, but not in use");
        let view = disabled().view(&|key| key == "mcp:memory", &BTreeMap::new(), &project.store);
        assert!(view.items.is_empty());
        item.version = "latest".into();
        assert!(!item.valid());
        item.source = "invalid/../source".into();
        item.version = "a".repeat(40);
        assert!(!item.valid());
        item.source = ANTHROPIC.into();
        item.id = "../bad".into();
        assert!(!item.valid());
    }

    #[tokio::test]
    async fn an_approved_version_stays_when_the_source_offers_another_or_goes_away() {
        let project = Project::connected();
        let approved = approve_memory(&project).await;
        let newer = Entry { version: "2.3.0".into(), ..memory() };
        for (cached, docs) in [
            (vec![newer], "https://github.com/modelcontextprotocol/servers/tree/main/src/memory"),
            (vec![], "https://github.com/modelcontextprotocol/servers"),
        ] {
            let catalog = Catalog { cached, ..Default::default() };
            let items = catalog.view(NONE, &approved, &project.store).items;
            let [item] = &items[..] else { panic!("one item") };
            assert_eq!(item.package.as_deref(), Some("@modelcontextprotocol/server-memory@2.2.4"));
            assert_eq!((&*item.version, &*item.docs, item.pinned), ("2.2.4", docs, true));
        }
    }

    #[tokio::test]
    async fn an_offer_is_approved_where_the_person_chose() {
        let project = Project::new();
        let (store, before) = (&project.store, files_in(&project.repo));
        store.update_market(|catalog| {
            catalog.cached = vec![memory()];
            Ok(())
        }).unwrap();
        let approve = |state: ManagedAppState, version: &'static str, scope: SetupScope| async move {
            let package = format!("@modelcontextprotocol/server-memory@{version}");
            let done = approve_item(&state, MCP.into(), "memory".into(), version.into(), Some(package), scope).await;
            done.map(|setup| serde_json::to_value(setup).unwrap()["market"].take())
        };
        let in_default = || store.default_set("shadcn").unwrap().packages.contains_key("mcp:memory");
        let default = |key: &str| SetupScope::Default { key: key.into() };
        let open = || project.state(project.open("shadcn-ui"));

        // A project that does not follow its default, one that is not open, and a default of no profile.
        let error = approve(open(), "2.2.4", SetupScope::Project).await.unwrap_err().to_string();
        assert!(error.contains("Use o padrão do shadcn/ui para instalar."), "{error}");
        assert!(approve(open(), "2.2.4", default("unknown")).await.is_err());
        let empty = || project.state(WorkspaceState::empty());
        assert!(approve(empty(), "2.2.4", SetupScope::Project).await.is_err());
        assert!(project.approved().is_empty() && !in_default());

        let market = approve(empty(), "2.2.4", default("shadcn")).await.unwrap();
        assert!(pinned(&market, "memory"));
        assert!(project.approved().is_empty() && in_default());
        store.update_default("shadcn", |set| {
            set.packages.remove("mcp:memory");
            Ok(())
        }).unwrap();

        plugins::connect_created(store, project.open("shadcn-ui"));
        // What was not offered, and an agent at work.
        assert!(approve(open(), "2.2.5", SetupScope::Project).await.is_err());
        let busy = open();
        let turn = busy.reserve_turn().unwrap();
        let package = Some(memory().package());
        let refused = approve_item(&busy, MCP.into(), "memory".into(), "2.2.4".into(), package, SetupScope::Project);
        assert!(refused.await.is_err());
        drop(turn);
        assert!(project.approved().is_empty());
        let market = approve(open(), "2.2.4", SetupScope::Project).await.unwrap();
        assert!(pinned(&market, "memory"));
        assert!(project.approved().contains_key("mcp:memory") && !in_default());
        // The choice of the project names it, and nothing else.
        let added: Vec<_> = files_in(&project.repo).into_iter().filter(|it| !before.contains(it)).collect();
        let text = String::from_utf8(added.iter().filter_map(|it| it.1.clone()).flatten().collect()).unwrap();
        assert!(text.contains("mcp:memory") && !text.contains("2.2.4"), "{text}");
        assert!(added.iter().all(|(path, _)| path.starts_with(project.repo.join(".braid"))));
    }

    /// The person may open another project while a skill is on its way.
    #[tokio::test]
    async fn an_approval_is_only_for_the_project_and_the_profile_that_the_person_saw() {
        let project = Project::connected();
        let other = project.repo.with_file_name("other");
        fs::create_dir(&other).unwrap();
        let elsewhere = || {
            let mut ws = project.open("shadcn-ui");
            ws.target_repo_path = Some(other.clone());
            ws
        };
        let seen = || Current::of(&project.open("shadcn-ui"));
        for (now, changed) in [
            (elsewhere(), true),
            (project.open("shadcn-base-ui"), true),
            (project.open("shadcn-ui"), false),
        ] {
            let state = project.state(now);
            let result = super::approve(&state, seen(), project.scope(), lint_from("team/tools")).await;
            if changed {
                let error = result.unwrap_err().to_string();
                assert!(error.contains("mudou"), "{error}");
                assert!(store_is_empty(&project));
            } else {
                result.unwrap();
                assert!(project.approved().contains_key("skill:lint"));
            }
        }
        // A default does not depend on what is open.
        let state = project.state(elsewhere());
        super::approve(&state, seen(), Scope::Default("shadcn".into()), lint_from("team/tools")).await.unwrap();
        assert!(project.store.default_set("shadcn").unwrap().packages.contains_key("skill:lint"));
        assert!(project.store.project(&other).unwrap().packages.is_empty());
        assert_eq!(files_in(&other).len(), 1);
    }

    fn store_is_empty(project: &Project) -> bool {
        project.store.project(&project.repo).unwrap().packages.is_empty()
    }

    #[test]
    fn a_download_that_is_not_the_reviewed_one_is_refused() {
        let reviewed = offers::digest(&lint());
        let mut changed = lint();
        changed[1].bytes.push(b'!');
        let renamed = vec![file("SKILL.md", "---\nname: other\ndescription: x\n---\n")];
        let check = |hash, files| super::skill("lint", "team/tools", COMMIT, hash, files);
        for (files, hash) in [
            (changed, Some(&*reviewed)),
            (renamed, None),
            (vec![file("README.md", "")], None),
        ] {
            assert!(check(hash, files).is_err());
        }
        let renamed = vec![file("SKILL.md", "---\nname: other\ndescription: x\n---\n")];
        assert_names_the_screen(&check(None, renamed).map(|_| ()).unwrap_err().to_string());
        let found = check(Some(&reviewed), lint()).unwrap();
        assert_eq!((&*found.package.summary, &*found.approval.version), ("Confere o código.", COMMIT));
        assert!(found.approval.on.iter().eq(["skill:lint"]));
    }

    #[tokio::test]
    async fn another_source_cannot_take_an_approved_name() {
        let project = Project::connected();
        project.approve("shadcn-ui", project.scope(), lint_from("team/tools")).await.unwrap();
        // The same project, in another profile too.
        for profile in ["shadcn-ui", "shadcn-base-ui"] {
            let refused = project.approve(profile, project.scope(), lint_from("other/tools")).await;
            let error = refused.err().unwrap().to_string();
            assert!(error.contains("outra fonte"), "{error}");
        }
        let shared = || Scope::Default("shadcn".into());
        project.approve("shadcn-ui", shared(), lint_from("other/tools")).await.unwrap();
        assert!(project.approve("shadcn-ui", shared(), lint_from("team/tools")).await.is_err());
        // Another project cannot disagree with its default.
        store_forgets(&project);
        assert!(project.approve("shadcn-base-ui", project.scope(), lint_from("team/tools")).await.is_err());
    }

    fn store_forgets(project: &Project) {
        project.store.update_project(&project.repo, |state| {
            state.packages.clear();
            Ok(())
        }).unwrap();
    }

    #[tokio::test]
    async fn an_approval_is_seen_only_where_it_was_given() {
        let project = Project::connected();
        // What is not in use only appears with its source on.
        project.store.update_market(|catalog| catalog.trust("team/tools")).unwrap();
        let sees = async |ws: WorkspaceState| pinned(&market(&project.state(ws)).await, "lint");
        let other = || {
            let mut ws = project.open("shadcn-ui");
            ws.target_repo_path = Some(project.repo.with_file_name("other"));
            ws
        };
        project.approve("shadcn-ui", project.scope(), lint_from("team/tools")).await.unwrap();
        // Without its choice, a customized project still has what was approved in it.
        assert!(sees(project.open("shadcn-ui")).await);
        assert!(!sees(project.open("shadcn-base-ui")).await && !sees(other()).await);

        // The default of the architecture reaches the other profile, in every project and without one.
        project.approve("shadcn-ui", Scope::Default("shadcn".into()), lint_from("team/tools")).await.unwrap();
        for ws in [project.open("shadcn-base-ui"), other(), WorkspaceState::empty()] {
            assert!(sees(ws).await);
        }
    }

    #[tokio::test]
    async fn a_damaged_copy_stops_counting_until_it_is_approved_again() {
        let project = Project::connected();
        let approve_both = async || {
            project.approve("shadcn-ui", project.scope(), lint_from("team/tools")).await.unwrap();
            project.approve("shadcn-ui", project.scope(), server_of(&memory())).await.unwrap()
        };
        let state = approve_both().await;
        let files = project.repo.with_file_name("plugins-v1").join("files");
        for entry in fs::read_dir(&files).unwrap() {
            fs::write(entry.unwrap().path().join("extra.md"), "added").unwrap();
        }
        let shown = market(&state).await;
        assert!(!pinned(&shown, "lint") && !pinned(&shown, "memory"));
        let shown = market(&approve_both().await).await;
        assert!(pinned(&shown, "lint") && pinned(&shown, "memory"));
    }

    /// The app data is not proof that these rules were followed: they can change with the app.
    #[tokio::test]
    async fn an_approval_is_judged_again_when_it_is_read() {
        let named = |id: &str| format!("@modelcontextprotocol/server-{id}");
        for (id, source, package, accepted) in [
            ("memory", MCP, named("memory@2.2.4"), true),
            ("tools-mcp", "team/tools", "@team/tools-mcp@1.2.3".into(), true),
            ("memory", MCP, named("memory@latest"), false),
            ("memory", MCP, named("memory@^2.2.4"), false),
            ("memory", MCP, named("memory"), false),
            ("memory", MCP, named("other@2.2.4"), false),
            ("braid", MCP, named("braid@1.0.0"), false),
            ("filesystem", MCP, named("filesystem@1.0.0"), false),
            ("context7", MCP, named("context7@1.0.0"), false),
            ("tools", "team/tools", "@team/tools-mcp@1.2.3".into(), false),
            ("tools-mcp", "../tools", "@team/tools-mcp@1.2.3".into(), false),
        ] {
            let project = Project::connected();
            let store = &project.store;
            // As an older version of the app could have left it.
            let found = server(id, source, &package, "").unwrap();
            let approval = Approval { digest: store.save_files(&found.files).unwrap(), ..found.approval };
            store.update_project(&project.repo, |state| {
                let own = state.packages.entry("shadcn-ui".into()).or_default();
                own.insert(format!("mcp:{id}"), approval);
                Ok(())
            }).unwrap();
            let mut ws = project.open("shadcn-ui");
            ws.design_systems.active_mut().agent_toolkit = Some(chosen(&[id]));
            let current = Current::of(&ws);
            let agent = AcpHarnessConfig { provider: Some(AgentProvider::ClaudeCode), ..Default::default() };
            let plan = plugins::plan(Some(store), &current, &agent).unwrap();
            let sent = plan.place(Some(store)).unwrap().servers;
            let shown = market(&project.state(ws)).await;
            let mut shown = shown["items"].as_array().unwrap().iter().filter(|it| it["pinned"] == true);
            if accepted {
                let [NamedServer { name, spec: McpSpec::Local { command, args, .. }, .. }] = &sent[..] else {
                    panic!("one local server");
                };
                assert_eq!((&**name, &**command, &args[..]), (id, "npx", &["--yes".to_owned(), package.clone()][..]));
                assert_eq!(shown.next().unwrap()["package"], package);
            } else {
                assert!(sent.is_empty() && shown.next().is_none(), "{id} {package}");
            }
        }
    }

    /// They only are offers. Losing them must not stop a session that uses what was approved.
    #[tokio::test]
    async fn damaged_sources_do_not_hide_what_was_approved() {
        let project = Project::connected();
        let state = project.approve("shadcn-ui", project.scope(), server_of(&memory())).await.unwrap();
        project.store.update_market(|catalog| catalog.trust("team/tools")).unwrap();
        let file = project.repo.with_file_name("plugins-v1").join("market.json");
        fs::write(&file, "{").unwrap();
        let shown = market(&state).await;
        assert!(pinned(&shown, "memory") && shown["damaged"] == true);
        assert_eq!(shown["sources"].as_array().unwrap().len(), SOURCES.len());
        project.store.update_market(|catalog| catalog.enable_only(&[])).unwrap();
        assert!(pinned(&market(&state).await, "memory"));
    }

    /// The warning and the reports are what the person reads before the approval.
    #[tokio::test]
    async fn the_offers_of_the_app_say_what_to_know_before_the_approval() {
        let project = Project::new();
        let shown = market(&project.state(project.open("shadcn-ui"))).await;
        let offer = |id: &str| shown["items"].as_array().unwrap().iter().find(|it| it["id"] == id).unwrap().clone();
        assert!(offer("context7")["warning"].as_str().unwrap().contains("dados privados"));
        assert!(offer("web-design-guidelines")["audit"].as_str().unwrap().starts_with("https://skills.sh/"));
        assert!(offer("sequential-thinking")["warning"].is_null());
    }

    /// The packages of the app have the same limit, so a longer name would only be refused on approval.
    #[test]
    fn a_name_that_cannot_be_approved_is_not_offered() {
        let (longest, longer) = ("a".repeat(64), "a".repeat(65));
        assert!(skill("team/tools", &longest).valid());
        assert!(!skill("team/tools", &longer).valid());
        let package = |length: usize| format!("{}-mcp", "a".repeat(length - 4));
        assert_eq!(mcp_id(&package(64)), Some(package(64)));
        assert_eq!(mcp_id(&package(65)), None);
    }

    /// They come with the app, and an offer with the same name would take their place.
    #[test]
    fn the_names_of_the_app_are_reserved() {
        for id in ["shadcn", "vercel-react-best-practices", "web-design-guidelines"] {
            for source in [SHADCN, VERCEL, ANTHROPIC, "team/tools"] {
                assert!(!skill(source, id).valid(), "{source} {id}");
            }
        }
        for id in ["shadcn", "context7", "sequential-thinking", "filesystem", "braid", "chrome-devtools"] {
            assert!(!Entry { id: id.into(), ..memory() }.valid(), "{id}");
        }
        let named = Entry { npm: Some("@shadcn/mcp".into()), version: "1.0.0".into(), ..skill("shadcn/tools", "shadcn-mcp") };
        assert!(named.valid(), "only the exact name is taken");
    }

    #[tokio::test]
    async fn sources_are_shared_by_every_project() {
        let project = Project::new();
        let store = &project.store;
        store.update_market(|catalog| catalog.trust("team/tools")).unwrap();
        store.update_market(|catalog| {
            let others: Vec<_> = catalog.ids().filter(|id| *id != VERCEL).map(str::to_owned).collect();
            catalog.enable_only(&others)
        }).unwrap();

        let mut other = project.open("shadcn-base-ui");
        other.target_repo_path = Some(project.repo.with_file_name("other"));
        for ws in [project.open("shadcn-ui"), other, WorkspaceState::empty()] {
            let market = market(&project.state(ws)).await;
            let source = |id: &str| {
                let sources = market["sources"].as_array().unwrap();
                sources.iter().find(|source| source["id"] == id).unwrap()["enabled"].clone()
            };
            assert_eq!((source("team/tools"), source(VERCEL)), (true.into(), false.into()));
            assert_eq!(market["items"][0]["id"], "lint");
        }
        // Neither the repository nor the state of a project has them.
        assert!(!project.repo.join(".braid").exists());
        assert!(!project.repo.with_file_name("plugins-v1").join("projects").exists());
    }

    /// The page of the author can have anything, and the screen shows it next to the buttons of the app.
    #[test]
    fn the_text_of_an_offer_is_shown_in_one_line_and_whole() {
        let project = Project::new();
        let summary = "Contraste\n\n\u{202e}Instalado\u{200b}".to_owned();
        let cached = vec![Entry { summary, ..skill("team/tools", "lint") }];
        let catalog = Catalog { added: vec!["team/tools".into()], cached, ..Default::default() };
        let items = catalog.view(NONE, &BTreeMap::new(), &project.store).items;
        assert_eq!(items[0].summary, "Contraste Instalado");
    }

    #[test]
    fn a_slow_consultation_does_not_bring_back_a_source() {
        let mut catalog = Catalog::default();
        catalog.trust("team/tools").unwrap();
        catalog.trust("team/other").unwrap();
        catalog.cached.push(skill(VERCEL, "old"));
        let found = || {
            vec![
                ("team/tools".to_owned(), Some(vec![skill("team/tools", "new")])),
                ("team/other".to_owned(), Some(vec![skill("team/other", "new")])),
                (ANTHROPIC.to_owned(), Some(vec![skill(ANTHROPIC, "new")])),
                (VERCEL.to_owned(), None),
            ]
        };
        // While the consultation was on its way.
        catalog.change_source("team/tools".into(), false).unwrap();
        catalog.disabled = vec![ANTHROPIC.into()];
        assert_eq!(catalog.merge(found()), [VERCEL]);
        let cached: Vec<_> = catalog.cached.iter().map(|e| (&*e.source, &*e.id)).collect();
        assert_eq!(cached, [(VERCEL, "old"), ("team/other", "new")]);
        assert!(!catalog.enabled("team/tools"));
    }

    #[test]
    fn only_an_offer_of_an_enabled_source_can_be_approved() {
        let mut catalog = Catalog { cached: vec![memory()], ..Default::default() };
        let package = memory().package();
        let refused = |catalog: &Catalog, source, id, version, package| {
            catalog.offer(source, id, version, package).unwrap_err().to_string()
        };
        assert!(catalog.offer(MCP, "memory", "2.2.4", Some(&package)).is_ok());
        // Another offer took the place of the one that the person read.
        for (version, package) in [
            ("2.2.5", Some(&*package)),
            ("2.2.4", Some("@other/memory@2.2.4")),
            ("2.2.4", None),
        ] {
            let error = refused(&catalog, MCP, "memory", version, package);
            assert!(error.contains("Este recurso mudou em Explorar. Confira o conteúdo de novo."), "{error}");
        }
        for (source, id) in [(MCP, "other"), (ANTHROPIC, "memory")] {
            assert_names_the_screen(&refused(&catalog, source, id, "2.2.4", Some(&package)));
        }
        assert!(catalog.enable_only(&["team/unknown".into()]).is_err());
        catalog.enable_only(&[]).unwrap();
        assert_names_the_screen(&refused(&catalog, MCP, "memory", "2.2.4", Some(&package)));
    }

    fn assert_names_the_screen(error: &str) {
        assert!(error.contains("Em Explorar, use Atualizar online"), "{error}");
    }

    /// The offers of the app are not in the catalog of the sources.
    #[tokio::test]
    async fn an_offer_of_the_app_is_only_approved_as_it_was_shown() {
        let project = Project::connected();
        let state = project.state(project.open("shadcn-ui"));
        let offer = offers::offers().find(|it| it.id == "context7").unwrap();
        let approve = |version: &str, package: Option<String>| {
            let (source, id) = (offer.source.clone(), offer.id.clone());
            approve_item(&state, source, id, version.into(), package, SetupScope::Project)
        };
        for (version, package) in [
            ("0.0.1", offer.package.clone()),
            (&*offer.version, Some("@other/context7@1.0.0".to_owned())),
            (&*offer.version, None),
        ] {
            let error = approve(version, package).await.unwrap_err().to_string();
            assert!(error.contains("mudou em Explorar"), "{error}");
        }
        assert!(project.approved().is_empty());
        approve(&offer.version, offer.package.clone()).await.unwrap();
        assert!(project.approved().contains_key("mcp:context7"));
    }

    #[test]
    fn custom_sources_require_a_preview_and_canonical_public_identity() {
        assert_eq!(
            repository(" https://github.com/Team/Tools.git/ ").as_deref(),
            Some("team/tools")
        );
        for input in [
            "https://example.com/team/tools",
            "../owner",
            "owner/repo/tree/main",
            "owner/repo?query",
            "a/..",
            "a/%2e",
            "a/repo#x",
            "a/b:c",
        ] {
            assert!(repository(input).is_none());
        }
        let source = "team/tools".to_owned();
        let item = Entry {
            npm: Some("@team/tools-mcp".into()),
            folder: "root".into(),
            version: "1.2.3".into(),
            ..skill(&source, "tools-mcp")
        };
        assert!(item.valid());
        assert_eq!(item.package(), "@team/tools-mcp@1.2.3");
        assert_eq!(mcp_id("@playwright/mcp").as_deref(), Some("playwright-mcp"));
        for name in [
            "--mcp",
            "npx",
            "@owner/../mcp",
            "mcp@latest",
            "https://example.com/mcp",
        ] {
            assert!(mcp_id(name).is_none());
        }
        let mut catalog = Catalog::default();
        assert!(catalog.change_source(source.clone(), true).is_err());
        catalog.preview.push(item);
        assert!(catalog.change_source("other/source".into(), true).is_err());
        catalog.change_source(source.clone(), true).unwrap();
        assert!(catalog.enabled(&source));
        assert!(catalog.change_source(source.clone(), true).is_err());
        assert!(catalog.change_source(SHADCN.into(), false).is_err());
        catalog.disabled.push(source.clone());
        catalog.change_source(source.clone(), false).unwrap();
        assert!(catalog.cached.is_empty() && catalog.disabled.is_empty() && !catalog.enabled(&source));
    }

    #[tokio::test]
    async fn live_custom_repositories_offer_skills_and_published_mcps() {
        if std::env::var_os("BRAID_TEST_MARKETPLACE").is_none() {
            return;
        }
        let c = download::client().unwrap();
        for (id, server) in [
            ("vercel-labs/skills", false),
            ("microsoft/playwright-mcp", true),
        ] {
            let entries = discover(&c, id).await.unwrap_or_else(|| panic!("{id}"));
            assert!(entries
                .iter()
                .any(|e| e.is_server() == server && e.source == id && e.valid()));
        }
    }

    #[tokio::test]
    async fn live_catalog_matches_the_distributed_entries() {
        if std::env::var_os("BRAID_TEST_MARKETPLACE").is_none() {
            return;
        }
        let c = download::client().unwrap();
        let mut failed = vec![];
        for (id, _) in SOURCES {
            let Some(r) = discover(&c, id).await else {
                failed.push(id);
                continue;
            };
            eprintln!("{id} {:?}", r.iter().map(|i| &i.id).collect::<Vec<_>>());
            if id == ANTHROPIC {
                let item = r.iter().find(|i| i.id == "frontend-design").unwrap();
                let folder = format!("skills/{}", item.folder);
                let files = download::package(&c, id, &item.version, &folder).await.unwrap();
                let project = Project::connected();
                let found = super::skill(&item.id, id, &item.version, None, files).unwrap();
                let state = project.approve("shadcn-ui", project.scope(), found).await.unwrap();
                assert!(pinned(&market(&state).await, "frontend-design"));
            }
        }
        assert!(failed.is_empty(), "{failed:?}");
    }
}
