//! Public documentation is fetched as data. Only Chrome-generated pixels leave the backend.
use super::{digest, qualified_item, storage_error, Store};
use crate::browser::registry_example::{ExampleRenderer, Replay};
use crate::design_systems::{registry, registry_preview::Snapshot, shadcn_cli};
use crate::error::AppResult;
use crate::ManagedAppState;
use base64::{engine::general_purpose::STANDARD, Engine};
use parking_lot::Mutex;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio::{sync::oneshot, time::timeout};

#[derive(Default)]
pub struct CaptureJob(Mutex<Option<Running>>);

struct Running {
    id: String,
    _stop: oneshot::Sender<()>,
    pending: Option<(String, oneshot::Sender<bool>)>,
}

impl CaptureJob {
    fn start(&self, id: &str) -> oneshot::Receiver<()> {
        let (stop, cancelled) = oneshot::channel();
        *self.0.lock() = Some(Running {
            id: id.into(),
            _stop: stop,
            pending: None,
        });
        cancelled
    }

    fn ask(&self, id: &str, revision: &str) -> Option<oneshot::Receiver<bool>> {
        let mut active = self.0.lock();
        let running = active.as_mut().filter(|r| r.id == id)?;
        let (send, answer) = oneshot::channel();
        running.pending = Some((revision.into(), send));
        Some(answer)
    }

    fn decide(&self, id: &str, revision: &str, allow: bool) -> bool {
        let mut active = self.0.lock();
        active
            .as_mut()
            .filter(|r| r.id == id)
            .and_then(|r| r.pending.take_if(|(key, _)| key == revision))
            .is_some_and(|(_, send)| send.send(allow).is_ok())
    }
}

#[derive(Serialize)]
pub struct ExampleOffer {
    components: Vec<String>,
    revision: String,
    items: Vec<String>,
}

#[tauri::command]
pub fn decide_library_examples(
    job: State<'_, CaptureJob>,
    id: String,
    revision: String,
    allow: bool,
) -> AppResult<()> {
    if !job.decide(&id, &revision, allow) {
        return Err(crate::error::AppError::InvalidInput(
            "Esta solicitação de captura expirou.".into(),
        ));
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
pub struct Example {
    light: String,
    dark: String,
    #[serde(default)]
    usage: bool,
}

impl Example {
    fn fresh(&self, age: Duration) -> bool {
        !self.usage && age < Duration::from_secs(7 * 86400)
    }

    fn valid(&self) -> bool {
        [&self.light, &self.dark].iter().all(|data| {
            data.len() < 256 * 1024
                && STANDARD.decode(data.as_bytes()).is_ok_and(|bytes| {
                    bytes.starts_with(b"RIFF")
                        && bytes.get(8..12) == Some(b"WEBP")
                        && imagesize::blob_size(&bytes).is_ok_and(|size| {
                            size.width == 1040 && (1..=1000).contains(&size.height)
                        })
                })
        })
    }
}

fn cache_path(store: &Store, id: &str) -> Option<PathBuf> {
    let revision = store.revisions.get(id.split_once('/')?.0)?;
    let key = digest(format!("{}:{revision}:{id}", store.scope).as_bytes());
    Some(store.path.parent()?.join("examples-v2").join(key))
}

fn cached(path: &Path) -> Option<Example> {
    let file = std::fs::File::open(path).ok()?;
    if file.metadata().ok()?.len() > 524_400 {
        return None;
    }
    let example: Example = serde_json::from_reader(file).ok()?;
    example.valid().then_some(example)
}

#[tauri::command]
pub async fn library_example(
    state: State<'_, ManagedAppState>,
    scope: String,
    config_revision: String,
    item: String,
) -> AppResult<Option<Example>> {
    let workspace = state.workspace.clone();
    tokio::task::spawn_blocking(move || {
        let store = Store::open(&crate::dev_server::data_dir()?, &workspace.lock())?;
        if store.scope != scope
            || store.config_revision != config_revision
            || !qualified_item(&item)
        {
            return Ok(None);
        }
        Ok(cache_path(&store, &item).and_then(|path| cached(&path)))
    })
    .await
    .map_err(|_| storage_error())?
}

// Only simple, unauthenticated templates are eligible. Discard the item endpoint,
// including style and any opaque path, before looking for documentation.
fn docs_root(template: &str) -> Option<Url> {
    let mut url = Url::parse(template).ok()?;
    let host = url.domain()?;
    if url.scheme() != "https"
        || url.port().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.password().is_some()
        || !url.username().is_empty()
        || !url.path().contains("%7Bname%7D")
        || template.contains('$')
        || !host.contains('.')
        || host.ends_with(".local")
        || host.ends_with(".localhost")
    {
        return None;
    }
    let path = url.path();
    let root = ["/r/", "/registry/"]
        .into_iter()
        .find_map(|marker| path.split_once(marker).map(|(prefix, _)| prefix))
        .filter(|prefix| {
            prefix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"/-_".contains(&b))
        })
        .unwrap_or("");
    let root = format!("{root}/");
    // The public index uses the apex domain, but documentation lives on www.
    // Select its canonical host before DNS pinning, never follow HTTP redirects.
    if host == "cult-ui.com" {
        url.set_host(Some("www.cult-ui.com")).ok()?;
    }
    url.set_path(&root);
    Some(url)
}

fn public_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && a != 0
                && a < 224
                && !(a == 100 && (64..128).contains(&b))
                && !(a == 198 && matches!(b, 18 | 19))
                && !(a == 192 && b == 0 && c == 0)
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            (0x2000..0x4000).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
        }
    }
}

