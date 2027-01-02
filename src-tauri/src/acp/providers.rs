//! Declarative registry for supported ACP providers (Devin CLI, Claude Code, Codex, Custom).
//! Centralizes binary discovery, permission mode mapping, launch resolution, and neutral labels.

use super::adapter::{self, Adapter, AdapterInstall};
use super::config_store::AdapterTrustStore;
use super::protocol::{sent_server, AcpHarnessConfig, AgentProvider, PermissionMode};
use super::turn::Mode;
use crate::design_systems::plugins::Setup;
use crate::dev_server::runner::{candidate_bin_dirs, dirs_outside_repo};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedAgent {
    pub provider: AgentProvider,
    /// One that is already in this computer, and not the one of Braid.
    pub adapter_path: Option<String>,
    pub cli_path: Option<String>,
    /// Without `adapter_path`, for the agents whose adapter Braid installs.
    pub install: Option<AdapterInstall>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedLaunch {
    pub program: String,
    pub args: Vec<String>,
    pub extra_env: Vec<(String, String)>,
    pub is_mock: bool,
    /// Where it starts, when it is not in the project: `node` obeys files of the current folder, and the adapter
    /// that Braid installed receives the keys of the MCPs.
    pub folder: Option<PathBuf>,
}

pub(super) struct EnvProbe {
    search_dirs: Vec<PathBuf>,
    /// The open project, which must not supply a program that the app looks for.
    project: Option<PathBuf>,
}

impl EnvProbe {
    pub fn from_system() -> Self {
        let mut search_dirs = Vec::new();
        let mut push_unique = |dir: PathBuf| {
            // A relative one would be of the folder where the program starts.
            if dir.is_absolute() && !search_dirs.contains(&dir) {
                search_dirs.push(dir);
            }
        };

        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                push_unique(dir);
            }
        }
        if let Some(home) = dirs::home_dir() {
            push_unique(home.join(".local").join("bin"));
            push_unique(home.join(".devin").join("bin"));
            push_unique(home.join(".claude").join("local"));
            push_unique(home.join(".npm-global").join("bin"));
            #[cfg(windows)]
            {
                if let Some(appdata) = std::env::var_os("APPDATA") {
                    push_unique(PathBuf::from(appdata).join("npm"));
                }
            }
        }
        #[cfg(not(windows))]
        {
            push_unique(PathBuf::from("/opt/homebrew/bin"));
            push_unique(PathBuf::from("/usr/local/bin"));
        }
        // An app that did not start in a terminal has a short `PATH`, without the Node.js of a version manager.
        for dir in candidate_bin_dirs().into_iter().filter(|dir| dir.is_dir()) {
            push_unique(dir);
        }
        Self { search_dirs, project: None }
    }

    #[cfg(test)]
    pub fn with_dirs(search_dirs: Vec<PathBuf>) -> Self {
        Self { search_dirs, project: None }
    }

    /// Without the relative folders too, which would be of the project when the agent starts in it.
    pub fn outside(self, project: &Path) -> Self {
        let project = project.canonicalize().unwrap_or_else(|_| project.to_owned());
        Self {
            search_dirs: dirs_outside_repo(&self.search_dirs, &project),
            project: Some(project),
        }
    }

    fn is_in_project(&self, program: &Path) -> bool {
        let Some(project) = &self.project else { return false };
        program.canonicalize().is_ok_and(|real| real.starts_with(project))
    }

    /// The `PATH` for an adapter that the app found, because `node` and what it runs come from there. `None` when
    /// the person chose the program or the `PATH`.
    fn path(&self, config: &AcpHarnessConfig) -> Option<(String, String)> {
        self.project.as_ref()?;
        let chosen = !config.binary.trim().is_empty() || sets_path(config);
        let path = self.path_variable()?.into_string().ok()?;
        (!chosen).then(|| ("PATH".into(), path))
    }

    pub fn path_variable(&self) -> Option<OsString> {
        // A folder that cannot be written in `PATH` would discard the whole list.
        let dirs = self.search_dirs.iter().filter(|dir| std::env::join_paths([dir]).is_ok());
        std::env::join_paths(dirs).ok()
    }

    pub fn find_binary(&self, names: &[&str]) -> Option<PathBuf> {
        // Outer loop over names keeps preferred adapter binaries ahead of aliases in later dirs.
        for name in names {
            let candidates = candidate_names(name);
            for dir in &self.search_dirs {
                for candidate in &candidates {
                    let full = dir.join(candidate);
                    if is_executable_file(&full) && !self.is_in_project(&full) {
                        return Some(full);
                    }
                }
            }
        }
        None
    }
}

fn sets_path(config: &AcpHarnessConfig) -> bool {
    config.env.keys().any(|name| name.eq_ignore_ascii_case("PATH"))
}

pub(super) fn candidate_names(name: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".exe") || lower.ends_with(".cmd") || lower.ends_with(".bat") {
            vec![name.to_owned()]
        } else {
            vec![
                format!("{name}.exe"),
                format!("{name}.cmd"),
                name.to_owned(),
            ]
        }
    }
    #[cfg(not(windows))]
    {
        vec![name.to_owned()]
    }
}

pub(super) fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn path_to_string(path: PathBuf) -> String {
    path.to_string_lossy().into_owned()
}

fn binary_stem_lower(binary: &str) -> Option<String> {
    let trimmed = binary.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Split on both separators so Windows-style paths classify identically on every OS.
    let file_name = trimmed.rsplit(['/', '\\']).next()?;
    if file_name.is_empty() {
        return None;
    }
    let lower = file_name.to_ascii_lowercase();
    let stem = lower
        .strip_suffix(".exe")
        .or_else(|| lower.strip_suffix(".cmd"))
        .or_else(|| lower.strip_suffix(".bat"))
        .unwrap_or(&lower);
    Some(stem.to_owned())
}

pub fn infer_provider(binary: &str, args: &[String]) -> AgentProvider {
    let Some(stem) = binary_stem_lower(binary) else {
        return AgentProvider::Custom;
    };
    match stem.as_str() {
        "devin" if args.iter().any(|arg| arg == "acp") => AgentProvider::Devin,
        "claude-agent-acp" | "claude-code-acp" => AgentProvider::ClaudeCode,
        "codex-acp" => AgentProvider::Codex,
        _ => AgentProvider::Custom,
    }
}

