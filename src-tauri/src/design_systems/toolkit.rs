//! Skills and MCP servers that the Code agent uses with each Design System.
//!
//! Built-ins and locally approved resources use exact versions. A profile only names entries:
//! `.braid/design-systems.json` comes with the repository and must not decide what runs here.
//! What the person approves goes to the app data, and nothing is written in the repository.

use super::plugins::{
    builtin, default_key, download, hex, read_package, Approval, Content, McpSpec, Package,
    PackageFile, PackageKind, PluginStore, Scope, SetupScope,
};
use super::shadcn_cli::refuse;
use super::{marketplace, shadcn_cli, DesignSystemProfile};
use crate::error::AppResult;
use crate::workspace::WorkspaceState;
use crate::ManagedAppState;
use include_dir::{include_dir, Dir};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::PathBuf;
use tauri::State;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSpec {
    pub id: &'static str,
    pub summary: &'static str,
    /// Comes with the app, so approving it downloads nothing.
    pub offline: bool,
    /// GitHub repository.
    pub source: &'static str,
    pub commit: &'static str,
    /// Inside `skills/`.
    #[serde(skip)]
    pub(super) folder: &'static str,
    /// `digest` of the files that were read at that commit.
    #[serde(skip)]
    hash: &'static str,
    pub docs: &'static str,
    /// Security reports of https://skills.sh.
    pub audit: &'static str,
    pub warning: Option<&'static str>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerSpec {
    pub id: &'static str,
    pub summary: &'static str,
    pub package: &'static str,
    #[serde(skip)]
    pub args: &'static [&'static str],
    pub docs: &'static str,
    pub warning: Option<&'static str>,
}

static SHADCN: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/marketplace/shadcn");
/// The built-in plugin, which has the two entries below.
const SHADCN_PLUGIN: &str = "plugin:shadcn";

/// Temporary, with `SHADCN_SERVER`: it leaves together with the old tab, the only one that offers the two apart
/// from their plugin.
static SHADCN_SKILL: SkillSpec = SkillSpec {
    id: "shadcn",
    summary: "Busca, instala, corrige e compõe componentes shadcn/ui.",
    offline: true,
    source: "shadcn-ui/ui",
    commit: "7d685c2bd1f478c9227ccf762c5724d98d15bbcd",
    folder: "shadcn",
    hash: "a9a802cd4c02465d2c7595eef4e056934a3a25dc143acfa8f9c5fb3418f82567",
    docs: "https://ui.shadcn.com/docs/skills",
    audit: "https://skills.sh/shadcn-ui/ui/shadcn",
    warning: Some("No Claude Code, esta skill libera os comandos npx shadcn@latest sem pedir permissão e executa um deles ao ser carregada. Em 25/12/2026, o instalador exibia para ela um alerta crítico do Socket e risco médio no Snyk. Confira a auditoria antes de instalar."),
};

/// Temporary, like `SHADCN_SKILL`.
static SHADCN_SERVER: ServerSpec = ServerSpec {
    id: "shadcn",
    summary: "Consulta os registries do projeto, exemplos e comandos de instalação.",
    package: shadcn_cli::PACKAGE,
    docs: "https://ui.shadcn.com/docs/registry/mcp",
    warning: None,
    args: &["mcp"],
};

static SKILLS: [SkillSpec; 2] = [
    SkillSpec {
        id: "vercel-react-best-practices",
        summary: "Revisa desempenho, carregamento e renderização de aplicações React e Next.js.",
        offline: false,
        source: "vercel-labs/agent-skills",
        commit: "18e8440f8e9eebe072fe1617bf19af957e942a97",
        folder: "react-best-practices",
        hash: "7524d94ea263d9a9bba97457903f99de323dc553a542c36361a4cc32f0973794",
        docs: "https://github.com/vercel-labs/agent-skills/tree/main/skills/react-best-practices",
        audit: "https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices",
        warning: None,
    },
    SkillSpec {
        id: "web-design-guidelines",
        summary: "Revisa acessibilidade, navegação por teclado e experiência de uso de interfaces web.",
        offline: false,
        source: "vercel-labs/agent-skills",
        commit: "18e8440f8e9eebe072fe1617bf19af957e942a97",
        folder: "web-design-guidelines",
        hash: "4ab724b345a8e226d851712306c40e701b2a36c004abac32cac4e8831114cfb7",
        docs: "https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines",
        audit: "https://skills.sh/vercel-labs/agent-skills/web-design-guidelines",
        warning: None,
    },
];

static SERVERS: [ServerSpec; 2] = [
    ServerSpec {
        id: "context7",
        summary: "Busca documentação e exemplos de código para bibliotecas e frameworks.",
        package: "@upstash/context7-mcp@4.9.20",
        docs: "https://github.com/upstash/context7",
        warning: Some("As consultas são enviadas ao Context7. Não inclua dados privados."),
        args: &[],
    },
    ServerSpec {
        id: "sequential-thinking",
        summary: "Organiza a resolução de problemas em etapas que o agente pode revisar.",
        package: "@modelcontextprotocol/server-sequential-thinking@2.2.2",
        docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking",
        warning: None,
        args: &[],
    },
];

