//! Registry sources are data for the browser bundler. Only Braid-owned inputs may be executed here.
use super::{
    changed,
    library_store::{self, digest, Evidence, Origin},
    PreparedPage,
};
use crate::{
    acp::files::scoped_entry,
    design_systems::{
        npx::ProcessGroup,
        registry::{self, DetectedShadcnConfig},
        shadcn_cli::{self, ItemDetail},
        shadcn_theme::project_css,
    },
    dev_server::runner::resolve_binary_outside_repo,
    error::{AppError, AppResult},
    storybook::{preview_exports, Role, ScannedComponent},
    workspace::{web_app::scheme::SHADCN_SEMANTIC_DEFAULTS, WorkspaceState},
};
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, LazyLock},
    time::Duration,
};

type Workspace = Arc<Mutex<WorkspaceState>>;
type Runtime = (&'static str, &'static str);
macro_rules! runtime {
    ($base:literal) => {
        (
            include_str!(concat!("runtime/", $base, "/package.json")),
            include_str!(concat!("runtime/", $base, "/package-lock.json")),
        )
    };
}
const TOOLS: Runtime = runtime!("tools");
const BUNDLE: &str = include_str!("bundle.mjs");

fn incompatible() -> AppError {
    AppError::InvalidInput(
        "Este item exige uma configuração ou um recurso incompatível com a prévia temporária."
            .into(),
    )
}
fn dependency() -> AppError {
    AppError::InvalidInput(
        "O item exige uma dependência ou versão fora do conjunto verificado para esta base.".into(),
    )
}
fn unavailable() -> AppError {
    AppError::InvalidInput("Não foi possível preparar as dependências ou compilar a prévia. Confira a rede e a instalação do Node.js.".into())
}

#[derive(Clone, PartialEq)]
pub(super) struct Context {
    repo: PathBuf,
    config: DetectedShadcnConfig,
    config_revision: String,
    profile: String,
    theme: String,
}

fn normalized_theme(repo: &Path, config: &DetectedShadcnConfig) -> String {
    project_css::read_project_theme(repo, config)
        .filter(|t| t.skipped.is_empty())
        .map(|mut t| {
            if let Some(radius) = t.radius {
                t.css.push_str(&format!(":root{{--radius:{radius}}}"));
            }
            t.css
        })
        .unwrap_or_default()
}

impl Context {
    pub(super) fn unchanged(&self) -> bool {
        registry::read_config(&self.repo)
            .and_then(|config| serde_json::to_vec(&config).ok())
            .is_some_and(|raw| digest(&raw) == self.config_revision)
            && normalized_theme(&self.repo, &self.config) == self.theme
    }

    fn read(ws: &WorkspaceState, scope: &str, item: &str) -> AppResult<Self> {
        let config_revision = library_store::preview_revision(ws, scope, item)?;
        let repo = ws.target_repo_path.clone().ok_or_else(changed)?;
        let raw = registry::read_config(&repo).ok_or_else(changed)?;
        if digest(&serde_json::to_vec(&raw)?) != config_revision {
            return Err(changed());
        }
        let config = registry::project_config(&raw);
        if !matches!(
            (config.base.as_deref(), ws.active_ds().primitives.as_str()),
            (Some("base"), "base-ui") | (Some("radix"), "radix-ui")
        ) || config.tsx == Some(false)
            || config.rtl == Some(true)
            || config
                .icon_library
                .as_deref()
                .is_some_and(|icons| icons != "lucide")
        {
            return Err(incompatible());
        }
        let theme = normalized_theme(&repo, &config);
        Ok(Self {
            repo,
            config,
            config_revision,
            theme,
            profile: digest(&serde_json::to_vec(ws.active_ds())?),
        })
    }

    pub(super) fn active(&self, ws: &WorkspaceState) -> bool {
        ws.target_repo_path.as_ref() == Some(&self.repo)
            && serde_json::to_vec(ws.active_ds()).is_ok_and(|p| digest(&p) == self.profile)
    }

    pub(super) async fn check(&self, ws: Workspace, scope: &str, item: &str) -> AppResult<()> {
        let now = context(ws, scope, item).await?;
        (now == *self).then_some(()).ok_or_else(changed)
    }