pub fn display_name(provider: AgentProvider) -> &'static str {
    match provider {
        AgentProvider::Devin => "Devin CLI",
        AgentProvider::ClaudeCode => "Claude Code",
        AgentProvider::Codex => "Codex",
        AgentProvider::Custom => "Personalizado",
    }
}

/// Variables of Configurações that take the place of the account of Codex.
pub(crate) const CODEX_KEYS: [&str; 2] = ["CODEX_API_KEY", "OPENAI_API_KEY"];

/// Variables with a credential of the provider. The first one is the only field of Configurações, which is
/// `apiKeyEnv` in `src/agent/providers.ts`.
pub(super) fn credentials(provider: AgentProvider) -> &'static [&'static str] {
    match provider {
        AgentProvider::Devin => &["WINDSURF_API_KEY", "DEVIN_API_KEY"],
        AgentProvider::ClaudeCode => &[
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_CUSTOM_HEADERS",
            "CLAUDE_CODE_OAUTH_TOKEN",
        ],
        AgentProvider::Codex => &CODEX_KEYS,
        AgentProvider::Custom => &[],
    }
}

/// Whether the variable has a credential of any provider, by the names that this system takes as equal.
pub(crate) fn is_credential(name: &str) -> bool {
    let providers = [AgentProvider::Devin, AgentProvider::ClaudeCode, AgentProvider::Codex];
    providers.into_iter().flat_map(credentials).any(|known| match cfg!(windows) {
        true => known.eq_ignore_ascii_case(name),
        false => *known == name,
    })
}

/// Whether the sessions of Codex use a key, and not the account.
pub(crate) fn uses_codex_key(config: &AcpHarnessConfig) -> bool {
    let given = |name: &&str| {
        let value = config.env.get(*name);
        value.is_some_and(|value| !value.trim().is_empty())
    };
    config.effective_provider() == AgentProvider::Codex && CODEX_KEYS.iter().any(given)
}

/// What the person can do about a refused login. A login in the personal configuration of the agent does not
/// count here, and Configurações only takes one variable.
pub fn auth_login_hint(provider: AgentProvider) -> String {
    let login = match provider {
        AgentProvider::Devin => "Use devin auth login no terminal",
        AgentProvider::ClaudeCode => {
            "O login no settings.json, por env ou apiKeyHelper, não vale no Braid. Use claude login no terminal"
        }
        AgentProvider::Codex => "A conta é a do Braid, não a do terminal. Reconecte o agente para entrar",
        AgentProvider::Custom => return "Verifique o login na CLI configurada.".into(),
    };
    format!("{login} ou informe {} em Configurações.", credentials(provider)[0])
}

pub fn has_model_arg(config: &AcpHarnessConfig) -> bool {
    config.effective_provider() == AgentProvider::Devin
        && config
            .args
            .iter()
            .any(|arg| arg == "--model" || arg.starts_with("--model="))
}

fn resolve_devin_binary_with_probe(config: &AcpHarnessConfig, probe: &EnvProbe) -> String {
    let trimmed = config.binary.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("devin")
        || trimmed.eq_ignore_ascii_case("devin.exe")
    {
        probe
            .find_binary(&["devin"])
            .map(path_to_string)
            .unwrap_or_else(|| "devin".into())
    } else {
        trimmed.to_owned()
    }
}

pub(crate) fn resolve_devin_binary(config: &AcpHarnessConfig) -> String {
    resolve_devin_binary_with_probe(config, &EnvProbe::from_system())
}

fn has_cloud_arg(args: &[String]) -> bool {
    args.iter()
        .any(|arg| arg == "--cloud" || arg.starts_with("--cloud="))
}

pub fn is_devin_cloud(config: &AcpHarnessConfig) -> bool {
    !config.use_mock_agent
        && config.effective_provider() == AgentProvider::Devin
        && has_cloud_arg(&config.args)
}

fn has_sandbox_arg(config: &AcpHarnessConfig) -> bool {
    config.args.iter().any(|arg| arg == "--sandbox" || arg.starts_with("--sandbox="))
}

pub fn is_devin_sandbox(config: &AcpHarnessConfig) -> bool {
    !config.use_mock_agent
        && config.effective_provider() == AgentProvider::Devin
        && (has_sandbox_arg(config) || super::protocol::sandbox_env(&config.env))
}

/// Why nothing that the person turned on is sent. In the cloud, the files do not exist. With `--sandbox` they do,
/// and not sending them is a choice of the app. `None` for the agents that receive something.
pub(crate) fn refuses_items(config: &AcpHarnessConfig) -> Option<&'static str> {
    // Another provider, such as Personalizado, can have the same program.
    let program = AcpHarnessConfig { provider: None, ..config.clone() };
    let is = |remote: fn(&AcpHarnessConfig) -> bool| remote(config) || remote(&program);
    if config.use_mock_agent {
        Some("O simulador não recebe estes itens")
    } else if is(is_devin_cloud) {
        Some("O Devin na nuvem não recebe estes itens")
    } else if is(is_devin_sandbox) {
        Some("O Devin em sandbox não recebe estes itens")
    } else {
        None
    }
}

/// Braid does not know where another agent reads the rest, or what its own configuration has. The servers go in
/// `session/new`, which is the same for all.
pub(crate) fn takes_only_servers(config: &AcpHarnessConfig) -> bool {
    config.effective_provider() == AgentProvider::Custom
}

/// The part of `setup` that this agent takes.
pub(crate) fn accepted(config: &AcpHarnessConfig, area: Mode, mut setup: Setup) -> Setup {
    if area != Mode::Code || refuses_items(config).is_some() {
        return Setup::default();
    }
    if !takes_only_servers(config) {
        return setup;
    }
    setup.sent.retain(|entry| sent_server(entry).is_some());
    Setup {
        servers: setup.servers,
        sent: setup.sent,
        // What a server of a plugin runs.
        folder: setup.folder,
        ..Setup::default()
    }
}

/// Runs in this computer and reads its files. `--sandbox` does not change it: only the commands of the agent run
/// in the sandbox, and not the MCP servers and hooks of the repository.
pub(crate) fn is_local_devin(config: &AcpHarnessConfig) -> bool {
    !config.use_mock_agent
        && config.effective_provider() == AgentProvider::Devin
        && !is_devin_cloud(config)
}

