//! Discovery and local approvals are separate. The sources and what they offer belong to this computer, in
//! `PluginStore::market`, and what was approved is in the default or in the project, with its files.
//! A repository only refers to IDs. Neither project files nor the webview supply executable packages or
//! download URLs.
use super::plugins::{
    download::{self, get, is_commit, tree},
    Approval, Current, Package, PackageKind, PluginStore, SetupScope,
};
use super::shadcn_cli::refuse;
use super::toolkit::{self, Toolkit};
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

pub(super) fn server_source(id: &str) -> &'static str {
    match id {
        "shadcn" => SHADCN,
        "context7" => UPSTASH,
        _ => MCP,
    }
}

impl Market {
    pub(super) fn contains_pin(&self, id: &str, server: bool) -> bool {
        self.items
            .iter()
            .any(|i| i.pinned && i.server == server && i.id == id)
    }
}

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
    AppError::InvalidInput(
        "Não foi possível validar o recurso. Atualize o marketplace e tente novamente.".into(),
    )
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
                && !matches!(
                    self.id.as_str(),
                    "braid" | "chrome-devtools" | "filesystem" | "sequential-thinking"
                )
                && !toolkit::offered_servers().any(|s| s.id == self.id);
        }
        (matches!(self.source.as_str(), SHADCN | VERCEL | ANTHROPIC) || custom(&self.source))
            && is_commit(&self.version)
            && !toolkit::offered_skills().any(|s| s.id == self.id)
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
    let saved = toolkit::saved(store, kind, approval)?;
    (saved.key() == key).then(|| entry(approval, &saved))?
}

/// Whether what was approved can still go to an agent. Plugins are not judged here.
pub(super) fn accepts(approval: &Approval, saved: &Package) -> bool {
    entry(approval, saved).is_some() || toolkit::is_offered(approval, saved)
}

/// Every source with this form is a public repository.
pub(super) fn is_public(source: &str) -> bool {
    repository(source).as_deref() == Some(source)
}

fn entry(approval: &Approval, saved: &Package) -> Option<Entry> {
    let id = &saved.name;
    let package = match saved.kind {
        PackageKind::Mcp => Some(toolkit::npm_package(saved)?),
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

    /// An offer of a source that is on.
    fn offer(&self, source: &str, id: &str, version: &str) -> AppResult<&Entry> {
        self.cached
            .iter()
            .find(|e| e.source == source && e.id == id && e.version == version)
            .filter(|_| self.enabled(source))
            .ok_or_else(invalid)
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
                    summary: entry.summary.clone(),
                    package: server.then(|| entry.package()),
                    docs: entry.docs(),
                    server,
                    pinned: false,
                    active: false,
                });
            }
        }
        Market { sources, items }
    }

    /// `view` with what the app itself offers, except the plugin that is always there.
    pub(super) fn view_all(
        self,
        is_active: &dyn Fn(&str) -> bool,
        approved: &BTreeMap<String, Approval>,
        store: &PluginStore,
    ) -> Market {
        let own: Vec<_> = toolkit::offers().filter(|it| self.enabled(&it.source)).collect();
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
    let saved = toolkit::saved(store, kind, approval);
    saved.is_some_and(|saved| toolkit::is_offered(approval, &saved))
}

