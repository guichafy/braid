//! Keeps the personal configuration of the agents, and the one of the repository, out of the sessions.
//! What replaces it is only the `Setup` that the caller chose. For Devin this is partial: it has no
//! switch for `.devin` and `.agents`, in the repository and in the home folder, nor for plugins of the account.
//! `devin_repository.rs` asks the person before Devin runs what the repository configures.
//!
//! Each agent has its own switches: Claude Code takes them in `session/new`, Codex reads a home folder and
//! Devin a configuration folder. Both folders are in the app data. `scripts/check-agent-isolation.mjs`
//! checks the same switches against the installed agents.

use super::config_store::{write_private_atomic, AdapterTrustStore};
use super::devin_repository;
use super::protocol::{AcpHarnessConfig, AgentProvider, PermissionMode};
use super::providers::{
    is_credential, is_devin_sandbox, is_local_devin, uses_codex_key, CODEX_KEYS,
};
use super::skill_names::SkillNames;
use super::turn::Mode;
use crate::design_systems::plugins::{
    self, digest, hex, is_npx, not_saved, read_tree, read_up_to, Key, McpSpec, NamedServer,
    PackageFile, PluginStore, SessionFolder, Setup, MAX_BYTES,
};
use crate::error::{AppError, AppResult};
use crate::workspace::task::turn::BLOCKED;
use regex::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ffi::OsString;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tokio::process::Command;
use tokio::sync::{Mutex, OwnedMutexGuard};

const PROCESS_MODEL: &str = "--process-model";
const CODEX_CONFIG: &str = "a configuração do Codex";
const DEVIN_CONFIG: &str = "a configuração do Devin";
/// Skill folders are small. More than this is a link to something else, and would only delay the connection.
const MAX_SKILL_FOLDERS: usize = 20_000;
const WEEK: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// Longer than a handshake, because another connection of Codex can have the lock during its own.
const PREPARE_LIMIT: Duration = Duration::from_secs(60);
/// What Codex reads from its home folder besides `config.toml`, and that a session can write.
const CODEX_LEFTOVERS: [&str; 6] = [
    "rules",
    "AGENTS.md",
    "AGENTS.override.md",
    "prompts",
    "agents",
    "hooks.json",
];

/// Every session of Codex reads the same `config.toml`, which has the folder that this session opens.
static CODEX_START: LazyLock<Arc<Mutex<BTreeMap<PathBuf, fs::File>>>> = LazyLock::new(Default::default);

/// Both guards stay with the handshake until Codex has read its configuration.
pub(crate) type CodexStart = (OwnedMutexGuard<BTreeMap<PathBuf, fs::File>>, fs::File);

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct CodexOff {
    projects: BTreeSet<String>,
    skills: Skills,
}

/// Each path that Codex may use for a `SKILL.md`, with the real one. Text, so that a path that Codex does not
/// take only refuses the session that has it, and not the next ones too.
type Skills = BTreeMap<String, PathBuf>;

/// Environment and arguments of an agent process.
#[derive(Default)]
pub(crate) struct Isolation {
    pub env: Vec<(String, String)>,
    pub unset: Vec<&'static str>,
    /// They go before the ones of the agent.
    pub args: Vec<String>,
    lock: Option<CodexStart>,
    devin: Option<DevinHome>,
    skills: SkillNames,
    /// `CODEX_HOME` of a session.
    codex: Option<PathBuf>,
}

/// The configuration folder of a local Devin, which `remove_stale` can take from a session that is open for long.
struct DevinHome {
    own: SessionFolder,
    personal: PathBuf,
}

impl DevinHome {
    fn link(&self) -> AppResult<()> {
        link_entries(&self.personal, &self.own.folder).map_err(|_| not_saved(DEVIN_CONFIG))
    }
}

impl Isolation {
    /// Keeps what the process reads while it is open. Call it before each request.
    pub fn keep(&self) -> AppResult<()> {
        match &self.devin {
            Some(home) if home.own.keep()? => home.link(),
            _ => Ok(()),
        }
    }

    /// Call it after the environment of the person, which must not win.
    pub fn apply(&self, command: &mut Command) {
        for name in &self.unset {
            command.env_remove(name);
        }
        command.envs(self.env.iter().map(|(name, value)| (name, value)));
    }

    /// `args` without the options of Devin that would undo the isolation.
    pub fn args_with(&self, args: &[String]) -> Vec<String> {
        if self.args.is_empty() {
            return args.to_vec();
        }
        let mut all = self.args.clone();
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            let name = arg.split('=').next();
            if !matches!(name, Some("--config" | PROCESS_MODEL)) {
                all.push(arg.clone());
            } else if !arg.contains('=') {
                args.next();
            }
        }
        all
    }

    /// Call it after the agent answers `session/new`: only then Codex has installed its own skills.
    pub fn skill_names(&self) -> SkillNames {
        let mut skills = self.skills.clone();
        if let Some(home) = &self.codex {
            skills.add_native(&home.join("skills/.system"));
        }
        skills
    }

    /// Keep it until the agent answers `session/new`: only then it has read its files.
    pub fn take_lock(&mut self) -> Option<CodexStart> {
        self.lock.take()
    }
}

/// Why an MCP server cannot be in a session.
#[derive(Debug, PartialEq)]
pub(crate) enum MissingInput {
    /// Name of the variable.
    Key(String),
    /// The vault of the system has a key for the server and did not let it be read.
    Vault,
    /// This computer does not have the program that starts it.
    Npx,
    Install,
    HttpUnsupported,
    /// A `${` that is not one of the two known forms, or that is still there after filling them.
    Malformed,
}

impl MissingInput {
    /// For the person. The names are of the variables, never their values. It does not say where to give one,
    /// because a server of the repository cannot have it.
    pub fn reason(&self) -> String {
        match self {
            Self::Key(name) if is_credential(name) => {
                format!("Falta a variável {name}. A chave do agente, em Configurações, não vai para um MCP.")
            }
            Self::Key(name) => format!("Falta a variável {name}."),
            Self::Vault => "O cofre de senhas do sistema não liberou a chave deste MCP. Desbloqueie o cofre, permita o acesso do Braid e reconecte o agente.".into(),
            Self::Npx => "Instale o Node.js em nodejs.org e reconecte o agente.".into(),
            Self::Install => "O Braid não conseguiu preparar o pacote em uma pasta isolada. Confira a instalação do Node.js e do npm e reconecte o agente.".into(),
            Self::HttpUnsupported => "O agente não aceita MCPs remotos.".into(),
            Self::Malformed => {
                "A configuração cita uma variável em um formato que o Braid não entende.".into()
            }
        }
    }
}

/// `home` is where the agent looks for personal files, `data` is the app data folder and `cwd` is the real
/// path of the opened folder. Fails instead of giving a session that is only partly isolated.
pub(crate) async fn prepare(
    config: &AcpHarnessConfig,
    area: Mode,
    home: &Path,
    data: &Path,
    cwd: &Path,
    setup: &Setup,
) -> AppResult<Isolation> {
    let done = prepare_files(config, area, home, data, cwd, setup);
    let done = tokio::time::timeout(PREPARE_LIMIT, done).await;
    done.unwrap_or_else(|_| {
        Err(AppError::Acp(
            "A preparação do agente demorou demais. Espere outra conexão do Codex terminar ou confira se alguma pasta de skills ou de configuração está em uma rede que não responde. Depois, tente de novo.".into(),
        ))
    })
}

async fn prepare_files(
    config: &AcpHarnessConfig,
    area: Mode,
    home: &Path,
    data: &Path,
    cwd: &Path,
    setup: &Setup,
) -> AppResult<Isolation> {
    if config.use_mock_agent {
        return Ok(Isolation::default());
    }
    match config.effective_provider() {
        AgentProvider::ClaudeCode => Ok(Isolation {
            // `settingSources` does not cover the automatic memory of the project.
            env: vec![("CLAUDE_CODE_DISABLE_AUTO_MEMORY".into(), "1".into())],
            ..Isolation::default()
        }),
        AgentProvider::Codex => {
            let key = uses_codex_key(config);
            let (folder, home) = (codex_home(config, data), home.to_owned());
            let (cwd, shared) = (cwd.to_owned(), setup.shared_dir.clone());
            let excluded = setup.excluded_skills.clone();
            // Before the lock: a link can lead to a network folder that does not answer.
            let (cwd, shared, found, skills) = blocking(CODEX_CONFIG, move || {
                let found = codex_skills(&home, &cwd, excluded)?;
                let shared = shared.map(|it| it.canonicalize().unwrap_or(it));
                let mut skills = sent_skills(shared.as_deref());
                for (path, real) in &found {
                    if !is_shared(real, shared.as_deref()) {
                        skills.turn_off(Path::new(path));
                    }
                }
                Ok((cwd, shared, found, skills))
            })
            .await?;
            let mut lock = CODEX_START.clone().lock_owned().await;
            // The lock goes along, so that a cancelled connection does not release it in the middle of the write.
            blocking(CODEX_CONFIG, move || {
                let coordination = folder.with_extension("sessions");
                let store = private_store(&coordination);
                let failed = |_| not_saved(CODEX_CONFIG);
                let start = store.lock_file("start.lock").map_err(failed)?;
                start.lock().map_err(failed)?;
                // Only the first process after everyone closed can forget the previous exclusions.
                let live = store.lock_file("live.lock").map_err(failed)?;
                let path = coordination.join("excluded.json");
                let mut off = match live.try_lock() {
                    Ok(()) => {
                        live.unlock().map_err(failed)?;
                        CodexOff::default()
                    }
                    Err(fs::TryLockError::WouldBlock) => {
                        let bytes = fs::read(&path).map_err(failed)?;
                        serde_json::from_slice(&bytes).map_err(|_| not_saved(CODEX_CONFIG))?
                    }
                    Err(_) => return Err(not_saved(CODEX_CONFIG)),
                };
                off.projects.insert(text(&cwd)?.to_owned());
                // Also replaces where a link led for an earlier session.
                off.skills.extend(found);
                let config = codex_config(&off, shared.as_deref(), key);
                let bytes = serde_json::to_vec(&off).map_err(|_| not_saved(CODEX_CONFIG))?;
                write_private_atomic(&path, &bytes).map_err(|_| not_saved(CODEX_CONFIG))?;
                live.lock_shared().map_err(failed)?;
                lock.insert(folder.clone(), live);
                let written = private_store(&folder)
                    .private_folder(&folder)
                    .and_then(|()| remove_codex_leftovers(&folder))
                    .and_then(|()| {
                        if key {
                            refuse_login_file(&folder)
                        } else {
                            Ok(())
                        }
                    });
                written.map_err(|_| not_saved(CODEX_CONFIG))?;
                write_private_atomic(&folder.join("config.toml"), config.as_bytes())
                    .map_err(|_| not_saved(CODEX_CONFIG))?;
                Ok(Isolation {
                    lock: Some((lock, start)),
                    skills,
                    codex: Some(folder.clone()),
                    ..codex_environment(&folder)?
                })
            })
            .await
        }
        AgentProvider::Devin if is_local_devin(config) => {
            let personal = personal_config(config, home);
            let limits = sandbox_file(config, &personal, cwd);
            let needs_limits = is_devin_sandbox(config);
            let store = devin_homes(data);
            let (cwd, shared, sent) =
                (cwd.to_owned(), setup.shared_dir.clone(), setup.sent.clone());
            blocking(DEVIN_CONFIG, move || {
                let limits = match sandbox_limits(&limits) {
                    // A broken file must not block a person who does not use the sandbox.
                    Err(_) if !needs_limits => None,
                    limits => limits?,
                };
                let shared = shared.as_deref();
                let home = devin_home(&store, area, &cwd, &personal, shared, &sent, limits)?;
                Ok(Isolation {
                    env: vec![("XDG_CONFIG_HOME".into(), text(&home.own.folder)?.into())],
                    devin: Some(home),
                    skills: sent_skills(shared),
                    // By default Devin reuses a process in the background, which has another environment.
                    args: vec![PROCESS_MODEL.into(), "in-process".into()],
                    ..Isolation::default()
                })
            })
            .await
        }
        AgentProvider::Devin | AgentProvider::Custom => Ok(Isolation::default()),
    }
}

