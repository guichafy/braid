//! Discovery and local approvals are separate. A repository only refers to IDs.
//! Neither project files nor the webview supply executable packages or download URLs.
use super::toolkit::{self, Toolkit};
use crate::acp::config_store::{data_file_path, write_private_atomic};
use crate::error::{AppError, AppResult};
use crate::ManagedAppState;
use futures_util::{stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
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
            .any(|i| i.pinned && i.server == server && i.entry.id == id)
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
    (1..=80).contains(&name.len())
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn commit(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|c| c.is_ascii_hexdigit())
}

fn version(value: &str) -> bool {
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
    pub hash: String,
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
                    "figmify" | "chrome-devtools" | "filesystem" | "sequential-thinking"
                )
                && !toolkit::SERVERS.iter().any(|s| s.id == self.id);
        }
        (matches!(self.source.as_str(), SHADCN | VERCEL | ANTHROPIC) || custom(&self.source))
            && commit(&self.version)
            && !toolkit::SKILLS.iter().any(|s| s.id == self.id)
    }
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Store {
    #[serde(default)]
    added: Vec<String>,
    #[serde(default)]
    preview: Vec<Entry>,
    disabled: Vec<String>,
    cached: Vec<Entry>,
    pub pins: Vec<Entry>,
}

impl Store {
    fn path(repo: &Path) -> AppResult<PathBuf> {
        let key = Sha256::digest(repo.as_os_str().as_encoded_bytes());
        let key: String = key.iter().map(|b| format!("{b:02x}")).collect();
        data_file_path(&format!("marketplace-v1/{key}.json"))
    }

    fn load(repo: &Path) -> AppResult<Self> {
        let bytes = match fs::read(Self::path(repo)?) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err(invalid()),
        };
        let mut data: Self = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        data.added.retain(|id| custom(id));
        data.preview.retain(Entry::valid);
        data.pins.retain(Entry::valid);
        data.cached.retain(Entry::valid);
        Ok(data)
    }

    pub fn for_repo(repo: Option<&Path>) -> Self {
        repo.and_then(|r| Self::load(r).ok()).unwrap_or_default()
    }

    fn save(&self, repo: &Path) -> AppResult<()> {
        write_private_atomic(&Self::path(repo)?, &serde_json::to_vec(self)?).map_err(|_| invalid())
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

    pub fn view(self, active: &toolkit::ToolkitChoice, repo: Option<&Path>) -> Market {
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
        // A hidden pin still owns its ID in other profiles of the project.
        let mut occupied = std::collections::HashSet::new();
        let mut items = Vec::new();
        for (pinned, entries) in [(true, self.pins), (false, self.cached)] {
            for entry in entries {
                let server = entry.is_server();

                let available = sources.iter().any(|s| s.enabled && s.id == entry.source);
                if (!pinned && !available) || !occupied.insert((server, entry.id.clone())) {
                    continue;
                }
                let selected = if server {
                    &active.servers
                } else {
                    &active.skills
                };
                if !available && !selected.contains(&entry.id) {
                    continue;
                }
                let verified = pinned
                    && !server
                    && repo.is_some_and(|root| toolkit::verified(root, &entry.id, &entry.hash));
                items.push(Item {
                    verified,
                    active: pinned && selected.contains(&entry.id),
                    entry,
                    server,
                    pinned,
                });
            }
        }
        Market { sources, items }
    }
}

#[derive(Debug, Serialize)]
pub(super) struct Market {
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
struct Item {
    #[serde(flatten)]
    entry: Entry,
    server: bool,
    pinned: bool,
    verified: bool,
    active: bool,
}

fn client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(14))
        .user_agent("Figmify-Marketplace")
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| invalid())
}