/// Whether what starts is a Devin that runs what the repository configures. Another provider, such as
/// Personalizado, can have the same program. A wrapper with another name is not recognized.
pub(crate) fn runs_devin_repository(config: &AcpHarnessConfig, launch: &ResolvedLaunch) -> bool {
    is_local_devin(config)
        || (infer_provider(&launch.program, &launch.args) == AgentProvider::Devin
            && !has_cloud_arg(&launch.args))
}

pub fn target_acp_mode(config: &AcpHarnessConfig, area: Mode) -> AppResult<Option<&'static str>> {
    if config.use_mock_agent {
        return Ok(None);
    }
    let requested = config.permission_mode.unwrap_or_default();
    match config.effective_provider() {
        AgentProvider::Devin => {
            if is_devin_cloud(config) || is_devin_sandbox(config) {
                return Ok(None);
            }
            if config
                .args
                .iter()
                .any(|arg| arg == "--permission-mode" || arg.starts_with("--permission-mode="))
            {
                return Err(AppError::Acp(
                    "Selecione o modo de permissão nas configurações e remova --permission-mode dos argumentos."
                        .into(),
                ));
            }
            Ok(Some(match requested {
                // Devin ACP's "ask" is read-only; Manual runs accept-edits with client-side write interception.
                PermissionMode::Manual | PermissionMode::Edit => "accept-edits",
                PermissionMode::Smart => "smart",
                PermissionMode::Bypass => "bypass",
            }))
        }
        AgentProvider::ClaudeCode => match area {
            // Design turns must never gain repository write capabilities, even if Bypass is active.
            Mode::Design | Mode::Presentation => Ok(Some("default")),
            Mode::Code => Ok(Some(match requested {
                PermissionMode::Manual => "default",
                PermissionMode::Edit => "acceptEdits",
                PermissionMode::Smart => "auto",
                PermissionMode::Bypass => "bypassPermissions",
            })),
        },
        AgentProvider::Codex => match area {
            Mode::Design | Mode::Presentation => Ok(Some("read-only")),
            Mode::Code => Ok(Some(match requested {
                PermissionMode::Manual | PermissionMode::Edit => "workspace-write",
                PermissionMode::Smart => "agent",
                PermissionMode::Bypass => "agent-full-access",
            })),
        },
        AgentProvider::Custom => Ok(None),
    }
}

pub fn enforces_manual_write_guard(config: &AcpHarnessConfig, area: Mode) -> bool {
    if config.use_mock_agent || area != Mode::Code {
        return false;
    }
    // The environment alone must not turn off Manual confirmation for delegated writes.
    if is_devin_cloud(config) || (is_local_devin(config) && has_sandbox_arg(config)) {
        return false;
    }
    matches!(
        config.effective_provider(),
        AgentProvider::Devin | AgentProvider::ClaudeCode | AgentProvider::Codex
    ) && config.permission_mode.unwrap_or_default() == PermissionMode::Manual
}

/// The one that is already in this computer.
pub(super) fn find_adapter(provider: AgentProvider, probe: &EnvProbe) -> Option<PathBuf> {
    probe.find_binary(adapter_names(provider))
}

fn detect_agents_with_probe(probe: &EnvProbe, data: &Path) -> Vec<DetectedAgent> {
    [(AgentProvider::Devin, None), (AgentProvider::ClaudeCode, Some("claude")), (AgentProvider::Codex, Some("codex"))]
        .into_iter()
        .map(|(provider, cli)| {
            let found = find_adapter(provider, probe);
            let install = Adapter::of(provider).filter(|_| found.is_none()).map(|it| it.state(data, probe));
            DetectedAgent {
                provider,
                adapter_path: found.map(path_to_string),
                cli_path: cli.and_then(|name| probe.find_binary(&[name])).map(path_to_string),
                install,
            }
        })
        .collect()
}

pub fn detect_agents(trust: &AdapterTrustStore) -> Vec<DetectedAgent> {
    detect_agents_with_probe(&EnvProbe::from_system(), trust.folder())
}

/// The one that starts the servers, which receives their keys.
pub(crate) fn find_npx(project: Option<&Path>) -> Option<PathBuf> {
    find_npx_with_probe(EnvProbe::from_system(), project)
}

fn find_npx_with_probe(probe: EnvProbe, project: Option<&Path>) -> Option<PathBuf> {
    let probe = match project {
        Some(project) => probe.outside(project),
        None => probe,
    };
    probe.find_binary(&["npx"])
}

/// The first start saves the path of the adapter that it found (`select_initial_acp_config`). It is not a choice of the
/// person, so it is looked for again, as when the field is empty.
fn without_found_path(config: &AcpHarnessConfig, probe: &EnvProbe) -> AcpHarnessConfig {
    let provider = config.effective_provider();
    let saved = Path::new(config.binary.trim());
    let names = adapter_names(provider);
    let mut config = config.clone();
    if names.iter().any(|name| probe.find_binary(&[*name]).is_some_and(|found| found == saved)) {
        config.binary.clear();
        // Without the path, nothing else says whose it is.
        config.provider = Some(provider);
    }
    config
}

/// The programs that the app looks for, in the order of preference.
fn adapter_names(provider: AgentProvider) -> &'static [&'static str] {
    match provider {
        AgentProvider::Devin => &["devin"],
        AgentProvider::ClaudeCode => &["claude-agent-acp", "claude-code-acp"],
        AgentProvider::Codex => &["codex-acp"],
        AgentProvider::Custom => &[],
    }
}

/// The program of Claude Code or Codex and the folder where it starts.
fn resolve_adapter(
    config: &AcpHarnessConfig,
    probe: &EnvProbe,
    data: &Path,
    provider: AgentProvider,
) -> AppResult<(String, Option<PathBuf>)> {
    if !config.binary.trim().is_empty() {
        return Ok((config.binary.trim().to_owned(), None));
    }
    if let Some(found) = find_adapter(provider, probe) {
        return Ok((path_to_string(found), None));
    }
    let own = Adapter::of(provider).and_then(|it| it.installed(data));
    let (program, folder) = own.ok_or_else(|| {
        let label = display_name(provider);
        AppError::AdapterInstall(format!(
            "O {label} ainda não está instalado. Em Configurações, escolha o {label} e salve para o Braid instalar."
        ))
    })?;
    Ok((path_to_string(program), Some(folder)))
}