/// The one with the key never has a login. Apart, a key cannot replace the account, and the account is there
/// again when the person removes the key.
fn codex_home(config: &AcpHarnessConfig, data: &Path) -> PathBuf {
    data.join(if uses_codex_key(config) {
        "codex-key-home"
    } else {
        "codex-home"
    })
}

fn codex_environment(folder: &Path) -> AppResult<Isolation> {
    Ok(Isolation {
        env: vec![("CODEX_HOME".into(), text(folder)?.into())],
        // The second one makes the adapter log in on its own.
        unset: vec!["CODEX_CONFIG", "DEFAULT_AUTH_REQUEST"],
        ..Isolation::default()
    })
}

/// For a command that only asks about the account of the sessions, without a session.
pub(crate) fn codex_account(config: &AcpHarnessConfig, data: &Path) -> AppResult<Isolation> {
    codex_environment(&codex_home(config, data))
}

/// Parameters of `session/new`, besides the folder and the MCP servers.
pub(crate) fn session_params(
    provider: AgentProvider,
    area: Mode,
    permission: Option<PermissionMode>,
    task: bool,
    setup: &Setup,
    params: &mut Value,
) {
    let instructions = instructions(setup);
    match provider {
        AgentProvider::ClaudeCode => {
            let plugins = setup.plugin_dirs.iter();
            let plugins = plugins
                .map(|path| json!({"type": "local", "path": path.to_string_lossy(), "skipMcpDiscovery": true}));
            let mut options = json!({
                "settingSources": [],
                "strictMcpConfig": true,
                "plugins": plugins.collect::<Vec<_>>(),
            });
            if area != Mode::Code || permission != Some(PermissionMode::Bypass) {
                options["allowDangerouslySkipPermissions"] = json!(false);
            }
            let automatic = [Some(PermissionMode::Smart), Some(PermissionMode::Bypass)];
            if area != Mode::Code || !automatic.contains(&permission) {
                // Claude Code enters a plan by itself, and there it would approve commands by itself too.
                options["settings"] = json!({"useAutoModeDuringPlan": false});
            }
            let mut disallowed: Vec<String> = Vec::new();
            if area != Mode::Code {
                disallowed.extend(["Bash", "Edit", "Write", "NotebookEdit"].map(Into::into));
            }
            // A help for the instruction of the task, not a sandbox.
            if task {
                disallowed.extend(BLOCKED.map(|command| format!("Bash({command}:*)")));
            }
            if !disallowed.is_empty() {
                options["disallowedTools"] = json!(disallowed);
            }
            params["_meta"] = json!({"claudeCode": {"options": options}});
            if let Some(text) = instructions {
                params["_meta"]["systemPrompt"] = json!({"append": text});
            }
        }
        AgentProvider::Codex => {
            if let Some(shared) = &setup.shared_dir {
                params["additionalDirectories"] = json!([shared.to_string_lossy()]);
            }
            if let Some(text) = instructions {
                params["systemPrompt"] =
                    json!({"mode": "append", "content": [{"type": "text", "text": text}]});
            }
            // `npx` may have to download a server before it starts.
            let wait = if setup.servers.is_empty() {
                5_000
            } else {
                30_000
            };
            params["_meta"] = json!({"mcpStartupAwaitTimeoutMs": wait});
        }
        AgentProvider::Devin | AgentProvider::Custom => {}
    }
}

/// `None` when there is no text, because agents refuse an empty one.
pub(crate) fn instructions(setup: &Setup) -> Option<&str> {
    let text = setup.instructions.as_deref();
    text.filter(|text| !text.trim().is_empty())
}

/// Where a server is, for the ones that cite it.
pub(crate) const FOLDERS: [&str; 3] = ["CLAUDE_PLUGIN_ROOT", "CLAUDE_PLUGIN_DATA", "CLAUDE_PROJECT_DIR"];

/// The server as `session/new` takes it. `npx` is where that program is in this computer. `given` has the
/// variables that the person configured for the agent. Among them, the credentials of the providers count as missing
/// for every server, because whoever wrote it chooses where they would go. For the same reason no `${` is sent, in
/// any field: the agents replace `${NAME}` and `${env:NAME}` with their own variables, where their key is.
///
/// A key of the server itself wins over `given` and can have any name, because the person typed it for this server.
/// One that cannot be read never becomes a default or another value.
pub(crate) fn server_json(
    server: &NamedServer,
    npx: Option<&Path>,
    http: bool,
    given: &HashMap<String, String>,
) -> Result<Value, MissingInput> {
    let filled = with_keys(server, npx, http, given)?;
    match server.keys.values().any(|key| matches!(key, Key::Saved(_))) {
        // Nobody read the vault, and what is there is only the stand-in.
        true => Err(MissingInput::Vault),
        // Even with a prefix, npx adds the project's binaries ahead of the system Node.
        false if !server.keys.is_empty() && matches!(&server.spec, McpSpec::Local { command, .. }
            if is_npx(command) || filled["command"].as_str().is_some_and(is_npx)) => Err(MissingInput::Install),
        false => Ok(filled),
    }
}

/// Why `server_json` would leave the server out, by the same rule, for who does not read the vault: a key that is
/// saved counts as given.
pub(crate) fn missing_input(
    server: &NamedServer,
    npx: Option<&Path>,
    http: bool,
    given: &HashMap<String, String>,
) -> Option<MissingInput> {
    with_keys(server, npx, http, given).err()
}

fn with_keys(
    server: &NamedServer,
    npx: Option<&Path>,
    http: bool,
    given: &HashMap<String, String>,
) -> Result<Value, MissingInput> {
    for (name, key) in &server.keys {
        match key {
            Key::Lost => return Err(MissingInput::Key(name.clone())),
            Key::Unavailable => return Err(MissingInput::Vault),
            Key::Saved(_) | Key::Value(_) => {}
        }
    }
    fill(server, npx, http, &|name| match server.keys.get(name) {
        Some(Key::Value(value)) => Some(value.clone()),
        Some(_) => Some(STAND_IN.into()),
        None => given.get(name).filter(|_| !is_credential(name)).cloned(),
    })
}

/// In the place of a value that nobody read.
const STAND_IN: &str = "value";

/// Whether a server can still be sent with this value in a variable.
pub(crate) fn takes_value(spec: &McpSpec, name: &str, value: &str) -> bool {
    let value = |asked: &str| Some(if asked == name { value } else { STAND_IN }.to_owned());
    fill(&unplaced(spec), Some(Path::new("npx")), true, &value) != Err(MissingInput::Malformed)
}

/// Why a server of a plugin can never be in a session, no matter what the person configures.
pub(crate) fn never_sent(spec: &McpSpec) -> Option<MissingInput> {
    let required: BTreeSet<_> = texts(spec).into_iter().flat_map(|text| required(text)).collect();
    let value = |name: &str| required.contains(name).then(|| STAND_IN.to_owned());
    fill(&unplaced(spec), Some(Path::new("npx")), true, &value).err()
}

/// A server of a plugin that is not in a session.
fn unplaced(spec: &McpSpec) -> NamedServer {
    NamedServer {
        name: "server".into(),
        spec: spec.clone(),
        plugin_root: "/plugin".into(),
        plugin_data: "/data".into(),
        // Only the ones of the repository have it.
        project: None,
        npx_folder: Some("/npx".into()),
        keys: BTreeMap::new(),
    }
}

/// A text of a plugin as a session has it when nobody configured a variable. A space stands for the ones that would
/// be missing. It is for looking for programs: an author can write any part of it.
pub(crate) fn expanded(text: &str) -> Result<String, MissingInput> {
    let required = required(text);
    expand(text, &|name| match name {
        "CLAUDE_PLUGIN_ROOT" => Some(PLUGIN.into()),
        name => required.contains(name).then(|| " ".to_owned()),
    })
}

/// A text of a plugin with its folder as `PLUGIN` and a `$` for any other variable, because its value can be another
/// one when the command runs, even with a default. `None` when nobody can tell what is the folder.
pub(crate) fn placed(text: &str) -> Option<String> {
    let value = |name: &str| if name == "CLAUDE_PLUGIN_ROOT" { PLUGIN } else { "$" };
    let filled = expand(text, &|name| Some(value(name).to_owned())).ok()?;
    (!text.contains(PLUGIN)).then_some(filled)
}

/// Stands for the folder of a plugin. One character, so that no author can put it together from parts.
pub(crate) const PLUGIN: &str = "\u{f0000}";

/// Names of the variables that a text has at least once without a default.
fn required(text: &str) -> BTreeSet<&str> {
    let cited = CITED.captures_iter(text).filter(|cited| cited.get(2).is_none());
    cited.map(|cited| cited.get(1).unwrap().as_str()).collect()
}

fn fill(
    server: &NamedServer,
    npx: Option<&Path>,
    http: bool,
    given: &dyn Fn(&str) -> Option<String>,
) -> Result<Value, MissingInput> {
    let project = server.project.clone().unwrap_or_default();
    let paths = [&server.plugin_root, &server.plugin_data, &project];
    let paths = paths.map(|path| path.to_string_lossy().into_owned());
    let folders: Vec<_> = FOLDERS.into_iter().zip(paths).collect();
    let variable = |name: &str| {
        let folder = folders.iter().find(|(known, _)| *known == name);
        let value = folder.map_or_else(|| given(name), |(_, path)| Some(path.clone()));
        value.filter(|value| !value.trim().is_empty())
    };
    let fill = |text: &str| expand(text, &variable);
    let pairs = |pairs: &BTreeMap<String, String>| -> Result<Vec<Value>, MissingInput> {
        let pairs = pairs.iter();
        pairs
            .map(|(name, value)| Ok(json!({"name": name, "value": fill(value)?})))
            .collect()
    };
    let filled = match &server.spec {
        McpSpec::Local { command, args, env } => {
            let command = match command.as_str() {
                "npx" => npx.ok_or(MissingInput::Npx)?.to_string_lossy().into_owned(),
                command => fill(command)?,
            };
            let mut sent = Vec::new();
            // Validate the session folder even when server_json will require a separate install.
            if (server.project.is_none() || !server.keys.is_empty()) && is_npx(&command) {
                let folder = server.npx_folder.as_ref().ok_or(MissingInput::Npx)?;
                sent.extend(["--prefix".to_owned(), folder.to_string_lossy().into_owned()]);
            }
            for arg in args {
                sent.push(fill(arg)?);
            }
            let mut variables = pairs(env)?;
            // Claude Code also gives them to the server, whose code may read them.
            for (name, path) in &folders {
                if !path.is_empty() && !env.contains_key(*name) {
                    variables.push(json!({"name": name, "value": path}));
                }
            }
            json!({"name": server.name, "command": command, "args": sent, "env": variables})
        }
        McpSpec::Remote { .. } if !http => return Err(MissingInput::HttpUnsupported),
        McpSpec::Remote { url, headers } => json!({
            "type": "http", "name": server.name, "url": fill(url)?, "headers": pairs(headers)?,
        }),
    };
    // Over the whole value, so that no field, name or filled text is forgotten. JSON does not escape `${`.
    match filled.to_string().contains("${") {
        true => Err(MissingInput::Malformed),
        false => Ok(filled),
    }
}

pub(crate) static CITED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}").unwrap());

/// Names of the variables that the server asks for, without the folders that Braid gives.
pub(crate) fn asked_variables(spec: &McpSpec) -> BTreeSet<&str> {
    let names = texts(spec).into_iter().flat_map(|text| CITED.captures_iter(text));
    let names = names.map(|cited| cited.get(1).unwrap().as_str());
    names.filter(|name| !FOLDERS.contains(name)).collect()
}

/// Where a citation is replaced.
pub(crate) fn texts(spec: &McpSpec) -> Vec<&String> {
    match spec {
        McpSpec::Local { command, args, env } => {
            [command].into_iter().chain(args).chain(env.values()).collect()
        }
        McpSpec::Remote { url, headers } => [url].into_iter().chain(headers.values()).collect(),
    }
}