struct Gallery {
    client: Client,
    posters: HashMap<String, [Url; 2]>,
}

struct Docs {
    root: Url,
    client: Client,
    pages: HashMap<String, Url>,
    assets: HashMap<Url, Arc<str>>,
    remaining: usize,
}

// Next's lazy demo loader maps the example name to a numeric module and then
// to a list of chunks. Do not fetch the entire manifest or evaluate it here.
fn demo_chunks(assets: &std::collections::BTreeMap<String, Arc<str>>, slug: &str) -> Vec<String> {
    let marker = format!(r#"/{slug}-demo":{{id:()=>"#);
    let modules: Vec<_> = assets
        .values()
        .flat_map(|body| body.split(&marker).skip(1))
        .filter_map(|tail| tail.split_once(',').map(|(id, _)| id))
        .filter(|id| !id.is_empty() && id.len() <= 10 && id.bytes().all(|b| b.is_ascii_digit()))
        .take(4)
        .collect();
    let mut paths = Vec::new();
    for id in modules {
        let key = format!(",{id},");
        for body in assets.values() {
            let Some((_, tail)) = body.split_once(&key) else {
                continue;
            };
            let Some((prefix, list)) = tail.split_once("Promise.all([") else {
                continue;
            };
            if prefix.len() > 24 {
                continue;
            }
            if let Some((list, _)) = list.split_once(']') {
                paths.extend(chunk_paths(list));
            }
        }
    }
    paths
}

fn chunk_paths(body: &str) -> impl Iterator<Item = String> + '_ {
    body.split('"')
        .filter(|path| {
            (path.starts_with("static/immutable/chunks/") || path.starts_with("static/chunks/"))
                && path.ends_with(".js")
                && path.len() < 160
                && !path.contains("..")
                && path
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"/._-~".contains(&b))
        })
        .take(12)
        .map(|path| format!("/_next/{path}"))
}

