//! Skills and MCP servers that the Code agent uses with each Design System.
//!
//! Built-ins and locally approved resources use exact versions. A profile only names entries:
//! `.figmify/design-systems.json` comes with the repository and must not decide what runs here.

use super::shadcn_cli::{exclusive, refuse};
use super::{marketplace, npx, shadcn_cli, DesignSystemProfile};
use crate::acp::files::skill_entry;
use crate::dev_server::runner::candidate_bin_dirs;
use crate::error::{AppError, AppResult};
use crate::workspace::WorkspaceState;
use crate::ManagedAppState;
use include_dir::{include_dir, Dir};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::State;

/// Installer of https://skills.sh.
const INSTALLER: &str = "skills@1.12.2";
const INSTALL_LIMIT: Duration = Duration::from_secs(3 * 60);
const MAX_SKILL_FILES: usize = 300;
const MAX_SKILL_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSpec {
    pub id: &'static str,
    pub summary: &'static str,
    pub offline: bool,
    /// GitHub repository.
    pub source: &'static str,
    pub commit: &'static str,
    /// `digest` of the files that were read at that commit.
    #[serde(skip)]
    pub(super) path: &'static str,
    #[serde(skip)]
    hash: &'static str,
    pub docs: &'static str,
    /// Security reports of the installer's directory.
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

pub static SKILLS: [SkillSpec; 3] = [
    SkillSpec {
        id: "shadcn",
        summary: "Busca, instala, corrige e compõe componentes shadcn/ui.",
        offline: true,
        source: "shadcn-ui/ui",
        commit: "7d685c2bd1f478c9227ccf762c5724d98d15bbcd",
        hash: "a9a802cd4c02465d2c7595eef4e056934a3a25dc143acfa8f9c5fb3418f82567",
        docs: "https://ui.shadcn.com/docs/skills",
        audit: "https://skills.sh/shadcn-ui/ui/shadcn",
        warning: Some("No Claude Code, esta skill libera os comandos npx shadcn@latest sem pedir permissão e executa um deles ao ser carregada. Em 25/12/2026, o instalador exibia para ela um alerta crítico do Socket e risco médio no Snyk. Confira a auditoria antes de instalar."),
        path: "skills/shadcn/SKILL.md",
    },
    SkillSpec {
        id: "vercel-react-best-practices",
        summary: "Revisa desempenho, carregamento e renderização de aplicações React e Next.js.",
        offline: false,
        source: "vercel-labs/agent-skills",
        commit: "18e8440f8e9eebe072fe1617bf19af957e942a97",
        hash: "753e8f54d058c608f78e6f2bf337d1a7f64401193971d767c47c013aa034f1cd",
        docs: "https://github.com/vercel-labs/agent-skills/tree/main/skills/react-best-practices",
        audit: "https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices",
        path: "skills/react-best-practices/SKILL.md",
        warning: None,
    },
    SkillSpec {
        id: "web-design-guidelines",
        summary: "Revisa acessibilidade, navegação por teclado e experiência de uso de interfaces web.",
        offline: false,
        source: "vercel-labs/agent-skills",
        commit: "18e8440f8e9eebe072fe1617bf19af957e942a97",
        hash: "4ab724b345a8e226d851712306c40e701b2a36c004abac32cac4e8831114cfb7",
        docs: "https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines",
        audit: "https://skills.sh/vercel-labs/agent-skills/web-design-guidelines",
        path: "skills/web-design-guidelines/SKILL.md",
        warning: None,
    },
];

pub static SERVERS: [ServerSpec; 3] = [
    ServerSpec {
        id: "shadcn",
        summary: "Consulta os registries do projeto, exemplos e comandos de instalação.",
        package: shadcn_cli::PACKAGE,
        docs: "https://ui.shadcn.com/docs/registry/mcp",
        warning: None,
        args: &["mcp"],
    },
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

pub(super) fn offered_skills() -> impl Iterator<Item = &'static SkillSpec> {
    SKILLS.iter()
}

pub(super) fn offered_servers() -> impl Iterator<Item = &'static ServerSpec> {
    SERVERS.iter()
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

/// Bundle the exact reviewed upstream tree so project creation never depends on npm.
pub(crate) fn official_files(skill: &SkillSpec) -> AppResult<Vec<(PathBuf, Vec<u8>)>> {
    fn collect(dir: &Dir<'_>, files: &mut Vec<(PathBuf, Vec<u8>)>) {
        for file in dir.files() {
            files.push((file.path().to_owned(), file.contents().to_vec()));
        }
        for child in dir.dirs() {
            collect(child, files);
        }
    }
    let mut files = Vec::new();
    collect(&SHADCN, &mut files);
    if !skill.offline || digest(&files) != skill.hash {
        return refuse("A skill incluída não corresponde à versão oficial do catálogo.");
    }
    Ok(files)
}

pub(crate) fn active(ws: &WorkspaceState) -> (Vec<&'static SkillSpec>, Vec<&'static ServerSpec>) {
    for_profile(ws.active_ds())
}

/// Ignore names outside the catalog, including when creating a project from a template.
pub(crate) fn for_profile(ds: &DesignSystemProfile) -> (Vec<&'static SkillSpec>, Vec<&'static ServerSpec>) {
    let choice = ds.agent_toolkit.clone().unwrap_or_else(|| standard(ds));
    let chosen = |ids: &[String], id: &str| ids.iter().any(|chosen| chosen == id);
    (
        offered_skills().filter(|skill| chosen(&choice.skills, skill.id)).collect(),
        offered_servers().filter(|server| chosen(&choice.servers, server.id)).collect(),
    )
}

#[cfg(test)]
fn is_server(name: &str) -> bool {
    offered_servers().any(|server| server.id == name)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Installed {
    Yes,
    /// Only some of the agents can read it.
    Partial,
    No,
}

/// Follows links on purpose: many projects point `.claude/skills` to `.agents/skills`.
fn installed(repo: Option<&Path>, id: &str) -> Installed {
    let Some(repo) = repo else { return Installed::No };
    let found = [".agents", ".claude"]
        .map(|home| repo.join(home).join("skills").join(id).join("SKILL.md").is_file());
    match found {
        [true, true] => Installed::Yes,
        [false, false] => Installed::No,
        _ => Installed::Partial,
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillStatus {
    #[serde(flatten)]
    spec: &'static SkillSpec,
    active: bool,
    installed: Installed,
    verified: bool,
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
    /// Whether the person chose the entries, instead of following the architecture.
    customized: bool,
    installer: &'static str,
}

fn is_verified(root: &Path, spec: &SkillSpec) -> bool {
    verified(root, spec.id, spec.hash)
}

pub(super) fn verified(root: &Path, id: &str, hash: &str) -> bool {
    [false, true].into_iter().all(|claude| {
        let Ok(dir) = skill_entry(root, claude, id) else { return false };
        read_skill(&dir).is_ok_and(|files| digest(&files) == hash)
    })
}

fn choice(ws: &WorkspaceState) -> ToolkitChoice {
    let ds = ws.active_ds();
    ds.agent_toolkit.clone().unwrap_or_else(|| standard(ds))
}

pub(crate) fn market_servers(ws: &WorkspaceState) -> Vec<(String, String)> {
    let choice = choice(ws);
    marketplace::Store::for_repo(ws.target_repo_path.as_deref()).pins.into_iter()
        .filter(|p| p.is_server() && choice.servers.contains(&p.id))
        .map(|p| (p.id.clone(), p.package())).collect()
}

pub(super) fn describe(ws: &WorkspaceState) -> Toolkit {
    let (skills, servers) = active(ws);
    let repo = ws.target_repo_path.as_deref();
    let store = marketplace::Store::for_repo(repo);
    Toolkit {
        skills: offered_skills()
            .filter(|spec| store.enabled(spec.source) || skills.iter().any(|s| s.id == spec.id))
            .map(|spec| SkillStatus {
                spec,
                active: skills.iter().any(|skill| skill.id == spec.id),
                installed: installed(repo, spec.id),
                verified: repo.is_some_and(|root| is_verified(root, spec)),
            })
            .collect(),
        servers: offered_servers()
            .filter(|spec| store.enabled(marketplace::server_source(spec.id)) || servers.iter().any(|s| s.id == spec.id))
            .map(|spec| ServerStatus {
                source: marketplace::server_source(spec.id),
                spec,
                active: servers.iter().any(|server| server.id == spec.id),
            })
            .collect(),
        market: store.view(&choice(ws), repo),
        customized: ws.active_ds().agent_toolkit.is_some(),
        installer: INSTALLER,
    }
}

/// Only names the set of the active profile: a project may keep the skills of an earlier one.
pub(crate) fn guidance(ws: &WorkspaceState, excluded: &[String]) -> String {
    let (mut skills, _) = active(ws);
    skills.retain(|skill| !excluded.iter().any(|name| name == &format!("Skill {}", skill.id)));
    let selected = choice(ws);
    let store = marketplace::Store::for_repo(ws.target_repo_path.as_deref());
    let extra: Vec<_> = store.pins.iter().filter(|p| !p.is_server() && selected.skills.contains(&p.id)
        && !excluded.contains(&format!("Skill {}", p.id))).map(|p| p.id.as_str()).collect();
    let mut out = String::new();
    if !skills.is_empty() || !extra.is_empty() {
        let names: Vec<_> = skills.iter().map(|skill| skill.id).chain(extra.iter().copied()).collect();
        out.push_str(&format!(
            "\nSkills do Design System ativo: {}. Use-as se estiverem disponíveis. ",
            names.join(", ")
        ));
    }
    let (_, others): (Vec<_>, Vec<_>) = offered_skills()
        .filter(|skill| installed(ws.target_repo_path.as_deref(), skill.id) != Installed::No)
        .partition(|skill| skills.iter().any(|active| active.id == skill.id));
    let names: Vec<_> = others.iter().map(|skill| skill.id)
        .chain(store.pins.iter().filter(|p| !p.is_server() && !extra.contains(&p.id.as_str()))
            .map(|p| p.id.as_str())).collect();
    if !names.is_empty() {
        out.push_str(&format!(
            "Nesta sessão, estas skills do projeto não se aplicam: {}. ",
            names.join(", ")
        ));
    }
    if !out.is_empty() {
        out.push('\n');
    }
    out
}

/// Regular files under `folder`, relative to it. Refuses links and anything unexpectedly large.
fn read_skill(folder: &Path) -> AppResult<Vec<(PathBuf, Vec<u8>)>> {
    let unexpected = || AppError::InvalidInput("A skill baixada tem um conteúdo inesperado.".into());
    let (mut files, mut pending, mut size) = (Vec::new(), vec![folder.to_owned()], 0);
    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                pending.push(entry.path());
                continue;
            }
            size += entry.metadata()?.len();
            if !kind.is_file() || files.len() >= MAX_SKILL_FILES || size > MAX_SKILL_BYTES {
                return Err(unexpected());
            }
            let relative = entry.path().strip_prefix(folder).map_err(|_| unexpected())?.to_owned();
            files.push((relative, fs::read(entry.path())?));
        }
    }
    if !files.iter().any(|(path, _)| path == Path::new("SKILL.md")) {
        return Err(unexpected());
    }
    Ok(files)
}

/// Covers every path and content. The installer also declares a hash, but only of its own word.
pub(super) fn digest(files: &[(PathBuf, Vec<u8>)]) -> String {
    let mut named: Vec<_> = files
        .iter()
        .map(|(path, bytes)| (path.to_string_lossy().replace('\\', "/"), bytes))
        .collect();
    named.sort();
    let mut hash = Sha256::new();
    for (name, bytes) in named {
        hash.update(Sha256::digest(name.as_bytes()));
        hash.update(Sha256::digest(bytes));
    }
    hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The installer runs outside the project, and only what matches the catalog is copied into it.
async fn install(dirs: &[PathBuf], repo: &Path, skill: &SkillSpec) -> AppResult<()> {
    let root = repo.canonicalize()?;
    if skill.offline {
        return install_files(&root, skill.id, &official_files(skill)?);
    }
    let folder = npx::neutral_folder()?;
    let source = format!("{}#{}", skill.source, skill.commit);
    let args = ["add", &source, "--skill", skill.id, "--agent", "claude-code", "codex", "--copy", "--yes"];
    npx::run(dirs, npx::Run {
        label: "O instalador de skills",
        package: INSTALLER,
        args: args.map(Into::into).into(),
        root: &root,
        folder: folder.path(),
        answer_no: false,
        limit: INSTALL_LIMIT,
    })
    .await?;
    let files = read_skill(&folder.path().join(".agents/skills").join(skill.id))?;
    if digest(&files) != skill.hash {
        return refuse("A skill baixada não corresponde à versão conferida pelo Figmify. Nada foi instalado.");
    }
    install_files(&root, skill.id, &files)
}

pub(super) fn install_files(root: &Path, id: &str, files: &[(PathBuf, Vec<u8>)]) -> AppResult<()> {
    for claude in [false, true] {
        let home = if claude { ".claude" } else { ".agents" };
        // Also true when the folder is a link to the one that was just written.
        if root.join(home).join("skills").join(id).join("SKILL.md").is_file() {
            continue;
        }
        copy(root, claude, id, files).map_err(|_| {
            AppError::InvalidInput(format!(
                "Não foi possível gravar em {home}/skills/{}. Confira se a pasta já existe ou é um link.",
                id
            ))
        })?;
    }
    Ok(())
}

/// Leaves either the whole skill or nothing, and never replaces a folder.
fn copy(root: &Path, claude: bool, id: &str, files: &[(PathBuf, Vec<u8>)]) -> Result<(), String> {
    let target = skill_entry(root, claude, id)?;
    let parent = target.parent().ok_or("Invalid repository path")?;
    if target.exists() {
        return Err("The folder already exists".into());
    }
    let text = |error: std::io::Error| error.to_string();
    fs::create_dir_all(parent).map_err(text)?;
    let staging = tempfile::Builder::new().prefix(".figmify-").tempdir_in(parent).map_err(text)?;
    let content = staging.path().join(id);
    for (relative, bytes) in files {
        let path = content.join(relative);
        fs::create_dir_all(path.parent().ok_or("Invalid skill path")?).map_err(text)?;
        fs::write(path, bytes).map_err(text)?;
    }
    fs::rename(content, target).map_err(text)
}

#[tauri::command]
pub async fn get_design_toolkit(state: State<'_, ManagedAppState>) -> AppResult<Toolkit> {
    Ok(describe(&state.workspace.lock()))
}

/// `None` goes back to the set of the architecture.
#[tauri::command]
pub async fn set_design_toolkit(
    choice: Option<ToolkitChoice>,
    state: State<'_, ManagedAppState>,
) -> AppResult<Toolkit> {
    let _turn = state.reserve_turn()?;
    if let Some(choice) = &choice {
        let ws = state.workspace.lock();
        let available = describe(&ws);
        let known = choice.skills.iter().all(|id| available.skills.iter().any(|s| s.spec.id == id)
            || available.market.contains_pin(id, false))
            && choice.servers.iter().all(|id| available.servers.iter().any(|s| s.spec.id == id)
                || available.market.contains_pin(id, true));
        if !known {
            return refuse("Escolha skills e MCPs do catálogo do Figmify.");
        }
    }
    let mut ws = state.workspace.lock();
    let mut next = ws.design_systems.clone();
    next.active_mut().agent_toolkit = choice;
    crate::commit_design_systems(&mut ws, next)?;
    Ok(describe(&ws))
}

#[tauri::command]
pub async fn install_design_skill(id: String, state: State<'_, ManagedAppState>) -> AppResult<Toolkit> {
    let _exclusive = exclusive(&state).await?;
    let (repo, skill) = {
        let ws = state.workspace.lock();
        let repo = ws
            .target_repo_path
            .clone()
            .ok_or_else(|| AppError::InvalidInput("Selecione um repositório.".into()))?;
        let skill = describe(&ws).skills.into_iter().find(|s| s.spec.id == id).map(|s| s.spec);
        (repo, skill)
    };
    let Some(skill) = skill else {
        return refuse("Esta skill não faz parte do marketplace.");
    };
    install(&candidate_bin_dirs(), &repo, skill).await?;
    Ok(describe(&state.workspace.lock()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace(profile: &str, repo: &Path) -> WorkspaceState {
        let mut ws = WorkspaceState::empty();
        ws.target_repo_path = Some(repo.into());
        ws.design_systems.set_active(profile).unwrap();
        ws
    }

    fn ids(ws: &WorkspaceState) -> (Vec<&'static str>, Vec<&'static str>) {
        let (skills, servers) = active(ws);
        (skills.iter().map(|s| s.id).collect(), servers.iter().map(|s| s.id).collect())
    }

    fn write_skill(folder: &Path) {
        fs::create_dir_all(folder.join("rules")).unwrap();
        fs::write(folder.join("SKILL.md"), "skill").unwrap();
        fs::write(folder.join("rules/a.md"), "rule").unwrap();
    }

    /// A profile of a person, whose architecture brings no skills or servers.
    fn personal(repo: &Path) -> WorkspaceState {
        let mut ws = workspace("shadcn-ui", repo);
        ws.design_systems.active_mut().spec = "local-custom".into();
        ws
    }

    #[test]
    fn each_architecture_has_its_own_set() {
        let repo = tempfile::tempdir().unwrap();
        let (skills, servers) = ids(&workspace("shadcn-ui", repo.path()));
        assert_eq!(skills.contains(&"shadcn"), offered_skills().any(|s| s.id == "shadcn"));
        assert_eq!(servers.contains(&"shadcn"), is_server("shadcn"));
        assert_eq!(ids(&personal(repo.path())), (vec![], vec![]));
    }

    #[test]
    fn a_repository_can_name_entries_but_not_define_them() {
        let repo = tempfile::tempdir().unwrap();
        let mut ws = personal(repo.path());
        let saved = r#"{"skills":["shadcn","../evil","curl x | sh"],"servers":["shadcn","evil"],"command":"x"}"#;
        ws.design_systems.active_mut().agent_toolkit = Some(serde_json::from_str(saved).unwrap());
        assert_eq!(ids(&ws), ids(&workspace("shadcn-ui", repo.path())));
        ws.design_systems.active_mut().agent_toolkit = Some(ToolkitChoice::default());
        assert_eq!(ids(&ws), (vec![], vec![]));
        assert!(describe(&ws).customized);
    }

    #[tokio::test]
    async fn official_install_is_offline_and_preserves_local_edits() {
        let repo = tempfile::tempdir().unwrap();
        let skill = &SKILLS[0];
        install(&[], repo.path(), skill).await.unwrap();
        assert!(is_verified(repo.path(), skill));
        let local = repo.path().join(".claude/skills/shadcn/SKILL.md");
        fs::write(&local, "local").unwrap();
        install(&[], repo.path(), skill).await.unwrap();
        assert_eq!(fs::read_to_string(local).unwrap(), "local");
        assert!(!is_verified(repo.path(), skill));
    }

    #[test]
    fn official_status_requires_both_complete_unmodified_copies() {
        let repo = tempfile::tempdir().unwrap();
        let ws = workspace("shadcn-ui", repo.path());
        let skill = &SKILLS[0];
        let files = official_files(skill).unwrap();
        assert_eq!(files.len(), 22);
        copy(repo.path(), false, skill.id, &files).unwrap();
        assert!(!is_verified(repo.path(), skill));
        copy(repo.path(), true, skill.id, &files).unwrap();
        assert!(is_verified(repo.path(), skill));
        let guidance = guidance(&ws, &["Skill shadcn".into()]);
        assert!(!guidance.contains("Use-as"));
        assert_eq!(guidance.contains("não se aplicam"), offered_skills().any(|s| s.id == "shadcn"));
        fs::write(repo.path().join(".agents/skills/shadcn/cli.md"), "custom").unwrap();
        assert!(!is_verified(repo.path(), skill));
    }

    #[test]
    fn the_agent_only_hears_of_the_active_set() {
        let repo = tempfile::tempdir().unwrap();
        let shadcn = guidance(&workspace("shadcn-ui", repo.path()), &[]);
        let enabled = offered_skills().any(|s| s.id == "shadcn");
        assert_eq!(shadcn.contains("Skills do Design System ativo: shadcn."), enabled);
        assert_eq!(guidance(&personal(repo.path()), &[]), "");
        write_skill(&repo.path().join(".agents/skills/shadcn"));
        let ws = personal(repo.path());
        let text = guidance(&ws, &[]);
        assert_eq!(text.contains("não se aplicam: shadcn"), enabled);
        assert_eq!(installed(ws.target_repo_path.as_deref(), "shadcn"), Installed::Partial);
    }

    #[test]
    fn the_digest_covers_names_and_contents() {
        let file = |name: &str, content: &str| (PathBuf::from(name), content.as_bytes().to_vec());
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

    #[test]
    fn a_skill_is_copied_whole_and_never_replaces_a_folder() {
        let (source, repo) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        write_skill(source.path());
        let files = read_skill(source.path()).unwrap();
        let root = repo.path().canonicalize().unwrap();
        for claude in [false, true] {
            copy(&root, claude, "shadcn", &files).unwrap();
            assert!(copy(&root, claude, "shadcn", &files).is_err());
        }
        assert_eq!(installed(Some(&root), "shadcn"), Installed::Yes);
        assert_eq!(fs::read_to_string(root.join(".claude/skills/shadcn/rules/a.md")).unwrap(), "rule");
        assert_eq!(fs::read_dir(root.join(".claude/skills")).unwrap().count(), 1);
        fs::remove_file(source.path().join("SKILL.md")).unwrap();
        assert!(read_skill(source.path()).is_err());
    }

    #[cfg(unix)]
    mod unix {
        use super::*;
        use std::os::unix::fs::{symlink, PermissionsExt};

        #[test]
        fn links_are_neither_read_nor_followed_when_writing() {
            let (source, repo) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
            write_skill(source.path());
            let files = read_skill(source.path()).unwrap();
            symlink("/etc/hosts", source.path().join("hosts")).unwrap();
            assert!(read_skill(source.path()).is_err());
            let outside = tempfile::tempdir().unwrap();
            let root = repo.path().canonicalize().unwrap();
            symlink(outside.path(), root.join(".claude")).unwrap();
            assert!(copy(&root, true, "shadcn", &files).is_err());
            assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
        }

        /// An installer that always declares the reviewed commit and leaves `content` as the skill.
        fn installer(base: &Path, content: &str) -> Vec<PathBuf> {
            let bin = base.join("bin");
            fs::create_dir_all(&bin).unwrap();
            let npx = bin.join("npx");
            let commit = SKILLS[0].commit;
            fs::write(&npx, format!(r#"#!/bin/sh
PATH=/bin:/usr/bin
echo "$*" > '{}/calls'
mkdir -p .agents/skills/shadcn && printf %s '{content}' > .agents/skills/shadcn/SKILL.md
echo '{{"skills":{{"shadcn":{{"commit":"{commit}"}}}}}}' > skills-lock.json
"#, base.display())).unwrap();
            fs::set_permissions(&npx, fs::Permissions::from_mode(0o755)).unwrap();
            vec![bin]
        }

        #[tokio::test]
        async fn only_the_reviewed_version_reaches_the_project() {
            let base = tempfile::tempdir().unwrap();
            let repo = base.path().join("repo");
            fs::create_dir_all(&repo).unwrap();
            let reviewed: &'static str = digest(&[("SKILL.md".into(), b"skill".to_vec())]).leak();
            let skill = SkillSpec { offline: false, hash: reviewed, ..SKILLS[0].clone() };
            let error = install(&installer(base.path(), "other"), &repo, &skill).await.unwrap_err();
            assert!(error.to_string().contains("Nada foi instalado"), "{error}");
            assert_eq!(fs::read_dir(&repo).unwrap().count(), 0);

            // One folder may be a link to the other.
            fs::create_dir_all(repo.join(".agents/skills")).unwrap();
            fs::create_dir_all(repo.join(".claude")).unwrap();
            symlink("../.agents/skills", repo.join(".claude/skills")).unwrap();
            install(&installer(base.path(), "skill"), &repo, &skill).await.unwrap();
            assert_eq!(installed(Some(&repo), "shadcn"), Installed::Yes);
            let call = fs::read_to_string(base.path().join("calls")).unwrap();
            assert_eq!(call.trim(), format!("--yes {INSTALLER} add shadcn-ui/ui#{} --skill shadcn --agent claude-code codex --copy --yes", SKILLS[0].commit));
        }
    }
}