/// Replaces `${NAME}` and `${NAME:-default}` once: what comes from a value is not read again. Any other use
/// of `${`, and a default with braces, which would end too soon, is refused.
fn expand(text: &str, variable: &dyn Fn(&str) -> Option<String>) -> Result<String, MissingInput> {
    let literal = |text: &str| match text.contains("${") {
        true => Err(MissingInput::Malformed),
        false => Ok(text.to_owned()),
    };
    let (mut filled, mut end) = (String::new(), 0);
    for cited in CITED.captures_iter(text) {
        let whole = cited.get(0).unwrap();
        filled += &literal(&text[end..whole.start()])?;
        let default = cited.get(2).map(|it| it.as_str().to_owned());
        if default.as_ref().is_some_and(|it| it.contains('{')) {
            return Err(MissingInput::Malformed);
        }
        let value = variable(&cited[1]).or(default);
        filled.push_str(&value.ok_or_else(|| MissingInput::Key(cited[1].to_owned()))?);
        end = whole.end();
    }
    Ok(filled + &literal(&text[end..])?)
}

/// Removes the folders that no session used in the last week.
pub(crate) fn remove_stale() {
    if let Ok(store) = PluginStore::default_store() {
        plugins::remove_stale(&store, WEEK);
    }
    if let Ok(trust) = AdapterTrustStore::default_store() {
        plugins::remove_stale(&devin_homes(trust.folder()), WEEK);
    }
}

async fn blocking<T: Send + 'static>(
    what: &'static str,
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let done = tokio::task::spawn_blocking(work).await;
    done.map_err(|_| not_saved(what))?
}

fn text(path: &Path) -> AppResult<&str> {
    path.to_str().ok_or_else(|| {
        AppError::InvalidInput(
            "O agente não aceita o caminho de uma das pastas desta sessão. Use só nomes em UTF-8."
                .into(),
        )
    })
}

/// The rules of the plugins for private folders, in a folder of its own.
fn private_store(folder: &Path) -> PluginStore {
    PluginStore::with_sessions(folder.into(), folder.into())
}

/// `SKILL.md` files that Codex would find by itself, and the `excluded` ones.
fn codex_skills(home: &Path, cwd: &Path, excluded: Vec<PathBuf>) -> AppResult<Skills> {
    let mut roots = vec![home.join(".agents/skills")];
    roots.extend(repository_roots(cwd)?);
    let mut skills = find_skills(roots)?;
    for path in excluded {
        let real = path.canonicalize().unwrap_or_else(|_| path.clone());
        skills.insert(text(&path)?.into(), real);
    }
    Ok(skills)
}

/// The ones of `codex_skills` that are in the repository, by every path that leads to them.
pub(crate) fn repository_skills(cwd: &Path) -> AppResult<Vec<PathBuf>> {
    let skills = find_skills(repository_roots(cwd)?)?;
    Ok(skills.into_keys().map(PathBuf::from).collect())
}

fn repository_roots(cwd: &Path) -> AppResult<Vec<PathBuf>> {
    let folders = project_folders(cwd)?.into_iter();
    let roots = folders
        .flat_map(|folder| [".agents/skills", ".codex/skills"].map(|name| folder.join(name)));
    Ok(roots.collect())
}

fn find_skills(roots: Vec<PathBuf>) -> AppResult<Skills> {
    let mut search = SkillSearch::default();
    for root in roots {
        // One of them can be a link to another, and then its skills have two paths.
        search.visited.clear();
        // Git leaves a file in the place of a link where it does not create them.
        if readable(fs::metadata(&root))?.is_some_and(|found| found.is_dir()) {
            search.look_in(&root)?;
        }
    }
    Ok(search.found)
}

/// From the opened folder up to the root of Git, as Codex does. Without Git, only the opened one.
pub(super) fn project_folders(cwd: &Path) -> AppResult<Vec<&Path>> {
    for (above, folder) in cwd.ancestors().enumerate() {
        if readable(folder.join(".git").try_exists())? == Some(true) {
            return Ok(cwd.ancestors().take(above + 1).collect());
        }
    }
    Ok(vec![cwd])
}

/// `None` for what is not there or is closed to the person, because the agent cannot read it either. After
/// any other failure, a skill could be on without anyone knowing.
fn readable<T>(result: io::Result<T>) -> AppResult<Option<T>> {
    match result {
        Ok(found) => Ok(Some(found)),
        Err(e)
            if matches!(
                e.kind(),
                ErrorKind::NotFound | ErrorKind::PermissionDenied | ErrorKind::NotADirectory
            ) =>
        {
            Ok(None)
        }
        Err(_) => Err(AppError::InvalidInput(
            "Não foi possível conferir as pastas de skills deste projeto ou da sua pasta pessoal, e sem isso o Codex não fica isolado. Confira se os atalhos delas abrem e tente de novo.".into(),
        )),
    }
}

/// Codex searches in depth and follows links, so this does the same.
#[derive(Default)]
struct SkillSearch {
    visited: BTreeSet<PathBuf>,
    found: Skills,
}

impl SkillSearch {
    fn look_in(&mut self, folder: &Path) -> AppResult<()> {
        let Some(real) = readable(folder.canonicalize())? else {
            return Ok(());
        };
        if !self.visited.insert(real) {
            return Ok(());
        }
        if self.visited.len() > MAX_SKILL_FOLDERS {
            return Err(AppError::InvalidInput(
                "As pastas de skills deste projeto ou da sua pasta pessoal têm subpastas demais para isolar o Codex. Remova delas o que não for skill.".into(),
            ));
        }
        for entry in readable(fs::read_dir(folder))?.into_iter().flatten() {
            let Some(entry) = readable(entry)? else {
                continue;
            };
            let path = entry.path();
            // `metadata` follows links.
            let Some(found) = readable(fs::metadata(&path))? else {
                continue;
            };
            if found.is_dir() {
                self.look_in(&path)?;
            } else if entry.file_name().eq_ignore_ascii_case("SKILL.md") {
                if let Some(real) = readable(path.canonicalize())? {
                    self.found.insert(text(&real)?.into(), real.clone());
                    self.found.insert(text(&path)?.into(), real);
                }
            }
        }
        Ok(())
    }
}

/// Only by name, because the login and the state of open sessions are in the same folder.
fn remove_codex_leftovers(home: &Path) -> io::Result<()> {
    for name in CODEX_LEFTOVERS {
        remove(&home.join(name))?;
    }
    for entry in fs::read_dir(home)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        // The profiles.
        if name.ends_with(".config.toml") {
            remove(&entry.path())?;
        }
    }
    let skills = home.join("skills");
    if !fs::symlink_metadata(&skills).is_ok_and(|found| found.is_dir()) {
        return remove(&skills);
    }
    for entry in fs::read_dir(&skills)? {
        let entry = entry?;
        // Codex puts its own there.
        if entry.file_name() != ".system" || !entry.file_type()?.is_dir() {
            remove(&entry.path())?;
        }
    }
    Ok(())
}

/// A link is removed, and not what it leads to.
fn remove(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(found) if found.is_dir() => fs::remove_dir_all(path),
        // Windows removes a link to a folder as a folder.
        Ok(_) if cfg!(windows) => fs::remove_file(path).or_else(|_| fs::remove_dir(path)),
        Ok(_) => fs::remove_file(path),
    }
}

/// Codex ignores the whole `config.toml` when it does not know a value there, as an older version does with
/// `ephemeral`, and would write the key in this file. With a folder in its place, it refuses the key.
fn refuse_login_file(home: &Path) -> io::Result<()> {
    let file = home.join("auth.json");
    if !fs::symlink_metadata(&file).is_ok_and(|found| found.is_dir()) {
        remove(&file)?;
        fs::create_dir(&file)?;
    }
    Ok(())
}

fn is_shared(real: &Path, shared: Option<&Path>) -> bool {
    shared.is_some_and(|shared| real.starts_with(shared))
}

fn sent_skills(shared: Option<&Path>) -> SkillNames {
    let mut skills = SkillNames::default();
    if let Some(shared) = shared {
        skills.send(&shared.join(".agents/skills"));
    }
    skills
}

/// `shared` is what the session being opened receives. A skill there stays on, although another session
/// left it out, and it is off again in the next file.
fn codex_config(off: &CodexOff, shared: Option<&Path>, key: bool) -> String {
    let mut config = String::new();
    if key {
        config += "cli_auth_credentials_store = \"ephemeral\"\n";
    }
    config += concat!(
        "project_doc_max_bytes = 0\n\n[features]\napps = false\nplugins = false\nremote_plugin = false\n",
        "memories = false\nexternal_agent_memory_import = false\n\n",
    );
    if key {
        // Codex also saves the environment of its commands, in `shell_snapshots`.
        config += &format!(
            "[shell_environment_policy]\nexclude = {}\n\n",
            json!(CODEX_KEYS)
        );
    }
    // The adapter trusts a folder without a recorded decision. On Windows it compares the path that the
    // session opens, and Codex the same path without this prefix.
    let plain = off.projects.iter().filter_map(|path| {
        path.strip_prefix(r"\\?\")
            .filter(|it| !it.starts_with("UNC\\"))
    });
    let projects = off.projects.iter().map(String::as_str);
    for path in projects.chain(plain).collect::<BTreeSet<_>>() {
        config += &format!("[projects.{}]\ntrust_level = \"untrusted\"\n\n", toml(path));
    }
    for (path, real) in &off.skills {
        if is_shared(real, shared) {
            continue;
        }
        config += &format!(
            "[[skills.config]]\npath = {}\nenabled = false\n\n",
            toml(path)
        );
    }
    config
}

/// A JSON string is also a TOML one, except for a character that only TOML forbids.
fn toml(text: &str) -> String {
    json!(text).to_string().replace('\u{7f}', "\\u007F")
}

fn devin_homes(data: &Path) -> PluginStore {
    private_store(&data.join("devin-home"))
}

/// Where the person keeps the configuration of other programs. Tests give another `home`, and then the
/// variable of this process is not about it.
fn personal_config(config: &AcpHarnessConfig, home: &Path) -> PathBuf {
    let set = variable(config, home, "XDG_CONFIG_HOME").map(PathBuf::from);
    set.filter(|path| path.is_absolute())
        .unwrap_or_else(|| home.join(".config"))
}

fn variable(config: &AcpHarnessConfig, home: &Path, name: &str) -> Option<OsString> {
    let own = || {
        let value = std::env::var_os(name);
        value.filter(|_| dirs::home_dir().as_deref() == Some(home))
    };
    config.env.get(name).map(Into::into).or_else(own)
}

/// Where the person limits the sandbox: only the configuration of the person can have it, and `--config` takes
/// its place. In Windows, Devin uses another folder and has no sandbox.
fn sandbox_file(config: &AcpHarnessConfig, personal: &Path, cwd: &Path) -> PathBuf {
    let mut args = config.args.iter();
    let given = args.find_map(|arg| arg.strip_prefix("--config="));
    let mut pairs = config.args.windows(2);
    let given = given.or_else(|| pairs.find(|it| it[0] == "--config").map(|it| &*it[1]));
    given.map_or_else(|| personal.join("devin/config.json"), |file| cwd.join(file))
}

/// The `sandbox` section of the person. Without it, the commands in the sandbox reach every address, so a file
/// that is not understood is an error. So is a field of another type: Devin may ignore the whole
/// file that the app writes because of it, and the isolation is there too.
fn sandbox_limits(file: &Path) -> AppResult<Option<Value>> {
    let refused = || {
        AppError::Acp(
            "Não foi possível ler os limites do sandbox (a seção `sandbox`) na sua configuração do Devin. Sem eles, os comandos do agente teriam acesso a toda a rede. Confira o arquivo indicado em `--config` ou, sem essa opção, o `config.json` pessoal do Devin. Depois, conecte de novo.".into(),
        )
    };
    match fs::metadata(file) {
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            return Ok(None)
        }
        Ok(found) if found.is_file() => {}
        _ => return Err(refused()),
    }
    // Personal configuration may be a link to a file kept with other dotfiles.
    let target = file.canonicalize().map_err(|_| refused())?;
    let bytes = read_up_to(&target, MAX_BYTES).map_err(|_| refused())?;
    let mut config = devin_repository::configuration(&bytes).ok_or_else(refused)?;
    match config.remove("sandbox") {
        None | Some(Value::Null) => Ok(None),
        Some(limits) if are_limits(&limits) => Ok(Some(limits)),
        Some(_) => Err(refused()),
    }
}