    fn runtime(&self) -> Runtime {
        if self.config.base.as_deref() == Some("base") {
            runtime!("base")
        } else {
            runtime!("radix")
        }
    }

    fn permits(&self, id: &str) -> bool {
        library_store::qualified_item(id)
            && id.split_once('/').is_some_and(|(name, _)| {
                name == "@shadcn" || self.config.registries.iter().any(|n| n == name)
            })
    }
}

pub(super) async fn context(ws: Workspace, scope: &str, item: &str) -> AppResult<Context> {
    let (scope, item) = (scope.to_owned(), item.to_owned());
    tokio::task::spawn_blocking(move || Context::read(&ws.lock(), &scope, &item))
        .await
        .map_err(|_| changed())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviewOffer {
    id: String,
    pub(super) revision: String,
    dependencies: Vec<String>,
    pub(super) choices: Vec<Group>,
    base: String,
    theme_mode: &'static str,
}

#[derive(Clone, Serialize)]
pub(super) struct Group {
    pub(super) key: String,
    root: ScannedComponent,
    parts: Vec<ScannedComponent>,
    visible: bool,
    reason: &'static str,
}

fn key(c: &ScannedComponent) -> String {
    json!([c.file_path, c.name, c.export_type]).to_string()
}

fn groups(path: &str, content: &str, import: &str, snapshot: bool) -> AppResult<Vec<Group>> {
    static PARTS: LazyLock<BTreeMap<String, String>> = LazyLock::new(|| {
        let recipes: BTreeMap<String, String> =
            serde_json::from_str(include_str!("../../../../src/lib/componentParts.json")).unwrap();
        let mut parts = BTreeMap::new();
        for (root, suffixes) in recipes {
            for suffix in suffixes.split_whitespace() {
                parts.insert(format!("{root}{suffix}"), root.clone());
            }
        }
        parts
    });
    let (mut entries, discovery) = preview_exports(path, content, import);
    if discovery.partial || entries.len() > 100 {
        return Err(incompatible());
    }
    entries.retain(|c| discovery.by_id[&c.id].react);
    let mut parents = BTreeMap::new();
    for c in &entries {
        let facts = &discovery.by_id[&c.id];
        let parent = facts.parent_id.clone().or_else(|| {
            let name = PARTS.get(&c.name)?;
            entries
                .iter()
                .find(|p| &p.name == name)
                .map(|p| p.id.clone())
        });
        if let Some(id) = parent {
            parents.insert(c.id.clone(), id);
        }
    }
    // A required option may refer to a local string union declared above the props.
    // Only the capture uses its first literal, never evaluate a default expression.
    static FIRST_OPTION: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
            r#"(?m)^\s*(?:export\s+)?type\s+(\w+)\s*=\s*\|?\s*["']([a-zA-Z0-9_-]{1,96})["']\s*\|"#,
        )
        .unwrap()
    });
    let mut options = BTreeMap::new();
    if snapshot {
        for found in FIRST_OPTION.captures_iter(content).take(128) {
            options.insert(found[1].to_owned(), found[2].to_owned());
        }
    }
    let mut roots = vec![];
    let mut parts: BTreeMap<String, Vec<ScannedComponent>> = BTreeMap::new();
    for mut c in entries {
        let valid = |s: &str| {
            !s.is_empty()
                && s.len() <= 96
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        };
        if !valid(&c.name) || c.props.len() > 64 || c.props.iter().any(|p| p.options.len() > 64) {
            return Err(incompatible());
        }
        // Never return type expressions or literal defaults from remote source.
        for spec in &mut c.props {
            if !valid(&spec.name) {
                return Err(incompatible());
            }
            spec.default_value = None;
            if spec.required && spec.options.is_empty() {
                if let Some(first) = options.get(&spec.prop_type) {
                    spec.options.push(first.clone());
                }
            }
            spec.options.retain(|s| valid(s));
            let ty = spec
                .prop_type
                .split('|')
                .map(str::trim)
                .filter(|v| !matches!(*v, "null" | "undefined"))
                .collect::<Vec<_>>();
            spec.prop_type = match ty.as_slice() {
                [simple @ ("number" | "boolean" | "string" | "React.ReactNode" | "ReactNode")] => {
                    simple.to_string()
                }
                _ if !spec.options.is_empty() => "string".into(),
                _ => "unknown".into(),
            };
        }
        let id = std::mem::take(&mut c.id);
        c.id = digest(key(&c).as_bytes());
        if let Some(parent) = parents.get(&id) {
            parts.entry(parent.clone()).or_default().push(c);
        } else if matches!(discovery.by_id[&id].role, Role::Control | Role::Unknown) {
            roots.push((id, c));
        }
    }
    Ok(roots
        .into_iter()
        .map(|(id, root)| Group {
            key: key(&root),
            root,
            parts: parts.remove(&id).unwrap_or_default(),
            visible: true,
            reason: "Item do registry",
        })
        .collect())
}