/// Their ids are reserved: no other source can offer a resource with one of them. That of the plugin must stay
/// reserved when its two temporary entries leave.
pub(super) fn offered_skills() -> impl Iterator<Item = &'static SkillSpec> {
    std::iter::once(&SHADCN_SKILL).chain(&SKILLS)
}

pub(crate) fn offered_servers() -> impl Iterator<Item = &'static ServerSpec> {
    std::iter::once(&SHADCN_SERVER).chain(&SERVERS)
}

/// Entries chosen by the person for a profile, in place of those of its architecture.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ToolkitChoice {
    pub skills: Vec<String>,
    pub servers: Vec<String>,
}

fn standard(ds: &DesignSystemProfile) -> ToolkitChoice {
    let named = |ids: &[&str]| ids.iter().map(|id| (*id).to_owned()).collect();
    if ds.spec == "shadcn-registry" {
        ToolkitChoice { skills: named(&["shadcn"]), servers: named(&["shadcn"]) }
    } else {
        ToolkitChoice::default()
    }
}

/// The exact reviewed upstream tree comes with the app, so that its plugin never depends on the network.
pub(super) fn official_files() -> AppResult<Vec<PackageFile>> {
    fn collect(dir: &Dir<'_>, files: &mut Vec<PackageFile>) {
        for file in dir.files() {
            files.push(PackageFile {
                path: file.path().to_owned(),
                bytes: file.contents().to_vec(),
                executable: false,
            });
        }
        for child in dir.dirs() {
            collect(child, files);
        }
    }
    let mut files = Vec::new();
    collect(&SHADCN, &mut files);
    if digest(&files) != SHADCN_SKILL.hash {
        return refuse("A skill incluída não corresponde à versão oficial do catálogo.");
    }
    Ok(files)
}

/// The open project and its active profile, so that the disk is read without holding the workspace.
pub(crate) struct Current {
    repo: Option<PathBuf>,
    profile: String,
    default_key: String,
    chosen: ToolkitChoice,
    /// Whether the person chose the entries, instead of following the architecture.
    customized: bool,
}

impl Current {
    pub fn of(ws: &WorkspaceState) -> Self {
        let ds = ws.active_ds();
        Self {
            repo: ws.target_repo_path.clone(),
            profile: ds.id.clone(),
            default_key: default_key(ds),
            chosen: ds.agent_toolkit.clone().unwrap_or_else(|| standard(ds)),
            customized: ds.agent_toolkit.is_some(),
        }
    }

    /// Ignores names outside the catalog.
    fn skills(&self) -> Vec<&'static SkillSpec> {
        offered_skills().filter(|skill| self.chosen.skills.iter().any(|id| id == skill.id)).collect()
    }

    pub fn servers(&self) -> Vec<&'static ServerSpec> {
        offered_servers().filter(|server| self.chosen.servers.iter().any(|id| id == server.id)).collect()
    }

    /// By package key: the default of the Design System, and over it what was approved only in this project.
    fn approved(&self, store: &PluginStore) -> AppResult<BTreeMap<String, Approval>> {
        let mut approved = store.default_set(&self.default_key)?.packages;
        if let Some(repo) = &self.repo {
            approved.extend(store.project(repo)?.packages.remove(&self.profile).unwrap_or_default());
        }
        Ok(approved)
    }
}

/// Where an approval goes. Without `scope`, to the open project.
pub(super) fn resolve_scope(ws: &WorkspaceState, scope: Option<SetupScope>) -> AppResult<Scope> {
    match scope.unwrap_or_default() {
        SetupScope::Project => match &ws.target_repo_path {
            Some(repo) => Ok(Scope::Project(repo.clone())),
            None => refuse("Selecione um repositório."),
        },
        SetupScope::Default { key } => {
            if !ws.design_systems.profiles.iter().any(|ds| default_key(ds) == key) {
                return refuse("Escolha um Design System disponível.");
            }
            Ok(Scope::Default(key))
        }
    }
}

/// What was approved, only if the saved files are still the same.
pub(super) fn saved(store: &PluginStore, kind: PackageKind, approval: &Approval) -> Option<Package> {
    let mut files = store.load_files(&approval.digest).ok()?;
    read_package(kind, &mut files, None).ok()
}

/// Key of the package that has a skill, and the id of the skill in it.
fn place(skill: &SkillSpec) -> (String, String) {
    let item = format!("skill:{}", skill.id);
    (if skill.offline { SHADCN_PLUGIN.to_owned() } else { item.clone() }, item)
}

fn is_installed(store: &PluginStore, approved: &BTreeMap<String, Approval>, skill: &SkillSpec) -> bool {
    let (key, item) = place(skill);
    approved.get(&key).is_some_and(|approval| {
        approval.on.contains(&item)
            // The plugin has a version of its own, and an older one stays until the person changes it.
            && (skill.offline || approval.version == skill.commit)
            && store.load_files(&approval.digest).is_ok()
    })
}