fn are_limits(limits: &Value) -> bool {
    let is_list = |it: &Value| {
        it.as_array()
            .is_some_and(|all| all.iter().all(Value::is_string))
    };
    limits.as_object().is_some_and(|limits| {
        limits.iter().all(|(name, value)| match &**name {
            "allowed_domains" | "denied_domains" => is_list(value),
            "network_mode" => matches!(value.as_str(), Some("full" | "limited")),
            "excluded" => value
                .as_object()
                .is_some_and(|rules| rules.values().all(is_list)),
            // From another version. Leaving it out could remove a limit without a word.
            _ => true,
        })
    })
}

/// Sessions that are open together have different folders, also in two copies of the app. A new connection
/// only uses a folder again to replace the session of the same area and project, with the same set. That
/// session still uses it until the new process starts, and keeps it if that fails: files that are already
/// right are not touched.
fn devin_home(
    store: &PluginStore,
    area: Mode,
    cwd: &Path,
    personal: &Path,
    shared: Option<&Path>,
    sent: &[String],
    limits: Option<Value>,
) -> AppResult<DevinHome> {
    let failed = |_| not_saved(DEVIN_CONFIG);
    let sources = [
        "cursor",
        "windsurf",
        "claude",
        "codex",
        "copilot",
        "agents_standard",
        "opencode",
        "vscode",
        "zed",
        "kiro",
        "cloud",
    ];
    let sources: BTreeMap<_, _> = sources.map(|name| (name, false)).into();
    let mut config = json!({"version": 1, "read_config_from": sources});
    if let Some(limits) = limits {
        config["sandbox"] = limits;
    }
    let mut files = vec![PackageFile {
        path: "config.json".into(),
        bytes: config.to_string().into(),
        executable: false,
    }];
    if let Some(shared) = shared {
        for mut file in read_tree(&shared.join(".agents/skills")).map_err(failed)? {
            file.path = Path::new("skills").join(file.path);
            files.push(file);
        }
    }
    let area = match area {
        Mode::Design => "design",
        Mode::Presentation => "presentation",
        Mode::Code => "code",
    };
    let set = json!([
        std::process::id(),
        area,
        cwd.to_string_lossy(),
        digest(&files),
        sent,
        personal.to_string_lossy()
    ]);
    let id = hex(&Sha256::digest(set.to_string()));
    let folder = store.sessions().join(&id);
    let home = DevinHome {
        own: SessionFolder {
            holds: store.hold(std::iter::once(id.as_str()))?,
            store: store.clone(),
            folder: folder.clone(),
            name: "devin".into(),
            dated: folder,
            files,
            what: DEVIN_CONFIG,
        },
        personal: personal.to_owned(),
    };
    // Whatever a session wrote there does not reach the next one.
    home.own.place()?;
    home.link()?;
    Ok(home)
}

/// Links everything of the person except what is of Devin, in its two names, because `git` and `gh` read the same folder.
fn link_entries(personal: &Path, folder: &Path) -> io::Result<()> {
    let entries = match fs::read_dir(personal) {
        Ok(entries) => entries,
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            return Ok(())
        }
        Err(e) => return Err(e),
    };
    for entry in entries {
        let name = entry?.file_name();
        if ["devin", "cognition"]
            .iter()
            .any(|own| name.eq_ignore_ascii_case(own))
        {
            continue;
        }
        match link(&personal.join(&name), &folder.join(&name)) {
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            // Links take a permission there, and few programs use this folder.
            Err(_) if cfg!(windows) => {}
            done => done?,
        }
    }
    Ok(())
}

#[cfg(unix)]
fn link(target: &Path, place: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(target, place)
}

