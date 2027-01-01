//! Discovery and local approvals are separate. The sources and what they offer belong to this computer, in
//! `PluginStore::market`, and what was approved is in the default or in the project, with its files.
//! A repository only refers to IDs. Neither project files nor the webview supply executable packages or
//! download URLs.
use super::offers::{self, offers};
use super::plugins::commands::{blocking, describe, resolve_scope, AgentSetup};
use super::plugins::{
    catalog::{self, Listed, Origin},
    clean, download::{self, fetch as ask, is_commit, tree_from, Hosts, GITHUB},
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
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const SHADCN: &str = "shadcn-ui/ui";
const VERCEL: &str = "vercel-labs/agent-skills";
const ANTHROPIC: &str = "anthropics/skills";
const MCP: &str = "modelcontextprotocol/servers";
const UPSTASH: &str = "upstash/context7";
const PLUGINS: &str = "anthropics/claude-plugins-official";
const SOURCES: [(&str, &str); 6] = [
    (SHADCN, "shadcn/ui"),
    (VERCEL, "Vercel"),
    (ANTHROPIC, "Anthropic"),
    (MCP, "Model Context Protocol"),
    (UPSTASH, "Upstash"),
    (PLUGINS, "Plugins da Anthropic"),
];

/// `owner/name` of a public repository of GitHub, from that or from its address.
pub(super) fn repository(input: &str) -> Option<String> {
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
    if approval.by_hand.is_some() {
        // It can be of the same repository, but no source offered it.
        return None;
    }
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

/// The plugins of a source, only to be shown. Their entries are read again, from the same commit, for a review.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct PluginList {
    source: String,
    pub commit: String,
    /// The file that has the list, one of `catalog::PLACES`.
    place: String,
    /// In seconds. Lists that were saved without it are old.
    #[serde(default)]
    read_at: u64,
    #[serde(deserialize_with = "readable")]
    plugins: Vec<Plugin>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Plugin {
    name: String,
    summary: String,
    version: Option<String>,
    docs: String,
    /// Why it cannot be installed.
    blocked: Option<String>,
    /// `Listed::fingerprint`, which tells an update without another request.
    #[serde(default)]
    files: Option<String>,
}

/// How long a list is good to look for updates. GitHub only answers a few requests an hour.
const RECENT: u64 = 60 * 60;

/// Eight 512 KiB lists leave room for the built-in list, skills, servers and preview in 8 MiB.
const MAX_ADDED: usize = 8;

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |it| it.as_secs())
}

/// Of what is saved for a source, because all of them share one file, and the interface receives them often. The list
/// of `PLUGINS` uses about a quarter.
const MAX_LIST_BYTES: usize = 512 * 1024;

impl PluginList {
    /// `bytes` is the file at that place, and `tree` has everything of that commit. The errors are for the person.
    fn read(source: &str, commit: &str, place: &str, bytes: &[u8], tree: &Value) -> AppResult<Self> {
        let list = Self::new(source, commit, place, catalog::read_catalog(source, commit, bytes)?, tree);
        if serde_json::to_vec(&list).map_or(true, |saved| saved.len() > MAX_LIST_BYTES) {
            return refuse("A lista de plugins da fonte tem nomes e descrições demais para o Braid guardar.");
        }
        Ok(list)
    }

    fn new(source: &str, commit: &str, place: &str, found: Vec<Listed>, tree: &Value) -> Self {
        let files: Vec<_> = found.iter().map(|listed| listed.fingerprint(&found, tree)).collect();
        let plugins = found.into_iter().zip(files).map(|(listed, files)| Plugin {
            files,
            docs: page(source, &listed.origin),
            name: listed.name,
            summary: listed.summary,
            version: listed.version,
            blocked: match listed.origin {
                Origin::Incompatible(reason) => Some(reason),
                _ => None,
            },
        });
        Self {
            source: source.into(),
            commit: commit.into(),
            place: place.into(),
            read_at: now(),
            plugins: plugins.collect(),
        }
    }

    /// The list that a source has now, with one request of the API, or none when the caller has the tree. `None`
    /// when it has no list.
    pub async fn fetch(
        client: &reqwest::Client,
        hosts: &Hosts<'_>,
        source: &str,
        tree: &Value,
    ) -> AppResult<Option<Self>> {
        let commit = tree["sha"].as_str().unwrap_or_default();
        let nodes = tree["tree"].as_array().map(Vec::as_slice).unwrap_or_default();
        let Some(place) = plugin_place(nodes)? else {
            return Ok(None);
        };
        let url = format!("{}/{source}/{commit}/{place}", hosts.files);
        let bytes = ask(client, url, catalog::MAX_BYTES).await?.ok_or_else(nothing_found)?;
        Self::read(source, commit, place, &bytes, tree).map(Some)
    }