/// Saves the files and approves them only in `scope`. `approval` still has no digest. The same content again
/// only turns more items on.
fn approve(
    store: &PluginStore,
    current: &Current,
    scope: &Scope,
    key: String,
    files: &[PackageFile],
    mut approval: Approval,
) -> AppResult<()> {
    approval.digest = store.save_files(files)?;
    match scope {
        Scope::Default(default) => store.update_default(default, |set| {
            put(&mut set.packages, key, approval, &[])
        }).map(drop),
        Scope::Project(repo) => store.update_project(repo, |state| {
            let default = store.default_set(&current.default_key)?.packages;
            // A name means one thing in the whole project, and not only in this profile.
            let mut packages = state.packages.remove(&current.profile).unwrap_or_default();
            let others: Vec<_> = std::iter::once(&default).chain(state.packages.values()).collect();
            put(&mut packages, key, approval, &others)?;
            state.packages.insert(current.profile.clone(), packages);
            Ok(())
        }).map(drop),
    }
}

/// `others` are the approvals that also matter there. The first ones are the default, which `packages` covers:
/// the same content keeps on what is on in it.
fn put(
    packages: &mut BTreeMap<String, Approval>,
    key: String,
    mut approval: Approval,
    others: &[&BTreeMap<String, Approval>],
) -> AppResult<()> {
    let known: Vec<_> = packages.get(&key).into_iter().chain(others.iter().filter_map(|it| it.get(&key))).collect();
    if known.iter().any(|it| it.source != approval.source) {
        return refuse("Já existe um recurso com este nome aprovado por outra fonte.");
    }
    let covered = packages.get(&key).or_else(|| others.first()?.get(&key));
    if let Some(covered) = covered.filter(|it| it.digest == approval.digest) {
        approval.on.extend(covered.on.iter().cloned());
    }
    packages.insert(key, approval);
    Ok(())
}

/// `files` came from `source` at that commit. They must have the skill that was offered and, for the ones of
/// the catalog, what was read before.
pub(super) fn approve_skill(
    store: &PluginStore,
    current: &Current,
    scope: &Scope,
    skill: Downloaded<'_>,
    mut files: Vec<PackageFile>,
) -> AppResult<()> {
    if skill.hash.is_some_and(|hash| digest(&files) != hash) {
        return refuse("A skill baixada não corresponde à versão conferida pelo Braid. Nada foi instalado.");
    }
    let package = read_package(PackageKind::Skill, &mut files, None)?;
    if package.name != skill.id {
        return refuse("A skill baixada não é a que foi oferecida. Atualize o marketplace e tente novamente.");
    }
    approve(store, current, scope, package.key(), &files, all_on(&package, skill.source, skill.commit))
}

pub(super) struct Downloaded<'a> {
    pub id: &'a str,
    pub source: &'a str,
    pub commit: &'a str,
    pub hash: Option<&'a str>,
}

/// `package` is a name of npm with its exact version. Nothing is downloaded: `npx` does it in a session.
pub(super) fn approve_server(
    store: &PluginStore,
    current: &Current,
    scope: &Scope,
    id: &str,
    source: &str,
    package: &str,
    summary: &str,
) -> AppResult<()> {
    let servers = serde_json::json!({
        "mcpServers": { id: { "command": "npx", "args": ["--yes", package] } }
    });
    let mut files = vec![PackageFile {
        path: ".mcp.json".into(),
        bytes: servers.to_string().into(),
        executable: false,
    }];
    let entry = serde_json::json!({ "description": summary });
    let read = read_package(PackageKind::Mcp, &mut files, Some(&entry))?;
    let version = package.rsplit_once('@').map_or("", |(_, version)| version);
    approve(store, current, scope, read.key(), &files, all_on(&read, source, version))
}

fn all_on(package: &Package, source: &str, version: &str) -> Approval {
    Approval {
        source: source.into(),
        version: version.into(),
        digest: String::new(),
        on: package.items.iter().map(|item| item.id.clone()).collect(),
    }
}

/// The npm package of a server saved by `approve_server`.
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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillStatus {
    #[serde(flatten)]
    spec: &'static SkillSpec,
    active: bool,
    /// Approved, with the saved files intact.
    installed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    #[serde(flatten)]
    spec: &'static ServerSpec,
    source: &'static str,
    active: bool,
}

/// The whole catalog, so that the interface can also offer what the profile does not use.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Toolkit {
    market: marketplace::Market,
    skills: Vec<SkillStatus>,
    servers: Vec<ServerStatus>,
    customized: bool,
}

/// Id and exact npm package of the approved servers that the profile uses. One that cannot be read is left
/// out, and then connecting with it is refused.
pub(crate) fn market_servers(current: &Current, store: &PluginStore) -> Vec<(String, String)> {
    let approved = current.approved(store).unwrap_or_default();
    current.chosen.servers.iter()
        .filter_map(|id| {
            let key = format!("mcp:{id}");
            let server = marketplace::approved(&key, approved.get(&key)?, store)?;
            Some((id.clone(), server.package()))
        })
        .collect()
}