fn resolve_launch_with_probe(
    config: &AcpHarnessConfig,
    area: Mode,
    current_exe: &Path,
    probe: &EnvProbe,
    data: &Path,
) -> AppResult<ResolvedLaunch> {
    if config.use_mock_agent {
        return Ok(ResolvedLaunch {
            program: current_exe.to_string_lossy().into_owned(),
            args: vec!["--acp-mock-agent".into()],
            extra_env: Vec::new(),
            is_mock: true,
            folder: None,
        });
    }

    match config.effective_provider() {
        AgentProvider::Devin => {
            let program = resolve_devin_binary_with_probe(config, probe);
            // The system would look for the name again, now in the project too.
            if program == "devin" && probe.project.is_some() && !sets_path(config) {
                return Err(AppError::Acp(
                    "Não encontrei o Devin CLI fora da pasta do projeto. Confira a instalação em Configurações."
                        .into(),
                ));
            }
            let mut args = config.args.clone();
            if !is_devin_cloud(config) {
                if !has_model_arg(config) {
                    if let Some(model) = config
                        .model
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        args.push("--model".into());
                        args.push(model.to_owned());
                    }
                }
                if let Some(agent_type) = config
                    .agent_type
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    args.push("--agent-type".into());
                    args.push(agent_type.to_owned());
                }
            }
            Ok(ResolvedLaunch {
                program,
                args,
                extra_env: Vec::new(),
                is_mock: false,
                folder: None,
            })
        }
        AgentProvider::ClaudeCode => {
            let (program, folder) = resolve_adapter(config, probe, data, AgentProvider::ClaudeCode)?;
            let mut extra_env = Vec::from_iter(probe.path(config));
            if !config.env.contains_key("CLAUDE_CODE_EXECUTABLE") {
                if let Some(cli) = probe.find_binary(&["claude"]) {
                    extra_env.push(("CLAUDE_CODE_EXECUTABLE".into(), path_to_string(cli)));
                }
            }
            Ok(ResolvedLaunch {
                program,
                args: config.args.clone(),
                extra_env,
                is_mock: false,
                folder,
            })
        }
        AgentProvider::Codex => {
            let (program, folder) = resolve_adapter(config, probe, data, AgentProvider::Codex)?;
            let mut extra_env = Vec::from_iter(probe.path(config));
            if !config.env.contains_key("CODEX_PATH") {
                if let Some(cli) = probe.find_binary(&["codex"]) {
                    extra_env.push(("CODEX_PATH".into(), path_to_string(cli)));
                }
            }
            if area != Mode::Code {
                // Enforce read-only at process startup before post-session negotiation runs.
                extra_env.push(("INITIAL_AGENT_MODE".into(), "read-only".into()));
            }
            Ok(ResolvedLaunch {
                program,
                args: config.args.clone(),
                extra_env,
                is_mock: false,
                folder,
            })
        }
        AgentProvider::Custom => {
            if config.binary.trim().is_empty() {
                return Err(AppError::Acp(
                    "Informe o caminho do executável ACP personalizado.".into(),
                ));
            }
            Ok(ResolvedLaunch {
                program: config.binary.clone(),
                args: config.args.clone(),
                extra_env: Vec::new(),
                is_mock: false,
                folder: None,
            })
        }
    }
}

pub fn resolve_launch(
    config: &AcpHarnessConfig,
    area: Mode,
    current_exe: &Path,
    trust: &AdapterTrustStore,
    project: &Path,
) -> AppResult<ResolvedLaunch> {
    let probe = EnvProbe::from_system();
    let config = &without_found_path(config, &probe);
    let probe = probe.outside(project);
    resolve_launch_with_probe(config, area, current_exe, &probe, trust.folder())
}