#[derive(Debug, Serialize)]
pub(crate) struct Market {
    sources: Vec<Source>,
    items: Vec<Item>,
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
        let (name, release) = toolkit::offered_servers()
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
                    && !toolkit::offered_skills()
                        .any(|s| s.source == source && s.folder == parts[1])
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

#[derive(Debug, Serialize)]
pub struct Refresh {
    toolkit: Toolkit,
    failed: Vec<String>,
}

#[tauri::command]
pub async fn refresh_marketplace(state: State<'_, ManagedAppState>) -> AppResult<Refresh> {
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
    let failed = store.update_market(|catalog| Ok(catalog.merge(results)))?;
    Ok(Refresh {
        toolkit: toolkit::describe_current(&state).await?,
        failed,
    })
}

#[tauri::command]
pub async fn set_marketplace_sources(
    enabled: Vec<String>,
    state: State<'_, ManagedAppState>,
) -> AppResult<Toolkit> {
    let _turn = state.reserve_turn()?;
    state
        .plugins()?
        .update_market(|catalog| catalog.enable_only(&enabled))?;
    toolkit::describe_current(&state).await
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
) -> AppResult<Toolkit> {
    let _turn = state.reserve_turn()?;
    state
        .plugins()?
        .update_market(|catalog| catalog.change_source(source, add))?;
    toolkit::describe_current(&state).await
}

/// The UI confirms an identity already discovered here. The default or the project keeps this exact commit or
/// npm version, even if the remote marketplace has changed. Without `scope`, it is the open project.
#[tauri::command]
pub async fn approve_marketplace_item(
    source: String,
    id: String,
    version: String,
    scope: Option<SetupScope>,
    state: State<'_, ManagedAppState>,
) -> AppResult<Toolkit> {
    approve_item(&state, source, id, version, scope).await
}

pub(super) async fn approve_item(
    state: &ManagedAppState,
    source: String,
    id: String,
    version: String,
    scope: Option<SetupScope>,
) -> AppResult<Toolkit> {
    let _turn = state.reserve_turn()?;
    let asked = scope.is_some();
    let (current, scope) = {
        let ws = state.workspace.lock();
        (Current::of(&ws), toolkit::resolve_scope(&ws, scope)?)
    };
    let store = state.plugins()?;
    // The old tab does not say the scope, and also approves in a project that is not connected.
    if asked {
        current.require_connected(&store, &scope)?;
    }
    if let Some(offer) = toolkit::offers().find(|it| it.source == source && it.id == id && it.version == version) {
        if !store.market()?.enabled(&source) {
            return Err(invalid());
        }
        return toolkit::approve_offer(state, current, scope, &offer).await;
    }
    let item = store.market()?.offer(&source, &id, &version)?.clone();
    let files = if item.is_server() {
        Vec::new()
    } else {
        let folder = format!("skills/{}", item.folder);
        download::package(&download::client()?, &source, &version, &folder).await?
    };
    // The source may have been turned off or removed meanwhile.
    if !store.market()?.enabled(&source) {
        return Err(invalid());
    }
    toolkit::approve_after(state, current, scope, move |place, scope| {
        if item.is_server() {
            return toolkit::approve_server(place, scope, &id, &source, &item.package(), &item.summary);
        }
        let skill = toolkit::Downloaded { id: &id, source: &source, commit: &version, hash: None };
        toolkit::approve_skill(place, scope, skill, files)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::super::plugins::{self, McpSpec, NamedServer};
    use super::toolkit::tests::{approve_server, approve_skill, tree, Project};
    use super::*;
    use crate::acp::protocol::{AcpHarnessConfig, AgentProvider};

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

    fn approve(project: &Project, item: &Entry) -> BTreeMap<String, Approval> {
        let current = Current::of(&project.open("shadcn-ui"));
        let (store, scope) = (&project.store, project.scope());
        approve_server(store, &current, &scope, [&item.id, &item.source, &item.package(), ""]).unwrap();
        store.project(&project.repo).unwrap().packages.remove("shadcn-ui").unwrap()
    }

    #[test]
    fn disabled_sources_hide_offers_but_keep_active_pins() {
        let project = Project::new();
        let mut item = memory();
        assert!(item.valid());
        let approved = approve(&project, &item);
        let disabled = || Catalog {
            disabled: vec![MCP.into()],
            cached: vec![item.clone()],
            ..Default::default()
        };
        let view = disabled().view(&|key| key == "mcp:memory", &approved, &project.store);
        assert_eq!(view.items.len(), 1);
        assert!(view.contains_pin("memory", true) && view.items[0].active);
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

    #[test]
    fn an_approved_version_stays_when_the_source_offers_another_or_goes_away() {
        let project = Project::new();
        let approved = approve(&project, &memory());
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
        let (store, before) = (&project.store, tree(&project.repo));
        store.update_market(|catalog| {
            catalog.cached = vec![memory()];
            Ok(())
        }).unwrap();
        let state = |ws| ManagedAppState::for_tests(ws, Some(store.clone()));
        let approve = |state: ManagedAppState, version: &'static str, scope: Option<SetupScope>| async move {
            approve_item(&state, MCP.into(), "memory".into(), version.into(), scope).await
        };
        let in_project = || store.project(&project.repo).unwrap().packages;
        let in_default = || store.default_set("shadcn").unwrap().packages.contains_key("mcp:memory");
        let default = |key: &str| Some(SetupScope::Default { key: key.into() });
        let open = || state(project.open("shadcn-ui"));

        // What was not offered, a default of no profile, no open project, and an agent at work.
        assert!(approve(open(), "2.2.5", None).await.is_err());
        assert!(approve(open(), "2.2.4", default("unknown")).await.is_err());
        let empty = || state(crate::workspace::WorkspaceState::empty());
        assert!(approve(empty(), "2.2.4", None).await.is_err());
        let busy = open();
        let turn = busy.reserve_turn().unwrap();
        assert!(approve_item(&busy, MCP.into(), "memory".into(), "2.2.4".into(), None).await.is_err());
        drop(turn);
        assert!(in_project().is_empty() && !in_default());

        let toolkit = approve(empty(), "2.2.4", default("shadcn")).await.unwrap();
        assert!(serde_json::to_value(toolkit).unwrap()["market"]["items"][0]["pinned"] == true);
        assert!(in_project().is_empty() && in_default());

        for scope in [None, Some(SetupScope::Project)] {
            store.update_default("shadcn", |set| {
                set.packages.remove("mcp:memory");
                Ok(())
            }).unwrap();
            store.update_project(&project.repo, |state| {
                state.packages.clear();
                Ok(())
            }).unwrap();
            if scope.is_some() {
                let error = approve(open(), "2.2.4", scope.clone()).await.unwrap_err().to_string();
                assert!(error.contains("Use o padrão do shadcn/ui para instalar."), "{error}");
                assert!(in_project().is_empty());
                plugins::connect_created(store, project.open("shadcn-ui"));
            }
            let toolkit = approve(open(), "2.2.4", scope).await.unwrap();
            assert!(serde_json::to_value(toolkit).unwrap()["market"]["items"][0]["pinned"] == true);
            assert!(in_project()["shadcn-ui"].contains_key("mcp:memory") && !in_default());
        }
        // The choice of a connected project names it, and nothing else.
        let added: Vec<_> = tree(&project.repo).into_iter().filter(|it| !before.contains(it)).collect();
        let text = String::from_utf8(added.iter().filter_map(|it| it.1.clone()).flatten().collect()).unwrap();
        assert!(text.contains("mcp:memory") && !text.contains("2.2.4"), "{text}");
        assert!(added.iter().all(|(path, _)| path.starts_with(project.repo.join(".braid"))));
    }

    /// The app data is not proof that these rules were followed: they can change with the app.
    #[test]
    fn an_approval_is_judged_again_when_it_is_read() {
        let project = Project::new();
        let current = Current::of(&project.open("shadcn-ui"));
        let (store, scope) = (&project.store, project.scope());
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
            store.update_project(&project.repo, |state| {
                *state = Default::default();
                Ok(())
            }).unwrap();
            approve_server(store, &current, &scope, [id, source, &package, ""]).unwrap();
            store.update_project(&project.repo, |state| {
                state.connected = [("shadcn-ui".to_owned(), "shadcn".to_owned())].into();
                Ok(())
            }).unwrap();
            let mut ws = project.open("shadcn-ui");
            ws.design_systems.active_mut().agent_toolkit = Some(chosen(&[id]));
            let current = Current::of(&ws);
            let agent = AcpHarnessConfig { provider: Some(AgentProvider::ClaudeCode), ..Default::default() };
            let plan = plugins::plan(Some(store), &current, &agent).unwrap();
            let sent = plan.place(Some(store)).unwrap().servers;
            let shown = toolkit::describe(&current, store).unwrap();
            let shown = serde_json::to_value(shown).unwrap()["market"]["items"][0]["package"].clone();
            if accepted {
                let [NamedServer { name, spec: McpSpec::Local { command, args, .. }, .. }] = &sent[..] else {
                    panic!("one local server");
                };
                assert_eq!((&**name, &**command, &args[..]), (id, "npx", &["--yes".to_owned(), package.clone()][..]));
                assert_eq!(shown, package);
            } else {
                assert!(sent.is_empty() && shown.is_null(), "{id} {package}");
            }
        }
    }

    /// They only are offers. Losing them must not stop a session that uses what was approved.
    #[test]
    fn damaged_sources_do_not_hide_what_was_approved() {
        let project = Project::new();
        approve(&project, &memory());
        let mut ws = project.open("shadcn-ui");
        ws.design_systems.active_mut().agent_toolkit = Some(chosen(&["memory"]));
        project.store.update_market(|catalog| catalog.trust("team/tools")).unwrap();
        let file = project.repo.with_file_name("plugins-v1").join("market.json");
        std::fs::write(&file, "{").unwrap();
        let toolkit = toolkit::describe(&Current::of(&ws), &project.store).unwrap();
        let market = serde_json::to_value(toolkit).unwrap()["market"].clone();
        assert_eq!(market["items"][0]["id"], "memory");
        assert_eq!(market["sources"].as_array().unwrap().len(), SOURCES.len());
        project.store.update_market(|catalog| catalog.enable_only(&[])).unwrap();
        let toolkit = toolkit::describe(&Current::of(&ws), &project.store).unwrap();
        assert_eq!(serde_json::to_value(toolkit).unwrap()["market"]["items"][0]["id"], "memory");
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
        let reserved: Vec<_> = toolkit::offered_skills().map(|skill| skill.id).collect();
        assert!(reserved.contains(&"shadcn"));
        for id in reserved {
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

    #[test]
    fn sources_are_shared_by_every_project() {
        let project = Project::new();
        let store = &project.store;
        store.update_market(|catalog| catalog.trust("team/tools")).unwrap();
        store.update_market(|catalog| {
            let others: Vec<_> = catalog.ids().filter(|id| *id != VERCEL).map(str::to_owned).collect();
            catalog.enable_only(&others)
        }).unwrap();

        let mut other = project.open("shadcn-base-ui");
        other.target_repo_path = Some(project.repo.with_file_name("other"));
        for ws in [project.open("shadcn-ui"), other, crate::workspace::WorkspaceState::empty()] {
            let current = Current::of(&ws);
            let market = serde_json::to_value(toolkit::describe(&current, store).unwrap()).unwrap();
            let source = |id: &str| {
                let sources = market["market"]["sources"].as_array().unwrap();
                sources.iter().find(|source| source["id"] == id).unwrap()["enabled"].clone()
            };
            assert_eq!((source("team/tools"), source(VERCEL)), (true.into(), false.into()));
            assert_eq!(market["market"]["items"][0]["id"], "lint");
        }
        // Neither the repository nor the state of a project has them.
        assert!(!project.repo.join(".braid").exists());
        assert!(!project.repo.with_file_name("plugins-v1").join("projects").exists());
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
        assert!(catalog.offer(MCP, "memory", "2.2.4").is_ok());
        for (source, id, version) in [
            (MCP, "memory", "2.2.5"),
            (MCP, "other", "2.2.4"),
            (ANTHROPIC, "memory", "2.2.4"),
        ] {
            assert!(catalog.offer(source, id, version).is_err());
        }
        assert!(catalog.enable_only(&["team/unknown".into()]).is_err());
        catalog.enable_only(&[]).unwrap();
        assert!(catalog.offer(MCP, "memory", "2.2.4").is_err());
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
                let project = Project::new();
                let current = Current::of(&project.open("shadcn-ui"));
                let skill = toolkit::Downloaded { id: &item.id, source: id, commit: &item.version, hash: None };
                approve_skill(&project.store, &current, &project.scope(), skill, files).unwrap();
                let market = toolkit::describe(&current, &project.store).unwrap();
                assert!(serde_json::to_string(&market).unwrap().contains("frontend-design"));
            }
        }
        assert!(failed.is_empty(), "{failed:?}");
    }
}