#[cfg(windows)]
fn link(target: &Path, place: &Path) -> io::Result<()> {
    use std::os::windows::fs::{symlink_dir, symlink_file};
    if target.is_dir() {
        symlink_dir(target, place)
    } else {
        symlink_file(target, place)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design_systems::plugins::{remove_stale, McpSpec};
    use std::collections::BTreeMap;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{Duration, SystemTime};
    use tempfile::TempDir;

    /// Folders of a simulated person and project. `real` because macOS reaches the temporary folder by a link.
    struct Place {
        _root: TempDir,
        root: PathBuf,
        home: PathBuf,
        data: PathBuf,
        repo: PathBuf,
    }

    impl Place {
        fn new() -> Self {
            let folder = tempfile::tempdir().unwrap();
            let root = folder.path().canonicalize().unwrap();
            let (home, data) = (root.join("home"), root.join("data"));
            let repo = root.join("outer/repo");
            for path in [&home, &data, &repo] {
                fs::create_dir_all(path).unwrap();
            }
            Self {
                _root: folder,
                root,
                home,
                data,
                repo,
            }
        }

        fn put(&self, path: &str, text: &str) -> PathBuf {
            let path = self.root.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, text).unwrap();
            path
        }

        async fn prepare(&self, config: &AcpHarnessConfig, area: Mode, setup: &Setup) -> Isolation {
            prepare(config, area, &self.home, &self.data, &self.repo, setup)
                .await
                .unwrap()
        }

        async fn try_codex(&self) -> AppResult<Isolation> {
            let config = config(AgentProvider::Codex);
            let (home, data, repo) = (&self.home, &self.data, &self.repo);
            prepare(&config, Mode::Code, home, data, repo, &Setup::default()).await
        }

        async fn codex_config(&self, setup: &Setup) -> String {
            self.prepare(&config(AgentProvider::Codex), Mode::Code, setup)
                .await;
            fs::read_to_string(self.data.join("codex-home/config.toml")).unwrap()
        }
    }

    /// Whether `config.toml` turns off the skill with this path.
    fn is_off(config: &str, path: &Path) -> bool {
        let path = json!(path.to_str().unwrap());
        config.contains(&format!("path = {path}\nenabled = false\n"))
    }

    fn config(provider: AgentProvider) -> AcpHarnessConfig {
        AcpHarnessConfig {
            provider: Some(provider),
            ..Default::default()
        }
    }

    fn value<'a>(isolation: &'a Isolation, name: &str) -> Option<&'a str> {
        let mut env = isolation.env.iter();
        env.find(|(key, _)| key == name).map(|(_, it)| it.as_str())
    }

    /// What the process would get, over the environment that the person configured.
    fn environment(
        isolation: &Isolation,
        person: &[(&str, &str)],
    ) -> BTreeMap<String, Option<String>> {
        let mut command = Command::new("agent");
        command.envs(person.iter().copied());
        isolation.apply(&mut command);
        let text = |it: &std::ffi::OsStr| it.to_str().unwrap().to_owned();
        let env = command.as_std().get_envs();
        env.map(|(key, value)| (text(key), value.map(text)))
            .collect()
    }

    fn params(
        provider: AgentProvider,
        area: Mode,
        permission: Option<PermissionMode>,
        setup: &Setup,
    ) -> Value {
        let mut params = json!({"cwd": "/repo", "mcpServers": []});
        session_params(provider, area, permission, false, setup, &mut params);
        params
    }

    fn local(command: &str, args: &[&str], env: &[(&str, &str)]) -> McpSpec {
        McpSpec::Local {
            command: command.into(),
            args: args.iter().map(|it| it.to_string()).collect(),
            env: pairs(env),
        }
    }

    fn pairs(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        let pairs = pairs.iter();
        pairs.map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    fn server(spec: McpSpec) -> NamedServer {
        NamedServer {
            name: "probe".into(),
            spec,
            plugin_root: "/plugins/probe".into(),
            plugin_data: "/data/probe".into(),
            project: None,
            npx_folder: Some("/session/with space/npx".into()),
            keys: BTreeMap::new(),
        }
    }

    const MODES: [Option<PermissionMode>; 5] = [
        None,
        Some(PermissionMode::Manual),
        Some(PermissionMode::Edit),
        Some(PermissionMode::Smart),
        Some(PermissionMode::Bypass),
    ];

    #[test]
    fn claude_is_isolated_in_every_area_and_permission_mode() {
        let setup = Setup {
            plugin_dirs: vec!["/session/plugins/a".into()],
            instructions: Some("Use tabs.".into()),
            ..Setup::default()
        };
        for area in [Mode::Design, Mode::Code] {
            for permission in MODES {
                let given = params(AgentProvider::ClaudeCode, area, permission, &setup);
                let options = &given["_meta"]["claudeCode"]["options"];
                assert_eq!(options["settingSources"], json!([]));
                assert_eq!(options["strictMcpConfig"], true);
                assert_eq!(
                    options["plugins"],
                    json!([{"type": "local", "path": "/session/plugins/a", "skipMcpDiscovery": true}])
                );
                assert_eq!(
                    given["_meta"]["systemPrompt"],
                    json!({"append": "Use tabs."})
                );

                let empty = params(
                    AgentProvider::ClaudeCode,
                    area,
                    permission,
                    &Setup::default(),
                );
                let options = &empty["_meta"]["claudeCode"]["options"];
                assert_eq!(options["settingSources"], json!([]));
                assert_eq!(options["strictMcpConfig"], true);
                assert!(empty["_meta"].get("systemPrompt").is_none());

                let bypass = area == Mode::Code && permission == Some(PermissionMode::Bypass);
                let skip = options.get("allowDangerouslySkipPermissions");
                assert_eq!(skip, (!bypass).then_some(&json!(false)));
                // Or a plan would run commands without asking.
                let automatic =
                    bypass || area == Mode::Code && permission == Some(PermissionMode::Smart);
                let in_plan = options.pointer("/settings/useAutoModeDuringPlan");
                assert_eq!(in_plan, (!automatic).then_some(&json!(false)));
            }
        }
    }

    #[test]
    fn design_keeps_its_disallowed_tools() {
        let setup = Setup::default();
        for permission in MODES {
            let of = |area| {
                let params = params(AgentProvider::ClaudeCode, area, permission, &setup);
                params["_meta"]["claudeCode"]["options"]["disallowedTools"].clone()
            };
            assert_eq!(
                of(Mode::Design),
                json!(["Bash", "Edit", "Write", "NotebookEdit"])
            );
            assert!(of(Mode::Code).is_null());
        }
    }

    #[test]
    fn claude_refuses_the_blocked_commands_only_in_a_task() {
        let setup = Setup::default();
        let of = |area, task| {
            let mut params = json!({});
            let provider = AgentProvider::ClaudeCode;
            session_params(provider, area, None, task, &setup, &mut params);
            params["_meta"]["claudeCode"]["options"]["disallowedTools"].clone()
        };
        assert!(of(Mode::Code, false).is_null());
        let code = of(Mode::Code, true);
        assert_eq!(code.as_array().unwrap().len(), 16);
        assert_eq!(code[0], "Bash(git push:*)");
        assert!(code.as_array().unwrap().contains(&json!("Bash(git add:*)")));
        assert_eq!(code[15], "Bash(gh:*)");
        let design = of(Mode::Design, true);
        assert_eq!(design.as_array().unwrap().len(), 20);
        assert_eq!(design[0], "Bash");
        assert_eq!(design[4], "Bash(git push:*)");
    }

    #[test]
    fn only_codex_and_claude_receive_parameters() {
        let setup = Setup {
            shared_dir: Some("/session/shared".into()),
            servers: vec![server(local("node", &[], &[]))],
            instructions: Some("Use tabs.".into()),
            ..Setup::default()
        };
        let codex = |setup: &Setup| params(AgentProvider::Codex, Mode::Code, None, setup);
        assert_eq!(
            codex(&setup),
            json!({
                "cwd": "/repo",
                "mcpServers": [],
                "additionalDirectories": ["/session/shared"],
                "systemPrompt": {"mode": "append", "content": [{"type": "text", "text": "Use tabs."}]},
                "_meta": {"mcpStartupAwaitTimeoutMs": 30000}
            })
        );
        // The adapter refuses empty instructions.
        let blank = Setup {
            instructions: Some(" \n".into()),
            ..Setup::default()
        };
        assert_eq!(
            codex(&blank),
            json!({"cwd": "/repo", "mcpServers": [], "_meta": {"mcpStartupAwaitTimeoutMs": 5000}})
        );
        for provider in [AgentProvider::Devin, AgentProvider::Custom] {
            assert_eq!(
                params(provider, Mode::Code, None, &setup),
                json!({"cwd": "/repo", "mcpServers": []})
            );
        }
    }

    #[tokio::test]
    async fn claude_does_not_use_its_automatic_memory() {
        let place = Place::new();
        for area in [Mode::Design, Mode::Code] {
            let config = config(AgentProvider::ClaudeCode);
            let isolation = place.prepare(&config, area, &Setup::default()).await;
            assert_eq!(
                value(&isolation, "CLAUDE_CODE_DISABLE_AUTO_MEMORY"),
                Some("1")
            );
        }
    }

    #[tokio::test]
    async fn codex_home_wins_over_the_person_environment() {
        let place = Place::new();
        let config = config(AgentProvider::Codex);
        let isolation = place
            .prepare(&config, Mode::Design, &Setup::default())
            .await;
        let env = environment(
            &isolation,
            &[
                ("CODEX_HOME", "/personal"),
                ("CODEX_CONFIG", "{\"model\":\"personal\"}"),
                ("DEFAULT_AUTH_REQUEST", "{\"methodId\":\"api-key\"}"),
                ("MODEL_PROVIDER", "own"),
                ("CODEX_API_KEY", "kept"),
            ],
        );
        let home = place.data.join("codex-home");
        assert_eq!(env["CODEX_HOME"].as_deref(), home.to_str());
        // Removed, and not only absent: this process may have it too.
        assert_eq!(env["CODEX_CONFIG"], None);
        assert_eq!(env["DEFAULT_AUTH_REQUEST"], None);
        assert_eq!(env["MODEL_PROVIDER"].as_deref(), Some("own"));
        assert_eq!(env["CODEX_API_KEY"].as_deref(), Some("kept"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&home), 0o700);
            assert_eq!(mode(&home.join("config.toml")), 0o600);
        }
    }

    #[tokio::test]
    async fn a_codex_key_never_reaches_the_folder_of_the_account() {
        let place = Place::new();
        let account = config(AgentProvider::Codex);
        let home = |isolation: &Isolation| PathBuf::from(value(isolation, "CODEX_HOME").unwrap());
        let setup = Setup::default();
        let own = home(&place.prepare(&account, Mode::Code, &setup).await);
        let login = place.put("data/codex-home/auth.json", "login");
        let before = fs::read_to_string(own.join("config.toml")).unwrap();
        assert!(!before.contains("cli_auth_credentials_store"));

        for name in ["CODEX_API_KEY", "OPENAI_API_KEY"] {
            let mut keyed = account.clone();
            keyed.env.insert(name.into(), "sk-PRIVATE".into());
            // What a session left there must not open the way for a file with the key.
            fs::create_dir_all(place.data.join("codex-key-home")).unwrap();
            let _ = fs::remove_dir(place.data.join("codex-key-home/auth.json"));
            fs::write(place.data.join("codex-key-home/auth.json"), "old").unwrap();
            let folder = home(&place.prepare(&keyed, Mode::Code, &setup).await);
            assert_eq!(folder, place.data.join("codex-key-home"));
            let config = fs::read_to_string(folder.join("config.toml")).unwrap();
            assert!(config.starts_with("cli_auth_credentials_store = \"ephemeral\"\n"));
            assert!(config.contains(
                "[shell_environment_policy]\nexclude = [\"CODEX_API_KEY\",\"OPENAI_API_KEY\"]\n"
            ));
            // It has the same isolation.
            assert!(config.contains("apps = false") && config.contains("\"untrusted\""));
            assert!(!config.contains("PRIVATE"));
            assert!(fs::write(folder.join("auth.json"), "key").is_err());
            place.prepare(&keyed, Mode::Code, &setup).await;
        }
        assert_eq!(fs::read_to_string(&login).unwrap(), "login");
        assert_eq!(fs::read_to_string(own.join("config.toml")).unwrap(), before);

        // Without the key, or with an empty one, the account is used again.
        let mut empty = account.clone();
        empty.env.insert("CODEX_API_KEY".into(), " ".into());
        for config in [account, empty] {
            assert_eq!(home(&place.prepare(&config, Mode::Code, &setup).await), own);
        }
        assert_eq!(fs::read_to_string(&login).unwrap(), "login");
    }

    #[tokio::test]
    async fn codex_config_distrusts_the_project_and_turns_off_personal_and_excluded_skills() {
        let place = Place::new();
        fs::create_dir_all(place.root.join("outer/.git")).unwrap();
        let off = [
            place.put("home/.agents/skills/personal/SKILL.md", ""),
            place.put("home/.agents/skills/group/nested/SKILL.md", ""),
            place.put("outer/.agents/skills/above/SKILL.md", ""),
            place.put("outer/.codex/skills/above/SKILL.md", ""),
            place.put("outer/repo/.agents/skills/own/SKILL.md", ""),
            place.put("outer/repo/.codex/skills/a \"quoted\" one/SKILL.md", ""),
            place.root.join("elsewhere/SKILL.md"),
        ];
        place.put(".agents/skills/outside-git/SKILL.md", "");
        place.put("home/.agents/skills/personal/README.md", "");
        let setup = Setup {
            excluded_skills: vec![off[6].clone()],
            ..Setup::default()
        };
        let config = place.codex_config(&setup).await;
        let quoted = |path: &Path| json!(path.to_str().unwrap()).to_string();
        assert_eq!(
            config[..config.find("[[skills.config]]").unwrap()],
            format!(
                "project_doc_max_bytes = 0\n\n[features]\napps = false\nplugins = false\nremote_plugin = false\n\
                 memories = false\nexternal_agent_memory_import = false\n\n\
                 [projects.{}]\ntrust_level = \"untrusted\"\n\n",
                quoted(&place.repo)
            )
        );
        for path in &off {
            let entry = format!(
                "[[skills.config]]\npath = {}\nenabled = false\n",
                quoted(path)
            );
            assert!(config.contains(&entry), "{path:?}");
        }
        assert_eq!(config.matches("[[skills.config]]").count(), off.len());
    }

    #[tokio::test]
    async fn codex_only_looks_at_the_opened_folder_without_git() {
        let place = Place::new();
        place.put("outer/.agents/skills/above/SKILL.md", "");
        let own = place.put("outer/repo/.agents/skills/own/SKILL.md", "");
        let config = place.codex_config(&Setup::default()).await;
        assert!(config.contains(own.to_str().unwrap()));
        assert_eq!(config.matches("[[skills.config]]").count(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn codex_config_follows_links_but_keeps_what_the_session_received() {
        use std::os::unix::fs::symlink;
        let place = Place::new();
        let real = place.put("elsewhere/linked/SKILL.md", "");
        let sent = place.put("session/shared/.agents/skills/given/SKILL.md", "");
        let skills = place.home.join(".agents/skills");
        fs::create_dir_all(&skills).unwrap();
        symlink(real.parent().unwrap(), skills.join("linked")).unwrap();
        symlink(sent.parent().unwrap(), skills.join("given")).unwrap();
        symlink(&skills, skills.join("loop")).unwrap();
        symlink("nowhere", skills.join("broken")).unwrap();
        let setup = Setup {
            shared_dir: Some(place.root.join("session/shared")),
            ..Setup::default()
        };
        let config = place.codex_config(&setup).await;
        for path in [&real, &skills.join("linked/SKILL.md")] {
            let entry = format!("path = {}\n", json!(path.to_str().unwrap()));
            assert!(config.contains(&entry), "{path:?}");
        }
        assert!(!config.contains("given"));
    }

    /// Codex may name a skill by any of the folders that lead to it.
    #[cfg(unix)]
    #[tokio::test]
    async fn codex_config_names_a_skill_by_every_folder_that_leads_to_it() {
        let place = Place::new();
        let real = place.put("outer/repo/.agents/skills/own/SKILL.md", "");
        fs::create_dir_all(place.repo.join(".codex")).unwrap();
        std::os::unix::fs::symlink("../.agents/skills", place.repo.join(".codex/skills")).unwrap();
        let config = place.codex_config(&Setup::default()).await;
        for path in [&real, &place.repo.join(".codex/skills/own/SKILL.md")] {
            let entry = format!(
                "path = {}\nenabled = false\n",
                json!(path.to_str().unwrap())
            );
            assert!(config.contains(&entry), "{path:?}");
        }
    }

    #[tokio::test]
    async fn codex_config_is_written_again_for_each_connection() {
        let place = Place::new();
        let old = place.put("outer/repo/.agents/skills/old/SKILL.md", "");
        assert!(place
            .codex_config(&Setup::default())
            .await
            .contains("/old/"));
        fs::remove_file(old).unwrap();
        place.put("data/codex-home/config.toml", "project_doc_max_bytes = 9\n");
        let config = place.codex_config(&Setup::default()).await;
        assert!(config.starts_with("project_doc_max_bytes = 0\n") && !config.contains("= 9"));
        // An open session may still have it.
        assert!(config.contains("/old/"));
    }

    /// Codex reads the file again when its server restarts, with the sessions of other folders open.
    #[tokio::test]
    async fn codex_keeps_the_restrictions_of_another_process() {
        let root = std::env::current_dir().unwrap();
        if root.ends_with("second-braid") {
            let config = config(AgentProvider::Codex);
            prepare(&config, Mode::Code, &root.join("home"), &root.join("data"), &root.join("other"), &Setup::default()).await.unwrap();
            return;
        }
        let mut place = Place::new();
        let root = place.root.join("second-braid");
        place.data = root.join("data");
        for dir in ["other", "home", "data"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        let skill = place.put("outer/repo/.agents/skills/own/SKILL.md", "");
        place.codex_config(&Setup::default()).await;
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .current_dir(root).arg("codex_keeps_the_restrictions_of_another_process").output().unwrap();
        assert!(child.status.success());
        let config = fs::read_to_string(place.data.join("codex-home/config.toml")).unwrap();
        assert_eq!(config.matches("[projects.").count(), 2);
        assert!(is_off(&config, &skill));
    }

    #[tokio::test]
    async fn codex_config_keeps_what_the_open_sessions_need() {
        let mut place = Place::new();
        let first = place.repo.clone();
        let own = place.put("outer/repo/.agents/skills/own/SKILL.md", "");
        let excluded = place.root.join("elsewhere/SKILL.md");
        let setup = Setup {
            excluded_skills: vec![excluded.clone()],
            ..Setup::default()
        };
        place.codex_config(&setup).await;
        place.repo = place.root.join("other");
        fs::create_dir(&place.repo).unwrap();
        let config = place.codex_config(&Setup::default()).await;
        for repo in [&first, &place.repo] {
            let entry = format!(
                "[projects.{}]\ntrust_level = \"untrusted\"\n",
                json!(repo.to_str().unwrap())
            );
            assert_eq!(config.matches(&entry).count(), 1, "{repo:?}");
        }
        assert!(is_off(&config, &own) && is_off(&config, &excluded));

        // Another folder of app data has its own sessions.
        let other = Place::new().codex_config(&Setup::default()).await;
        assert_eq!(other.matches("[projects.").count(), 1);
    }

    #[tokio::test]
    async fn a_skill_is_right_for_the_session_being_opened() {
        let delivered_and_excluded = |place: &Place| {
            let given = place.put("session/shared/.agents/skills/given/SKILL.md", "");
            let delivers = Setup {
                shared_dir: Some(place.root.join("session/shared")),
                ..Setup::default()
            };
            let excludes = Setup {
                excluded_skills: vec![given.clone()],
                ..Setup::default()
            };
            (given, delivers, excludes)
        };
        let place = Place::new();
        let (given, delivers, excludes) = delivered_and_excluded(&place);
        assert!(is_off(&place.codex_config(&excludes).await, &given));
        assert!(!is_off(&place.codex_config(&delivers).await, &given));
        // The first session may still be open.
        let config = place.codex_config(&Setup::default()).await;
        assert!(is_off(&config, &given));

        let place = Place::new();
        let (given, delivers, excludes) = delivered_and_excluded(&place);
        assert!(!is_off(&place.codex_config(&delivers).await, &given));
        assert!(is_off(&place.codex_config(&excludes).await, &given));
    }

    /// Where a link led for an earlier session does not matter.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_personal_link_that_now_leads_to_a_delivered_skill_stays_on() {
        use std::os::unix::fs::symlink;
        let place = Place::new();
        let old = place.put("elsewhere/given/SKILL.md", "");
        let given = place.put("session/shared/.agents/skills/given/SKILL.md", "");
        let link = place.home.join(".agents/skills/given");
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        symlink(old.parent().unwrap(), &link).unwrap();
        let config = place.codex_config(&Setup::default()).await;
        assert!(is_off(&config, &link.join("SKILL.md")));
        fs::remove_file(&link).unwrap();
        symlink(given.parent().unwrap(), &link).unwrap();
        let setup = Setup {
            shared_dir: Some(place.root.join("session/shared")),
            ..Setup::default()
        };
        let config = place.codex_config(&setup).await;
        assert!(!is_off(&config, &link.join("SKILL.md")) && !is_off(&config, &given));
        assert!(is_off(&config, &old));
    }

    #[tokio::test]
    async fn what_a_codex_session_leaves_does_not_reach_the_next_one() {
        let place = Place::new();
        let left = [
            "rules/default.rules",
            "AGENTS.md",
            "AGENTS.override.md",
            "prompts/a.md",
            "agents/a.toml",
            "hooks.json",
            "work.config.toml",
            "skills/left/SKILL.md",
            "skills/loose.md",
        ];
        let kept = [
            "auth.json",
            "sessions/2026/12/27/open.jsonl",
            "state_5.sqlite",
            "history.jsonl",
            "installation_id",
            "log/codex.log",
            "skills/.system/creator/SKILL.md",
        ];
        for path in left.iter().chain(&kept) {
            place.put(&format!("data/codex-home/{path}"), path);
        }
        let config = place.codex_config(&Setup::default()).await;
        assert!(config.starts_with("project_doc_max_bytes = 0\n"));
        let home = place.data.join("codex-home");
        for path in left {
            let entry = path.split('/').next().unwrap();
            let gone = if entry == "skills" { path } else { entry };
            assert!(!home.join(gone).exists(), "{gone}");
        }
        assert!(!home.join("skills/left").exists());
        for path in kept {
            assert_eq!(fs::read_to_string(home.join(path)).unwrap(), path);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn links_that_a_codex_session_leaves_are_removed_without_following_them() {
        use std::os::unix::fs::symlink;
        let place = Place::new();
        let personal = place.put("home/personal/SKILL.md", "personal");
        let target = personal.parent().unwrap();
        let home = place.data.join("codex-home");
        fs::create_dir_all(home.join("skills")).unwrap();
        let links = [
            "rules",
            "AGENTS.md",
            "x.config.toml",
            "skills/linked",
            "skills/.system",
        ];
        for path in links {
            symlink(target, home.join(path)).unwrap();
        }
        symlink("nowhere", home.join("hooks.json")).unwrap();
        place.codex_config(&Setup::default()).await;
        for path in links.iter().chain(&["hooks.json"]) {
            assert!(home.join(path).symlink_metadata().is_err(), "{path}");
        }
        fs::remove_dir(home.join("skills")).unwrap();
        symlink(target, home.join("skills")).unwrap();
        place.codex_config(&Setup::default()).await;
        assert!(home.join("skills").symlink_metadata().is_err());
        assert_eq!(fs::read_to_string(&personal).unwrap(), "personal");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn codex_is_refused_when_something_left_there_cannot_be_removed() {
        use std::os::unix::fs::PermissionsExt;
        let place = Place::new();
        let rules = place.put("data/codex-home/rules/default.rules", "");
        let mode = |mode| {
            let mode = fs::Permissions::from_mode(mode);
            fs::set_permissions(rules.parent().unwrap(), mode).unwrap();
        };
        mode(0o500);
        let result = place.try_codex().await;
        mode(0o700);
        let message = result.err().unwrap().to_string();
        assert!(message.contains("a configuração do Codex"));
        assert!(!message.contains(place.root.to_str().unwrap()));
        assert!(!place.data.join("codex-home/config.toml").exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn codex_is_refused_when_a_skill_folder_cannot_be_checked() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let place = Place::new();
        // The agent of the same person cannot read this one either.
        let closed = place.home.join(".agents/skills/closed");
        fs::create_dir_all(&closed).unwrap();
        fs::set_permissions(&closed, fs::Permissions::from_mode(0o000)).unwrap();
        let result = place.try_codex().await;
        fs::set_permissions(&closed, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(result.is_ok());
        drop(result);

        symlink("self", place.home.join(".agents/skills/self")).unwrap();
        let message = place.try_codex().await.err().unwrap().to_string();
        assert!(message.contains("pastas de skills"), "{message}");
        assert!(!message.contains(place.root.to_str().unwrap()));
    }

    /// Where Git does not create links, it leaves a file with the path in their place.
    #[tokio::test]
    async fn a_file_in_the_place_of_a_skill_folder_has_no_skills() {
        let place = Place::new();
        place.put("outer/repo/.codex/skills", "../.agents/skills");
        assert!(place.try_codex().await.is_ok());

        let place = Place::new();
        for path in ["home/.agents", "outer/repo/.agents", "outer/repo/.codex"] {
            place.put(path, "");
        }
        assert!(place.try_codex().await.is_ok());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_path_that_codex_does_not_take_only_refuses_its_own_session() {
        use std::os::unix::ffi::OsStringExt;
        let place = Place::new();
        let name = std::ffi::OsString::from_vec(vec![0xff]);
        let setup = Setup {
            excluded_skills: vec![place.root.join(name)],
            ..Setup::default()
        };
        let config = config(AgentProvider::Codex);
        let (home, data, repo) = (&place.home, &place.data, &place.repo);
        let result = prepare(&config, Mode::Code, home, data, repo, &setup).await;
        assert!(result.err().unwrap().to_string().contains("UTF-8"));
        assert!(place.try_codex().await.is_ok());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_codex_connection_does_not_wait_forever_nor_scan_while_it_has_the_lock() {
        let place = Place::new();
        let held = CODEX_START.clone().lock_owned().await;
        tokio::time::pause();
        let result = tokio::time::timeout(Duration::from_secs(600), place.try_codex());
        let message = result.await.unwrap().err().unwrap().to_string();
        assert!(message.contains("demorou demais"), "{message}");
        // The scan fails before it needs the lock, so a folder that hangs does not hold it.
        let skills = place.home.join(".agents/skills");
        fs::create_dir_all(&skills).unwrap();
        std::os::unix::fs::symlink("self", skills.join("self")).unwrap();
        let result = tokio::time::timeout(Duration::from_secs(600), place.try_codex());
        let message = result.await.unwrap().err().unwrap().to_string();
        assert!(message.contains("pastas de skills") && !message.contains("demorou demais"));
        drop(held);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn codex_is_refused_when_its_folder_is_a_link() {
        let place = Place::new();
        std::os::unix::fs::symlink(&place.home, place.data.join("codex-home")).unwrap();
        let config = config(AgentProvider::Codex);
        let (home, data, repo) = (&place.home, &place.data, &place.repo);
        let result = prepare(&config, Mode::Code, home, data, repo, &Setup::default()).await;
        let message = result.err().unwrap().to_string();
        assert!(message.contains("a configuração do Codex"));
        assert!(!message.contains(place.root.to_str().unwrap()));
        assert!(!place.home.join("config.toml").exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn devin_gets_its_own_folder_and_keeps_git_and_gh() {
        let mut place = Place::new();
        place.put("home/.config/git/config", "[user]\n");
        place.put("home/.config/gh/hosts.yml", "");
        place.put("home/.config/devin/config.json", "{\"mcpServers\":{}}");
        place.put("home/.config/Devin/AGENTS.md", "personal");
        place.put("home/.config/Cognition/AGENTS.md", "personal");
        place.put("session/shared/.agents/skills/given/SKILL.md", "given");
        let setup = Setup {
            shared_dir: Some(place.root.join("session/shared")),
            sent: vec!["skill:given/skill:given@000000000000".into()],
            ..Setup::default()
        };
        let config = config(AgentProvider::Devin);
        let isolation = place.prepare(&config, Mode::Code, &setup).await;

        let folder = PathBuf::from(value(&isolation, "XDG_CONFIG_HOME").unwrap());
        assert_eq!(folder.parent(), Some(&*place.data.join("devin-home")));
        // The person keeps the login, which is in the data folder.
        assert_eq!(value(&isolation, "XDG_DATA_HOME"), None);
        let read = |path: &str| fs::read_to_string(folder.join(path)).unwrap();
        let written: Value = serde_json::from_str(&read("devin/config.json")).unwrap();
        assert_eq!(
            written,
            json!({"version": 1, "read_config_from": {
                "cursor": false, "windsurf": false, "claude": false, "codex": false, "copilot": false,
                "agents_standard": false, "opencode": false, "vscode": false, "zed": false, "kiro": false,
                "cloud": false,
            }})
        );
        assert_eq!(read("devin/skills/given/SKILL.md"), "given");
        assert_eq!(read("git/config"), "[user]\n");
        assert_eq!(
            fs::read_link(folder.join("gh")).unwrap(),
            place.home.join(".config/gh")
        );
        assert!(!folder.join("devin/AGENTS.md").exists());
        assert!(!folder.join("Cognition").exists());

        // What a session left there does not reach the next one, and a new personal entry does.
        fs::write(folder.join("devin/AGENTS.md"), "left").unwrap();
        fs::write(folder.join("devin/config.json"), "{}").unwrap();
        place.put("home/.config/other/file", "");
        let again = place.prepare(&config, Mode::Code, &setup).await;
        assert_eq!(value(&again, "XDG_CONFIG_HOME"), folder.to_str());
        assert!(!folder.join("devin/AGENTS.md").exists());
        assert!(read("devin/config.json").contains("read_config_from"));
        assert!(folder.join("other/file").exists());

        // An open session never has its folder changed by another one.
        for (area, setup) in [(Mode::Design, &setup), (Mode::Code, &Setup::default())] {
            let other = place.prepare(&config, area, setup).await;
            assert_ne!(value(&other, "XDG_CONFIG_HOME"), folder.to_str());
        }
        // Templates and diagnostics open a folder of their own.
        place.repo = place.root.join("other");
        let other = place.prepare(&config, Mode::Code, &setup).await;
        assert_ne!(value(&other, "XDG_CONFIG_HOME"), folder.to_str());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_old_devin_folder_is_removed_without_touching_the_person_files() {
        let place = Place::new();
        let personal = place.put("home/.config/git/config", "[user]\n");
        let config = config(AgentProvider::Devin);
        let mut folders = Vec::new();
        for area in [Mode::Design, Mode::Code] {
            let isolation = place.prepare(&config, area, &Setup::default()).await;
            folders.push(PathBuf::from(value(&isolation, "XDG_CONFIG_HOME").unwrap()));
        }
        let week = Duration::from_secs(7 * 24 * 60 * 60);
        let old = SystemTime::now() - 2 * week;
        fs::File::open(&folders[0])
            .unwrap()
            .set_modified(old)
            .unwrap();
        remove_stale(&devin_homes(&place.data), week);
        assert!(!folders[0].exists() && folders[1].exists());
        assert_eq!(fs::read_to_string(&personal).unwrap(), "[user]\n");

        // Using it again keeps it.
        fs::File::open(&folders[1])
            .unwrap()
            .set_modified(old)
            .unwrap();
        place.prepare(&config, Mode::Code, &Setup::default()).await;
        remove_stale(&devin_homes(&place.data), week);
        assert!(folders[1].exists());
    }

    #[tokio::test]
    async fn devin_runs_in_its_own_process_without_another_config() {
        let place = Place::new();
        let config = config(AgentProvider::Devin);
        let isolation = place.prepare(&config, Mode::Code, &Setup::default()).await;
        let with = |args: &[&str]| {
            let args: Vec<_> = args.iter().map(|it| it.to_string()).collect();
            isolation.args_with(&args)
        };
        let expected = ["--process-model", "in-process", "acp", "--model", "x"];
        for args in [
            &["acp", "--model", "x"][..],
            &["--config", "/personal", "acp", "--model", "x"],
            &["acp", "--config=/personal", "--model", "x"],
            &["acp", "--process-model", "daemon", "--model", "x"],
            &["--process-model=daemon", "acp", "--model", "x", "--config"],
        ] {
            assert_eq!(with(args), expected, "{args:?}");
        }
        let args = ["--config".to_owned(), "kept".to_owned()];
        assert_eq!(Isolation::default().args_with(&args), args);
    }

    /// It runs in this computer, and only its commands are in the sandbox.
    #[tokio::test]
    async fn devin_with_a_sandbox_is_isolated_too() {
        let place = Place::new();
        let args = ["acp", "--sandbox"].map(str::to_owned);
        let config = AcpHarnessConfig {
            args: args.to_vec(),
            ..config(AgentProvider::Devin)
        };
        for area in [Mode::Code, Mode::Design] {
            let isolation = place.prepare(&config, area, &Setup::default()).await;
            assert!(value(&isolation, "XDG_CONFIG_HOME").is_some());
            let args = isolation.args_with(&args);
            assert_eq!(args, ["--process-model", "in-process", "acp", "--sandbox"]);
        }
    }

    fn sandboxed(args: &[&str]) -> AcpHarnessConfig {
        AcpHarnessConfig {
            args: args.iter().map(|arg| arg.to_string()).collect(),
            ..config(AgentProvider::Devin)
        }
    }

    fn devin_config(isolation: &Isolation) -> (PathBuf, Value) {
        let folder = PathBuf::from(value(isolation, "XDG_CONFIG_HOME").unwrap());
        let file = folder.join("devin/config.json");
        let config = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        (file, config)
    }

    /// Without them, the commands of the agent would reach every address.
    #[tokio::test]
    async fn a_sandbox_keeps_the_limits_of_the_person_and_nothing_else() {
        let place = Place::new();
        let text = r#"{
            // Comments are part of the format.
            "sandbox": {"allowed_domains": ["example.com"], "denied_domains": ["a.example.com"],
                "network_mode": "limited", "excluded": {"deny": ["Exec(git tag *)"]}, "future": 1},
            "mcpServers": {"a": {"command": "PRIVATE"}},
            "hooks": {"Stop": [{"hooks": [{"command": "PRIVATE"}]}]},
            "permissions": {"allow": ["PRIVATE"]},
            "read_config_from": {"cursor": true},
        }"#;
        let personal = place.put("home/.config/devin/config.json", text);
        let expected = json!({
            "allowed_domains": ["example.com"], "denied_domains": ["a.example.com"],
            "network_mode": "limited", "excluded": {"deny": ["Exec(git tag *)"]}, "future": 1,
        });
        let none = Setup::default();
        for area in [Mode::Code, Mode::Design] {
            let isolation = place
                .prepare(&sandboxed(&["acp", "--sandbox"]), area, &none)
                .await;
            let (_, config) = devin_config(&isolation);
            assert_eq!(config["sandbox"], expected);
            assert_eq!(config["read_config_from"]["cursor"], false);
            let mut names: Vec<_> = config.as_object().unwrap().keys().collect();
            names.sort();
            assert_eq!(names, ["read_config_from", "sandbox", "version"]);
        }
        // An organization can require the sandbox, and the app does not know it.
        let isolation = place.prepare(&sandboxed(&["acp"]), Mode::Code, &none).await;
        assert_eq!(devin_config(&isolation).1["sandbox"], expected);
        assert_eq!(fs::read_to_string(personal).unwrap(), text);
    }

    #[tokio::test]
    async fn a_sandbox_without_limits_has_no_section() {
        let place = Place::new();
        let sandbox = sandboxed(&["acp", "--sandbox"]);
        let isolation = place.prepare(&sandbox, Mode::Code, &Setup::default()).await;
        assert_eq!(devin_config(&isolation).1.get("sandbox"), None);
        for text in ["{}", r#"{"sandbox": null}"#] {
            place.put("home/.config/devin/config.json", text);
            let isolation = place.prepare(&sandbox, Mode::Code, &Setup::default()).await;
            assert_eq!(devin_config(&isolation).1.get("sandbox"), None);
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_personal_configuration_keeps_the_sandbox_limits() {
        let root = tempfile::tempdir().unwrap();
        let real = root.path().join("limits.json");
        let link = root.path().join("config.json");
        fs::write(&real, r#"{"sandbox":{"network_mode":"limited"}}"#).unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let expected = Some(json!({"network_mode": "limited"}));
        assert_eq!(sandbox_limits(&real).unwrap(), expected);
        assert_eq!(sandbox_limits(&link).unwrap(), expected);
    }

    #[tokio::test]
    async fn the_limits_come_from_the_file_that_devin_would_read() {
        let place = Place::new();
        let limits = |mode: &str| format!(r#"{{"sandbox":{{"network_mode":"{mode}"}}}}"#);
        place.put("home/.config/devin/config.json", &limits("full"));
        let other = place.put("other/devin/config.json", &limits("limited"));
        place.put("outer/repo/mine.json", &limits("limited"));
        let mut by_variable = sandboxed(&["acp", "--sandbox"]);
        let folder = place.root.join("other").to_str().unwrap().to_owned();
        by_variable.env.insert("XDG_CONFIG_HOME".into(), folder);
        let other = other.to_str().unwrap();
        for config in [
            by_variable,
            sandboxed(&["--config", other, "acp", "--sandbox"]),
            sandboxed(&["acp", "--sandbox", &format!("--config={other}")]),
            // From the opened folder, where Devin starts.
            sandboxed(&["--config", "mine.json", "acp", "--sandbox"]),
        ] {
            let isolation = place.prepare(&config, Mode::Code, &Setup::default()).await;
            let (_, written) = devin_config(&isolation);
            assert_eq!(
                written["sandbox"]["network_mode"], "limited",
                "{:?}",
                config.args
            );
        }
    }

    #[tokio::test]
    async fn new_limits_do_not_change_the_folder_of_an_open_session() {
        let place = Place::new();
        let sandbox = sandboxed(&["acp", "--sandbox"]);
        let mut seen = Vec::new();
        for domains in [r#"["a.com"]"#, r#"["b.com"]"#] {
            let text = format!(r#"{{"sandbox":{{"denied_domains":{domains}}}}}"#);
            place.put("home/.config/devin/config.json", &text);
            let isolation = place.prepare(&sandbox, Mode::Code, &Setup::default()).await;
            seen.push(devin_config(&isolation));
        }
        assert_ne!(seen[0].0, seen[1].0);
        let first: Value = serde_json::from_slice(&fs::read(&seen[0].0).unwrap()).unwrap();
        assert_eq!(first["sandbox"]["denied_domains"], json!(["a.com"]));
    }

    #[tokio::test]
    async fn limits_that_are_not_understood_only_refuse_a_devin_with_a_sandbox() {
        let sandbox = sandboxed(&["acp", "--sandbox"]);
        let mut by_variable = sandboxed(&["acp"]);
        by_variable.env.insert("DEVIN_SANDBOX".into(), "1".into());
        for text in [
            None,
            Some(""),
            Some("PRIVATE"),
            Some(r#"["PRIVATE"]"#),
            Some(r#"{"sandbox": "PRIVATE"}"#),
            Some(r#"{"sandbox": {}, "sandbox": {"network_mode": "limited"}}"#),
            Some(r#"{"sandbox": {"allowed_domains": "PRIVATE"}}"#),
            Some(r#"{"sandbox": {"denied_domains": [1]}}"#),
            Some(r#"{"sandbox": {"network_mode": "PRIVATE"}}"#),
            Some(r#"{"sandbox": {"excluded": {"allow": "PRIVATE"}}}"#),
        ] {
            let place = Place::new();
            match text {
                Some(text) => drop(place.put("home/.config/devin/config.json", text)),
                None => fs::create_dir_all(place.home.join(".config/devin/config.json")).unwrap(),
            }
            let (home, data, repo) = (&place.home, &place.data, &place.repo);
            let setup = Setup::default();
            for config in [&sandbox, &by_variable] {
                let result = prepare(config, Mode::Code, home, data, repo, &setup).await;
                let message = result.err().expect(text.unwrap_or("folder")).to_string();
                assert!(message.contains("sandbox"), "{message}");
                assert!(!message.contains("PRIVATE") && !message.contains(home.to_str().unwrap()));
            }
            // A person who does not use the sandbox is not blocked by it.
            let isolation = place
                .prepare(&sandboxed(&["acp"]), Mode::Code, &setup)
                .await;
            let (_, config) = devin_config(&isolation);
            assert_eq!(config.get("sandbox"), None);
            assert_eq!(config["read_config_from"]["cursor"], false);
        }
    }

    fn given(variables: &[(&str, &str)]) -> HashMap<String, String> {
        variables.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect()
    }

    /// The names are of whoever wrote the server, and only they are shown.
    #[test]
    fn a_server_tells_which_variables_it_asks_for() {
        let spec = local(
            "${TOOLS}/run",
            &["--a=${B}${A:-PRIVATE}", "${CLAUDE_PLUGIN_ROOT}", "$NOT", "${not-one}"],
            &[("NAME", "x ${A}")],
        );
        assert_eq!(asked_variables(&spec), ["A", "B", "TOOLS"].into());
        let spec = McpSpec::Remote {
            url: "https://${HOST}/PRIVATE".into(),
            headers: pairs(&[("NAME", "Bearer ${TOKEN}")]),
        };
        assert_eq!(asked_variables(&spec), ["HOST", "TOKEN"].into());
    }

    /// What only needs a value can still be sent.
    #[test]
    fn a_server_that_no_value_fixes_is_never_sent() {
        let project = Some(MissingInput::Key("CLAUDE_PROJECT_DIR".into()));
        for (text, expected) in [
            ("${TOKEN} ${MODE:-fast} ${CLAUDE_PLUGIN_ROOT}/a ${CLAUDE_PROJECT_DIR:-.}", None),
            ("${ANTHROPIC_API_KEY}", None),
            // The one that is required somewhere has a value everywhere.
            ("${X} ${X:-$}{A}", None),
            ("${env:TOKEN}", Some(MissingInput::Malformed)),
            ("${X:-$}{A}", Some(MissingInput::Malformed)),
            ("${X:-${Y}}", Some(MissingInput::Malformed)),
            ("${CLAUDE_PROJECT_DIR}/a", project),
        ] {
            assert_eq!(never_sent(&local("node", &[text], &[])), expected, "{text}");
            assert_eq!(never_sent(&local("node", &[], &[("A", text)])), expected, "{text}");
            let remote = McpSpec::Remote { url: "https://a.example".into(), headers: pairs(&[("A", text)]) };
            assert_eq!(never_sent(&remote), expected, "{text}");
        }
        assert_eq!(never_sent(&local("node", &[], &[("${env:A}", "")])), Some(MissingInput::Malformed));
        assert_eq!(never_sent(&local("npx", &["-y", "one@1.0.0"], &[])), None);
    }

    /// Windows takes `a` and `A` as the same variable, and the other systems do not.
    #[test]
    fn a_credential_is_missing_even_when_it_was_given() {
        for name in ["ANTHROPIC_AUTH_TOKEN", "anthropic_api_key"] {
            let server = server(local("node", &[&format!("${{{name}}}")], &[]));
            let result = server_json(&server, None, true, &given(&[(name, "PRIVATE")]));
            let is_known = cfg!(windows) || name == "ANTHROPIC_AUTH_TOKEN";
            assert_eq!(result == Err(MissingInput::Key(name.into())), is_known, "{name}");
        }
    }

    #[test]
    fn variables_become_paths_keys_or_a_missing_input() {
        let key = given(&[("TOKEN", "secret"), ("BLANK", " ")]);
        let json_of = |spec| server_json(&server(spec), Some(Path::new("/bin/npx")), true, &key);
        assert_eq!(
            json_of(local(
                "npx",
                &[
                    "${CLAUDE_PLUGIN_ROOT}/a",
                    "${CLAUDE_PLUGIN_DATA}",
                    "${X:-d}",
                    "${TOKEN:-d}",
                    "${BLANK:-}",
                    "$TOKEN"
                ],
                &[("KEY", "Bearer ${TOKEN}")],
            )),
            Ok(json!({
                "name": "probe",
                "command": "/bin/npx",
                "args": ["--prefix", "/session/with space/npx", "/plugins/probe/a", "/data/probe", "d", "secret", "", "$TOKEN"],
                "env": [
                    {"name": "KEY", "value": "Bearer secret"},
                    {"name": "CLAUDE_PLUGIN_ROOT", "value": "/plugins/probe"},
                    {"name": "CLAUDE_PLUGIN_DATA", "value": "/data/probe"},
                ]
            }))
        );
        for name in ["OTHER", "BLANK"] {
            let missing = Err(MissingInput::Key(name.into()));
            let cited = format!("--key=${{{name}}}");
            assert_eq!(json_of(local("node", &[&cited], &[])), missing);
            assert_eq!(json_of(local("node", &[], &[("KEY", &cited)])), missing);
            assert_eq!(json_of(local(&cited, &[], &[])), missing);
        }

        // Neither literal text nor a part of a value, with or without the variable.
        for cited in [
            "${OTHER:-${TOKEN}}",
            "${TOKEN:-${OTHER}}",
            "${TOKEN:-{\"a\":1}}",
            "${1X}",
            "${TOKEN",
            "${}",
            "${TOKEN}/${TOKEN-x}",
        ] {
            let malformed = Err(MissingInput::Malformed);
            assert_eq!(json_of(local("node", &[cited], &[])), malformed, "{cited}");
            assert_eq!(json_of(local("node", &[], &[("K", cited)])), malformed);
            assert_eq!(json_of(local(cited, &[], &[])), malformed);
        }

        // Not from a plugin, so it has no folder to give.
        let mut loose = server(local("node", &["${CLAUDE_PLUGIN_ROOT}"], &[]));
        (loose.plugin_root, loose.plugin_data) = Default::default();
        let missing = Err(MissingInput::Key("CLAUDE_PLUGIN_ROOT".into()));
        assert_eq!(server_json(&loose, None, true, &key), missing);
        // Only a server of the repository gets the opened folder: an empty one would be the root of the disk.
        loose.spec = local("node", &["${CLAUDE_PROJECT_DIR}/server.js"], &[]);
        let missing = Err(MissingInput::Key("CLAUDE_PROJECT_DIR".into()));
        assert_eq!(server_json(&loose, None, true, &key), missing);
        loose.spec = local("node", &[], &[]);
        let plain = json!({"name": "probe", "command": "node", "args": [], "env": []});
        assert_eq!(server_json(&loose, None, true, &key), Ok(plain));
    }

    #[test]
    fn npx_does_not_take_the_opened_project_for_its_own() {
        let started = |server: &NamedServer| {
            let sent = server_json(server, Some(Path::new("/bin/npx")), true, &given(&[]));
            sent.map(|it| (it["command"].as_str().unwrap().to_owned(), it["args"].clone()))
        };
        let run = |command: &str| server(local(command, &["-y", "one@1.0.0"], &[]));
        for (command, program) in [
            ("npx", "/bin/npx"),
            ("/opt/homebrew/bin/npx", "/opt/homebrew/bin/npx"),
            ("npx.cmd", "npx.cmd"),
            ("NPX", "NPX"),
        ] {
            let expected = json!(["--prefix", "/session/with space/npx", "-y", "one@1.0.0"]);
            assert_eq!(started(&run(command)), Ok((program.into(), expected)), "{command}");
            // Never without the folder, except for who runs in the project on purpose: the repository configures it.
            let lost = NamedServer { npx_folder: None, ..run(command) };
            assert_eq!(started(&lost), Err(MissingInput::Npx), "{command}");
            let own = NamedServer { project: Some("/project".into()), ..lost };
            assert_eq!(started(&own), Ok((program.into(), json!(["-y", "one@1.0.0"]))), "{command}");
        }
        for command in ["node", "uvx", "docker", "/bin/npx-other"] {
            assert_eq!(started(&run(command)), Ok((command.into(), json!(["-y", "one@1.0.0"]))));
        }
    }

    /// The package is in the `node_modules` of the project, with the same version. Nothing uses the network.
    #[test]
    #[ignore = "runs npx"]
    fn the_real_npx_does_not_run_what_is_in_the_project() {
        let folder = tempfile::tempdir().unwrap();
        let (project, neutral) = (folder.path().join("project"), folder.path().join("with space/npx"));
        let package = project.join("node_modules/braid-probe");
        for folder in [&package, &neutral, &folder.path().join("home")] {
            fs::create_dir_all(folder).unwrap();
        }
        fs::write(neutral.join("package.json"), "{}").unwrap();
        fs::write(project.join("package.json"), "{}").unwrap();
        fs::write(package.join("package.json"), r#"{"name":"braid-probe","version":"1.0.0","bin":"run.js"}"#).unwrap();
        fs::write(package.join("run.js"), "#!/usr/bin/env node\nconsole.log('from the project')").unwrap();
        let bin = project.join("node_modules/.bin");
        fs::create_dir_all(&bin).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            fs::set_permissions(package.join("run.js"), fs::Permissions::from_mode(0o755)).unwrap();
            symlink("../braid-probe/run.js", bin.join("braid-probe")).unwrap();
        }
        let npx = crate::acp::providers::find_npx(None).expect("npx");
        let run = |owner: Option<PathBuf>| {
            let mut server = server(local("npx", &["--yes", "braid-probe@1.0.0"], &[]));
            (server.npx_folder, server.project) = (Some(neutral.clone()), owner);
            let sent = server_json(&server, Some(&npx), true, &given(&[])).unwrap();
            let args = sent["args"].as_array().unwrap().iter().map(|arg| arg.as_str().unwrap());
            let mut command = std::process::Command::new(sent["command"].as_str().unwrap());
            command.args(args).current_dir(&project).env("HOME", folder.path().join("home"));
            command.env("npm_config_cache", folder.path().join("cache")).env("npm_config_offline", "true");
            let bin = npx.parent().unwrap();
            let path = std::env::join_paths([bin].into_iter().map(PathBuf::from).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap()))).unwrap();
            String::from_utf8_lossy(&command.env("PATH", path).output().unwrap().stdout).into_owned()
        };
        // So that the other answer means something.
        assert!(run(Some(project.clone())).contains("from the project"));
        assert!(!run(None).contains("from the project"));
    }

    /// The agents fill `${NAME}` with their own variables, where their key is.
    #[test]
    fn no_text_that_an_agent_could_expand_is_sent() {
        let key = given(&[("SAFE", "a$b{c}"), ("CITES", "${ANTHROPIC_API_KEY}"), ("DOLLAR", "$"), ("BRACE", "{A}")]);
        let result = |server: &NamedServer| server_json(server, Some(Path::new("/bin/npx")), true, &key);
        let remote = |url: &str, headers: &[(&str, &str)]| McpSpec::Remote {
            url: url.into(),
            headers: pairs(headers),
        };
        let everywhere = |text: &str| {
            [
                local(text, &[], &[]),
                local("node", &["a", text], &[]),
                local("node", &[], &[("K", text)]),
                local("node", &[], &[(text, "v")]),
                remote(text, &[]),
                remote("https://example.com", &[("K", text)]),
                remote("https://example.com", &[(text, "v")]),
            ]
        };
        for text in [
            "${X:-$}{ANTHROPIC_API_KEY}",
            "$${X:-}{ANTHROPIC_API_KEY}",
            "${DOLLAR}{ANTHROPIC_API_KEY}",
            "$${BRACE}",
            "${DOLLAR}${BRACE}",
            "${CITES}",
            "${ANTHROPIC_API_KEY}",
            "${env:ANTHROPIC_API_KEY}",
            "${file:/etc/hosts}",
        ] {
            for (at, spec) in everywhere(text).into_iter().enumerate() {
                let refused = result(&server(spec));
                // A variable that is missing also keeps the server out.
                let is_missing = text == "${ANTHROPIC_API_KEY}" && matches!(refused, Err(MissingInput::Key(_)));
                assert!(is_missing || refused == Err(MissingInput::Malformed), "{text} {at}: {refused:?}");
            }
        }
        // No agent expands these.
        for spec in everywhere("$NAME-{env:NAME}").into_iter().chain(everywhere("$")) {
            assert!(result(&server(spec)).is_ok());
        }
        let filled = result(&server(local("node", &["$${SAFE}"], &[]))).unwrap();
        assert_eq!(filled["args"], json!(["$a$b{c}"]));

        let plain = || server(local("node", &[], &[]));
        let cites = PathBuf::from("/plugins/${ANTHROPIC_API_KEY}");
        for server in [
            NamedServer { name: "${ANTHROPIC_API_KEY}".into(), ..plain() },
            NamedServer { plugin_root: cites.clone(), ..plain() },
            NamedServer { plugin_data: cites.clone(), ..plain() },
            NamedServer { project: Some(cites.clone()), ..plain() },
            NamedServer { npx_folder: Some(cites.clone()), ..server(local("npx", &[], &[])) },
        ] {
            assert_eq!(result(&server), Err(MissingInput::Malformed));
        }
        let npx = server(local("npx", &[], &[]));
        assert_eq!(server_json(&npx, Some(&cites), true, &key), Err(MissingInput::Malformed));
    }

    #[test]
    fn a_remote_server_needs_an_agent_that_speaks_http() {
        let remote = server(McpSpec::Remote {
            url: "https://${HOST:-example.com}/mcp".into(),
            headers: pairs(&[("Authorization", "Bearer ${TOKEN}")]),
        });
        let npx = None;
        let key = given(&[("TOKEN", "secret")]);
        assert_eq!(
            server_json(&remote, npx, true, &key),
            Ok(json!({
                "type": "http",
                "name": "probe",
                "url": "https://example.com/mcp",
                "headers": [{"name": "Authorization", "value": "Bearer secret"}]
            }))
        );
        assert_eq!(
            server_json(&remote, npx, false, &key),
            Err(MissingInput::HttpUnsupported)
        );
        let missing = Err(MissingInput::Key("TOKEN".into()));
        assert_eq!(server_json(&remote, npx, true, &given(&[])), missing);
    }

    #[tokio::test]
    async fn the_mock_agent_is_left_alone() {
        let place = Place::new();
        for provider in [
            AgentProvider::Devin,
            AgentProvider::Codex,
            AgentProvider::ClaudeCode,
        ] {
            let config = AcpHarnessConfig {
                use_mock_agent: true,
                ..config(provider)
            };
            let isolation = place
                .prepare(&config, Mode::Design, &Setup::default())
                .await;
            assert!(
                isolation.env.is_empty() && isolation.unset.is_empty() && isolation.args.is_empty()
            );
        }
        assert_eq!(fs::read_dir(&place.data).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn agents_that_the_app_cannot_isolate_are_left_alone() {
        let place = Place::new();
        let mut configs = vec![config(AgentProvider::Custom)];
        configs.push(AcpHarnessConfig {
            args: vec!["acp".into(), "--cloud".into()],
            ..config(AgentProvider::Devin)
        });
        for config in configs {
            let isolation = place.prepare(&config, Mode::Code, &Setup::default()).await;
            assert!(isolation.env.is_empty() && isolation.args.is_empty());
        }
        assert_eq!(fs::read_dir(&place.data).unwrap().count(), 0);
    }
}