impl Docs {
    async fn pinned(domain: &str) -> Option<Client> {
        let address = tokio::net::lookup_host((domain, 443))
            .await
            .ok()?
            .find(|address| public_address(address.ip()))?;
        // Pin the validated address for all requests. Never forward cookies, credentials or redirects.
        Client::builder()
            .no_proxy()
            .resolve(domain, address)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(7))
            .user_agent("Braid/1.0")
            .build()
            .ok()
    }

    async fn open(root: Url) -> Option<Self> {
        let client = Self::pinned(root.domain()?).await?;
        let mut docs = Self {
            root,
            client,
            pages: HashMap::new(),
            assets: HashMap::new(),
            remaining: 256 << 20,
        };
        if let Some(xml) = docs
            .text(&docs.root.join("sitemap.xml").ok()?, 2 << 20)
            .await
        {
            docs.index(&xml);
        }
        Some(docs)
    }

    fn index(&mut self, xml: &str) {
        for entry in xml.split("<loc>").skip(1).take(10000) {
            let Some((link, _)) = entry.split_once("</loc>") else {
                continue;
            };
            let Ok(url) = self.root.join(link.trim()) else {
                continue;
            };
            if url.origin() != self.root.origin()
                || url.query().is_some()
                || url.fragment().is_some()
            {
                continue;
            }
            let Some(path) = url.path().strip_prefix(self.root.path()) else {
                continue;
            };
            if !path.starts_with("docs/")
                && !path.starts_with("components/")
                && !path.starts_with("backgrounds/")
                && !path.starts_with("interactions/")
                && !path.starts_with("examples/")
                && !path.starts_with("demos/")
            {
                continue;
            }
            if let Some(slug) = path.trim_end_matches('/').rsplit('/').next() {
                if let Some(parts) = path.strip_prefix("docs/") {
                    if parts.trim_end_matches('/').contains('/') {
                        self.pages
                            .entry(parts.trim_end_matches('/').replace('/', "-"))
                            .or_insert_with(|| url.clone());
                    }
                }
                self.pages.entry(slug.to_owned()).or_insert(url);
            }
        }
    }

    async fn text(&mut self, url: &Url, limit: usize) -> Option<String> {
        if self.remaining == 0
            || self.root.origin() != url.origin()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return None;
        }
        String::from_utf8(Self::bytes(&self.client, url, limit, &mut self.remaining).await?).ok()
    }

    async fn bytes(
        client: &Client,
        url: &Url,
        limit: usize,
        remaining: &mut usize,
    ) -> Option<Vec<u8>> {
        if *remaining == 0 {
            return None;
        }
        let mut response = client.get(url.clone()).send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            *remaining = remaining.saturating_sub(chunk.len());
            if bytes.len() + chunk.len() > limit || *remaining == 0 {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }
        Some(bytes)
    }

    // Read the publisher's gallery as inert markup. Resolve only known public
    // image hosts, independently of the origin allowed for executable assets.
    async fn gallery(&mut self, renderer: &mut ExampleRenderer) -> Option<Gallery> {
        let (paths, host): (&[&str], _) = match self.root.domain()? {
            "magicui.design" => (&["docs/components"], "cdn.magicui.design"),
            "ui.aceternity.com" => (&["components"], "assets.aceternity.com"),
            "www.cult-ui.com" => (&[""], "www.cult-ui.com"),
            "reactbits.dev" => return None,
            _ => (&["components", "docs/components", ""], self.root.domain()?),
        };
        let host = host.to_owned();
        let mut posters = HashMap::new();
        for path in paths {
            let Some(html) = self.text(&self.root.join(path).ok()?, 4 << 20).await else {
                continue;
            };

            for (href, sources) in renderer.gallery(&html).await? {
                let Ok(page) = self.root.join(&href) else {
                    continue;
                };
                if page.origin() != self.root.origin()
                    || page.query().is_some()
                    || page.fragment().is_some()
                {
                    continue;
                }
                let Some(relative) = page.path().strip_prefix(self.root.path()) else {
                    continue;
                };
                if ![
                    "docs/",
                    "components/",
                    "examples/",
                    "interactions/",
                    "demos/",
                    "backgrounds/",
                ]
                .iter()
                .any(|prefix| relative.starts_with(prefix))
                {
                    continue;
                }
                let Some(slug) = relative.trim_end_matches('/').rsplit('/').next() else {
                    continue;
                };
                let mut images = sources.iter().filter_map(|src| {
                    let mut url = self.root.join(src).ok()?;
                    if host == "www.cult-ui.com" && url.path() == "/_next/image" {
                        let (_, path) = url.query_pairs().find(|(k, _)| k == "url")?;
                        url = self.root.join(&path).ok()?;
                    }
                    (url.scheme() == "https"
                        && url.domain() == Some(host.as_str())
                        && url.port().is_none()
                        && url.username().is_empty()
                        && url.password().is_none()
                        && url.query().is_none()
                        && url.fragment().is_none()
                        && (url.path().ends_with(".webp") || url.path().ends_with(".png")))
                    .then_some(url)
                });
                if let Some(light) = images.next() {
                    let dark = images.next().unwrap_or_else(|| light.clone());
                    let canonical = self
                        .pages
                        .entry(slug.to_owned())
                        .or_insert_with(|| page.clone());
                    if canonical.path().trim_end_matches('/') == page.path().trim_end_matches('/') {
                        posters.entry(slug.to_owned()).or_insert([light, dark]);
                    }
                }
            }
        }
        Some(Gallery {
            client: if self.root.domain() == Some(host.as_str()) {
                self.client.clone()
            } else {
                Self::pinned(&host).await?
            },
            posters,
        })
    }

    async fn published(
        &mut self,
        renderer: &mut ExampleRenderer,
        gallery: Option<&Gallery>,
        id: &str,
    ) -> Option<Example> {
        let slug = self.slug(id)?;
        let (client, [light, dark]) = if self.root.domain()? == "reactbits.dev" {
            if !self.pages.contains_key(&slug) {
                return None;
            }
            let base = format!("assets/video/{}", slug.replace('-', ""));
            (
                &self.client,
                [
                    self.root.join(&format!("{base}-light.webp")).ok()?,
                    self.root.join(&format!("{base}.webp")).ok()?,
                ],
            )
        } else {
            let gallery = gallery?;
            (&gallery.client, gallery.posters.get(&slug)?.clone())
        };
        let single = light == dark;
        let bytes = Self::bytes(client, &light, 2 << 20, &mut self.remaining).await?;
        let light = renderer.poster(&bytes).await?;
        let dark = if single {
            light.clone()
        } else {
            let bytes = Self::bytes(client, &dark, 2 << 20, &mut self.remaining).await?;
            renderer.poster(&bytes).await?
        };
        let example = Example {
            light,
            dark,
            usage: false,
        };
        example.valid().then_some(example)
    }

    fn slug(&self, id: &str) -> Option<String> {
        let slug = id.split_once('/')?.1;
        Some(match (self.root.domain()?, slug) {
            ("ui.aceternity.com", "globe") => "3d-globe".into(),
            // Some publishers group multiple registry files in a single documented example.
            ("ui.aceternity.com", "grid") => "grid-and-dot-backgrounds".into(),
            ("ui.aceternity.com", "lamp") => "lamp-effect".into(),
            ("ui.aceternity.com", "3d-card") => "3d-card-effect".into(),
            ("ui.aceternity.com", "glowing-stars") => "glowing-stars-effect".into(),
            ("ui.aceternity.com", "cover") => "container-cover".into(),
            ("ui.aceternity.com", "input" | "label") => "signup-form".into(),
            ("ui.aceternity.com", "shooting-stars" | "stars-background") => {
                "shooting-stars-and-stars-background".into()
            }
            ("magicui.design", "client-tweet-card") => "tweet-card".into(),
            ("reactbits.dev", item) => {
                let base = ["-TS-TW", "-TS-CSS", "-JS-TW", "-JS-CSS"]
                    .iter()
                    .find_map(|suffix| item.strip_suffix(suffix))
                    .unwrap_or(item);
                let mut name = String::new();
                for (i, c) in base.chars().enumerate() {
                    if i > 0 && c.is_ascii_uppercase() {
                        name.push('-');
                    }
                    name.push(c.to_ascii_lowercase());
                }
                name
            }
            _ => self.match_slug(slug),
        })
    }

    // Keep exact matches. A variant is usable only when it points to one page.
    fn match_slug(&self, slug: &str) -> String {
        if self.pages.contains_key(slug) {
            return slug.to_owned();
        }
        let normalize = |s: &str| {
            s.chars()
                .filter(char::is_ascii_alphanumeric)
                .map(|c| c.to_ascii_lowercase())
                .collect::<String>()
        };
        let target = normalize(slug);
        let mut matches = self.pages.iter().filter(|(key, _)| {
            let base = ["-demo", "-example", "-preview"]
                .iter()
                .find_map(|suffix| key.strip_suffix(suffix))
                .unwrap_or(key);
            normalize(base) == target || normalize(key) == target
        });
        if let Some((name, page)) = matches.next() {
            if matches.all(|(_, other)| other == page) {
                return name.clone();
            }
        }
        slug.to_owned()
    }

    async fn page(&mut self, id: &str) -> Option<(Url, String)> {
        let slug = self.slug(id)?;
        let mut url = self
            .pages
            .get(&slug)
            .cloned()
            .unwrap_or(self.root.join(&format!("docs/components/{slug}")).ok()?);
        let html = match self.text(&url, 5 << 20).await {
            Some(html) => html,
            None if !self.pages.contains_key(&slug) => {
                url = self.root.join(&format!("components/{slug}")).ok()?;
                self.text(&url, 5 << 20).await?
            }
            None => return None,
        };
        Some((url, html))
    }

    async fn asset(&mut self, url: Url) -> Option<Arc<str>> {
        if let Some(body) = self.assets.get(&url) {
            return Some(body.clone());
        }
        if self.assets.len() >= 160 {
            return None;
        }
        let body: Arc<str> = self.text(&url, 4 << 20).await?.into();
        self.assets.insert(url, body.clone());
        Some(body)
    }

    async fn capture(
        &mut self,
        renderer: &mut ExampleRenderer,
        url: &Url,
        html: &str,
    ) -> Option<Example> {
        let links = renderer.prepare(html).await.ok()?;
        let mut styles = String::new();
        for href in links {
            let sheet = url.join(&href).ok()?;
            if sheet.origin() != self.root.origin() || !sheet.path().ends_with(".css") {
                continue;
            }
            styles.push_str(&self.asset(sheet).await?);
            styles.push('\n');
            if styles.len() > 6 << 20 {
                return None;
            }
        }
        let light = renderer.capture(Some(&styles), false).await.ok()?;
        let dark = renderer.capture(None, true).await.ok()?;
        let example = Example {
            light,
            dark,
            usage: false,
        };
        example.valid().then_some(example)
    }

    async fn freeze(
        &mut self,
        url: Url,
        html: String,
        inline: bool,
        links: Vec<String>,
    ) -> Option<Replay> {
        let origin = self.root.origin().ascii_serialization();
        let mut assets = std::collections::BTreeMap::new();
        let mut executable = inline;
        for link in links {
            let Ok(mut asset) = url.join(&link) else {
                continue;
            };
            asset.set_fragment(None);
            let script = asset.path().ends_with(".js") || asset.path().ends_with(".mjs");
            if !script && !asset.path().ends_with(".css") {
                continue;
            }
            let Some(body) = self.asset(asset.clone()).await else {
                continue;
            };
            assets.insert(asset.as_str().strip_prefix(&origin)?.to_owned(), body);
            executable |= script;
        }
        if let Some(slug) = url.path().trim_end_matches('/').rsplit('/').next() {
            let mut paths = std::collections::VecDeque::from(demo_chunks(&assets, slug));
            for _ in 0..24 {
                let Some(path) = paths.pop_front() else { break };
                if assets.contains_key(&path) {
                    continue;
                }
                if let Some(body) = self.asset(url.join(&path).ok()?).await {
                    paths.extend(chunk_paths(&body));
                    assets.insert(path, body);
                }
            }
        }
        // Replacing URLs inside inline scripts corrupts length-prefixed React streams.
        let html = html
            .replace(&format!("src=\"{origin}/"), "src=\"/")
            .replace(&format!("href=\"{origin}/"), "href=\"/")
            .replace(&format!("src='{origin}/"), "src='/")
            .replace(&format!("href='{origin}/"), "href='/");
        executable.then(|| Replay {
            path: url.path().to_owned(),
            html,
            assets,
        })
    }
}