pub(super) fn describe(current: &Current, store: &PluginStore) -> AppResult<Toolkit> {
    let (skills, servers) = (current.skills(), current.servers());
    let approved = current.approved(store)?;
    // Offers that cannot be read must not stop a connection that does not need them. Whoever changes them gets
    // the error.
    let catalog = store.market().unwrap_or_default();
    Ok(Toolkit {
        skills: offered_skills()
            .filter(|spec| catalog.enabled(spec.source) || skills.iter().any(|s| s.id == spec.id))
            .map(|spec| SkillStatus {
                spec,
                active: skills.iter().any(|skill| skill.id == spec.id),
                installed: is_installed(store, &approved, spec),
            })
            .collect(),
        servers: offered_servers()
            .filter(|spec| catalog.enabled(marketplace::server_source(spec.id)) || servers.iter().any(|s| s.id == spec.id))
            .map(|spec| ServerStatus {
                source: marketplace::server_source(spec.id),
                spec,
                active: servers.iter().any(|server| server.id == spec.id),
            })
            .collect(),
        market: catalog.view(&current.chosen, &approved, store),
        customized: current.customized,
    })
}

pub(super) async fn describe_current(state: &ManagedAppState) -> AppResult<Toolkit> {
    let current = Current::of(&state.workspace.lock());
    let store = state.plugins()?;
    blocking(move || describe(&current, &store)).await
}

pub(super) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tokio::task::spawn_blocking(work).await.unwrap_or_else(|_| {
        refuse("Não foi possível ler ou gravar os dados do app. Tente de novo.")
    })
}

/// Approves for the project and the profile that the person saw, after the download that `files` waits for.
pub(super) async fn approve_after(
    state: &ManagedAppState,
    before: Current,
    scope: Scope,
    work: impl FnOnce(&PluginStore, &Current, &Scope) -> AppResult<()> + Send + 'static,
) -> AppResult<Toolkit> {
    let now = Current::of(&state.workspace.lock());
    if matches!(scope, Scope::Project(_)) && (now.repo != before.repo || now.profile != before.profile) {
        return refuse("O projeto ou o Design System mudou. Confira o recurso e tente novamente.");
    }
    let store = state.plugins()?;
    blocking(move || work(&store, &before, &scope)).await?;
    describe_current(state).await
}

/// Names the approved skills of the active profile. It runs in every request, so it does not read their files.
pub(crate) fn guidance(current: &Current, store: &PluginStore, excluded: &[String]) -> String {
    let approved = current.approved(store).unwrap_or_default();
    let names: Vec<_> = current.chosen.skills.iter()
        .filter(|id| {
            let (key, item) = offered_skills().find(|skill| skill.id == **id).map_or_else(
                || (format!("skill:{id}"), format!("skill:{id}")),
                place,
            );
            approved.get(&key).is_some_and(|approval| approval.on.contains(&item))
                && !excluded.contains(&format!("Skill {id}"))
        })
        .map(String::as_str)
        .collect();
    if names.is_empty() {
        return String::new();
    }
    format!(
        "\nSkills do Design System ativo: {}. Use-as se estiverem disponíveis. \n",
        names.join(", ")
    )
}

/// Covers every path and content, but not the executable bit: the hashes above were read like this.
fn digest(files: &[PackageFile]) -> String {
    let mut named: Vec<_> = files
        .iter()
        .map(|file| (file.path.to_string_lossy().replace('\\', "/"), &file.bytes))
        .collect();
    named.sort();
    let mut hash = Sha256::new();
    for (name, bytes) in named {
        hash.update(Sha256::digest(name.as_bytes()));
        hash.update(Sha256::digest(bytes));
    }
    hex(&hash.finalize())
}

#[tauri::command]
pub async fn get_design_toolkit(state: State<'_, ManagedAppState>) -> AppResult<Toolkit> {
    describe_current(&state).await
}

/// `None` goes back to the set of the architecture.
#[tauri::command]
pub async fn set_design_toolkit(
    choice: Option<ToolkitChoice>,
    state: State<'_, ManagedAppState>,
) -> AppResult<Toolkit> {
    let _turn = state.reserve_turn()?;
    if let Some(choice) = &choice {
        let available = describe_current(&state).await?;
        let known = choice.skills.iter().all(|id| available.skills.iter().any(|s| s.spec.id == id)
            || available.market.contains_pin(id, false))
            && choice.servers.iter().all(|id| available.servers.iter().any(|s| s.spec.id == id)
                || available.market.contains_pin(id, true));
        if !known {
            return refuse("Escolha skills e MCPs do catálogo do Braid.");
        }
    }
    {
        let mut ws = state.workspace.lock();
        let mut next = ws.design_systems.clone();
        next.active_mut().agent_toolkit = choice;
        crate::commit_design_systems(&mut ws, next)?;
    }
    describe_current(&state).await
}