pub(super) fn diagnostic_paths(
    config: &AcpHarnessConfig,
    exe: &Path,
    trust: &AdapterTrustStore,
) -> (super::diagnostics::Diagnostic, Option<PathBuf>) {
    let mut report = super::diagnostics::Diagnostic::default();
    if config.use_mock_agent {
        report.executable = is_executable_file(exe);
        return (report, None);
    }
    let probe = EnvProbe::from_system();
    // Only public install locations can appear verbatim. Never serialize arbitrary PATH entries.
    let mut hidden = 0;
    for path in &probe.search_dirs {
        let known = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
        if let Some(item) = known.iter().find(|name| path == Path::new(name)) {
            report.directories.push(item.to_string());
        } else if let Some(local) = dirs::home_dir().and_then(|home| {
            [".local/bin", ".devin/bin", ".claude/local", ".npm-global/bin"]
                .into_iter().find(|name| path == &home.join(name))
        }) {
            report.directories.push(format!("~/{local}"));
        } else {
            hidden += 1;
        }
    }
    if hidden > 0 {
        report.directories.push(format!("{hidden} pastas privadas omitidas"));
    }
    let provider = config.effective_provider();
    let cli = match provider {
        AgentProvider::Devin => probe.find_binary(&["devin"]),
        AgentProvider::ClaudeCode => probe.find_binary(&["claude"]),
        AgentProvider::Codex => {
            let chosen = config.env.get("CODEX_PATH").map(PathBuf::from);
            chosen.or_else(|| probe.find_binary(&["codex"]))
        }
        AgentProvider::Custom => None,
    };
    if let Ok(launch) = resolve_launch_with_probe(config, Mode::Design, exe, &probe, trust.folder()) {
        let path = Path::new(&launch.program);
        report.executable = if path.is_absolute() {
            is_executable_file(path)
        } else {
            path.components().count() == 1 && probe.find_binary(&[&launch.program]).is_some()
        };
    }
    report.needs_install = adapter::missing(config, trust.folder(), &probe).is_some();
    (report, cli)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// The interface tells the same variable, and each one that it can save is protected.
    #[test]
    fn the_key_of_each_provider_is_the_one_of_the_interface() {
        let interface = include_str!("../../../src/agent/providers.ts");
        let field = regex::Regex::new(r#"apiKeyEnv: "(\w+)""#).unwrap();
        let shown: Vec<_> = field.captures_iter(interface).map(|it| it[1].to_owned()).collect();
        let providers = [AgentProvider::Devin, AgentProvider::ClaudeCode, AgentProvider::Codex];
        assert_eq!(shown, providers.map(|it| credentials(it)[0]));
        for name in shown.iter().map(String::as_str).chain(CODEX_KEYS).chain(["ANTHROPIC_AUTH_TOKEN"]) {
            assert!(is_credential(name), "{name}");
        }
        assert!(!is_credential("GITHUB_TOKEN"));
    }

    /// Another variable has nowhere to be written, so no text can promise it.
    #[test]
    fn the_login_hint_names_the_only_field_there_is() {
        for provider in [AgentProvider::Devin, AgentProvider::ClaudeCode, AgentProvider::Codex] {
            let hint = auth_login_hint(provider);
            assert!(hint.ends_with(&format!("informe {} em Configurações.", credentials(provider)[0])), "{hint}");
        }
        assert!(auth_login_hint(AgentProvider::ClaudeCode).contains("apiKeyHelper, não vale"));
        assert!(!auth_login_hint(AgentProvider::Custom).contains("Configurações"));
    }

    fn make_fake_bin(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        fs::write(&path, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        path
    }

    /// As Braid leaves it after an install.
    fn make_installed(data: &Path, provider: AgentProvider) -> (String, PathBuf) {
        let (name, version) = match provider {
            AgentProvider::Codex => ("codex-acp", "2.16.1"),
            _ => ("claude-agent-acp", "0.119.2"),
        };
        let folder = data.join(format!("adapters/{name}-{version}"));
        let bin = folder.join("node_modules/.bin");
        fs::create_dir_all(&bin).unwrap();
        (path_to_string(make_fake_bin(&bin, name)), folder)
    }

    fn base_config(provider: Option<AgentProvider>, binary: &str, args: &[&str]) -> AcpHarnessConfig {
        AcpHarnessConfig {
            provider,
            binary: binary.into(),
            args: args.iter().map(|s| (*s).to_owned()).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn infer_provider_recognizes_known_binaries_and_windows_suffixes() {
        assert_eq!(
            infer_provider("devin", &["acp".into()]),
            AgentProvider::Devin
        );
        assert_eq!(
            infer_provider(r"C:\bin\devin.exe", &["acp".into(), "--cloud".into()]),
            AgentProvider::Devin
        );
        assert_eq!(infer_provider("devin", &[]), AgentProvider::Custom);
        assert_eq!(
            infer_provider("/opt/bin/claude-agent-acp", &[]),
            AgentProvider::ClaudeCode
        );
        assert_eq!(
            infer_provider("claude-code-acp", &[]),
            AgentProvider::ClaudeCode
        );
        assert_eq!(
            infer_provider("/usr/local/bin/codex-acp", &[]),
            AgentProvider::Codex
        );
        assert_eq!(
            infer_provider("outro-agente", &["acp".into()]),
            AgentProvider::Custom
        );
        assert_eq!(infer_provider("", &[]), AgentProvider::Custom);
    }

    #[test]
    fn devin_sandbox_from_settings_or_the_app_disables_items_and_mode() {
        const NAME: &str = "DEVIN_SANDBOX";
        // Exercise inheritance without changing the environment of parallel tests.
        if std::env::var_os(NAME).is_none() {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .arg("devin_sandbox_from_settings_or_the_app")
                .env(NAME, "1")
                .status().unwrap();
            assert!(status.success());
            return;
        }
        let inherited = !std::env::var_os(NAME).unwrap().is_empty();
        for (setting, enabled) in [(None, inherited), (Some(""), false), (Some("1"), true)] {
            let mut config = AcpHarnessConfig::default();
            if let Some(value) = setting {
                config.env.insert(NAME.into(), value.into());
            }
            assert_eq!(refuses_items(&config).is_some(), enabled);
            assert_eq!(target_acp_mode(&config, Mode::Code).unwrap().is_none(), enabled);
            assert!(enforces_manual_write_guard(&config, Mode::Code));
            assert!(is_local_devin(&config));
            let mut message = serde_json::to_value(&config).unwrap();
            assert_eq!(message["devinSandboxEnv"], enabled);
            assert!(message["env"].get(NAME).is_none());
            message["devinSandboxEnv"] = serde_json::json!(!enabled);
            let mut updated: AcpHarnessConfig = serde_json::from_value(message).unwrap();
            updated.keep_sandbox_setting(&config);
            assert!(updated.env == config.env);
            assert_eq!(is_devin_sandbox(&updated), enabled);
            config.provider = Some(AgentProvider::Custom);
            assert_eq!(refuses_items(&config).is_some(), enabled);
            config.binary = "wrapper".into();
            assert!(refuses_items(&config).is_none());
        }
    }

    #[test]
    fn target_acp_mode_matches_provider_and_area_matrix() {
        let all_modes = [
            PermissionMode::Manual,
            PermissionMode::Edit,
            PermissionMode::Smart,
            PermissionMode::Bypass,
        ];

        // Devin (Code & Design)
        for (mode, expected) in [
            (PermissionMode::Manual, "accept-edits"),
            (PermissionMode::Edit, "accept-edits"),
            (PermissionMode::Smart, "smart"),
            (PermissionMode::Bypass, "bypass"),
        ] {
            let mut cfg = base_config(Some(AgentProvider::Devin), "devin", &["acp"]);
            cfg.permission_mode = Some(mode);
            assert_eq!(target_acp_mode(&cfg, Mode::Code).unwrap(), Some(expected));
            assert_eq!(target_acp_mode(&cfg, Mode::Design).unwrap(), Some(expected));
            assert_eq!(
                enforces_manual_write_guard(&cfg, Mode::Code),
                mode == PermissionMode::Manual
            );
            assert!(!enforces_manual_write_guard(&cfg, Mode::Design));
        }

        // Devin --cloud / --sandbox / mock -> None
        for args in [&["acp", "--cloud"][..], &["acp", "--cloud=1"][..], &["acp", "--sandbox"][..], &["acp", "--sandbox=1"][..]] {
            let cfg = base_config(Some(AgentProvider::Devin), "devin", args);
            assert_eq!(target_acp_mode(&cfg, Mode::Code).unwrap(), None);
            assert!(!enforces_manual_write_guard(&cfg, Mode::Code));
        }
        let mut mock = base_config(Some(AgentProvider::Devin), "devin", &["acp"]);
        mock.use_mock_agent = true;
        assert_eq!(target_acp_mode(&mock, Mode::Code).unwrap(), None);
        assert!(!enforces_manual_write_guard(&mock, Mode::Code));

        // Devin --permission-mode in args -> Err
        for args in [&["acp", "--permission-mode", "smart"][..], &["acp", "--permission-mode=bypass"][..]] {
            let cfg = base_config(Some(AgentProvider::Devin), "devin", args);
            assert!(target_acp_mode(&cfg, Mode::Code).is_err());
        }

        // ClaudeCode Code & Design
        for (mode, expected_code) in [
            (PermissionMode::Manual, "default"),
            (PermissionMode::Edit, "acceptEdits"),
            (PermissionMode::Smart, "auto"),
            (PermissionMode::Bypass, "bypassPermissions"),
        ] {
            let mut cfg = base_config(Some(AgentProvider::ClaudeCode), "", &[]);
            cfg.permission_mode = Some(mode);
            assert_eq!(
                target_acp_mode(&cfg, Mode::Code).unwrap(),
                Some(expected_code)
            );
            assert_eq!(target_acp_mode(&cfg, Mode::Design).unwrap(), Some("default"));
            assert_eq!(
                enforces_manual_write_guard(&cfg, Mode::Code),
                mode == PermissionMode::Manual
            );
            assert!(!enforces_manual_write_guard(&cfg, Mode::Design));
        }

        // Codex Code & Design
        for (mode, expected_code) in [
            (PermissionMode::Manual, "workspace-write"),
            (PermissionMode::Edit, "workspace-write"),
            (PermissionMode::Smart, "agent"),
            (PermissionMode::Bypass, "agent-full-access"),
        ] {
            let mut cfg = base_config(Some(AgentProvider::Codex), "", &[]);
            cfg.permission_mode = Some(mode);
            assert_eq!(
                target_acp_mode(&cfg, Mode::Code).unwrap(),
                Some(expected_code)
            );
            assert_eq!(
                target_acp_mode(&cfg, Mode::Design).unwrap(),
                Some("read-only")
            );
            assert_eq!(
                enforces_manual_write_guard(&cfg, Mode::Code),
                mode == PermissionMode::Manual
            );
            assert!(!enforces_manual_write_guard(&cfg, Mode::Design));
        }

        // Custom -> None for all modes and areas
        for mode in all_modes {
            let mut cfg = base_config(Some(AgentProvider::Custom), "my-agent", &[]);
            cfg.permission_mode = Some(mode);
            assert_eq!(target_acp_mode(&cfg, Mode::Code).unwrap(), None);
            assert_eq!(target_acp_mode(&cfg, Mode::Design).unwrap(), None);
            assert!(!enforces_manual_write_guard(&cfg, Mode::Code));
        }
    }

    #[test]
    fn resolve_launch_handles_devin_claude_codex_and_custom() {
        let bin_dir = tempfile::tempdir().unwrap();
        let trust_dir = tempfile::tempdir().unwrap();
        let trust = trust_dir.path().to_owned();
        let current_exe = Path::new("/app/braid");

        // Devin local appends --model and --agent-type; --cloud omits them.
        let mut devin = base_config(Some(AgentProvider::Devin), "devin", &["acp"]);
        devin.model = Some("swe-1.5".into());
        devin.agent_type = Some("planner".into());
        let probe_empty = EnvProbe::with_dirs(vec![]);
        let launch = resolve_launch_with_probe(&devin, Mode::Code, current_exe, &probe_empty, &trust).unwrap();
        assert_eq!(launch.program, "devin");
        assert_eq!(
            launch.args,
            vec!["acp", "--model", "swe-1.5", "--agent-type", "planner"]
        );
        assert_eq!(launch.folder, None);
        assert!(launch.extra_env.is_empty());

        devin.args.push("--cloud".into());
        let cloud_launch =
            resolve_launch_with_probe(&devin, Mode::Code, current_exe, &probe_empty, &trust).unwrap();
        assert_eq!(cloud_launch.args, vec!["acp", "--cloud"]);

        // The adapter that Braid installed never receives --model/--agent-type, and receives the path of the CLI.
        let claude_cli = make_fake_bin(bin_dir.path(), "claude");
        let probe = EnvProbe::with_dirs(vec![bin_dir.path().to_path_buf()]);
        let mut claude = base_config(Some(AgentProvider::ClaudeCode), "", &[]);
        claude.model = Some("claude-sonnet".into());
        claude.agent_type = Some("ignored".into());

        let err = resolve_launch_with_probe(&claude, Mode::Code, current_exe, &probe, &trust)
            .unwrap_err();
        assert!(err.to_string().contains("salve para o Braid instalar"), "{err}");

        let (claude_acp, claude_folder) = make_installed(&trust, AgentProvider::ClaudeCode);
        let launch =
            resolve_launch_with_probe(&claude, Mode::Code, current_exe, &probe, &trust).unwrap();
        assert_eq!(launch.program, claude_acp);
        assert!(launch.args.is_empty());
        assert_eq!(launch.folder, Some(claude_folder));
        assert_eq!(
            launch.extra_env,
            vec![(
                "CLAUDE_CODE_EXECUTABLE".into(),
                claude_cli.to_string_lossy().into_owned()
            )]
        );

        // Explicit CLAUDE_CODE_EXECUTABLE in config.env prevents overriding.
        claude
            .env
            .insert("CLAUDE_CODE_EXECUTABLE".into(), "/custom/claude".into());
        let launch_no_override =
            resolve_launch_with_probe(&claude, Mode::Code, current_exe, &probe, &trust).unwrap();
        assert!(launch_no_override.extra_env.is_empty());

        // Codex injects CODEX_PATH when present and INITIAL_AGENT_MODE=read-only in Design mode.
        let codex_cli = make_fake_bin(bin_dir.path(), "codex");
        let mut codex = base_config(Some(AgentProvider::Codex), "", &[]);
        codex.model = Some("gpt-5".into());
        codex.agent_type = Some("ignored".into());

        assert!(
            resolve_launch_with_probe(&codex, Mode::Design, current_exe, &probe, &trust).is_err()
        );
        let (codex_acp, codex_folder) = make_installed(&trust, AgentProvider::Codex);
        let design_launch =
            resolve_launch_with_probe(&codex, Mode::Design, current_exe, &probe, &trust).unwrap();
        assert_eq!(design_launch.program, codex_acp);
        assert_eq!(design_launch.folder, Some(codex_folder));
        assert_eq!(
            design_launch.extra_env,
            vec![
                ("CODEX_PATH".into(), codex_cli.to_string_lossy().into_owned()),
                ("INITIAL_AGENT_MODE".into(), "read-only".into()),
            ]
        );
        let code_launch =
            resolve_launch_with_probe(&codex, Mode::Code, current_exe, &probe, &trust).unwrap();
        assert_eq!(
            code_launch.extra_env,
            vec![("CODEX_PATH".into(), codex_cli.to_string_lossy().into_owned())]
        );

        // The adapter of the person comes before the one of Braid.
        let local_bin_dir = tempfile::tempdir().unwrap();
        let local_claude = make_fake_bin(local_bin_dir.path(), "claude-agent-acp");
        let local_probe = EnvProbe::with_dirs(vec![local_bin_dir.path().to_path_buf()]);
        let local_launch = resolve_launch_with_probe(
            &base_config(Some(AgentProvider::ClaudeCode), "", &[]),
            Mode::Code,
            current_exe,
            &local_probe,
            &trust,
        )
        .unwrap();
        assert_eq!(local_launch.program, local_claude.to_string_lossy());
        assert_eq!(local_launch.folder, None);

        // Custom preserves binary/args verbatim.
        let mut custom = base_config(
            Some(AgentProvider::Custom),
            "my-acp-bin",
            &["--custom", "flag"],
        );
        custom.model = Some("ignored".into());
        custom.agent_type = Some("ignored".into());
        let custom_launch =
            resolve_launch_with_probe(&custom, Mode::Code, current_exe, &probe, &trust)
                .unwrap();
        assert_eq!(custom_launch.program, "my-acp-bin");
        assert_eq!(custom_launch.args, vec!["--custom", "flag"]);
        assert_eq!(custom_launch.folder, None);
        assert!(custom_launch.extra_env.is_empty());

        // Mock agent always resolves to current_exe with --acp-mock-agent.
        custom.use_mock_agent = true;
        let mock_launch =
            resolve_launch_with_probe(&custom, Mode::Code, current_exe, &probe, &trust)
                .unwrap();
        assert!(mock_launch.is_mock);
        assert_eq!(mock_launch.program, "/app/braid");
        assert_eq!(mock_launch.args, vec!["--acp-mock-agent"]);
    }

    #[test]
    fn detect_agents_prefers_the_adapter_of_the_person_and_tells_what_braid_installs() {
        let dir1 = tempfile::tempdir().unwrap();
        let dir2 = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let detect = || {
            let probe = EnvProbe::with_dirs(vec![dir1.path().to_path_buf(), dir2.path().to_path_buf()]);
            detect_agents_with_probe(&probe, data.path())
        };
        let install = || detect().iter().map(|it| it.install).collect::<Vec<_>>();
        assert_eq!(install(), [None, Some(AdapterInstall::NeedsNode), Some(AdapterInstall::NeedsNode)]);
        make_fake_bin(dir1.path(), "npm");
        assert_eq!(install(), [None, Some(AdapterInstall::Pending), Some(AdapterInstall::Pending)]);

        make_fake_bin(dir1.path(), "claude-code-acp");
        let preferred = make_fake_bin(dir2.path(), "claude-agent-acp");
        make_installed(data.path(), AgentProvider::Codex);
        assert_eq!(install(), [None, None, Some(AdapterInstall::Done)]);
        let detected = detect();
        assert_eq!(detected[1].adapter_path, Some(path_to_string(preferred)));
        // The first start saves this path, and the one of Braid changes with the version.
        assert_eq!(detected[2].adapter_path, None);
    }

    #[test]
    fn nothing_in_the_project_supplies_the_agent() {
        let folder = tempfile::tempdir().unwrap();
        let folder = folder.path().canonicalize().unwrap();
        let (project, outside, linked) = (folder.join("project"), folder.join("outside"), folder.join("linked"));
        let bin = project.join("node_modules/.bin");
        for dir in [&bin, &outside, &linked] {
            fs::create_dir_all(dir).unwrap();
        }
        for name in ["claude-agent-acp", "codex-acp", "npm", "claude", "codex", "devin", "node"] {
            make_fake_bin(&bin, name);
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(bin.join("codex-acp"), linked.join("codex-acp")).unwrap();
        make_fake_bin(&outside, "node");
        let data = folder.join("data");
        let dirs = || EnvProbe::with_dirs(vec!["node_modules/.bin".into(), bin.clone(), linked.clone(), outside.clone()]);
        let resolve = |config: &AcpHarnessConfig, probe: &EnvProbe| {
            resolve_launch_with_probe(config, Mode::Code, Path::new("/app/braid"), probe, &data)
        };
        for provider in [AgentProvider::ClaudeCode, AgentProvider::Codex] {
            let config = base_config(Some(provider), "", &[]);
            // So that the other answer means something.
            assert!(resolve(&config, &dirs()).unwrap().program.starts_with(bin.to_str().unwrap()));
            assert!(resolve(&config, &dirs().outside(&project)).is_err());
            let (own, own_folder) = make_installed(&data, provider);
            let launch = resolve(&config, &dirs().outside(&project)).unwrap();
            assert_eq!((launch.program.clone(), launch.folder.clone()), (own, Some(own_folder)));
            // The `node` that runs the adapter comes from here.
            let path = std::env::join_paths([&linked, &outside]).unwrap().into_string().unwrap();
            assert_eq!(launch.extra_env, [("PATH".to_owned(), path)]);

            // An adapter that is installed runs the same `node`.
            let installed = path_to_string(make_fake_bin(&outside, if provider == AgentProvider::Codex { "codex-acp" } else { "claude-agent-acp" }));
            let found = resolve(&config, &dirs().outside(&project)).unwrap();
            assert_eq!((found.program, found.folder), (installed, None));
            assert_eq!(found.extra_env, launch.extra_env);

            let mut own = config.clone();
            own.env.insert("PATH".into(), "/own".into());
            assert_eq!(resolve(&own, &dirs().outside(&project)).unwrap().extra_env, []);
            // Who writes the program down chooses it, wherever it is.
            let chosen = path_to_string(bin.join("codex-acp"));
            let launch = resolve(&base_config(Some(provider), &chosen, &[]), &dirs().outside(&project)).unwrap();
            assert_eq!((launch.program, launch.folder), (chosen, None));
            assert_eq!(launch.extra_env, []);
        }
        let mut devin = base_config(Some(AgentProvider::Devin), "devin", &["acp"]);
        assert!(resolve(&devin, &dirs()).unwrap().program.starts_with(bin.to_str().unwrap()));
        assert!(resolve(&devin, &dirs().outside(&project)).is_err());
        devin.env.insert("PATH".into(), "/own".into());
        assert_eq!(resolve(&devin, &dirs().outside(&project)).unwrap().program, "devin");
    }

    /// The first start saves the path of the adapter that it found, and that is not a choice of the person.
    #[test]
    fn a_saved_path_that_the_app_found_is_not_a_choice() {
        let folder = tempfile::tempdir().unwrap();
        let folder = folder.path().canonicalize().unwrap();
        let (project, outside, other) = (folder.join("project"), folder.join("outside"), folder.join("other"));
        for dir in [&project, &outside, &other] {
            fs::create_dir_all(dir).unwrap();
        }
        let trust = folder.join("data");
        for (provider, name) in [
            (AgentProvider::ClaudeCode, "claude-agent-acp"),
            (AgentProvider::ClaudeCode, "claude-code-acp"),
            (AgentProvider::Codex, "codex-acp"),
        ] {
            let program = make_fake_bin(&outside, name);
            let own = path_to_string(make_fake_bin(&other, name));
            let probe = || EnvProbe::with_dirs(vec![project.clone(), outside.clone()]);
            let started = |binary: &str| {
                let config = base_config(Some(provider), binary, &[]);
                let config = without_found_path(&config, &probe());
                let probe = probe().outside(&project);
                resolve_launch_with_probe(&config, Mode::Code, Path::new("/app/braid"), &probe, &trust).unwrap()
            };
            let found = started(&path_to_string(program.clone()));
            assert_eq!(found.program, path_to_string(program.clone()));
            assert_eq!(found.extra_env, [("PATH".to_owned(), path_to_string(outside.clone()))]);
            let chosen = started(&own);
            assert_eq!((chosen.program, chosen.extra_env), (own, vec![]));
            fs::remove_file(program).unwrap();
        }
        // One that is in the project is looked for again, now outside.
        let planted = path_to_string(make_fake_bin(&project, "devin"));
        let devin = path_to_string(make_fake_bin(&outside, "devin"));
        let probe = EnvProbe::with_dirs(vec![project.clone(), outside.clone()]);
        let config = without_found_path(&base_config(Some(AgentProvider::Devin), &planted, &["acp"]), &probe);
        let launch =
            resolve_launch_with_probe(&config, Mode::Code, Path::new("/app/braid"), &probe.outside(&project), &trust);
        assert_eq!(launch.unwrap().program, devin);
        let custom = base_config(Some(AgentProvider::Custom), &planted, &[]);
        let probe = EnvProbe::with_dirs(vec![project.clone()]);
        assert_eq!(without_found_path(&custom, &probe).binary, planted);
    }

    #[test]
    fn the_npx_of_the_servers_is_not_of_the_project() {
        let folder = tempfile::tempdir().unwrap();
        let folder = folder.path().canonicalize().unwrap();
        let (project, outside) = (folder.join("project"), folder.join("outside"));
        for dir in [&project, &outside] {
            fs::create_dir_all(dir).unwrap();
            make_fake_bin(dir, "npx");
        }
        let probe = || EnvProbe::with_dirs(vec![project.clone(), outside.clone()]);
        let found = |project| find_npx_with_probe(probe(), project).unwrap();
        assert!(found(None).starts_with(&project));
        assert!(found(Some(&project)).starts_with(&outside));
    }

    #[test]
    fn labels_and_auth_hints_cover_all_providers() {
        assert_eq!(display_name(AgentProvider::Devin), "Devin CLI");
        assert_eq!(display_name(AgentProvider::ClaudeCode), "Claude Code");
        assert_eq!(display_name(AgentProvider::Codex), "Codex");
        assert_eq!(display_name(AgentProvider::Custom), "Personalizado");

        assert!(auth_login_hint(AgentProvider::Devin).contains("devin auth login"));
        assert!(auth_login_hint(AgentProvider::ClaudeCode).contains("claude login"));
        assert!(!auth_login_hint(AgentProvider::Codex).contains("codex login"));
        assert_eq!(
            auth_login_hint(AgentProvider::Custom),
            "Verifique o login na CLI configurada."
        );
    }

    #[test]
    fn has_model_arg_prevents_duplicate_devin_model_flag() {
        let trust_dir = tempfile::tempdir().unwrap();
        let trust = trust_dir.path().to_owned();
        let probe = EnvProbe::with_dirs(vec![]);
        let current_exe = Path::new("/app/braid");

        for args in [
            &["acp", "--model", "swe-1"][..],
            &["acp", "--model=swe-1"][..],
        ] {
            let mut devin = base_config(Some(AgentProvider::Devin), "devin", args);
            devin.model = Some("swe-2".into());
            assert!(has_model_arg(&devin));
            let launch =
                resolve_launch_with_probe(&devin, Mode::Code, current_exe, &probe, &trust).unwrap();
            assert_eq!(launch.args, args);
        }

        let devin_plain = base_config(Some(AgentProvider::Devin), "devin", &["acp"]);
        assert!(!has_model_arg(&devin_plain));

        let claude = base_config(Some(AgentProvider::ClaudeCode), "", &["--model", "x"]);
        assert!(!has_model_arg(&claude));
        let codex = base_config(Some(AgentProvider::Codex), "", &["--model=x"]);
        assert!(!has_model_arg(&codex));
        let custom = base_config(Some(AgentProvider::Custom), "my-agent", &["--model", "x"]);
        assert!(!has_model_arg(&custom));
    }

    #[test]
    fn resolve_devin_binary_probes_empty_and_bare_devin_names() {
        let bin_dir = tempfile::tempdir().unwrap();
        let devin_bin = make_fake_bin(bin_dir.path(), "devin");
        let probe = EnvProbe::with_dirs(vec![bin_dir.path().to_path_buf()]);
        let empty_probe = EnvProbe::with_dirs(vec![]);

        for binary in ["", "   ", "devin", "DEVIN", "devin.exe"] {
            let cfg = base_config(Some(AgentProvider::Devin), binary, &["acp"]);
            assert_eq!(
                resolve_devin_binary_with_probe(&cfg, &probe),
                devin_bin.to_string_lossy()
            );
            assert_eq!(resolve_devin_binary_with_probe(&cfg, &empty_probe), "devin");
        }

        let explicit = base_config(Some(AgentProvider::Devin), "/custom/path/devin", &["acp"]);
        assert_eq!(
            resolve_devin_binary_with_probe(&explicit, &probe),
            "/custom/path/devin"
        );
    }
}