// Registry JSON is data, never a command. Only freeze modules from this
// public template and the official shadcn base. No workspace dependencies.
struct Source {
    repo: PathBuf,
    template: String,
    base: String,
    style: String,
}

impl Source {
    fn endpoint(&self, id: &str) -> Option<Url> {
        if !qualified_item(id) {
            return None;
        }
        let (name, slug) = id.split_once('/')?;
        if (name == "@shadcn" || self.template.contains("{style}"))
            && !self
                .style
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        {
            return None;
        }
        if name == "@shadcn" {
            let style = match self.style.as_str() {
                "new-york" | "default" | "" => "new-york-v4",
                style => style,
            };
            return Url::parse(&format!(
                "https://ui.shadcn.com/r/styles/{style}/{slug}.json"
            ))
            .ok();
        }
        let raw = self
            .template
            .replace("{style}", &self.style)
            .replace("{name}", slug);
        if raw.contains(['{', '}']) {
            return None;
        }
        Url::parse(&raw).ok()
    }

    async fn snapshot(&self, docs: &mut Docs, id: &str, budget: &mut usize) -> Option<Snapshot> {
        let (source, _) = id.split_once('/')?;
        let mut queue = std::collections::VecDeque::from([id.to_owned()]);
        let mut seen = HashSet::from([id.to_owned()]);
        let mut graph = Vec::new();
        let mut remaining = 2_000_000usize;
        while let Some(item) = queue.pop_front() {
            let url = self.endpoint(&item)?;
            let limit = remaining.min(*budget);
            if limit == 0 {
                return None;
            }
            let bytes = if item.starts_with("@shadcn/") {
                Docs::bytes(
                    &Docs::pinned("ui.shadcn.com").await?,
                    &url,
                    limit,
                    &mut docs.remaining,
                )
                .await?
            } else {
                docs.text(&url, limit).await?.into_bytes()
            };
            remaining -= bytes.len();
            *budget -= bytes.len();
            let mut data: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
            // Ignore installation-only styles. The isolated build compiles just
            // the TSX, its inline styles and the pinned Tailwind utility classes.
            data.as_object_mut()?.remove("css");
            let detail =
                shadcn_cli::item_detail(&item, &serde_json::json!([data]).to_string()).ok()?;
            if !detail.preview_supported {
                return None;
            }
            for dep in &detail.registry_dependencies {
                let dep = if dep.contains('/') {
                    dep.clone()
                } else {
                    format!("@shadcn/{dep}")
                };
                let (owner, _) = dep.split_once('/')?;
                if !qualified_item(&dep) || (owner != source && owner != "@shadcn") {
                    return None;
                }
                if seen.insert(dep.clone()) {
                    if seen.len() > 16 {
                        return None;
                    }
                    queue.push_back(dep);
                }
            }
            graph.push(detail);
        }
        let (repo, source, base) = (self.repo.clone(), source.to_owned(), self.base.clone());
        tokio::task::spawn_blocking(move || Snapshot::prepare(repo, &source, &base, graph))
            .await
            .ok()?
            .ok()
    }
}