#[tauri::command]
pub async fn install_design_skill(id: String, state: State<'_, ManagedAppState>) -> AppResult<Toolkit> {
    install_skill(&state, id).await
}

async fn install_skill(state: &ManagedAppState, id: String) -> AppResult<Toolkit> {
    let _turn = state.reserve_turn()?;
    let (current, scope) = {
        let ws = state.workspace.lock();
        (Current::of(&ws), resolve_scope(&ws, None)?)
    };
    let listed = describe_current(state).await?.skills;
    let Some(skill) = listed.into_iter().find(|s| s.spec.id == id).map(|s| s.spec) else {
        return refuse("Esta skill não faz parte do marketplace.");
    };
    if skill.offline {
        return approve_after(state, current, scope, approve_builtin_skill).await;
    }
    let folder = format!("skills/{}", skill.folder);
    let files = download::package(&download::client()?, skill.source, skill.commit, &folder).await?;
    approve_after(state, current, scope, move |store, current, scope| {
        let downloaded = Downloaded { id: skill.id, source: skill.source, commit: skill.commit, hash: Some(skill.hash) };
        approve_skill(store, current, scope, downloaded, files)
    })
    .await
}

/// Only the skill is turned on, because it is all that the person asked for here.
fn approve_builtin_skill(store: &PluginStore, current: &Current, scope: &Scope) -> AppResult<()> {
    let (key, item) = place(&SHADCN_SKILL);
    for (approval, files) in builtin("shadcn")? {
        let approval = Approval { on: [item.clone()].into(), ..approval };
        approve(store, current, scope, key.clone(), &files, approval)?;
    }
    Ok(())
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::collections::BTreeSet;
    use std::fs;
    use std::path::Path;

    const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";

    /// A repository with a skill of its own, and an app data folder apart from it.
    pub(in crate::design_systems) struct Project {
        _folder: tempfile::TempDir,
        pub repo: PathBuf,
        pub store: PluginStore,
    }

    impl Project {
        pub fn new() -> Self {
            let folder = tempfile::tempdir().unwrap();
            let root = folder.path().canonicalize().unwrap();
            let repo = root.join("repo");
            fs::create_dir_all(repo.join(".agents/skills/lint")).unwrap();
            fs::write(repo.join(".agents/skills/lint/SKILL.md"), "of the project").unwrap();
            Self { store: PluginStore::in_data(&root), _folder: folder, repo }
        }

        pub fn open(&self, profile: &str) -> WorkspaceState {
            workspace(profile, &self.repo)
        }

        pub fn scope(&self) -> Scope {
            Scope::Project(self.repo.clone())
        }
    }

    fn workspace(profile: &str, repo: &Path) -> WorkspaceState {
        let mut ws = WorkspaceState::empty();
        ws.target_repo_path = Some(repo.into());
        ws.design_systems.set_active(profile).unwrap();
        ws
    }

    /// A profile of a person, whose architecture brings no skills or servers.
    fn personal(repo: &Path) -> WorkspaceState {
        let mut ws = workspace("shadcn-ui", repo);
        let ds = ws.design_systems.active_mut();
        ds.id = "minha-marca".into();
        ds.spec = "local-custom".into();
        ws.design_systems.active_id = "minha-marca".into();
        ws
    }

    fn choose(ws: &mut WorkspaceState, skills: &[&str], servers: &[&str]) {
        let named = |ids: &[&str]| ids.iter().map(|id| (*id).to_owned()).collect();
        ws.design_systems.active_mut().agent_toolkit =
            Some(ToolkitChoice { skills: named(skills), servers: named(servers) });
    }

    fn ids(ws: &WorkspaceState) -> (Vec<&'static str>, Vec<&'static str>) {
        let current = Current::of(ws);
        (
            current.skills().iter().map(|s| s.id).collect(),
            current.servers().iter().map(|s| s.id).collect(),
        )
    }

    fn file(path: &str, text: &str) -> PackageFile {
        PackageFile { path: path.into(), bytes: text.into(), executable: false }
    }

    fn lint() -> Vec<PackageFile> {
        vec![
            file("SKILL.md", "---\nname: lint\ndescription: Confere o código.\n---\n# Lint\n"),
            file("rules/a.md", "rule"),
        ]
    }

    fn downloaded(hash: Option<&str>) -> Downloaded<'_> {
        Downloaded { id: "lint", source: "team/tools", commit: COMMIT, hash }
    }

    pub(in crate::design_systems) fn tree(folder: &Path) -> Vec<(PathBuf, Option<Vec<u8>>)> {
        let mut found: Vec<_> = walkdir::WalkDir::new(folder)
            .into_iter()
            .map(|entry| entry.unwrap().into_path())
            .map(|path| (path.clone(), fs::read(path).ok()))
            .collect();
        found.sort();
        found
    }

    fn state(toolkit: &Toolkit, id: &str) -> (bool, bool) {
        let skill = toolkit.skills.iter().find(|skill| skill.spec.id == id).unwrap();
        (skill.active, skill.installed)
    }

    #[test]
    fn an_approved_skill_never_touches_the_repository() {
        let project = Project::new();
        let (before, mut ws) = (tree(&project.repo), project.open("shadcn-ui"));
        choose(&mut ws, &["lint", "shadcn"], &["memory"]);
        let current = Current::of(&ws);
        assert_eq!(guidance(&current, &project.store, &[]).matches("lint").count(), 0);

        approve_skill(&project.store, &current, &project.scope(), downloaded(None), lint()).unwrap();
        let server = "@modelcontextprotocol/server-memory@2.2.4";
        approve_server(&project.store, &current, &project.scope(), "memory", "modelcontextprotocol/servers", server, "Memória").unwrap();
        approve_builtin_skill(&project.store, &current, &project.scope()).unwrap();

        let toolkit = describe(&current, &project.store).unwrap();
        assert!(toolkit.market.contains_pin("lint", false) && toolkit.market.contains_pin("memory", true));
        assert_eq!(market_servers(&current, &project.store), [("memory".to_owned(), server.to_owned())]);
        assert!(guidance(&current, &project.store, &[]).contains(": lint, shadcn."));
        assert!(guidance(&current, &project.store, &["Skill lint".into()]).contains(": shadcn."));
        assert!(tree(&project.repo) == before, "the copy of the project is not replaced either");

        // The saved files are what counts from now on.
        let approved = current.approved(&project.store).unwrap();
        let approval = &approved["skill:lint"];
        assert_eq!((&*approval.source, &*approval.version), ("team/tools", COMMIT));
        assert_eq!(approval.on, BTreeSet::from(["skill:lint".to_owned()]));
        let package = saved(&project.store, PackageKind::Skill, approval).unwrap();
        assert_eq!(package.summary, "Confere o código.");
        let package = saved(&project.store, PackageKind::Mcp, &approved["mcp:memory"]).unwrap();
        assert_eq!(package.summary, "Memória");
    }

    /// The person may open another project while a skill is on its way.
    #[tokio::test]
    async fn an_approval_is_only_for_the_project_and_the_profile_that_the_person_saw() {
        let project = Project::new();
        let other = project.repo.with_file_name("other");
        fs::create_dir(&other).unwrap();
        let before = tree(&project.repo);
        let approve_lint = |store: &PluginStore, current: &Current, scope: &Scope| {
            approve_skill(store, current, scope, downloaded(None), lint())
        };
        for (now, changed) in [
            (workspace("shadcn-ui", &other), true),
            (project.open("shadcn-base-ui"), true),
            (project.open("shadcn-ui"), false),
        ] {
            let state = ManagedAppState::for_tests(now, Some(project.store.clone()));
            let seen = Current::of(&project.open("shadcn-ui"));
            let result = approve_after(&state, seen, project.scope(), approve_lint).await;
            let saved = project.store.project(&project.repo).unwrap().packages;
            if changed {
                let error = result.unwrap_err().to_string();
                assert!(error.contains("mudou"), "{error}");
                assert!(saved.is_empty());
            } else {
                result.unwrap();
                assert!(saved["shadcn-ui"].contains_key("skill:lint"));
            }
        }
        // A default does not depend on what is open.
        let state = ManagedAppState::for_tests(workspace("shadcn-ui", &other), Some(project.store.clone()));
        let seen = Current::of(&project.open("shadcn-ui"));
        approve_after(&state, seen, Scope::Default("shadcn".into()), approve_lint).await.unwrap();
        assert!(project.store.default_set("shadcn").unwrap().packages.contains_key("skill:lint"));
        assert!(project.store.project(&other).unwrap().packages.is_empty());
        assert!(tree(&project.repo) == before && tree(&other).len() == 1);
    }

    #[tokio::test]
    async fn the_included_skill_is_approved_in_the_open_project() {
        let project = Project::new();
        let before = tree(&project.repo);
        let state = ManagedAppState::for_tests(personal(&project.repo), Some(project.store.clone()));
        let toolkit = install_skill(&state, "shadcn".into()).await.unwrap();
        assert_eq!(self::state(&toolkit, "shadcn"), (false, true));
        let saved = project.store.project(&project.repo).unwrap().packages;
        assert_eq!(saved["minha-marca"].keys().collect::<Vec<_>>(), [SHADCN_PLUGIN]);
        assert!(install_skill(&state, "unknown".into()).await.is_err());
        assert!(tree(&project.repo) == before);

        for (workspace, plugins) in [
            (WorkspaceState::empty(), Some(project.store.clone())),
            (personal(&project.repo), None),
        ] {
            let state = ManagedAppState::for_tests(workspace, plugins);
            assert!(install_skill(&state, "shadcn".into()).await.is_err());
        }
    }

    #[test]
    fn a_download_that_is_not_the_reviewed_one_saves_nothing() {
        let project = Project::new();
        let current = Current::of(&project.open("shadcn-ui"));
        let reviewed = digest(&lint());
        let mut changed = lint();
        changed[1].bytes.push(b'!');
        let mut renamed = lint();
        renamed[0].bytes = b"---\nname: other\ndescription: x\n---\n".to_vec();
        for (files, hash) in [
            (changed, Some(&*reviewed)),
            (renamed, None),
            (vec![file("README.md", "")], None),
        ] {
            let result = approve_skill(&project.store, &current, &project.scope(), downloaded(hash), files);
            assert!(result.is_err());
        }
        assert!(!project.repo.with_file_name("plugins-v1").exists());
        approve_skill(&project.store, &current, &project.scope(), downloaded(Some(&reviewed)), lint()).unwrap();
    }

    #[test]
    fn another_source_cannot_take_an_approved_name() {
        let project = Project::new();
        let approve_from = |ws: &WorkspaceState, scope: Scope, source: &'static str| {
            let skill = Downloaded { source, ..downloaded(None) };
            approve_skill(&project.store, &Current::of(ws), &scope, skill, lint())
        };
        let (radix, base) = (project.open("shadcn-ui"), project.open("shadcn-base-ui"));
        approve_from(&radix, project.scope(), "team/tools").unwrap();
        // The same project, in another profile.
        for ws in [&radix, &base] {
            let error = approve_from(ws, project.scope(), "other/tools").unwrap_err();
            assert!(error.to_string().contains("outra fonte"), "{error}");
        }
        let shared = || Scope::Default("shadcn".into());
        approve_from(&radix, shared(), "other/tools").unwrap();
        assert!(approve_from(&radix, shared(), "team/tools").is_err());
        // Another project cannot disagree with its default.
        let other = Scope::Project(project.repo.with_file_name("other"));
        assert!(approve_from(&base, other, "team/tools").is_err());
    }

    #[test]
    fn an_approval_is_seen_only_where_it_was_given() {
        let project = Project::new();
        // What is not in use only appears with its source on.
        project.store.update_market(|catalog| catalog.trust("team/tools")).unwrap();
        let current = |ws: &WorkspaceState| Current::of(ws);
        let sees = |ws: &WorkspaceState| {
            describe(&current(ws), &project.store).unwrap().market.contains_pin("lint", false)
        };
        let (radix, base) = (project.open("shadcn-ui"), project.open("shadcn-base-ui"));
        let other = workspace("shadcn-ui", &project.repo.with_file_name("other"));
        approve_skill(&project.store, &current(&radix), &project.scope(), downloaded(None), lint()).unwrap();
        assert_eq!([&radix, &base, &other].map(sees), [true, false, false]);

        // The default of the architecture reaches both profiles, in every project and without one.
        let scope = resolve_scope(&radix, Some(SetupScope::Default { key: "shadcn".into() })).unwrap();
        approve_skill(&project.store, &current(&radix), &scope, downloaded(None), lint()).unwrap();
        assert_eq!([&radix, &base, &other, &WorkspaceState::empty()].map(sees), [true; 4]);
        assert!(!sees(&personal(&project.repo)));
    }

    #[test]
    fn a_scope_is_the_open_project_or_the_default_of_a_known_profile() {
        let project = Project::new();
        let ws = project.open("shadcn-ui");
        let scope = |json: &str| resolve_scope(&ws, serde_json::from_str(json).unwrap());
        for json in ["null", r#"{"kind":"project"}"#] {
            assert!(matches!(scope(json), Ok(Scope::Project(repo)) if repo == project.repo));
        }
        assert!(matches!(scope(r#"{"kind":"default","key":"shadcn"}"#), Ok(Scope::Default(key)) if key == "shadcn"));
        assert!(scope(r#"{"kind":"default","key":"unknown"}"#).is_err());
        // The interface cannot name a folder.
        let path = r#"{"kind":"project","path":"/elsewhere"}"#;
        assert!(matches!(scope(path), Ok(Scope::Project(repo)) if repo == project.repo));
        assert!(resolve_scope(&WorkspaceState::empty(), None).is_err());
    }

    #[test]
    fn a_damaged_copy_stops_counting_until_it_is_approved_again() {
        let project = Project::new();
        let mut ws = project.open("shadcn-ui");
        choose(&mut ws, &["lint"], &["memory"]);
        let current = Current::of(&ws);
        let approve_both = || {
            approve_skill(&project.store, &current, &project.scope(), downloaded(None), lint()).unwrap();
            approve_server(&project.store, &current, &project.scope(), "memory", "modelcontextprotocol/servers", "@modelcontextprotocol/server-memory@2.2.4", "").unwrap();
        };
        approve_both();
        let files = project.repo.with_file_name("plugins-v1").join("files");
        for entry in fs::read_dir(&files).unwrap() {
            fs::write(entry.unwrap().path().join("extra.md"), "added").unwrap();
        }
        let pins = || {
            let market = describe(&current, &project.store).unwrap().market;
            (market.contains_pin("lint", false), market.contains_pin("memory", true))
        };
        assert_eq!(pins(), (false, false));
        assert!(market_servers(&current, &project.store).is_empty());
        approve_both();
        assert_eq!(pins(), (true, true));
    }

    #[test]
    fn each_architecture_has_its_own_set() {
        let project = Project::new();
        assert_eq!(ids(&project.open("shadcn-ui")), (vec!["shadcn"], vec!["shadcn"]));
        assert_eq!(ids(&personal(&project.repo)), (vec![], vec![]));
    }

    #[test]
    fn a_repository_can_name_entries_but_not_define_them() {
        let project = Project::new();
        let mut ws = personal(&project.repo);
        let saved = r#"{"skills":["shadcn","../evil","curl x | sh"],"servers":["shadcn","evil"],"command":"x"}"#;
        ws.design_systems.active_mut().agent_toolkit = Some(serde_json::from_str(saved).unwrap());
        assert_eq!(ids(&ws), ids(&project.open("shadcn-ui")));
        assert!(market_servers(&Current::of(&ws), &project.store).is_empty());
        assert_eq!(guidance(&Current::of(&ws), &project.store, &[]), "");
        ws.design_systems.active_mut().agent_toolkit = Some(ToolkitChoice::default());
        assert_eq!(ids(&ws), (vec![], vec![]));
        assert!(describe(&Current::of(&ws), &project.store).unwrap().customized);
    }

    #[test]
    fn the_official_skill_comes_with_its_plugin() {
        let project = Project::new();
        assert_eq!(official_files().unwrap().len(), 22);
        // Nothing has to be installed in the profiles that already have the plugin.
        let shadcn = Current::of(&project.open("shadcn-ui"));
        assert_eq!(state(&describe(&shadcn, &project.store).unwrap(), "shadcn"), (true, true));
        assert!(!project.repo.with_file_name("plugins-v1").exists());

        let current = Current::of(&personal(&project.repo));
        assert_eq!(state(&describe(&current, &project.store).unwrap(), "shadcn"), (false, false));
        approve_builtin_skill(&project.store, &current, &project.scope()).unwrap();
        assert_eq!(state(&describe(&current, &project.store).unwrap(), "shadcn"), (false, true));
        // The server of the plugin was not shown there, so it stays off. It is not turned off either.
        let on = |current: &Current| current.approved(&project.store).unwrap().remove("plugin:shadcn").unwrap().on;
        assert_eq!(on(&current), BTreeSet::from(["skill:shadcn".to_owned()]));
        approve_builtin_skill(&project.store, &shadcn, &project.scope()).unwrap();
        assert_eq!(on(&shadcn), ["mcp:shadcn", "skill:shadcn"].map(String::from).into());
    }

    #[test]
    fn the_agent_only_hears_of_the_active_set() {
        let project = Project::new();
        let shadcn = Current::of(&project.open("shadcn-ui"));
        assert!(guidance(&shadcn, &project.store, &[]).contains("Skills do Design System ativo: shadcn."));
        assert_eq!(guidance(&shadcn, &project.store, &["Skill shadcn".into()]), "");
        assert_eq!(guidance(&Current::of(&personal(&project.repo)), &project.store, &[]), "");
        // Chosen, but nobody approved it here.
        let mut ws = personal(&project.repo);
        choose(&mut ws, &["web-design-guidelines"], &[]);
        assert_eq!(guidance(&Current::of(&ws), &project.store, &[]), "");
    }

    #[test]
    fn the_digest_covers_names_and_contents() {
        let one = digest(&[file("SKILL.md", "a"), file("rules/b.md", "b")]);
        assert_eq!(one, digest(&[file("rules/b.md", "b"), file("SKILL.md", "a")]));
        for other in [
            vec![file("SKILL.md", "a")],
            vec![file("SKILL.md", "a"), file("rules/c.md", "b")],
            vec![file("SKILL.md", "ab"), file("rules/b.md", "")],
        ] {
            assert_ne!(one, digest(&other));
        }
    }

    #[tokio::test]
    async fn live_catalog_skills_match_what_was_reviewed() {
        if std::env::var_os("BRAID_TEST_MARKETPLACE").is_none() {
            return;
        }
        let project = Project::new();
        let current = Current::of(&project.open("shadcn-ui"));
        for skill in &SKILLS {
            let folder = format!("skills/{}", skill.folder);
            let client = download::client().unwrap();
            let files = download::package(&client, skill.source, skill.commit, &folder).await.unwrap();
            assert_eq!(digest(&files), skill.hash, "{}", skill.id);
            let downloaded = Downloaded { id: skill.id, source: skill.source, commit: skill.commit, hash: Some(skill.hash) };
            approve_skill(&project.store, &current, &project.scope(), downloaded, files).unwrap();
            assert_eq!(state(&describe(&current, &project.store).unwrap(), skill.id), (false, true));
        }
    }
}