async fn get(client: &reqwest::Client, url: String, limit: usize) -> Option<Vec<u8>> {
    let mut response = client.get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > limit {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

async fn tree(client: &reqwest::Client, source: &str, revision: &str) -> Option<Value> {
    let url = format!("https://api.github.com/repos/{source}/git/trees/{revision}?recursive=1");
    let tree: Value = serde_json::from_slice(&get(client, url, 6 * 1024 * 1024).await?).ok()?;
    (tree["truncated"] == false && commit(tree["sha"].as_str()?)).then_some(tree)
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
        hash: String::new(),
    };
    entry.valid().then_some(entry)
}

async fn discover(client: &reqwest::Client, source: &str) -> Option<Vec<Entry>> {
    if source == UPSTASH {
        let (name, release) = toolkit::SERVERS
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
                    && !toolkit::SKILLS
                        .iter()
                        .any(|s| s.source == source && s.path == path)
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

fn repo(state: &ManagedAppState) -> AppResult<PathBuf> {
    state
        .workspace
        .lock()
        .target_repo_path
        .clone()
        .ok_or_else(invalid)
}

#[derive(Debug, Serialize)]
pub struct Refresh {
    toolkit: Toolkit,
    failed: Vec<String>,
}

#[tauri::command]
pub async fn refresh_marketplace(state: State<'_, ManagedAppState>) -> AppResult<Refresh> {
    let root = repo(&state)?;
    let original = Store::load(&root)?;
    let client = client()?;
    let selected: Vec<_> = original
        .ids()
        .filter(|id| original.enabled(id))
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

    let ws = state.workspace.lock();
    if ws.target_repo_path.as_ref() != Some(&root) {
        return Err(invalid());
    }
    let mut store = Store::load(&root)?;
    let mut failed = Vec::new();
    for (id, entries) in results {
        if !store.enabled(&id) {
            continue;
        }
        if let Some(entries) = entries {
            store.cached.retain(|entry| entry.source != id);
            store.cached.extend(entries);
        } else {
            failed.push(id.to_owned());
        }
    }
    store.save(&root)?;
    Ok(Refresh {
        toolkit: toolkit::describe(&ws),
        failed,
    })
}

#[tauri::command]
pub async fn set_marketplace_sources(
    enabled: Vec<String>,
    state: State<'_, ManagedAppState>,
) -> AppResult<Toolkit> {
    let _turn = state.reserve_turn()?;
    let ws = state.workspace.lock();
    let root = ws.target_repo_path.as_deref().ok_or_else(invalid)?;
    let mut store = Store::load(root)?;
    if enabled.iter().any(|id| !store.ids().any(|s| s == id)) {
        return Err(invalid());
    }
    store.disabled = store
        .ids()
        .filter(|id| !enabled.iter().any(|s| s == id))
        .map(str::to_owned)
        .collect();
    store.save(root)?;
    Ok(toolkit::describe(&ws))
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
    let root = repo(&state)?;
    let source = repository(&input).ok_or_else(|| {
        AppError::InvalidInput(
            "Informe um repositório público no formato autor/repositório ou um link do GitHub."
                .into(),
        )
    })?;
    if Store::load(&root)?.ids().any(|s| s == source) {
        return Err(AppError::InvalidInput(
            "Esta fonte já está cadastrada neste projeto.".into(),
        ));
    }
    let entries = discover(&client()?, &source).await.ok_or_else(|| {
        AppError::InvalidInput(
            "Não foi possível localizar recursos compatíveis. Confira o repositório público e a conexão.".into(),
        )
    })?;
    let ws = state.workspace.lock();
    if ws.target_repo_path.as_ref() != Some(&root) {
        return Err(invalid());
    }
    let mut store = Store::load(&root)?;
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
    // The webview can only confirm the selection discovered for this project.
    store.preview = entries;
    store.save(&root)?;
    Ok(preview)
}

impl Store {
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
    let ws = state.workspace.lock();
    let root = ws.target_repo_path.as_deref().ok_or_else(invalid)?;
    let mut store = Store::load(root)?;
    store.change_source(source, add)?;
    store.save(root)?;
    Ok(toolkit::describe(&ws))
}

async fn download_skill(
    client: &reqwest::Client,
    item: &Entry,
) -> AppResult<Vec<(PathBuf, Vec<u8>)>> {
    let data = tree(client, &item.source, &item.version)
        .await
        .ok_or_else(invalid)?;
    if data["sha"] != item.version {
        return Err(invalid());
    }
    let prefix = format!("skills/{}/", item.folder);
    let mut files = Vec::new();
    let mut total = 0u64;
    for node in data["tree"].as_array().ok_or_else(invalid)? {
        let Some(path) = node["path"].as_str().and_then(|p| p.strip_prefix(&prefix)) else {
            continue;
        };
        if node["type"] == "tree" {
            continue;
        }
        let size = node["size"].as_u64().ok_or_else(invalid)?;
        total = total.checked_add(size).ok_or_else(invalid)?;
        if !matches!(node["mode"].as_str(), Some("100644" | "100755"))
            || files.len() >= 300
            || total > 4 * 1024 * 1024
            || path.len() > 512
            || path.split('/').any(|part| {
                part.is_empty()
                    || part == "."
                    || part == ".."
                    || !part
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            })
        {
            return Err(invalid());
        }
        files.push((path.to_owned(), size as usize));
    }
    let result = stream::iter(files)
        .map(|(path, size)| {
            let url = format!(
                "https://raw.githubusercontent.com/{}/{}/skills/{}/{}",
                item.source, item.version, item.folder, path
            );
            async move {
                let bytes = get(client, url, size).await.ok_or_else(invalid)?;
                if bytes.len() != size {
                    return Err(invalid());
                }
                Ok((PathBuf::from(path), bytes))
            }
        })
        .buffered(6)
        .collect::<Vec<_>>()
        .await
        .into_iter()
        .collect::<AppResult<Vec<_>>>()?;
    let main = result
        .iter()
        .find(|(p, _)| p == Path::new("SKILL.md"))
        .ok_or_else(invalid)?;
    if field(
        std::str::from_utf8(&main.1).map_err(|_| invalid())?,
        "name:",
    ) != Some(&item.id)
    {
        return Err(invalid());
    }
    Ok(result)
}

/// The UI confirms an identity already discovered here. Reopening the project uses
/// this exact commit or npm version, even if the remote marketplace has changed.
#[tauri::command]
pub async fn approve_marketplace_item(
    source: String,
    id: String,
    version: String,
    state: State<'_, ManagedAppState>,
) -> AppResult<Toolkit> {
    let _exclusive = super::shadcn_cli::exclusive(&state).await?;
    let root = repo(&state)?;
    let store = Store::load(&root)?;
    if !store.enabled(&source) {
        return Err(invalid());
    }
    let mut item = store
        .cached
        .into_iter()
        .find(|s| s.source == source && s.id == id && s.version == version)
        .ok_or_else(invalid)?;
    if store
        .pins
        .iter()
        .any(|p| p.id == item.id && p.is_server() == item.is_server() && p.source != item.source)
    {
        return Err(AppError::InvalidInput(
            "Já existe um recurso com este nome aprovado por outra fonte.".into(),
        ));
    }
    if !item.is_server() {
        let files = download_skill(&client()?, &item).await?;
        item.hash = toolkit::digest(&files);
        toolkit::install_files(&root, &item.id, &files)?;
        if !toolkit::verified(&root, &item.id, &item.hash) {
            return Err(AppError::InvalidInput(
                "Já existe uma cópia diferente da skill. As pastas existentes foram preservadas."
                    .into(),
            ));
        }
    }
    let ws = state.workspace.lock();
    if ws.target_repo_path.as_ref() != Some(&root) {
        return Err(invalid());
    }
    let mut store = Store::load(&root)?;
    if !store.enabled(&source) {
        return Err(invalid());
    }
    store
        .pins
        .retain(|p| p.id != id || p.is_server() != item.is_server());
    store.pins.push(item);
    store.save(&root)?;
    Ok(toolkit::describe(&ws))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_sources_hide_offers_but_keep_active_pins() {
        let mut item = Entry {
            id: "memory".into(),
            source: MCP.into(),
            version: "2.2.4".into(),
            summary: String::new(),
            folder: "memory".into(),
            npm: None,
            hash: String::new(),
        };
        assert!(item.valid());
        let store = Store {
            disabled: vec![MCP.into()],
            pins: vec![item.clone()],
            cached: vec![item.clone()],
            ..Default::default()
        };
        let active = toolkit::ToolkitChoice {
            skills: vec![],
            servers: vec!["memory".into()],
        };
        let view = store.view(&active, None);
        assert_eq!(view.items.len(), 1);
        assert!(view.contains_pin("memory", true));
        assert!(!view.sources.iter().find(|s| s.id == MCP).unwrap().enabled);
        let inactive = Store {
            disabled: vec![MCP.into()],
            cached: vec![item.clone()],
            ..Default::default()
        };
        assert!(inactive.view(&active, None).items.is_empty());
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
            source: source.clone(),
            id: "tools-mcp".into(),
            npm: Some("@team/tools-mcp".into()),
            folder: "root".into(),
            version: "1.2.3".into(),
            summary: String::new(),
            hash: String::new(),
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
        let mut store = Store::default();
        assert!(store.change_source(source.clone(), true).is_err());
        store.preview.push(item);
        assert!(store.change_source("other/source".into(), true).is_err());
        store.change_source(source.clone(), true).unwrap();
        assert!(store.enabled(&source));
        assert!(store.pins.is_empty());
        assert!(store.change_source(source.clone(), true).is_err());
        assert!(store.change_source(SHADCN.into(), false).is_err());
        store.disabled.push(source.clone());
        store.change_source(source.clone(), false).unwrap();
        assert!(store.cached.is_empty() && store.disabled.is_empty() && !store.enabled(&source));
    }

    #[tokio::test]
    async fn live_custom_repositories_offer_skills_and_published_mcps() {
        if std::env::var_os("FIGMIFY_TEST_MARKETPLACE").is_none() {
            return;
        }
        let c = client().unwrap();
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
        if std::env::var_os("FIGMIFY_TEST_MARKETPLACE").is_none() {
            return;
        }
        let c = client().unwrap();
        let mut failed = vec![];
        for (id, _) in SOURCES {
            let Some(r) = discover(&c, id).await else {
                failed.push(id);
                continue;
            };
            eprintln!("{id} {:?}", r.iter().map(|i| &i.id).collect::<Vec<_>>());
            if id == ANTHROPIC {
                let item = r.iter().find(|i| i.id == "frontend-design").unwrap();
                let files = download_skill(&c, item).await.unwrap();
                let repo = tempfile::tempdir().unwrap();
                toolkit::install_files(repo.path(), &item.id, &files).unwrap();
                assert!(toolkit::verified(
                    repo.path(),
                    &item.id,
                    &toolkit::digest(&files)
                ));
            }
        }
        assert!(failed.is_empty(), "{failed:?}");
    }
}