    /// The entries as their authors wrote them, from the commit of this list. Not from the API, which has a limit.
    pub async fn entries(&self, client: &reqwest::Client, hosts: &Hosts<'_>) -> AppResult<Vec<Listed>> {
        let url = format!("{}/{}/{}/{}", hosts.files, self.source, self.commit, self.place);
        let bytes = ask(client, url, catalog::MAX_BYTES).await?.ok_or_else(invalid)?;
        catalog::read_catalog(&self.source, &self.commit, &bytes)
    }

    pub fn is_recent(&self) -> bool {
        now().checked_sub(self.read_at).is_some_and(|age| age < RECENT)
    }

    /// `Listed::fingerprint` of one of them.
    pub fn files(&self, name: &str) -> Option<&str> {
        self.plugins.iter().find(|it| it.name == name)?.files.as_deref()
    }

    fn valid(&self) -> bool {
        lists_plugins(&self.source) && is_commit(&self.commit) && catalog::PLACES.contains(&&*self.place)
    }

    fn compatible(&self) -> impl Iterator<Item = &str> {
        self.plugins.iter().filter(|it| it.blocked.is_none()).map(|it| &*it.name)
    }
}

/// The other sources of the app only have what was chosen from them.
fn lists_plugins(source: &str) -> bool {
    source == PLUGINS || custom(source)
}