struct Candidate {
    item: String,
    path: PathBuf,
    documentation: Option<Replay>,
    component: Option<Snapshot>,
    usage: Option<Example>,
}

async fn render(copy: Replay) -> Option<Example> {
    let (light, dark) = timeout(Duration::from_secs(15), copy.render())
        .await
        .ok()?
        .ok()?;
    let example = Example {
        light,
        dark,
        usage: false,
    };
    example.valid().then_some(example)
}

async fn save_example(path: PathBuf, example: Example) -> Option<()> {
    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(path.parent()?).ok()?;
        crate::fs_atomic::write_atomic(&path, &serde_json::to_vec(&example).ok()?).ok()
    })
    .await
    .ok()?
}

#[tauri::command]
pub fn stop_library_examples(job: State<'_, CaptureJob>, id: String) {
    let mut active = job.0.lock();
    if active.as_ref().is_some_and(|running| running.id == id) {
        active.take();
    }
}

#[tauri::command]
pub async fn capture_library_examples(
    state: State<'_, ManagedAppState>,
    job: State<'_, CaptureJob>,
    scope: String,
    config_revision: String,
    source: String,
    items: Vec<String>,
    id: String,
    on_ready: Channel<String>,
    on_offer: Channel<ExampleOffer>,
) -> AppResult<()> {
    let cancelled = job.start(&id);
    let workspace = state.workspace.clone();
    let generate = async {
        let request = tokio::task::spawn_blocking(move || {
            let (store, root, inputs) = {
                let ws = workspace.lock();
                let store = Store::open(&crate::dev_server::data_dir().ok()?, &ws).ok()?;
                if store.scope != scope || store.config_revision != config_revision {
                    return None;
                }
                let config = registry::read_config(ws.target_repo_path.as_ref()?)?;
                let definition = &config["registries"][&source];
                let template = definition.as_str().or_else(|| {
                    let fields = definition.as_object()?;
                    if fields.len() != 1 {
                        return None;
                    }
                    fields.get("url")?.as_str()
                })?;
                let root = docs_root(template)?;
                let project = registry::project_config(&config);
                let inputs = Source {
                    repo: ws.target_repo_path.clone()?,
                    template: template.to_owned(),
                    base: project.base.unwrap_or_else(|| "radix".into()),
                    style: project.style.unwrap_or_default(),
                };
                (store, root, inputs)
            };
            let index = store
                .read()
                .ok()?
                .sources
                .into_iter()
                .find(|s| s.source == source && !s.stale)?;
            let requested: HashSet<_> = items.into_iter().collect();
            let mut missing = Vec::new();
            for item in index.items {
                if !requested.contains(&item.id) {
                    continue;
                }
                let path = cache_path(&store, &item.id)?;
                let fresh = path
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|m| m.elapsed().ok())
                    .is_some_and(|age| cached(&path).is_some_and(|example| example.fresh(age)));
                if !fresh {
                    missing.push((item.id, path));
                }
            }
            Some((root, missing, store, source, index.updated_at, inputs))
        })
        .await
        .ok()??;
        let (root, missing, store, source, updated_at, inputs) = request;
        if missing.is_empty() {
            return None;
        }
        let mut docs = Docs::open(root).await?;
        let mut renderer = ExampleRenderer::open().await.ok()?;
        let gallery = docs.gallery(&mut renderer).await;
        let mut batch = Vec::new();
        let mut budget = 64usize << 20;
        for (item, path) in missing {
            if docs.remaining == 0 {
                break;
            }
            let mut preview = docs.published(&mut renderer, gallery.as_ref(), &item).await;
            let mut documentation = None;
            let mut usage = None;
            if preview.is_none() {
                if let Some((url, html)) = docs.page(&item).await {
                    preview = docs.capture(&mut renderer, &url, &html).await;
                    if preview.is_none() {
                        usage = renderer
                            .usage(&html)
                            .await
                            .map(|(light, dark)| Example {
                                light,
                                dark,
                                usage: true,
                            })
                            .filter(Example::valid);
                        if html.len() <= budget {
                            if let Some((inline, links)) = renderer.assets(&html).await {
                                if inline || !links.is_empty() {
                                    budget -= html.len();
                                    documentation = docs.freeze(url, html, inline, links).await;
                                }
                            }
                        }
                    }
                }
            }
            if let Some(example) = preview {
                save_example(path, example).await?;
                on_ready.send(item).ok()?;
                continue;
            }
            let component = inputs.snapshot(&mut docs, &item, &mut budget).await;
            if documentation.is_some() || component.is_some() || usage.is_some() {
                batch.push(Candidate {
                    item,
                    path,
                    documentation,
                    component,
                    usage,
                });
            }
        }
        drop(renderer);
        drop(docs);
        let items: Vec<_> = batch
            .iter()
            .filter(|c| c.documentation.is_some() || c.component.is_some())
            .map(|c| c.item.clone())
            .collect();
        let allow = if items.is_empty() {
            false
        } else {
            // Consent is bound to exactly these in-memory pages and modules.
            let revision = uuid::Uuid::new_v4().to_string();
            let answer = job.ask(&id, &revision)?;
            let components = batch
                .iter()
                .filter(|c| c.component.is_some())
                .map(|c| c.item.clone())
                .collect();
            on_offer
                .send(ExampleOffer {
                    revision,
                    items,
                    components,
                })
                .ok()?;
            answer.await.ok()?
        };
        let mut compiler = None;
        for Candidate {
            item,
            path,
            documentation,
            component,
            usage,
        } in batch
        {
            let workspace = state.workspace.clone();
            let scope = store.scope.clone();
            let config_revision = store.config_revision.clone();
            let source = source.clone();
            tokio::task::spawn_blocking(move || {
                let current =
                    Store::open(&crate::dev_server::data_dir().ok()?, &workspace.lock()).ok()?;
                (current.scope == scope
                    && current.config_revision == config_revision
                    && current
                        .read()
                        .ok()?
                        .sources
                        .iter()
                        .any(|s| s.source == source && !s.stale && s.updated_at == updated_at))
                .then_some(())
            })
            .await
            .ok()??;
            let mut example = None;
            if allow {
                if let Some(copy) = documentation {
                    example = render(copy).await;
                }
                if example.is_none() {
                    if let Some(component) = component {
                        if let Ok(html) = component.render(&inputs.repo, &mut compiler).await {
                            example = render(Replay {
                                html,
                                path: "/component".into(),
                                assets: Default::default(),
                            })
                            .await;
                        }
                    }
                }
            }
            if let Some(example) =
                example.or_else(|| if cached(&path).is_none() { usage } else { None })
            {
                save_example(path, example).await?;
                on_ready.send(item).ok()?;
            }
        }
        Some(())
    };
    tokio::select! {
        _ = cancelled => {},
        _ = timeout(Duration::from_secs(300), generate) => {},
    }
    stop_library_examples(job, id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn example_cache_is_bound_to_the_profile_source_revision_and_full_item_id() {
        let data = tempfile::tempdir().unwrap();
        let mut store = Store {
            path: data.path().join("library.json"),
            origins: data.path().join("origins.json"),
            inherited: None,
            config_revision: "first".into(),
            scope: "project-profile".into(),
            revisions: [("@one".into(), "a".into()), ("@two".into(), "a".into())].into(),
        };
        let path = cache_path(&store, "@one/button").unwrap();
        assert_ne!(path, cache_path(&store, "@two/button").unwrap());
        assert_ne!(path, cache_path(&store, "@one/input").unwrap());
        store.config_revision = "other".into();
        assert_eq!(path, cache_path(&store, "@one/button").unwrap());
        store.scope = "second-profile".into();
        assert_ne!(path, cache_path(&store, "@one/button").unwrap());
        store.scope = "project-profile".into();
        store.revisions.insert("@one".into(), "b".into());
        assert_ne!(path, cache_path(&store, "@one/button").unwrap());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, r#"{"light":"UklGR","dark":"UklGR"}"#).unwrap();
        assert!(cached(&path).is_none());
    }

    #[test]
    fn examples_retry_usage_on_refresh_and_reuse_recent_visual_captures() {
        let old: Example = serde_json::from_str(r#"{"light":"a","dark":"b"}"#).unwrap();
        assert!(old.fresh(Duration::ZERO));
        assert!(!old.fresh(Duration::from_secs(7 * 86400)));
        let usage: Example =
            serde_json::from_str(r#"{"light":"a","dark":"b","usage":true}"#).unwrap();
        assert!(!usage.fresh(Duration::ZERO));
    }

    #[test]
    fn examples_resolve_only_simple_style_names_in_frozen_endpoints() {
        let mut source = Source {
            repo: PathBuf::new(),
            template: "https://site.example/r/{style}/{name}.json".into(),
            base: "radix".into(),
            style: "new-york".into(),
        };
        assert_eq!(
            source.endpoint("@team/button").unwrap().path(),
            "/r/new-york/button.json"
        );
        assert_eq!(
            source.endpoint("@shadcn/button").unwrap().path(),
            "/r/styles/new-york-v4/button.json"
        );
        source.style = "unexpected/path".into();
        assert!(source.endpoint("@team/button").is_none());
        assert!(source.endpoint("@shadcn/button").is_none());
    }

    #[test]
    fn examples_require_public_templates_and_public_addresses() {
        for url in [
            "http://localhost/r/{name}.json",
            "https://user@site.example/r/{name}.json",
            "https://site.example/r/{name}.json?key=test",
            "https://site.example:9443/r/{name}.json",
            "https://localhost/r/{name}.json",
            "https://${HOST}/r/{name}",
        ] {
            assert!(docs_root(url).is_none());
        }
        for ip in [
            "127.0.0.1",
            "10.0.0.1",
            "192.168.1.5",
            "100.64.1.2",
            "::1",
            "::ffff:127.0.0.1",
            "fe80::1",
            "fc00::1",
        ] {
            assert!(!public_address(ip.parse().unwrap()));
        }
        assert_eq!(
            docs_root("https://site.example/ui/r/{style}/{name}.json")
                .unwrap()
                .as_str(),
            "https://site.example/ui/"
        );
    }

    #[tokio::test]
    async fn examples_freeze_only_the_requested_lazy_demo_and_its_dependencies() {
        let root = Url::parse("https://site.example/").unwrap();
        let mut docs = Docs {
            root: root.clone(), client: Client::new(), pages: HashMap::new(), remaining: 0,
            assets: [
                ("/index.js", r#""/qr-code-demo":{id:()=>42,module:()=>e.A(42)}"#),
                ("/loader.js", r#"0,42,s=>{s.v(t=>Promise.all(["static/chunks/qr.js"]))},43,s=>{s.v(t=>Promise.all(["static/chunks/other.js"]))}"#),
                ("/_next/static/chunks/qr.js", r#"["static/chunks/draw.js","static/chunks/../secret.js"]"#),
                ("/_next/static/chunks/draw.js", "draw()"),
                ("/_next/static/chunks/other.js", "other()"),
                ("/_next/static/secret.js", "ignored()"),
            ].into_iter().map(|(path, body)| (root.join(path).unwrap(),Arc::from(body))).collect()
        };
        let copy = docs
            .freeze(
                root.join("docs/qr-code").unwrap(),
                String::new(),
                false,
                vec!["/index.js".into(), "/loader.js".into()],
            )
            .await
            .unwrap();
        assert_eq!(copy.assets.len(), 4);
        assert!(copy.assets.contains_key("/_next/static/chunks/draw.js"));
        assert!(copy.assets.contains_key("/_next/static/chunks/qr.js"));
    }

    #[test]
    fn shared_gallery_examples_only_match_their_publisher() {
        let mut docs = Docs {
            root: Url::parse("https://ui.aceternity.com/").unwrap(),
            client: Client::new(),
            assets: HashMap::new(),
            pages: HashMap::new(),
            remaining: 10,
        };
        for (name, page) in [
            ("lamp", "lamp-effect"),
            ("3d-card", "3d-card-effect"),
            ("glowing-stars", "glowing-stars-effect"),
            ("grid", "grid-and-dot-backgrounds"),
            ("cover", "container-cover"),
            ("stars-background", "shooting-stars-and-stars-background"),
            ("shooting-stars", "shooting-stars-and-stars-background"),
            ("input", "signup-form"),
            ("label", "signup-form"),
        ] {
            assert_eq!(docs.slug(&format!("@aceternity/{name}")).unwrap(), page);
        }
        docs.root = Url::parse("https://magicui.design/").unwrap();
        assert_eq!(
            docs.slug("@magicui/client-tweet-card").unwrap(),
            "tweet-card"
        );
        assert_eq!(docs.slug("@magicui/grid").unwrap(), "grid");
        docs.root = Url::parse("https://site.example/").unwrap();
        assert_eq!(
            docs.slug("@other/client-tweet-card").unwrap(),
            "client-tweet-card"
        );
        assert_eq!(docs.slug("@other/input").unwrap(), "input");
    }

    #[test]
    fn generic_example_pages_match_variants_without_guessing_similar_names() {
        let mut docs = Docs {
            root: Url::parse("https://site.example/").unwrap(),
            client: Client::new(),
            assets: HashMap::new(),
            pages: HashMap::new(),
            remaining: 10,
        };
        docs.index("<loc>/interactions/OrbitCard</loc><loc>/examples/scroll_area-demo</loc><loc>/docs/button-group</loc><loc>https://other.example/docs/alert</loc>");
        assert_eq!(docs.slug("@other/orbit-card").unwrap(), "OrbitCard");
        assert_eq!(docs.slug("@other/scroll-area").unwrap(), "scroll_area-demo");
        assert_eq!(docs.slug("@other/button").unwrap(), "button");
        assert!(!docs.pages.contains_key("alert"));
        docs.index("<loc>/components/Orbit_Card</loc>");
        assert_eq!(docs.slug("@other/orbit-card").unwrap(), "orbit-card");
    }

    #[test]
    fn examples_match_same_origin_documentation_by_exact_slug() {
        let mut docs = Docs {
            root: Url::parse("https://site.example/").unwrap(),
            client: Client::new(),
            assets: HashMap::new(),
            pages: HashMap::new(),
            remaining: 10,
        };
        docs.index("<loc>https://other.example/docs/button</loc><loc>/marketing/input</loc><loc>/docs/ui/menu/</loc>");
        assert_eq!(docs.pages.len(), 2);
        assert!(!docs.pages.contains_key("input"));
        assert!(!docs.pages.contains_key("button"));
        assert_eq!(docs.pages["menu"].path(), "/docs/ui/menu/");
        docs.index(
            "<loc>/docs/backgrounds/fireworks</loc><loc>/docs/vue/backgrounds/fireworks</loc>",
        );
        assert_eq!(
            docs.pages["backgrounds-fireworks"].path(),
            "/docs/backgrounds/fireworks"
        );
    }
}

#[cfg(test)]
mod approval_tests {
    use super::*;

    #[tokio::test]
    async fn approval_is_single_use_and_bound_to_the_current_registry_batch() {
        let jobs = CaptureJob::default();
        let _active = jobs.start("one");
        let mut response = jobs.ask("one", "revision").unwrap();
        assert!(!jobs.decide("other", "revision", true));
        assert!(!jobs.decide("one", "earlier", true));
        assert!(response.try_recv().is_err());
        assert!(jobs.decide("one", "revision", false));
        assert!(!response.await.unwrap());
        assert!(!jobs.decide("one", "revision", true));
        let stale = jobs.ask("one", "second").unwrap();
        let _next = jobs.start("two");
        assert!(stale.await.is_err());
        assert!(!jobs.decide("one", "second", true));
        let current = jobs.ask("two", "third").unwrap();
        assert!(jobs.decide("two", "third", true));
        assert!(current.await.unwrap());
    }
}

#[cfg(all(test, feature = "integration-inputs"))]
#[tokio::test]
#[ignore = "Requer Chrome local"]
async fn authorized_example_uses_only_the_frozen_origin_assets() {
    let root = Url::parse("https://site.example/").unwrap();
    let page = root.join("docs/components/menu").unwrap();
    let module = root.join("app.js?version=1").unwrap();
    let html = r#"<div class="preview"></div><script>window.url = "https://site.example/docs"</script><script src="https://site.example/app.js?version=1"></script>"#;
    let mut docs = Docs {
        root,
        client: Client::new(),
        pages: HashMap::new(),
        remaining: 0,
        assets: [(
            module.clone(),
            Arc::from("document.querySelector('.preview').innerHTML = '<button>Menu</button>'"),
        )]
        .into(),
    };
    let mut renderer = ExampleRenderer::open().await.unwrap();
    assert!(renderer.prepare(html).await.is_err());
    let (inline, links) = renderer.assets(html).await.unwrap();
    let copy = docs.freeze(page, html.into(), inline, links).await.unwrap();
    assert!(copy
        .html
        .contains(r#"window.url = "https://site.example/docs""#));
    docs.assets
        .insert(module, Arc::from("document.body.remove()"));
    let (light, dark) = copy.render().await.unwrap();
    assert!(Example {
        light,
        dark,
        usage: false
    }
    .valid());
}