#[derive(Serialize)]
struct Module {
    owner: String,
    source: String,
    import: String,
    content: String,
}
pub(super) struct Plan {
    pub(super) context: Context,
    pub(super) revision: String,
    choices: Vec<Group>,
    files: BTreeMap<String, Module>,
    dependencies: BTreeSet<String>,
}

fn safe_path(value: &str) -> bool {
    value.len() <= 240
        && value.split('/').all(|seg| {
            !seg.is_empty()
                && !seg.starts_with('.')
                && !seg.eq_ignore_ascii_case("node_modules")
                && !seg.contains("..")
                && seg
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
}

fn verify_package(spec: &str, packages: &Value) -> AppResult<()> {
    if spec == "cn" {
        return Ok(());
    }
    let (name, range) = spec
        .rsplit_once('@')
        .filter(|(name, _)| !name.is_empty())
        .unwrap_or((spec, "latest"));
    let version = packages[name].as_str().ok_or_else(dependency)?;
    if range != "latest" {
        let range = node_semver::Range::parse(range).map_err(|_| dependency())?;
        if !range.satisfies(&node_semver::Version::parse(version).map_err(|_| dependency())?) {
            return Err(dependency());
        }
    }
    Ok(())
}

pub(super) async fn resolve(
    ws: Workspace,
    scope: &str,
    item: &str,
    ctx: Context,
) -> AppResult<Plan> {
    let mut queue = VecDeque::from([item.to_owned()]);
    let mut graph = Vec::new();
    let mut seen = BTreeSet::from([item.to_owned()]);
    let mut size = 0;
    while let Some(id) = queue.pop_front() {
        if !ctx.permits(&id) {
            return Err(incompatible());
        }
        let detail = shadcn_cli::resolve_library_item(&ctx.repo, &id).await?;
        size += detail.files.iter().map(|f| f.content.len()).sum::<usize>();
        if size > 2_000_000 || !detail.preview_supported {
            return Err(incompatible());
        }
        for dep in &detail.registry_dependencies {
            let dep = if dep.contains('/') {
                dep.clone()
            } else {
                format!("@shadcn/{dep}")
            };
            if !ctx.permits(&dep) {
                return Err(incompatible());
            }
            if seen.insert(dep.clone()) {
                if seen.len() > 16 {
                    return Err(incompatible());
                }
                queue.push_back(dep);
            }
        }
        graph.push(detail);
    }
    ctx.check(ws, scope, item).await?;
    tokio::task::spawn_blocking(move || Plan::inspect(ctx, graph))
        .await
        .map_err(|_| incompatible())?
}

impl Plan {
    fn inspect(context: Context, graph: Vec<ItemDetail>) -> AppResult<Self> {
        Self::inspect_modules(context, graph, false)
    }

    fn inspect_modules(
        context: Context,
        graph: Vec<ItemDetail>,
        snapshot: bool,
    ) -> AppResult<Self> {
        let mut files = BTreeMap::new();
        let mut choices = vec![];
        let runtime = context.runtime();
        let packages = &serde_json::from_str::<Value>(runtime.0)?["dependencies"];
        let mut dependencies: BTreeSet<_> = packages
            .as_object()
            .unwrap()
            .iter()
            .map(|(name, v)| format!("{name}@{}", v.as_str().unwrap()))
            .collect();
        let mut requested = Vec::new();
        let config = &context.config;
        let directories = (!snapshot).then(|| crate::storybook::preview_directories(&context.repo));
        for (i, detail) in graph.into_iter().enumerate() {
            if !detail.preview_supported
                || !context.permits(&detail.id)
                || detail.files.is_empty()
                || detail
                    .bases
                    .iter()
                    .any(|base| config.base.as_deref() != Some(*base))
            {
                return Err(incompatible());
            }
            if i > 0 {
                dependencies.insert(detail.id.clone());
            }
            for spec in &detail.dependencies {
                verify_package(spec, packages)?;
            }
            requested.push((
                detail.id.clone(),
                detail.dependencies,
                detail.registry_dependencies,
            ));
            for file in detail.files {
                if !safe_path(&file.path)
                    || (!snapshot && file.target.is_some())
                    || file.content.is_empty()
                    || file.content.len() > 512 * 1024
                    || files.len() >= 48
                    || !(file.path.ends_with(".tsx") || file.path.ends_with(".ts"))
                {
                    return Err(incompatible());
                }
                let alias = match file.kind.as_str() {
                    "registry:ui" => &config.ui_alias,
                    "registry:component" => {
                        config.components_alias.as_deref().unwrap_or("@/components")
                    }
                    "registry:hook" if snapshot || i > 0 => "@/hooks",
                    "registry:lib" if snapshot || i > 0 => "@/lib",
                    _ => return Err(incompatible()),
                };
                let filename = file.path.rsplit('/').next().unwrap();
                let stem = filename.rsplit_once('.').unwrap().0;
                let import = format!("{alias}/{stem}");
                let folder = directories
                    .as_ref()
                    .and_then(|dirs| dirs(alias))
                    .or_else(|| alias.strip_prefix("@/").map(|p| format!("src/{p}")))
                    .ok_or_else(incompatible)?;
                let path = format!("{folder}/{filename}");
                if !safe_path(&path)
                    || (!snapshot && scoped_entry(&context.repo, &path).is_err())
                    || files.contains_key(&path)
                {
                    return Err(incompatible());
                }
                if i == 0 && filename.ends_with(".tsx") {
                    choices.extend(groups(&path, &file.content, &import, snapshot)?);
                }
                files.insert(
                    path,
                    Module {
                        owner: detail.id.clone(),
                        source: file.path,
                        import,
                        content: file.content,
                    },
                );
            }
        }
        if choices.is_empty()
            || choices.len() > 64
            || serde_json::to_vec(&choices)?.len() > 256 * 1024
        {
            return Err(AppError::InvalidInput(
                "Nenhum export React compatível com a prévia foi encontrado.".into(),
            ));
        }
        let revision = digest(&serde_json::to_vec(&(
            &context.repo,
            &context.config_revision,
            &context.profile,
            &context.theme,
            &files,
            &requested,
            runtime,
            TOOLS,
            BUNDLE,
        ))?);
        Ok(Self {
            context,
            revision,
            choices,
            files,
            dependencies,
        })
    }

    pub(super) fn offer(&self, id: String) -> AppResult<PreviewOffer> {
        Ok(PreviewOffer {
            id,
            revision: self.revision.clone(),
            dependencies: self.dependencies.iter().cloned().collect(),
            choices: self.choices.clone(),
            base: self.context.config.base.clone().ok_or_else(incompatible)?,
            theme_mode: if self.context.theme.is_empty() {
                "registry"
            } else {
                "project"
            },
        })
    }

    pub(super) async fn record(self, ws: Workspace, scope: &str, item: &str) -> AppResult<()> {
        let (scope, item) = (scope.to_owned(), item.to_owned());
        tokio::task::spawn_blocking(move || {
            let ws = ws.lock();
            if !self.context.active(&ws) {
                return Err(changed());
            }
            let evidence = self
                .files
                .iter()
                .map(|(path, file)| Evidence {
                    item: &file.owner,
                    path,
                    origin: Origin::Resolved(&file.content),
                })
                .collect::<Vec<_>>();
            let names = self
                .choices
                .iter()
                .flat_map(|g| std::iter::once(&g.root).chain(&g.parts))
                .map(|c| c.name.clone())
                .collect();
            library_store::record_preview(
                &ws,
                &scope,
                &self.context.config_revision,
                &item,
                names,
                &evidence,
            )
        })
        .await
        .map_err(|_| changed())?
    }

    pub(super) async fn package(
        &self,
        export: &str,
    ) -> AppResult<(PreparedPage, BTreeSet<String>)> {
        self.package_with(export, resolve_binary_outside_repo).await
    }

    async fn package_with(
        &self,
        export: &str,
        lookup: impl Fn(&str, &Path) -> Result<(PathBuf, std::ffi::OsString), String> + Send + 'static,
    ) -> AppResult<(PreparedPage, BTreeSet<String>)> {
        let group = self
            .choices
            .iter()
            .find(|c| c.key == export)
            .ok_or_else(changed)?;
        let exports: BTreeMap<_, _> = std::iter::once(&group.root)
            .chain(&group.parts)
            .map(|c| {
                (
                    key(c),
                    json!([
                        c.import_path,
                        if c.export_type == "default" {
                            "default"
                        } else {
                            &c.name
                        }
                    ]),
                )
            })
            .collect();
        let data = serde_json::to_vec(&json!({
            "files":self.files, "exports":exports, "revision":self.revision, "theme":self.context.theme,
            "tokens":SHADCN_SEMANTIC_DEFAULTS, "utils":self.context.config.utils_alias,
        }))?;
        let mut compiler =
            Compiler::install(self.context.repo.clone(), self.context.runtime(), lookup).await?;
        let html = compiler.bundle(data).await?;
        Ok((
            PreparedPage {
                html,
                revision: self.revision.clone(),
            },
            exports.into_keys().collect(),
        ))
    }
}

// A capture never reads the project's theme or modules. Even explicit targets in
// registry JSON are ignored: the bundler only resolves validated virtual files.
pub(in crate::design_systems) struct Snapshot {
    data: Vec<u8>,
    runtime: Runtime,
}

impl Snapshot {
    pub(in crate::design_systems) fn prepare(
        repo: PathBuf,
        source: &str,
        base: &str,
        graph: Vec<ItemDetail>,
    ) -> AppResult<Self> {
        let context = Context {
            repo,
            config_revision: String::new(),
            profile: String::new(),
            theme: String::new(),
            config: registry::project_config(
                &json!({"base":base, "aliases":{"ui":"@/components/ui"}, "registries":{(source):"public"}}),
            ),
        };
        let slug = graph
            .first()
            .and_then(|d| d.id.split_once('/'))
            .ok_or_else(incompatible)?
            .1
            .replace(['-', '_'], "");
        let plan = Plan::inspect_modules(context, graph, true)?;
        let group = plan
            .choices
            .iter()
            .find(|g| g.root.name.eq_ignore_ascii_case(&slug))
            .or_else(|| (plan.choices.len() == 1).then(|| &plan.choices[0]))
            .ok_or_else(incompatible)?;
        let c = &group.root;
        let mut props = serde_json::Map::new();
        for prop in c.props.iter().filter(|prop| prop.required) {
            let value = if let Some(option) = prop.options.first() {
                json!(option)
            } else {
                match prop.prop_type.as_str() {
                    "number" => json!(42),
                    "boolean" => json!(true),
                    "string" | "ReactNode" | "React.ReactNode" => json!(c.name),
                    _ => continue,
                }
            };
            props.insert(prop.name.clone(), value);
        }
        if c.name.ends_with("Button") || c.name.ends_with("Badge") {
            props.insert("children".into(), json!("Continuar"));
        }
        let name = if c.export_type == "default" {
            "default"
        } else {
            &c.name
        };
        let data = serde_json::to_vec(&json!({
            "files":plan.files,"exports":{"root":[c.import_path,name]},"snapshot":props,
            "theme":"","tokens":SHADCN_SEMANTIC_DEFAULTS,
        }))?;
        Ok(Self {
            data,
            runtime: plan.context.runtime(),
        })
    }

    pub(in crate::design_systems) async fn render(
        self,
        repo: &Path,
        compiler: &mut Option<Compiler>,
    ) -> AppResult<String> {
        if compiler.is_none() {
            *compiler = Some(
                Compiler::install(repo.into(), self.runtime, resolve_binary_outside_repo).await?,
            );
        }
        let html = compiler.as_mut().unwrap().bundle(self.data).await?;
        String::from_utf8(html).map_err(|_| unavailable())
    }
}

// Install the pinned runtime once per authorized batch. Each compilation starts
// a new process and has no access to previous item modules.
pub(in crate::design_systems) struct Compiler {
    temp: tempfile::TempDir,
    node: (PathBuf, std::ffi::OsString),
}
impl Compiler {
    async fn install(
        repo: PathBuf,
        runtime: Runtime,
        lookup: impl Fn(&str, &Path) -> Result<(PathBuf, std::ffi::OsString), String> + Send + 'static,
    ) -> AppResult<Self> {
        let (temp, npm, node) = tokio::task::spawn_blocking(move || {
            let temp = tempfile::tempdir().map_err(|_| unavailable())?;
            let root = temp.path().canonicalize().map_err(|_| unavailable())?;
            if root.starts_with(&repo) {
                return Err(incompatible());
            }
            for (dir, (manifest, lock)) in [("app", runtime), ("tools", TOOLS)] {
                let folder = root.join(dir);
                std::fs::create_dir(&folder).map_err(|_| unavailable())?;
                std::fs::write(folder.join("package.json"), manifest).map_err(|_| unavailable())?;
                std::fs::write(folder.join("package-lock.json"), lock)
                    .map_err(|_| unavailable())?;
            }
            std::fs::write(root.join("tools/bundle.mjs"), BUNDLE).map_err(|_| unavailable())?;
            Ok((
                temp,
                lookup("npm", &repo).map_err(|_| unavailable())?,
                lookup("node", &repo).map_err(|_| unavailable())?,
            ))
        })
        .await
        .map_err(|_| unavailable())??;
        let root = temp.path();
        let install = [
            "ci",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--no-bin-links",
            "--fetch-retries=1",
        ];
        tokio::try_join!(
            run(&npm, root, "tools", &install),
            run(&npm, root, "app", &install)
        )?;
        Ok(Self { temp, node })
    }

    async fn bundle(&mut self, data: Vec<u8>) -> AppResult<Vec<u8>> {
        let root = self.temp.path();
        tokio::fs::write(root.join("app/input.json"), data)
            .await
            .map_err(|_| unavailable())?;
        run(
            &self.node,
            root,
            "tools",
            &["--max-old-space-size=512", "bundle.mjs"],
        )
        .await?;
        let file = root.join("page.html");
        if !tokio::fs::metadata(&file)
            .await
            .is_ok_and(|m| m.len() <= 8 * 1024 * 1024)
        {
            return Err(unavailable());
        }
        tokio::fs::read(file).await.map_err(|_| unavailable())
    }
}

async fn run(
    binary: &(PathBuf, std::ffi::OsString),
    root: &Path,
    folder: &str,
    args: &[&str],
) -> AppResult<()> {
    let mut cmd = tokio::process::Command::new(&binary.0);
    cmd.env_clear()
        .env("PATH", &binary.1)
        .env("HOME", root)
        .env("TMPDIR", root)
        .env("npm_config_userconfig", root.join("empty-user"))
        .env("npm_config_globalconfig", root.join("empty-global"))
        .env("npm_config_registry", "https://registry.npmjs.org/")
        .env("npm_config_cache", root.join(folder).join(".cache"))
        .args(args)
        .current_dir(root.join(folder))
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn().map_err(|_| unavailable())?;
    let mut group = ProcessGroup(child.id());
    let status = tokio::time::timeout(Duration::from_secs(100), child.wait())
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
    group.0 = None;
    status.success().then_some(()).ok_or_else(unavailable)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(repo: &Path, base: &str) -> Context {
        let raw = json!({"base":base, "aliases":{"ui":"@/components/ui"}, "registries":{"@team":"registry"}});
        Context {
            repo: repo.into(),
            config: registry::project_config(&raw),
            config_revision: "test".into(),
            profile: "test".into(),
            theme: String::new(),
        }
    }
    fn detail(source: &str) -> ItemDetail {
        let raw = json!([{"name":"card","type":"registry:ui","files":[
            {"path":"ui/card.tsx","type":"registry:ui","content":source}
        ]}]);
        shadcn_cli::item_detail("@team/card", &raw.to_string()).unwrap()
    }
    #[test]
    fn snapshot_uses_required_literal_options_and_never_uses_install_targets() {
        let repo = tempfile::tempdir().unwrap();
        let mut item = detail(
            r#"export type Tone = "calm" | "loud";
            interface CardProps { tone: Tone; count: number; optional?: string }
            export function Card({tone, count}: CardProps) { return <strong>{tone}{count}</strong> }"#,
        );
        item.files[0].target = Some("@ui/alternate.tsx".into());
        let plan = Snapshot::prepare(repo.path().to_owned(), "@team", "radix", vec![item]).unwrap();
        let data: Value = serde_json::from_slice(&plan.data).unwrap();
        assert_eq!(data["snapshot"], json!({"tone":"calm","count":42}));
        assert_eq!(data["exports"]["root"][0], "@/components/ui/card");
        assert_eq!(std::fs::read_dir(repo.path()).unwrap().count(), 0);
        let mut unsupported = detail("export function Card(){return <div/>}");
        unsupported
            .dependencies
            .push("some-arbitrary-package".into());
        assert!(
            Snapshot::prepare(repo.path().into(), "@team", "radix", vec![unsupported]).is_err()
        );
    }

    #[test]
    fn registry_preview_validates_graph_and_sanitizes_metadata() {
        let repo = tempfile::tempdir().unwrap();
        let ctx = fixture(repo.path(), "radix");
        let source = "export function Card(){return <div/>} export function CardTitle(){return <h2/>} export function Banner(){return <div/>}";
        let plan = Plan::inspect(ctx.clone(), vec![detail(source)]).unwrap();
        assert_eq!(plan.choices.len(), 2);
        assert_eq!(plan.choices[0].parts.len(), 1);
        assert!(!serde_json::to_string(&plan.offer("1".into()).unwrap())
            .unwrap()
            .contains("<div"));
        let changed =
            Plan::inspect(ctx.clone(), vec![detail(&source.replace("div", "span"))]).unwrap();
        assert_ne!(changed.revision, plan.revision);
        let mut wrong = detail(source);
        wrong.bases.push("base");
        assert!(Plan::inspect(ctx.clone(), vec![wrong]).is_err());
        let mut invalid = detail(source);
        invalid.dependencies.push("other".into());
        assert!(Plan::inspect(ctx.clone(), vec![invalid]).is_err());
        let mut invalid = detail(source);
        invalid.files[0].path = "../card.tsx".into();
        assert!(Plan::inspect(ctx, vec![invalid]).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn registry_preview_stops_on_context_change() {
        use super::super::RegistryPreviewManager;
        use std::fs;
        use std::os::unix::fs::PermissionsExt;
        let project = tempfile::tempdir().unwrap();
        fs::write(project.path().join("package.json"), "{}").unwrap();
        let snapshot = || {
            fs::read_dir(project.path())
                .unwrap()
                .map(|file| {
                    let path = file.unwrap().path();
                    (path.clone(), fs::read(path).unwrap())
                })
                .collect::<Vec<_>>()
        };
        let project_before = snapshot();
        // Substitute only the trusted binary lookup. Both installs still run in the real
        // disposable package directory, with the normal manifest, environment and process group.
        let tools = tempfile::tempdir().unwrap();
        let command = tools.path().join("npm");
        fs::write(
            &command,
            r#"#!/bin/sh
set -eu
test "$1" = ci
test -e package.json
test -e package-lock.json
/bin/sleep 25 &
printf '%s\n%s\n%s\n' "$HOME" "$$" "$!" > "${0%/*}/${PWD##*/}.running"
wait
"#,
        )
        .unwrap();
        fs::set_permissions(&command, fs::Permissions::from_mode(0o700)).unwrap();
        let plan = Plan::inspect(
            fixture(project.path(), "radix"),
            vec![detail("export function Card(){return <div/>}")],
        )
        .unwrap();
        let manager = RegistryPreviewManager::default();
        let id = format!("1:{}", uuid::Uuid::new_v4());
        let ticket = manager.begin("scope", &id).unwrap();
        let export = plan.choices[0].key.clone();
        manager
            .offer(&ticket, "@team/card", &plan.revision, vec![export.clone()])
            .unwrap();
        let consent = manager
            .consent("scope", &id, &plan.revision, &export)
            .unwrap();
        let pending = tokio::spawn(async move {
            ticket
                .run(consent.build(
                    &plan.revision,
                    plan.package_with(&export, move |_, _| {
                        Ok((command.clone(), "/usr/bin:/bin".into()))
                    }),
                ))
                .await
        });
        let mut pids = vec![];
        let mut paths = BTreeSet::new();
        for folder in ["app", "tools"] {
            let marker = tools.path().join(format!("{folder}.running"));
            let data = tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    if let Ok(content) = fs::read_to_string(&marker) {
                        if content.lines().count() == 3 {
                            return content;
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            })
            .await
            .expect("test install did not start");
            let mut lines = data.lines();
            paths.insert(PathBuf::from(lines.next().unwrap()));
            pids.extend(lines.map(|v| v.parse::<u32>().unwrap()));
        }
        assert_eq!(paths.len(), 1);
        let saved_path = paths.pop_first().unwrap();
        assert!(saved_path.join("tools/bundle.mjs").exists());
        // Registry modules are written only after both pinned installs succeed.
        assert!(saved_path.join("app/package-lock.json").exists());
        assert!(!saved_path.join("app/input.json").exists());
        let count = || {
            pids.iter()
                .filter(|pid| {
                    std::process::Command::new("/bin/kill")
                        .args(["-0", &pid.to_string()])
                        .stderr(Stdio::null())
                        .status()
                        .unwrap()
                        .success()
                })
                .count()
        };
        assert_eq!(count(), 4);
        manager.clear();
        assert!(pending.await.unwrap().is_err());
        assert!(!saved_path.exists());
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while count() > 0 && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let running_count = count();
        assert_eq!(running_count, 0);
        let project_after = snapshot();
        assert_eq!(project_after, project_before);
    }

    #[test]
    fn registry_preview_locks_only_public_archives_with_integrity() {
        for (manifest, lock) in [runtime!("radix"), runtime!("base"), TOOLS] {
            let manifest: Value = serde_json::from_str(manifest).unwrap();
            let lock: Value = serde_json::from_str(lock).unwrap();
            let packages = lock["packages"].as_object().unwrap();
            assert_eq!(manifest["dependencies"], packages[""]["dependencies"]);
            assert!(manifest["scripts"].is_null());
            for (name, package) in packages.iter().filter(|(path, _)| !path.is_empty()) {
                assert!(name.starts_with("node_modules/"));
                assert!(package["resolved"]
                    .as_str()
                    .is_some_and(|url| url.starts_with("https://registry.npmjs.org/")
                        && url.ends_with(".tgz")));
                assert!(package["integrity"]
                    .as_str()
                    .is_some_and(|hash| hash.starts_with("sha512-")));
            }
        }
    }

    #[cfg(feature = "integration-inputs")]
    #[tokio::test]
    #[ignore = "requires public registry access, npm and Node.js"]
    async fn registry_preview_real_calendar() {
        fn project_files(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
            std::fs::read_dir(root)
                .unwrap()
                .map(|entry| {
                    let path = entry.unwrap().path();
                    let content = std::fs::read(&path).unwrap();
                    (path, content)
                })
                .collect()
        }

        for (base, config) in [
            (
                "radix",
                include_str!("../../../templates/web/stacks/shadcn/components.json"),
            ),
            (
                "base",
                include_str!("../../../templates/web/stacks/shadcn-base/components.json"),
            ),
        ] {
            let repo = tempfile::tempdir().unwrap();
            std::fs::write(repo.path().join("components.json"), config).unwrap();
            std::fs::write(repo.path().join("package.json"), "{}").unwrap();
            std::fs::write(
                repo.path().join("tsconfig.json"),
                r#"{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}"#,
            )
            .unwrap();
            std::fs::write(
                repo.path().join("package-lock.json"),
                r#"{"lockfileVersion":3}"#,
            )
            .unwrap();
            std::fs::write(repo.path().join("index.css"), ":root { --radius: 13px }").unwrap();
            let before = project_files(repo.path());
            let ctx = fixture(repo.path(), base);
            let mut graph = vec![];
            for id in ["@shadcn/calendar", "@shadcn/button"] {
                graph.push(
                    shadcn_cli::resolve_library_item(repo.path(), id)
                        .await
                        .unwrap(),
                );
            }
            let plan = Plan::inspect(ctx, graph).unwrap();
            let choice = plan
                .choices
                .iter()
                .find(|c| c.root.name == "Calendar")
                .expect("Calendar export");
            let (page, keys) = plan.package(&choice.key).await.unwrap();
            assert!(keys.contains(&choice.key));
            assert!(super::super::host::native_document(&page, true).is_ok());
            assert_eq!(page.revision, plan.revision);
            assert_eq!(project_files(repo.path()), before, "{base}");
        }
    }
}