/// Every part was checked when the list was read. An incompatible origin is not cited.
fn page(marketplace: &str, origin: &Origin) -> String {
    let (source, revision, path) = match origin {
        Origin::Folder { source, commit, path } => (source, &**commit, path),
        Origin::Repository { source, path, reference } => (source, reference.as_deref().unwrap_or("HEAD"), path),
        Origin::Incompatible(_) => return format!("https://github.com/{marketplace}"),
    };
    let folder = if path == download::ROOT { String::new() } else { format!("/{path}") };
    format!("https://github.com/{source}/tree/{revision}{folder}")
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
    #[serde(deserialize_with = "readable")]
    plugins: Vec<PluginList>,
    /// Goes with `preview`.
    #[serde(deserialize_with = "readable")]
    preview_plugins: Vec<PluginList>,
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
        let sources: Vec<_> = self.ids().map(str::to_owned).collect();
        self.plugins.retain(|list| list.valid() && sources.contains(&list.source));
        self.preview_plugins.retain(PluginList::valid);
        for list in self.plugins.iter_mut().chain(&mut self.preview_plugins) {
            list.plugins.retain(|it| it.docs.starts_with("https://github.com/"));
        }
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

    /// The plugins of a source that is on, when it has a list.
    pub(super) fn plugin_list(&self, source: &str) -> Option<&PluginList> {
        self.plugins.iter().find(|list| list.source == source && self.enabled(source))
    }

    /// Keeps a list that was just read, unless the person turned the source off or removed it meanwhile.
    pub(super) fn keep_plugins(&mut self, list: PluginList) {
        if self.enabled(&list.source) {
            self.plugins.retain(|it| it.source != list.source);
            self.plugins.push(list);
        }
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
        let plugins = self.plugins.iter().filter(|list| self.enabled(&list.source));
        let plugins = plugins.flat_map(|list| {
            let source = &list.source;
            list.plugins.iter().cloned().map(|it| MarketPlugin {
                source: source.clone(),
                name: it.name,
                summary: it.summary,
                version: it.version,
                docs: it.docs,
                blocked: it.blocked,
            })
        });
        Market { sources, items, plugins: plugins.collect(), damaged: false, source_limit: MAX_ADDED }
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
    /// Answers the sources that failed, also in part. What could not be read keeps the last catalog.
    fn merge(&mut self, found: Vec<(String, AppResult<Found>)>) -> Vec<Unavailable> {
        let mut failed = Vec::new();
        for (source, found) in found {
            if !self.enabled(&source) {
                continue;
            }
            let problem = match found {
                Ok(found) => {
                    let problem = found.problem();
                    let Entries { read, missing, .. } = found.entries;
                    let is_same = |old: &Entry, new: &Entry| old.id == new.id && old.is_server() == new.is_server();
                    let is_kept = |old: &Entry| missing.is_some() && !read.iter().any(|new| is_same(old, new));
                    self.cached.retain(|old| old.source != source || is_kept(old));
                    self.cached.extend(read);
                    if let Ok(plugins) = found.plugins {
                        self.plugins.retain(|list| list.source != source);
                        self.plugins.extend(plugins);
                    }
                    problem
                }
                Err(error) => Some(why(&error)),
            };
            failed.extend(problem.map(|reason| Unavailable { source, reason }));
        }
        failed
    }

    /// The ones of `sources` that are on, each one once.
    fn selected(&self, sources: &[String]) -> Vec<String> {
        let ids = self.ids().filter(|id| self.enabled(id) && sources.iter().any(|it| it == id));
        ids.map(str::to_owned).collect()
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

    /// A source of the person with a list of plugins at this commit, that was not read recently.
    #[cfg(test)]
    pub fn list_plugins(&mut self, source: &str, commit: &str) {
        self.added.retain(|it| it != source);
        self.added.push(source.into());
        self.plugins.retain(|list| list.source != source);
        self.plugins.push(PluginList { commit: commit.into(), read_at: 0, ..tests::plugins_of(source, &[]) });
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
    #[serde(rename = "sourceLimit")]
    source_limit: usize,
    sources: Vec<Source>,
    items: Vec<Item>,
    /// Apart from `items`, because a plugin is only installed after its review.
    plugins: Vec<MarketPlugin>,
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
struct MarketPlugin {
    source: String,
    name: String,
    summary: String,
    version: Option<String>,
    docs: String,
    blocked: Option<String>,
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
) -> AppResult<Option<(String, String)>> {
    let url = format!(
        "https://registry.npmjs.org/{}/{release}",
        name.replace('/', "%2f")
    );
    let page = ask(client, url, 512 * 1024).await?;
    Ok(page.and_then(|page| published(&page, name, release, origin)))
}

/// The version and the description, from what npm says about the package.
fn published(page: &[u8], name: &str, release: &str, origin: Option<&str>) -> Option<(String, String)> {
    let data: Value = serde_json::from_slice(page).ok()?;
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

/// `None` when what is there is not a resource. An error means that nobody knows.
async fn resource(
    client: &reqwest::Client,
    source: &str,
    revision: &str,
    path: &str,
) -> AppResult<Option<Entry>> {
    let url = format!("https://raw.githubusercontent.com/{source}/{revision}/{path}");
    // The commit has this file, so not to find it is also a failure.
    let body = ask(client, url, 512 * 1024).await?.ok_or_else(nothing_found)?;
    let Ok(body) = String::from_utf8(body) else {
        return Ok(None);
    };
    let found = if path.ends_with("package.json") {
        let Some(server) = Server::read(source, &body) else {
            return Ok(None);
        };
        let origin = (source != MCP).then_some(source);
        let published = npm(client, &server.package, &server.release, origin).await?;
        let package = origin.map(|_| server.package);
        published.map(|(version, summary)| (server.id, version, summary, package))
    } else {
        field(&body, "name:").map(|id| {
            let text = field(&body, "description:").filter(|s| s.len() > 2).unwrap_or(id);
            (id.to_owned(), revision.to_owned(), text.chars().take(600).collect(), None)
        })
    };
    let folder = if path == "package.json" { None } else { path.split('/').nth(1) };
    let entry = found.map(|(id, version, summary, npm)| Entry {
        id,
        version,
        summary,
        source: source.into(),
        folder: folder.unwrap_or("root").into(),
        npm,
    });
    Ok(entry.filter(Entry::valid))
}

/// What a `package.json` says about a server, before npm is asked.
struct Server {
    id: String,
    package: String,
    release: String,
}

impl Server {
    fn read(source: &str, body: &str) -> Option<Self> {
        let data: Value = serde_json::from_str(body).ok()?;
        let package = data["name"].as_str()?;
        let (id, release) = if source == MCP {
            let id = package.strip_prefix("@modelcontextprotocol/server-")?;
            (id.to_owned(), data["version"].as_str().filter(|it| version(it))?)
        } else {
            (mcp_id(package)?, "latest")
        };
        slug(&id).then(|| Self { id, package: package.into(), release: release.into() })
    }
}

/// What a source offers now. To have nothing is an answer, and takes away what the author withdrew.
struct Found {
    entries: Entries,
    /// The error, for the person, when there is a list that could not be read.
    plugins: AppResult<Option<PluginList>>,
}

/// The skills and the servers of a source.
struct Entries {
    read: Vec<Entry>,
    /// Why there may be others.
    missing: Option<AppError>,
    unread_skills: usize,
}

impl Found {
    fn compatible(&self) -> impl Iterator<Item = &str> {
        self.plugins.iter().flatten().flat_map(PluginList::compatible)
    }

    /// With something to offer in a new source, or the reason.
    fn for_preview(self) -> AppResult<Self> {
        if !self.entries.read.is_empty() || self.compatible().next().is_some() {
            return Ok(self);
        }
        Err(for_new_source(self.plugins.err().or(self.entries.missing).unwrap_or_else(nothing_found)))
    }

    /// For the person, what was not read and why. `None` when all of it was.
    fn problem(&self) -> Option<String> {
        let entries = self.entries.missing.as_ref().map(|error| match self.entries.read.is_empty() {
            true => format!("As skills e os MCPs não foram lidos. {}", why(error)),
            false => format!("Parte das skills e dos MCPs não foi lida. {}", why(error)),
        });
        let plugins = self.plugins.as_ref().err().map(|error| format!("Os plugins não foram lidos. {}", why(error)));
        let skills = match self.entries.unread_skills {
            0 => None,
            1 => Some("1 skill não pôde ser lida.".to_owned()),
            n => Some(format!("{n} skills não puderam ser lidas.")),
        };
        let parts: Vec<_> = skills.into_iter().chain(entries).chain(plugins).collect();
        (!parts.is_empty()).then(|| parts.join(" "))
    }
}

/// A source that was not read, or not all of it.
#[derive(Debug, PartialEq, Serialize)]
pub struct Unavailable {
    source: String,
    reason: String,
}

fn nothing_found() -> AppError {
    AppError::InvalidInput(
        "Não foi possível localizar recursos compatíveis. Confira o repositório público e a conexão.".into(),
    )
}

/// The ones that say what to do in another screen, and not what happened.
fn is_general(error: &AppError) -> bool {
    [invalid(), nothing_found()].iter().any(|general| general.to_string() == error.to_string())
}

/// What happened, for a source that the person already has.
fn why(error: &AppError) -> String {
    match error {
        _ if is_general(error) => "O GitHub ou o npm não respondeu como esperado. Confira a conexão e tente de novo.".into(),
        AppError::InvalidInput(text) => text.clone(),
        other => other.to_string(),
    }
}

fn for_new_source(error: AppError) -> AppError {
    if is_general(&error) { nothing_found() } else { error }
}

/// The entries of the files that could be resources.
fn known_entries(found: Vec<(bool, AppResult<Option<Entry>>)>) -> Entries {
    let mut entries = Entries { read: Vec::new(), missing: None, unread_skills: 0 };
    for (skill, entry) in found {
        if skill && !matches!(entry, Ok(Some(_))) {
            entries.unread_skills += 1;
        }
        match entry {
            Ok(entry) => entries.read.extend(entry),
            Err(error) => entries.missing = entries.missing.or(Some(error)),
        }
    }
    entries.read.sort_by(|a, b| a.id.cmp(&b.id));
    entries
}

/// An error when nothing is known about the source.
async fn discover(client: &reqwest::Client, source: &str) -> AppResult<Found> {
    if source == UPSTASH {
        let server = offers::SERVERS.iter().find(|s| s.id == "context7");
        let (name, release) = server.and_then(|s| s.package.rsplit_once('@')).ok_or_else(invalid)?;
        if npm(client, name, release, None).await?.is_none() {
            return refuse("O npm não oferece mais a versão que o Braid usa.");
        }
        return Ok(Found { entries: known_entries(vec![]), plugins: Ok(None) });
    }
    let data = tree_from(client, &GITHUB, source, "HEAD").await?;
    let revision = data["sha"].as_str().ok_or_else(invalid)?;
    let nodes = data["tree"].as_array().ok_or_else(invalid)?;
    let plugins = match lists_plugins(source) {
        true => PluginList::fetch(client, &GITHUB, source, &data).await,
        false => Ok(None),
    };
    let paths: Vec<_> = nodes
        .iter()
        // This one only has plugins.
        .filter(|_| source != PLUGINS)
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
    let entries = stream::iter(paths)
        .map(|path| async move { (path.ends_with("SKILL.md"), resource(client, source, revision, &path).await) })
        .buffer_unordered(6)
        .collect::<Vec<_>>()
        .await;
    Ok(Found { entries: known_entries(entries), plugins })
}

/// The file with the plugins of a repository, unless it is too large. The second place is only for who does not have
/// the first.
fn plugin_place(nodes: &[Value]) -> AppResult<Option<&'static str>> {
    let find = |place: &str| nodes.iter().find(|node| node["path"] == place);
    let found = catalog::PLACES.into_iter().find_map(|place| Some((place, find(place)?)));
    match found {
        Some((_, node)) if node["size"].as_u64().is_some_and(|size| size > catalog::MAX_BYTES as u64) => {
            Err(catalog::too_large())
        }
        found => Ok(found.map(|(place, _)| place)),
    }
}

/// Reads the ones of `sources` that are on, and answers which of them failed, also in part.
#[tauri::command]
pub async fn refresh_marketplace(sources: Vec<String>, state: State<'_, ManagedAppState>) -> AppResult<Vec<Unavailable>> {
    let store = state.plugins()?;
    let selected = store.market()?.selected(&sources);
    let client = download::client()?;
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
    blocking(move || store.update_market(|catalog| Ok(catalog.merge(results)))).await
}

#[tauri::command]
pub async fn set_marketplace_sources(
    enabled: Vec<String>,
    state: State<'_, ManagedAppState>,
) -> AppResult<()> {
    let _turn = state.reserve_turn()?;
    let store = state.plugins()?;
    blocking(move || store.update_market(|catalog| catalog.enable_only(&enabled))).await
}

#[derive(Serialize)]
pub struct Preview {
    source: String,
    skills: Vec<String>,
    servers: Vec<String>,
    plugins: Vec<String>,
    /// What was not read of the source, and why.
    problem: Option<String>,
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
    let catalog = store.market()?;
    catalog.room_for_source()?;
    if catalog.ids().any(|s| s == source) {
        return refuse("Esta fonte já está cadastrada neste computador.");
    }
    let found = discover(&download::client()?, &source).await.map_err(for_new_source)?.for_preview()?;
    let mut preview = Preview {
        source,
        skills: vec![],
        servers: vec![],
        plugins: found.compatible().map(str::to_owned).collect(),
        problem: found.problem(),
    };
    for item in &found.entries.read {
        if item.is_server() {
            preview.servers.push(item.package());
        } else {
            preview.skills.push(item.id.clone());
        }
    }
    // The webview can only confirm the selection discovered here.
    blocking(move || store.update_market(|catalog| {
        catalog.room_for_source()?;
        catalog.preview = found.entries.read;
        catalog.preview_plugins = found.plugins.into_iter().flatten().collect();
        Ok(())
    })).await?;
    Ok(preview)
}

impl Catalog {
    fn room_for_source(&self) -> AppResult<()> {
        if self.added.len() >= MAX_ADDED {
            return refuse("Limite de fontes adicionadas. Remova uma fonte para adicionar outra.");
        }
        Ok(())
    }

    fn change_source(&mut self, source: String, add: bool) -> AppResult<()> {
        if !custom(&source) || self.added.contains(&source) == add {
            return Err(invalid());
        }
        if add {
            self.room_for_source()?;
            let is_known = |list: &PluginList| list.source == source && list.valid();
            if (self.preview.is_empty() && self.preview_plugins.is_empty())
                || !self
                    .preview
                    .iter()
                    .all(|item| item.source == source && item.valid())
                || !self.preview_plugins.iter().all(is_known)
            {
                return Err(invalid());
            }
            self.cached.append(&mut self.preview);
            self.plugins.append(&mut self.preview_plugins);
            self.added.push(source);
        } else {
            self.added.retain(|s| s != &source);
            self.cached.retain(|e| e.source != source);
            self.disabled.retain(|s| s != &source);
            self.preview.retain(|e| e.source != source);
            self.plugins.retain(|list| list.source != source);
            self.preview_plugins.retain(|list| list.source != source);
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
    let store = state.plugins()?;
    blocking(move || store.update_market(|catalog| catalog.change_source(source, add))).await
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
        let (digest, _hold) = place.store.stage(&self.files)?;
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
            ws.profiles_file = crate::design_systems::profiles_file(&self.repo);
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
            let mut ws = self.open(profile);
            if let Some(saved) = crate::design_systems::DesignSystemStore::load_from_path(&self.repo)? {
                ws.design_systems = saved;
                ws.design_systems.set_active(profile)?;
            }
            let state = self.state(ws);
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

    fn plugin(name: &str) -> Plugin {
        Plugin {
            name: name.into(),
            summary: "Resumo".into(),
            version: None,
            docs: format!("https://github.com/{PLUGINS}/tree/{COMMIT}/plugins/{name}"),
            blocked: None,
            files: None,
        }
    }

    pub(super) fn plugins_of(source: &str, names: &[&str]) -> PluginList {
        PluginList {
            source: source.into(),
            commit: COMMIT.into(),
            place: catalog::PLACES[0].into(),
            read_at: 0,
            plugins: names.iter().map(|name| plugin(name)).collect(),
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

    /// Nothing installs a plugin yet, and one can have the name of a skill of another source.
    #[tokio::test]
    async fn plugins_are_listed_apart_from_what_can_be_installed() {
        let project = Project::connected();
        let state = project.approve("shadcn-ui", project.scope(), lint_from("team/tools")).await.unwrap();
        project.store.update_market(|catalog| {
            let mut list = plugins_of(PLUGINS, &["lint", "command"]);
            list.plugins[1].blocked = Some("Executa um comando para ser lido".into());
            catalog.plugins = vec![list];
            Ok(())
        }).unwrap();
        let shown = market(&state).await;
        assert!(shown["sources"].as_array().unwrap().iter().any(|it| it["id"] == PLUGINS && it["name"] == "Plugins da Anthropic"));
        assert_eq!(shown["plugins"], serde_json::json!([
            { "name": "lint", "source": PLUGINS, "summary": "Resumo", "version": null, "blocked": null,
              "docs": format!("https://github.com/{PLUGINS}/tree/{COMMIT}/plugins/lint") },
            { "name": "command", "source": PLUGINS, "summary": "Resumo", "version": null, "blocked": "Executa um comando para ser lido",
              "docs": format!("https://github.com/{PLUGINS}/tree/{COMMIT}/plugins/command") },
        ]));
        assert!(shown["items"].as_array().unwrap().iter().all(|it| it["source"] != PLUGINS));
        // Neither of them is installed, so only the lack of an offer can refuse it.
        project.store.update_market(|catalog| {
            catalog.plugins[0].plugins.push(plugin("review"));
            Ok(())
        }).unwrap();
        for version in [COMMIT, ""] {
            let refused = approve_item(&state, PLUGINS.into(), "review".into(), version.into(), None, SetupScope::Project).await;
            assert_names_the_screen(&refused.err().unwrap().to_string());
        }

        project.store.update_market(|catalog| catalog.enable_only(&[])).unwrap();
        assert_eq!(market(&state).await["plugins"], serde_json::json!([]));
    }

    #[test]
    fn a_saved_plugin_list_is_checked_again() {
        let list = |change: &dyn Fn(&mut PluginList)| {
            let mut list = plugins_of(PLUGINS, &["one", "two"]);
            change(&mut list);
            list
        };
        let kept = |list: PluginList| {
            let text = serde_json::json!({ "plugins": [list, { "unknown": 1 }] }).to_string();
            let catalog = serde_json::from_str::<Catalog>(&text).unwrap().checked();
            catalog.plugins.iter().map(|list| list.plugins.len()).sum::<usize>()
        };
        assert_eq!(kept(list(&|_| ())), 2);
        assert_eq!(kept(list(&|it| it.plugins[0].docs = "https://example.com/".into())), 1);
        assert_eq!(kept(list(&|it| it.commit = "main".into())), 0);
        assert_eq!(kept(list(&|it| it.place = "../marketplace.json".into())), 0);
        // These sources only have what the documentation says.
        assert_eq!(kept(list(&|it| it.source = ANTHROPIC.into())), 0);
        assert_eq!(kept(list(&|it| it.source = "../tools".into())), 0);
        assert_eq!(kept(list(&|it| it.source = "team/tools".into())), 0, "not one of the sources");
    }

    #[test]
    fn the_page_of_a_plugin_is_where_its_files_come_from() {
        let list = serde_json::json!({ "plugins": [
            { "name": "one", "source": "./plugins/one" },
            { "name": "two", "source": "./" },
            { "name": "three", "source": { "source": "github", "repo": "other/tools", "ref": "v1" } },
            { "name": "four", "source": { "source": "git-subdir", "url": "other/tools", "path": "a" } },
            { "name": "five", "source": { "source": "url", "url": "https://someone:secret@example.com/a" } },
        ] });
        let read = catalog::read_catalog("team/tools", COMMIT, list.to_string().as_bytes()).unwrap();
        let found = PluginList::new("team/tools", COMMIT, catalog::PLACES[0], read, &Value::Null);
        let docs: Vec<_> = found.plugins.iter().map(|it| it.docs.strip_prefix("https://github.com/").unwrap()).collect();
        assert_eq!(docs, [
            &*format!("team/tools/tree/{COMMIT}/plugins/one"),
            &format!("team/tools/tree/{COMMIT}"),
            "other/tools/tree/v1",
            "other/tools/tree/HEAD/a",
            "team/tools",
        ]);
        assert!(!serde_json::to_string(&found).unwrap().contains("secret"));
        assert!(found.valid());
    }

    #[test]
    fn the_source_limit_preserves_existing_choices_and_allows_removal() {
        let mut catalog = Catalog::default();
        for i in 0..8 {
            catalog.trust(&format!("team/tools-{i}")).unwrap();
        }
        assert!(catalog.trust("team/extra").is_err());
        catalog.added.push("team/older".into());
        let mut catalog = catalog.checked();
        assert!(catalog.enabled("team/older"));
        catalog.untrust("team/older").unwrap();
        catalog.untrust("team/tools-0").unwrap();
        catalog.trust("team/extra").unwrap();
    }

    #[test]
    fn a_source_with_only_plugins_can_be_added_and_removed() {
        let mut catalog = Catalog { preview_plugins: vec![plugins_of("team/tools", &["one"])], ..Default::default() };
        assert!(catalog.change_source("team/other".into(), true).is_err());
        catalog.change_source("team/tools".into(), true).unwrap();
        assert!(catalog.preview_plugins.is_empty() && catalog.plugins.len() == 1);
        // A consultation without its plugins takes them away, and one that failed does not.
        assert_eq!(sources(&catalog.merge(vec![("team/tools".into(), Err(invalid()))])), ["team/tools"]);
        assert_eq!(catalog.plugins[0].plugins.len(), 1);
        let found = found(&[], &["one", "two"]);
        assert!(catalog.merge(vec![("team/tools".into(), Ok(found))]).is_empty());
        assert_eq!((catalog.plugins.len(), catalog.plugins[0].plugins.len()), (1, 2));
        catalog.change_source("team/tools".into(), false).unwrap();
        assert!(catalog.plugins.is_empty());
    }

    #[test]
    fn only_the_sources_that_are_asked_for_are_read_and_the_others_stay_as_they_are() {
        let mut catalog = Catalog { added: ["team/tools", "team/other", "team/off"].map(Into::into).to_vec(), ..Default::default() };
        catalog.disabled = ["team/off".into()].into_iter().collect();
        catalog.plugins = vec![plugins_of("team/other", &["kept"])];
        let asked = ["team/tools", "team/off", "team/unknown", "team/tools"].map(String::from);
        assert_eq!(catalog.selected(&asked), ["team/tools"]);
        assert!(catalog.selected(&[]).is_empty());
        assert!(catalog.merge(vec![("team/tools".into(), Ok(found(&[], &["one"])))]).is_empty());
        let names: Vec<_> = catalog.plugins.iter().flat_map(|list| &list.plugins).map(|it| &*it.name).collect();
        assert_eq!(names, ["kept", "one"]);
    }

    #[test]
    fn a_plugin_that_the_author_withdraws_is_not_offered_anymore() {
        let mut withdrawn = plugins_of("team/tools", &["one"]);
        withdrawn.plugins[0].blocked = Some("O autor não permite a instalação".into());
        let withdrawn = &withdrawn;
        let found = || Found { entries: known_entries(vec![]), plugins: Ok(Some(withdrawn.clone())) };
        assert!(found().for_preview().is_err(), "nothing to add as a new source");
        let mut catalog = Catalog { added: vec!["team/tools".into()], ..Default::default() };
        catalog.plugins = vec![plugins_of("team/tools", &["one"])];
        assert!(catalog.merge(vec![("team/tools".into(), Ok(found()))]).is_empty());
        assert_eq!(catalog.plugins[0].compatible().count(), 0);
        let none = Found { entries: known_entries(vec![]), plugins: Ok(None) };
        assert!(catalog.merge(vec![("team/tools".into(), Ok(none))]).is_empty());
        assert!(catalog.plugins.is_empty(), "the source has no list anymore");
    }

    fn sources(failed: &[Unavailable]) -> Vec<&str> {
        failed.iter().map(|it| &*it.source).collect()
    }

    /// What `team/tools` has now.
    fn found(skills: &[&str], plugins: &[&str]) -> Found {
        let entries = skills.iter().map(|id| (true, Ok(Some(skill("team/tools", id))))).collect();
        Found { entries: known_entries(entries), plugins: Ok(Some(plugins_of("team/tools", plugins))) }
    }

    /// `team/tools` with a server and a plugin from the last consultation, after this one.
    fn after(now: Found) -> (Vec<String>, Vec<Unavailable>) {
        let server = Entry { npm: Some("@team/tools-mcp".into()), version: "1.2.3".into(), ..skill("team/tools", "tools-mcp") };
        let mut catalog = Catalog { added: vec!["team/tools".into()], cached: vec![server], ..Default::default() };
        catalog.plugins = vec![plugins_of("team/tools", &["old"])];
        let failed = catalog.merge(vec![("team/tools".into(), Ok(now))]);
        let entries = catalog.cached.iter().map(|it| it.id.clone());
        let plugins = catalog.plugins.iter().flat_map(|list| &list.plugins).map(|it| it.name.clone());
        (entries.chain(plugins).collect(), failed)
    }

    #[test]
    fn a_plugin_list_that_cannot_be_read_keeps_the_last_one() {
        let many: Vec<_> = (0..1001).map(|it| serde_json::json!({ "name": format!("p{it}"), "source": "./a" })).collect();
        for (bytes, reason) in [
            ("{".to_owned(), "não segue o formato"),
            (serde_json::json!({ "plugins": many }).to_string(), "mais de 1000 plugins"),
            ("a".repeat(catalog::MAX_BYTES + 1), "passa de 4 MiB"),
        ] {
            let plugins = || PluginList::read("team/tools", COMMIT, catalog::PLACES[0], bytes.as_bytes(), &Value::Null).map(Some);
            let (kept, failed) = after(Found { plugins: plugins(), ..found(&["new"], &[]) });
            assert_eq!((kept, sources(&failed)), (vec!["new".into(), "old".into()], vec!["team/tools"]), "{reason}");
            // Both the notice after an update and the preview of a source say it.
            assert!(failed[0].reason.starts_with("Os plugins não foram lidos. ") && failed[0].reason.contains(reason), "{failed:?}");
            assert_eq!(Found { plugins: plugins(), ..found(&["new"], &[]) }.problem().as_ref(), Some(&failed[0].reason));
            // The person who adds a source with nothing else reads why.
            let error = Found { plugins: plugins(), ..found(&[], &[]) }.for_preview().err().unwrap().to_string();
            assert!(error.contains(reason), "{error}");
            assert!(Found { plugins: plugins(), ..found(&["new"], &[]) }.for_preview().is_ok());
        }
        assert_eq!(after(found(&["new"], &["other"])), (vec!["new".into(), "other".into()], vec![]));
    }

    #[test]
    fn unread_skills_are_counted_in_preview_and_refresh() {
        let entries = known_entries(vec![
            (true, Ok(Some(skill("team/tools", "lint")))),
            (true, Err(download::failed())),
            (true, Ok(None)),
            (false, Err(download::failed())),
            (false, Ok(None)),
        ]);
        let now = Found { entries, plugins: Ok(None) }.for_preview().unwrap();
        let problem = now.problem().unwrap();
        assert!(problem.contains("2 skills não puderam ser lidas."));
        let (kept, failed) = after(now);
        assert!(kept.contains(&"lint".to_owned()));
        assert_eq!(failed[0].reason, problem);
    }

    #[test]
    fn skills_and_servers_that_cannot_be_read_keep_the_last_ones() {
        let unknown = || Err(download::failed());
        let new = || Ok(Some(skill("team/tools", "new")));
        for (entries, kept, problem) in [
            (vec![unknown(), unknown()], vec!["tools-mcp"], "As skills e os MCPs não foram lidos. O GitHub ou o npm não respondeu"),
            // The first file is there, and is not a resource.
            (vec![Ok(None), unknown()], vec!["tools-mcp"], "As skills e os MCPs não foram lidos. "),
            (vec![new(), unknown()], vec!["tools-mcp", "new"], "Parte das skills e dos MCPs não foi lida. "),
            (vec![new(), Ok(None)], vec!["new"], ""),
        ] {
            let now = Found { entries: known_entries(entries.into_iter().map(|it| (false, it)).collect()), ..found(&[], &["other"]) };
            assert_eq!(now.problem().is_some(), !problem.is_empty());
            let (now, failed) = after(now);
            assert_eq!(now, [kept, vec!["other"]].concat());
            assert_eq!(failed.len(), usize::from(!problem.is_empty()));
            assert!(failed.iter().all(|it| it.reason.starts_with(problem) && !it.reason.contains("Em Explorar")), "{failed:?}");
        }
        // Nothing there anymore.
        for entries in [vec![], vec![Ok(None)]] {
            let now = Found { entries: known_entries(entries.into_iter().map(|it| (false, it)).collect()), ..found(&[], &["other"]) };
            assert_eq!(after(now), (vec!["other".into()], vec![]));
        }
    }

    /// One source cannot fill the file that all of them share.
    #[test]
    fn a_plugin_list_with_too_much_text_only_fails_its_source() {
        let read = |count: usize| {
            let entry = |it| serde_json::json!({ "name": format!("plugin-{it}"), "source": "./a", "description": "é".repeat(600) });
            let list = serde_json::json!({ "plugins": (0..count).map(entry).collect::<Vec<_>>() }).to_string();
            PluginList::read("team/tools", COMMIT, catalog::PLACES[0], list.as_bytes(), &Value::Null)
        };
        assert!(read(300).is_ok());
        let error = read(500).err().unwrap().to_string();
        assert!(error.contains("demais para o Braid guardar"), "{error}");
        let (kept, failed) = after(Found { plugins: read(500).map(Some), ..found(&["new"], &[]) });
        assert_eq!((kept, failed.len()), (vec!["new".into(), "old".into()], 1));
    }

    #[test]
    fn the_plugin_list_comes_from_the_first_place_that_exists() {
        let node = |path: &str, size: usize| serde_json::json!({ "path": path, "size": size });
        let [first, second] = catalog::PLACES;
        let limit = catalog::MAX_BYTES;
        assert_eq!(plugin_place(&[node("README.md", 1)]).unwrap(), None);
        assert_eq!(plugin_place(&[node(second, 1), node(first, limit)]).unwrap(), Some(first));
        assert_eq!(plugin_place(&[node(second, 1)]).unwrap(), Some(second));
        let error = plugin_place(&[node(first, limit + 1), node(second, 1)]).unwrap_err().to_string();
        assert!(error.contains("passa de 4 MiB"), "{error}");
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
        let new = |source| Ok(Found { entries: known_entries(vec![(true, Ok(Some(skill(source, "new"))))]), plugins: Ok(None) });
        let found = || {
            vec![
                ("team/tools".to_owned(), new("team/tools")),
                ("team/other".to_owned(), new("team/other")),
                (ANTHROPIC.to_owned(), new(ANTHROPIC)),
                (VERCEL.to_owned(), refuse("O GitHub aceita 60 consultas por hora.")),
            ]
        };
        // While the consultation was on its way.
        catalog.change_source("team/tools".into(), false).unwrap();
        catalog.disabled = vec![ANTHROPIC.into()];
        assert_eq!(catalog.merge(found()), [
            Unavailable { source: VERCEL.into(), reason: "O GitHub aceita 60 consultas por hora.".into() },
        ]);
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
            let entries = discover(&c, id).await.unwrap_or_else(|error| panic!("{id}: {error}")).entries.read;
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
            let r = match discover(&c, id).await {
                Ok(found) => found,
                Err(error) => {
                    failed.push(format!("{id}: {error}"));
                    continue;
                }
            };
            failed.extend(r.problem());
            let list = r.plugins.unwrap();
            let plugins = list.as_ref().map_or(0, |list| list.plugins.len());
            assert_eq!(plugins > 0, id == PLUGINS, "{id}");
            if let Some(list) = list {
                eprintln!("{id} uses {} of {MAX_LIST_BYTES} bytes", serde_json::to_vec(&list).unwrap().len());
            }
            let r = r.entries.read;
            assert_eq!(r.is_empty(), [UPSTASH, PLUGINS].contains(&id), "{id}");
            eprintln!("{id} {:?} and {plugins} plugins", r.iter().map(|i| &i.id).collect::<Vec<_>>());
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
