//! Async Tokio Agent Client Protocol (ACP v1) JSON-RPC 2.0 Client over `stdio`.
//!
//! Spawns `devin acp` (or any ACP-compatible agent binary, or Braid's built-in `--acp-mock-agent`)
//! as a child process, performs `initialize` -> `session/new` (attaching Braid's embedded MCP
//! server), streams `session/update` notifications to the Tauri UI, and handles bidirectional
//! Agent -> Client requests (`session/request_permission`, `fs/read_text_file`, `fs/write_text_file`).

use crate::acp::protocol::{
    sent_server, AcpHarnessConfig, AcpSessionInfo, AcpUiEvent, AgentProvider, JsonRpcOutgoing,
    JsonRpcResponseOut, PermissionOption,
};
use crate::design_systems::plugins::{Key, NamedServer, SessionFolder, Setup};
use crate::error::{AppError, AppResult};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::{mpsc, oneshot, watch};

pub type EventEmitter = Arc<dyn Fn(AcpUiEvent) + Send + Sync>;

use super::config_store::AdapterTrustStore;
use super::details::{self, Change, SessionDetails};
use super::devin_repository;
use super::failure::{self, Failure};
use super::files::{folded_name, read_scoped_file, scoped_path};
use super::inventory::{self, Inventory};
use super::isolation::{self, CodexStart, Isolation, MissingInput};
pub(crate) use super::files::write_scoped_file;
use super::process::{AgentProcess, Process};
use super::providers::{
    accepted, auth_login_hint, display_name, enforces_manual_write_guard, is_local_devin,
    resolve_launch, runs_devin_repository, target_acp_mode, uses_codex_key, ResolvedLaunch,
};
use super::images::{self, Image};
use super::question::{self, Field};
use super::resume::{self, Resume};
use super::turn::Mode;

#[derive(Default)]
struct ToolCall {
    title: Option<String>,
    kind: Option<String>,
    status: String,
    edits_files: bool,
    input: Option<PermissionInput>,
}

// Never cache the original arguments, environment or file contents.
#[derive(Clone)]
struct PermissionInput {
    description: String,
    full_command: Option<String>,
    full_function: Option<String>,
}

const PERMISSION_INPUT_LIMIT: usize = 4096;
const COMMAND_LIMIT: usize = 256 * 1024;

static SECRET: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(
        r#"(?i)bearer\s+|(?:token|secret|api[_-]?key|password|credential|authorization|cookie|headers?|env)["']?\s*[:=]|-----BEGIN [^\n]*PRIVATE KEY|://[^/\s:@]+:[^/\s@]+@"#,
    ).unwrap()
});

fn contains_secret(text: &str) -> bool {
    SECRET.is_match(text)
}

/// A name that the agent gives, up to the first credential. Claude Code names a call with the whole command.
fn public_name(name: &str) -> String {
    let Some(found) = SECRET.find(name) else {
        return name.to_owned();
    };
    // In an address, the match already has the password.
    let end = if found.as_str().starts_with(':') {
        found.start()
    } else {
        found.end()
    };
    format!("{}[oculto]", &name[..end])
}

fn env_file(fields: &serde_json::Map<String, Value>) -> bool {
    ["file_path", "path"].iter().any(|key| {
        fields
            .get(*key)
            .and_then(Value::as_str)
            .and_then(|path| path.rsplit(['/', '\\']).next())
            .map(folded_name)
            .is_some_and(|name| name == ".ENV" || name.starts_with(".ENV."))
    })
}

fn private_argument(name: &str) -> bool {
    let name = name.to_ascii_lowercase().replace([' ', '-', '_', '.'], "");
    matches!(name.as_str(), "auth" | "key" | "keys" | "passwd")
        || name.starts_with("env")
        || name.ends_with("token")
        || [
            "header",
            "cookie",
            "secret",
            "password",
            "passphrase",
            "apikey",
            "accesskey",
            "privatekey",
            "credential",
            "authorization",
            "bearer",
        ]
        .iter()
        .any(|key| name.contains(key))
}

fn permission_input(input: &Value) -> Option<PermissionInput> {
    // Bound the traversal as well as the displayed text. ACP inputs can contain
    // whole files, image data, nested MCP arguments, or environment maps.
    fn project(input: &Value, depth: usize, left: &mut usize) -> Value {
        if depth == 0 || *left < 64 {
            return json!("…");
        }
        *left -= 16;
        match input {
            Value::Object(fields) => {
                let env_file = env_file(fields);
                let mut result = serde_json::Map::new();
                for (name, value) in fields {
                    if name.len() > 96 || *left < 64 + name.len() * 6 {
                        result.insert("…".into(), json!(true));
                        break;
                    }
                    *left -= 16 + name.len() * 6;
                    let arg = if private_argument(name)
                        || (env_file && !matches!(name.as_str(), "file_path" | "path"))
                    {
                        json!("[oculto]")
                    } else {
                        project(value, depth - 1, left)
                    };
                    result.insert(name.clone(), arg);
                }
                Value::Object(result)
            }
            Value::Array(items) => {
                let mut result = Vec::new();
                for value in items {
                    if *left < 64 || depth == 1 {
                        result.push(json!("…"));
                        break;
                    }
                    result.push(project(value, depth - 1, left));
                }
                Value::Array(result)
            }
            Value::String(text) => {
                let mut preview: String = text.chars().take(768).collect();
                if contains_secret(&preview) {
                    return json!("[oculto]");
                }
                if preview.len() < text.len() {
                    preview.push('…');
                }
                let size = serde_json::to_string(&preview).unwrap().len();
                if size > *left {
                    return json!("…");
                }
                *left -= size;
                Value::String(preview)
            }
            _ => {
                *left -= 32;
                input.clone()
            }
        }
    }

    if input.is_null() {
        return None;
    }
    let mut left = PERMISSION_INPUT_LIMIT - 128;
    let mut projected = project(input, 5, &mut left);
    // Only top-level executable text is eligible. Check beyond the preview boundary
    // before retaining anything, even if the preview budget ran out earlier.
    let full_command = if !input["command"].is_null() {
        expand_command(&mut projected, input, "command", "comando")
    } else {
        expand_command(&mut projected, input, "cmd", "comando")
    };
    let full_function = expand_string(&mut projected, input, "function", "função");
    let pretty = serde_json::to_string_pretty(&projected).ok()?;
    let description = if pretty.len() <= PERMISSION_INPUT_LIMIT {
        pretty
    } else {
        projected.to_string()
    };
    Some(PermissionInput {
        description,
        full_command,
        full_function,
    })
}

fn expand_string(projected: &mut Value, input: &Value, field: &str, label: &str) -> Option<String> {
    let text = input[field].as_str()?;
    if input.as_object().is_some_and(env_file) {
        projected[field] = json!("[oculto]");
    } else if text.len() > COMMAND_LIMIT {
        projected[field] = json!(format!("[{label} acima de 256 KiB]"));
    } else if contains_secret(text) {
        projected[field] = json!("[oculto]");
    } else if projected[field].as_str() != Some(text) {
        return Some(text.to_owned());
    }
    None
}

fn format_command_array(items: &[Value]) -> Option<Result<String, ()>> {
    if items.is_empty() {
        return None;
    }
    let mut joined = String::new();
    for (idx, item) in items.iter().enumerate() {
        let arg = item.as_str()?;
        if idx > 0 {
            joined.push(' ');
        }
        let needs_quotes = arg.is_empty()
            || arg.chars().any(|c| {
                c.is_whitespace()
                    || matches!(
                        c,
                        '\'' | '"' | '\\' | '$' | '`' | ';' | '&' | '|' | '<' | '>' | '(' | ')'
                    )
            });
        if needs_quotes {
            let escaped = arg.replace('\'', "'\\''");
            joined.push('\'');
            joined.push_str(&escaped);
            joined.push('\'');
        } else {
            joined.push_str(arg);
        }
        if joined.len() > COMMAND_LIMIT {
            return Some(Err(()));
        }
    }
    Some(Ok(joined))
}

fn expand_command(projected: &mut Value, input: &Value, field: &str, label: &str) -> Option<String> {
    match &input[field] {
        Value::String(text) => {
            if input.as_object().is_some_and(env_file) {
                projected[field] = json!("[oculto]");
            } else if text.len() > COMMAND_LIMIT {
                projected[field] = json!(format!("[{label} acima de 256 KiB]"));
            } else if contains_secret(text) {
                projected[field] = json!("[oculto]");
            } else if projected[field].as_str() != Some(text.as_str()) {
                return Some(text.clone());
            }
            None
        }
        Value::Array(items) => {
            let formatted = format_command_array(items)?;
            if input.as_object().is_some_and(env_file) {
                projected[field] = json!("[oculto]");
                return None;
            }
            match formatted {
                Err(()) => {
                    projected[field] = json!(format!("[{label} acima de 256 KiB]"));
                    None
                }
                Ok(text) if contains_secret(&text) => {
                    projected[field] = json!("[oculto]");
                    None
                }
                Ok(text) => {
                    let array_truncated = projected[field].as_array().is_none_or(|proj| {
                        proj.len() != items.len()
                            || proj
                                .iter()
                                .zip(items.iter())
                                .any(|(p, orig)| p.as_str() != orig.as_str())
                    });
                    if array_truncated || text.len() > 768 {
                        Some(text)
                    } else {
                        None
                    }
                }
            }
        }
        _ => None,
    }
}

fn is_devtools_evaluate_script(title: &str) -> bool {
    let trimmed = title.trim();
    trimmed == "evaluate_script"
        || (trimmed.contains("evaluate_script")
            && (trimmed.contains("chrome-devtools") || trimmed.contains("chrome_devtools")))
}

/// Characters of the shortest value that is hidden.
const MIN_SECRET: usize = 4;

/// What an error of the agent never shows. A key of the vault is here whatever the name of its variable is.
fn secrets(config: &AcpHarnessConfig, servers: &[NamedServer]) -> Vec<String> {
    let secret = |name: &str| {
        let name = name.to_uppercase();
        ["KEY", "TOKEN", "SECRET", "PASSWORD"]
            .iter()
            .any(|part| name.contains(part))
    };
    let given = config.env.iter().filter(|(name, _)| secret(name));
    let keys = servers.iter().flat_map(|server| server.keys.values()).filter_map(|key| match key {
        Key::Value(value) => Some(value),
        _ => None,
    });
    let all = given.map(|(_, value)| value).chain(keys);
    let mut values: Vec<_> = all.map(|value| value.trim().to_owned()).collect();
    // A short one is in too many words, and hiding it would tell the value.
    values.retain(|value| value.chars().count() >= MIN_SECRET);
    values.sort_by_key(|value| std::cmp::Reverse(value.len()));
    values
}

fn is_auth_error(error: &Value, message: &str) -> bool {
    if error["authRequired"].as_bool() == Some(true)
        || error["data"]["authRequired"].as_bool() == Some(true)
    {
        return true;
    }
    let lower = message.to_lowercase();
    if [
        "unauthenticated",
        "unauthorized",
        "authentication",
        "not logged in",
        "login required",
        "sign in",
        "api key",
        "api_key",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
    {
        return true;
    }
    lower
        .split(|c: char| !c.is_alphanumeric())
        .any(|word| matches!(word, "auth" | "login"))
}

const BRAID_STARTUP: &str = "mcp__braid__startup";
const DEVTOOLS_STARTUP: &str = "mcp__chrome-devtools__startup";

fn is_mcp_startup_title(title: &str, starting: &[String]) -> bool {
    matches!(title, BRAID_STARTUP | DEVTOOLS_STARTUP)
        || title
            .strip_prefix("mcp__")
            .and_then(|title| title.strip_suffix("__startup"))
            .is_some_and(|name| starting.iter().any(|id| id == name))
}

const ANSWER_TAIL: usize = 8 * 1024;

#[derive(Default)]
struct Turn {
    /// The one of its request to the agent.
    id: u64,
    cancelled: bool,
    /// The last update was reasoning. The interface is told when it starts, not at every piece.
    thinking: bool,
    design_only: bool,
    /// The agent did something, so it read the request.
    answered: bool,
    /// The ones that went with the request, to go again if it fails unanswered.
    instructions: Option<String>,
    files: BTreeSet<String>,
    tools: HashMap<String, ToolCall>,
    /// The end of the answer, for the commit of a task. Never logged or saved.
    answer: String,
    /// The message of the last text, and whether a tool was called since, to tell messages apart.
    message_id: Option<String>,
    after_tool: bool,
}

impl Turn {
    fn record(&mut self, update: &Value) {
        self.after_tool |= update["sessionUpdate"] == "tool_call";
        if update["sessionUpdate"] == "agent_message_chunk" {
            let text = update["content"]["text"].as_str().unwrap_or_default();
            if text.is_empty() {
                return;
            }
            let id = update["messageId"].as_str();
            let new_message = match (self.message_id.as_deref(), id) {
                (Some(last), Some(id)) => last != id,
                _ => self.after_tool,
            };
            // Glued to the last message, a block that opens this one would not be read.
            if new_message
                && !self.answer.is_empty()
                && !self.answer.ends_with('\n')
                && !text.starts_with('\n')
            {
                self.answer.push('\n');
            }
            (self.message_id, self.after_tool) = (id.map(str::to_owned), false);
            self.answer.push_str(text);
            let mut cut = self.answer.len().saturating_sub(ANSWER_TAIL);
            while !self.answer.is_char_boundary(cut) {
                cut += 1;
            }
            self.answer.drain(..cut);
            return;
        }
        if !matches!(
            update["sessionUpdate"].as_str(),
            None | Some("tool_call" | "tool_call_update")
        ) {
            return;
        }
        let Some(id) = update["toolCallId"].as_str() else {
            return;
        };
        let call = self.tools.entry(id.to_owned()).or_default();
        if let Some(kind) = update["kind"].as_str() {
            call.kind = Some(kind.to_owned());
            call.edits_files = matches!(kind, "edit" | "delete" | "move");
        }
        if update["locations"]
            .as_array()
            .is_some_and(|locations| !locations.is_empty())
            && !matches!(call.kind.as_deref(), Some("read" | "search" | "fetch"))
        {
            call.edits_files = true;
        }
        if let Some(status) = update["status"].as_str() {
            call.status = status.to_owned();
        }
        if let Some(title) = update["title"].as_str().filter(|t| !t.trim().is_empty()) {
            call.title = Some(title.to_owned());
        }
        if matches!(call.status.as_str(), "completed" | "failed" | "cancelled") {
            call.input = None;
        } else if let Some(input) = permission_input(&update["rawInput"]) {
            call.input = Some(input);
        }
    }

    // Devin may send only the call ID when requesting permission, even for
    // multiple concurrent calls. Never guess from the most recent tool.
    fn permission_title<'a>(&'a self, tool: &'a Value) -> Option<&'a str> {
        tool["title"]
            .as_str()
            .filter(|t| !t.trim().is_empty())
            .or_else(|| {
                self.tools
                    .get(tool["toolCallId"].as_str()?)?
                    .title
                    .as_deref()
            })
    }

    fn summary(&self) -> Value {
        json!({
            "filesWritten": self.files,
            "changedFiles": !self.files.is_empty() || self.tools.values().any(|call| call.edits_files && call.status == "completed"),
            "completedTools": self.tools.values().filter(|call| call.status == "completed").count(),
            "failedTools": self.tools.values().filter(|call| call.status == "failed").count()
        })
    }
}

struct Permission {
    rpc_id: Value,
    options: Vec<PermissionOption>,
    write: Option<(String, String)>,
    /// What `UNTIL_RECONNECTION` allows, and the single answer that the agent gets for it.
    lasting: Option<(Allowed, String)>,
}

/// The tool and, for a command, everything that it runs with.
type Allowed = (String, Value);

/// An option of Braid, kept in `State::allowed`.
const UNTIL_RECONNECTION: &str = "braid-until-reconnection";

/// The tools whose lasting options of Claude Code stay as they are: they only change its session.
const SESSION_ONLY: [&str; 4] = ["Read", "Glob", "Grep", "ExitPlanMode"];

/// What can be allowed until the next connection, with the words for it: this same command, a tool of an MCP or the
/// edits in the open folder.
fn allowed_by(cwd: &Path, tool: &Value) -> Option<(Allowed, &'static str)> {
    let (name, input) = (tool["name"].as_str()?, &tool["rawInput"]);
    match name {
        "Bash" | "PowerShell" if input["command"].is_string() => {
            let mut input = input.clone();
            // A text of the model, different each time.
            input.as_object_mut()?.remove("description");
            Some(((name.into(), input), "por este comando"))
        }
        "Edit" | "Write" | "NotebookEdit" => {
            let path = input["file_path"].as_str();
            let path = path.or_else(|| input["notebook_path"].as_str())?;
            // Not outside, nor in what configures the agents or Git.
            scoped_path(cwd, path).ok()?;
            let edits = ("Edit".into(), Value::Null);
            Some((edits, "para editar arquivos desta pasta"))
        }
        _ if name.starts_with("mcp__") => Some(((name.into(), Value::Null), "por esta ferramenta")),
        _ => None,
    }
}

/// Why a request to the agent had no result.
enum Refusal {
    /// The connection ended, and this tells why.
    Closed(String),
    /// What the agent answered, and whether it did something before.
    Agent { error: Value, answered: bool },
}

/// The code is the one of the protocol, when the agent answered.
struct Refused {
    code: Option<i64>,
    error: AppError,
}

impl From<AppError> for Refused {
    fn from(error: AppError) -> Self {
        Self { code: None, error }
    }
}

impl From<Refused> for AppError {
    fn from(refused: Refused) -> Self {
        refused.error
    }
}

#[derive(Default)]
struct State {
    child: Option<AgentProcess>,
    info: AcpSessionInfo,
    review_only: bool,
    isolation: Arc<Isolation>,
    /// What the agent reads from the items during the session.
    folder: Option<Arc<SessionFolder>>,
    _packages: Vec<super::keyed::Installed>,
    /// Hash of what the repository makes Devin run, as the person accepted it.
    accepted_devin: Option<String>,
    /// For an agent that only reads them in a prompt. Gone after the first one that it reads.
    instructions: Option<String>,
    next_id: u64,
    // Devin sends commands and activated plugins before session/new resolves.
    early_updates: Vec<(String, Change)>,
    // Codex reports MCP startup failures as tool calls before session/new resolves.
    starting_servers: Vec<String>,
    early_mcp_failures: Vec<(String, String)>,
    early_tool_titles: HashMap<(String, String), String>,
    /// By the id of each request. Only one of them can be a `session/prompt`, the one of `turn`.
    pending: HashMap<u64, oneshot::Sender<Result<Value, Refusal>>>,
    permissions: HashMap<String, Permission>,
    /// The RPC and the fields of each question that waits for the person.
    questions: HashMap<String, (Value, Vec<Field>)>,
    /// What the person allowed until the next connection. Only in memory.
    allowed: Vec<Allowed>,
    turn: Option<Turn>,
    /// When the agent last said something.
    heard: Option<Instant>,
    called_tools: bool,
    /// What the agent runs for itself, such as the MCP servers: the processes from before its first tool. Any other
    /// one is work that it left running.
    own: HashSet<Process>,
    /// The session that Braid ended by itself, and that can come back.
    released: Option<String>,
}

/// How long an agent that nobody uses stays open. Each one takes more than 100 MB, and comes back in about 1 s.
const IDLE_LIMIT: Duration = Duration::from_secs(10 * 60);

struct Connection {
    state: Mutex<State>,
    cwd: PathBuf,
    provider: AgentProvider,
    area: Mode,
    target_mode: Option<&'static str>,
    manual_write_guard: bool,
    /// Codex without a key: the person can sign in from Braid.
    signs_in: bool,
    /// Values of the settings that an agent may repeat in an error, the longest first.
    secrets: Vec<String>,
    /// The one of `resume::key`. `None` for the simulator.
    resume_key: Option<String>,
    /// `None` closes the stdin, which tells the agent to end.
    stdin_tx: mpsc::UnboundedSender<Option<String>>,
    /// The end of the stderr, which can have variables, requests and tokens. Only `failure` reads it.
    stderr: Arc<Mutex<Vec<u8>>>,
    /// Turns true when nothing that the agent started is left.
    ended: watch::Receiver<bool>,
    /// Who prepares or finishes a request listens to it.
    cancellations: watch::Sender<()>,
    emit: EventEmitter,
}

#[derive(Default)]
pub(crate) struct SessionServers {
    pub snapshot: Option<PathBuf>,
    pub bridge: Option<(String, String)>,
    /// The Braid MCP server only. A normal Code session still writes files via ACP.
    pub read_only: bool,
    /// The entire connection, including delegated writes and permission callbacks.
    pub review_only: bool,
    pub devtools: Option<Value>,
    /// What the person needs to know about them, told when the session is open.
    pub notices: Vec<String>,
    /// What the person turned on for this project. `accepted` tells what the agent takes.
    pub setup: Setup,
    /// What starts the servers that come from npm. `None` when this computer does not have it.
    pub npx: Option<PathBuf>,
    /// Hash of the configuration of Devin in the repository that the person accepted for this connection.
    pub accepted_devin: Option<String>,
    /// The open folder is the copy of a task.
    pub task: bool,
    /// Somebody sees the questions of the agent, which waits for the answers.
    pub questions: bool,
    /// The session that the conversation had. Another one opens when it does not fit or is not there anymore.
    pub resume: Option<Resume>,
}

pub struct AcpClientManager {
    active: Mutex<Option<Arc<Connection>>>,
    /// The last agent that was closed, which can still be ending.
    ending: Mutex<Option<watch::Receiver<bool>>>,
    cancellations: watch::Sender<()>,
    idle_limit: Duration,
}

impl Default for AcpClientManager {
    fn default() -> Self {
        Self::with_idle_limit(IDLE_LIMIT)
    }
}

impl AcpClientManager {
    pub(crate) fn review_only(&self) -> bool {
        self.active
            .lock()
            .as_ref()
            .is_some_and(|c| c.state.lock().review_only)
    }

    pub(crate) fn with_idle_limit(idle_limit: Duration) -> Self {
        Self {
            active: Mutex::default(),
            ending: Mutex::default(),
            cancellations: watch::Sender::default(),
            idle_limit,
        }
    }

    fn connection(&self) -> AppResult<Arc<Connection>> {
        self.active
            .lock()
            .clone()
            .ok_or_else(|| AppError::Acp("Connect to an ACP agent first".into()))
    }

    pub async fn status(&self) -> AcpSessionInfo {
        self.active
            .lock()
            .as_ref()
            .map(|c| c.state.lock().info.clone())
            .unwrap_or_default()
    }

    /// Connect to `devin acp` (or mock agent), run `initialize` + `session/new`, and return session info.
    pub async fn connect(
        &self,
        config: AcpHarnessConfig,
        cwd: PathBuf,
        mcp_snapshot_path: Option<PathBuf>,
        mcp_bridge: Option<(String, String)>,
        emitter: EventEmitter,
    ) -> AppResult<AcpSessionInfo> {
        self.connect_with_servers(
            config,
            cwd,
            SessionServers {
                snapshot: mcp_snapshot_path,
                bridge: mcp_bridge,
                ..Default::default()
            },
            emitter,
        )
        .await
    }

    pub(crate) async fn connect_with_servers(
        &self,
        config: AcpHarnessConfig,
        cwd: PathBuf,
        servers: SessionServers,
        emitter: EventEmitter,
    ) -> AppResult<AcpSessionInfo> {
        let trust = AdapterTrustStore::default_store()?;
        self.connect_for_area(config, Mode::Code, cwd, servers, &trust, emitter)
            .await
    }

    pub(crate) async fn connect_for_area(
        &self,
        config: AcpHarnessConfig,
        area: Mode,
        cwd: PathBuf,
        mut servers: SessionServers,
        trust: &AdapterTrustStore,
        emitter: EventEmitter,
    ) -> AppResult<AcpSessionInfo> {
        let cwd = cwd.canonicalize()?;
        let provider = config.effective_provider();
        // Keep the original area for its client, folder and history. Only the provider policy changes.
        let policy = if servers.review_only {
            Mode::Design
        } else {
            area
        };
        let mut target_mode = target_acp_mode(&config, policy)?;
        if servers.review_only {
            servers.read_only = true;
            servers.devtools = None;
            if provider == AgentProvider::Devin && target_mode.is_some() {
                target_mode = Some("ask");
            }
        }
        let manual_write_guard = enforces_manual_write_guard(&config, policy);

        let current_exe = std::env::current_exe()
            .map_err(|e| AppError::Acp(format!("Cannot locate current executable path: {}", e)))?;

        let launch = resolve_launch(&config, policy, &current_exe, trust, &cwd)?;
        let has_codex_api_key = uses_codex_key(&config);
        let requested_model = if !launch.is_mock && provider != AgentProvider::Devin {
            config
                .model
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        } else {
            None
        };

        servers.setup = accepted(&config, policy, servers.setup);
        // A slow download must not consume the agent's handshake timeout.
        let packages = match &servers.setup.folder {
            Some(folder) => super::keyed::prepare(
                &mut servers.setup.servers, &cwd, &folder.store, servers.npx.as_deref(),
                &config.env, super::providers::EnvProbe::from_system,
            ).await,
            None => Vec::new(),
        };
        let resume_key = (!launch.is_mock).then(|| {
            let sent = &servers.setup.sent;
            resume::key(&config, &launch, area, servers.review_only, &cwd, servers.task, sent)
        });
        servers.resume = servers
            .resume
            .filter(|it| it.is_valid() && Some(&it.key) == resume_key.as_ref());
        let home = person_home(&config, trust);
        let mut isolation =
            isolation::prepare(&config, area, &home, trust.folder(), &cwd, &servers.setup).await?;
        // Dropped with the handshake, however it ends.
        let lock = isolation.take_lock();

        let mut command = agent_command(&config, &launch, &isolation, &cwd);
        let released = self.active.lock().as_ref().and_then(|old| {
            let mut state = old.state.lock();
            Some((state.released.take()?, std::mem::take(&mut state.allowed)))
        });
        // Two agents in the same folder would write over each other.
        self.disconnect().await;
        // The last thing before the process, because the repository can change until then.
        let accepted_devin = if runs_devin_repository(&config, &launch) {
            devin_repository::confirm(trust.folder(), &cwd, servers.accepted_devin.take()).await?
        } else {
            None
        };
        let mut child = command.spawn().map_err(|e| {
            AppError::Acp(format!(
                "Failed to spawn ACP harness '{}' ({}): {}. Tip: verify {} is installed or enable Mock ACP Harness in Settings.",
                launch.program,
                display_name(provider),
                e,
                display_name(provider),
            ))
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| AppError::Acp("Child process stdin unavailable".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::Acp("Child process stdout unavailable".into()))?;
        let stderr = child.stderr.take();

        let (stdin_tx, stdin_rx) = mpsc::unbounded_channel();
        let stdin_end = stdin_tx.clone();
        let child = AgentProcess::new(child, move || drop(stdin_end.send(None)));
        let ended = child.ended();
        let connection = Arc::new(Connection {
            state: Mutex::new(State {
                child: Some(child),
                review_only: servers.review_only,
                isolation: Arc::new(isolation),
                folder: servers.setup.folder.clone(),
                _packages: packages,
                accepted_devin,
                instructions: isolation::instructions(&servers.setup)
                    .filter(|_| is_local_devin(&config))
                    .map(str::to_owned),
                ..State::default()
            }),
            stdin_tx,
            cwd,
            provider,
            area,
            target_mode,
            manual_write_guard,
            signs_in: provider == AgentProvider::Codex && !launch.is_mock && !has_codex_api_key,
            secrets: secrets(&config, &servers.setup.servers),
            resume_key,
            stderr: Arc::default(),
            ended,
            cancellations: self.cancellations.clone(),
            emit: emitter,
        });
        if let Some(old) = self.active.lock().replace(connection.clone()) {
            old.close("ACP connection replaced");
        }

        // Weak references keep the child tied to the manager's lifetime, even on EOF.
        tokio::spawn(writer_loop(stdin, stdin_rx, Arc::downgrade(&connection)));
        tokio::spawn(reader_loop(stdout, Arc::downgrade(&connection)));
        if let Some(mut stream) = stderr {
            let tail = connection.stderr.clone();
            tokio::spawn(async move {
                let mut buffer = [0; 4096];
                while let Ok(size @ 1..) = stream.read(&mut buffer).await {
                    failure::keep_tail(&mut tail.lock(), &buffer[..size]);
                }
            });
        }

        let init = connection.initialize(
            current_exe,
            launch.is_mock,
            &config,
            has_codex_api_key,
            requested_model,
            servers,
            lock,
        );
        match tokio::time::timeout(Duration::from_secs(45), init).await {
            Ok(Ok(info)) => {
                // The person did not see that connection end.
                if let Some((_, allowed)) = released
                    .filter(|(id, _)| info.resumed && info.session_id.as_ref() == Some(id))
                {
                    connection.state.lock().allowed = allowed;
                }
                connection.clone().read_quota();
                if info.resume_key.is_some() && info.details.has("sessionCapabilities.resume") {
                    // Before any request, which can call a tool at once.
                    let own = connection.running().await;
                    connection.state.lock().own = own;
                    tokio::spawn(release_when_idle(Arc::downgrade(&connection), self.idle_limit));
                }
                Ok(info)
            }
            Ok(Err(error)) => {
                connection.close("ACP handshake failed");
                Err(error)
            }
            Err(_) => {
                connection.close("ACP handshake timed out");
                Err(AppError::Acp(
                    "ACP handshake timed out. Check the CLI and authentication.".into(),
                ))
            }
        }
    }

    pub async fn send_prompt(
        &self,
        prompt_text: String,
        emitter: EventEmitter,
    ) -> AppResult<Value> {
        self.send_prepared_prompt(prompt_text, Vec::new(), emitter, &self.cancellation())
            .await
    }

    pub(crate) fn cancellation(&self) -> tokio::sync::watch::Receiver<()> {
        self.cancellations.subscribe()
    }

    pub(crate) async fn send_prepared_prompt(
        &self,
        prompt_text: String,
        images: Vec<Image>,
        emitter: EventEmitter,
        cancel: &tokio::sync::watch::Receiver<()>,
    ) -> AppResult<Value> {
        let conn = self.connection()?;
        let mut prompt = vec![json!({"type": "text", "text": prompt_text})];
        if !images.is_empty() {
            if !conn.state.lock().info.details.has("promptCapabilities.image") {
                return Err(AppError::InvalidInput("Este agente não recebe imagens. Retire-as do pedido ou use outro agente.".into()));
            }
            prompt.extend(images::blocks(&images)?);
        }
        let session_id = conn
            .state
            .lock()
            .info
            .session_id
            .clone()
            .ok_or_else(|| AppError::Acp("No active ACP session".into()))?;
        conn.keep_files().await?;
        conn.restore_mode(&session_id).await?;
        let before = conn.running().await;
        let result = conn
            .rpc_unless_cancelled(
                "session/prompt",
                json!({"sessionId": session_id, "prompt": prompt}),
                Some(cancel),
            )
            .await;
        if result.is_err() && !conn.state.lock().info.connected {
            // The request only ends with the agent, which until then can still change the project.
            conn.gone().await;
        }
        conn.clone().read_quota();
        let result = result.map_err(|refused| refused.error)?;
        if result["stopReason"] == "cancelled" {
            conn.end_cancelled(&before).await;
        }
        let stop_reason = result["stopReason"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::Acp("Missing stopReason in ACP response".into()))?;
        emitter(AcpUiEvent::TurnCompleted {
            session_id,
            stop_reason: stop_reason.into(),
        });
        Ok(result)
    }

    pub async fn cancel_turn(&self) -> AppResult<()> {
        let conn = self.connection()?;
        let mut state = conn.state.lock();
        self.cancellations.send_replace(());
        let Some(turn) = &mut state.turn else {
            return Ok(());
        };
        if turn.cancelled {
            return Ok(());
        }
        turn.cancelled = true;
        let id = turn.id;
        conn.send(&json!({"jsonrpc":"2.0","method":"session/cancel",
            "params":{"sessionId":state.info.session_id}}))?;
        conn.dismiss(&mut state);
        let weak = Arc::downgrade(&conn);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(10)).await;
            if let Some(conn) = weak.upgrade() {
                let mut state = conn.state.lock();
                if state.turn.as_ref().is_some_and(|turn| turn.id == id) {
                    conn.close_locked(&mut state, "Agent did not acknowledge cancellation");
                }
            }
        });
        Ok(())
    }

    pub async fn respond_permission(
        &self,
        request_id: &str,
        selected_option_id: Option<String>,
    ) -> AppResult<()> {
        let conn = self.connection()?;
        let request_id = request_id.to_owned();
        // An approved write can hit the filesystem. Resolve under the connection
        // lock on a worker so cancellation cannot transfer approval to a new turn.
        tokio::task::spawn_blocking(move || conn.respond(&request_id, selected_option_id))
            .await
            .map_err(|e| AppError::Acp(e.to_string()))?
    }

    /// Without an `answer`, the person skips the question.
    pub fn answer_question(
        &self,
        request_id: &str,
        answer: Option<serde_json::Map<String, Value>>,
    ) -> AppResult<()> {
        let conn = self.connection()?;
        let mut state = conn.state.lock();
        let (id, fields) = state
            .questions
            .get(request_id)
            .ok_or_else(|| AppError::NotFound("O agente não espera mais esta resposta.".into()))?;
        conn.answer(id, question::response(fields, answer)?)?;
        state.questions.remove(request_id);
        Ok(())
    }

    pub async fn set_config_option(
        &self,
        config_id: &str,
        value: Value,
    ) -> AppResult<(AcpSessionInfo, bool)> {
        let conn = self.connection()?;
        let (session_id, is_model, params) = {
            let state = conn.state.lock();
            let session_id = state
                .info
                .session_id
                .clone()
                .filter(|_| state.info.connected)
                .ok_or_else(|| AppError::Acp("No active ACP session".into()))?;
            if state.turn.is_some() {
                return Err(AppError::Acp(
                    "Aguarde o turno atual terminar antes de alterar opções da sessão.".into(),
                ));
            }
            if state.info.details.is_mode_option(config_id) {
                return Err(AppError::Acp(
                    "O modo de permissão só pode ser alterado nas configurações.".into(),
                ));
            }
            let setting = state
                .info
                .details
                .option(config_id)
                .ok_or_else(|| AppError::InvalidInput(format!("Opção de sessão desconhecida: {config_id}")))?;
            let is_model = state.info.details.is_model_option(config_id);
            let params = if setting.option_type == "boolean" {
                let bool_val = value
                    .as_bool()
                    .ok_or_else(|| AppError::InvalidInput("Valor booleano esperado.".into()))?;
                json!({
                    "sessionId": session_id,
                    "configId": config_id,
                    "type": "boolean",
                    "value": bool_val
                })
            } else {
                let str_val = value
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| AppError::InvalidInput("Valor textual esperado.".into()))?;
                if !setting.choices.is_empty()
                    && !setting.choices.iter().any(|choice| choice.value == str_val)
                {
                    return Err(AppError::InvalidInput(format!(
                        "Valor inválido para a opção {config_id}."
                    )));
                }
                // ACP v1 select config options are untagged (no "type": "id").
                json!({
                    "sessionId": session_id,
                    "configId": config_id,
                    "value": str_val
                })
            };
            (session_id, is_model, params)
        };

        let response = conn.rpc("session/set_config_option", params).await?;
        let mut state = conn.state.lock();
        if !state.info.connected || state.info.session_id.as_deref() != Some(session_id.as_str()) {
            return Err(AppError::Acp("ACP session changed while updating option".into()));
        }
        state.info.details.apply_options_response(&response);
        let info = state.info.clone();
        (conn.emit)(AcpUiEvent::SessionChanged { info: info.clone() });
        Ok((info, is_model))
    }

    /// What a local Devin finds in the environment of the connected session.
    pub async fn inventory(&self, config: &AcpHarnessConfig) -> AppResult<Inventory> {
        let conn = self.connection()?;
        let (isolation, accepted) = {
            let state = conn.state.lock();
            (state.isolation.clone(), state.accepted_devin.clone())
        };
        conn.keep_files().await?;
        // It starts Devin again, in the same folder.
        if inventory::supported(config) && !devin_repository::is_still(accepted, &conn.cwd).await {
            return Err(AppError::DevinRepository);
        }
        Ok(inventory::load(config, &conn.cwd, &isolation).await)
    }

    /// Without waiting for the agent to end, which takes some seconds. The next connection does.
    pub fn close(&self) {
        if let Some(conn) = self.active.lock().take() {
            *self.ending.lock() = Some(conn.ended.clone());
            conn.close("ACP session closed");
        }
    }

    /// Comes back after everything that the agent started ended.
    pub async fn disconnect(&self) {
        self.close();
        let ending = self.ending.lock().take();
        if let Some(mut ending) = ending {
            let _ = ending.wait_for(|ended| *ended).await;
        }
    }

    /// Adds to the request in progress what the person wrote meanwhile. `false` when it is not there anymore, and
    /// then nothing was sent.
    pub async fn steer(&self, text: String) -> AppResult<bool> {
        let conn = self.connection()?;
        let session_id = {
            let state = conn.state.lock();
            if !state.info.steering {
                return Err(AppError::Agent("O agente não recebe mensagens durante um pedido.".into()));
            }
            if state.turn.as_ref().is_none_or(|turn| turn.cancelled) {
                return Ok(false);
            }
            state.info.session_id.clone()
        };
        let params = json!({
            "sessionId": session_id,
            "prompt": [{"type": "text", "text": text}],
            // Otherwise it would start a request that Braid does not follow.
            "_meta": {"steering": {"idleBehavior": "promptRequired"}},
        });
        let answer = conn.rpc("_session/steering", params).await?;
        Ok(answer["outcome"] != "promptRequired")
    }
}

/// Ends an agent that nobody uses for `limit`. The next request opens its session again.
async fn release_when_idle(connection: Weak<Connection>, limit: Duration) {
    loop {
        tokio::time::sleep(Duration::from_secs(2).min(limit / 4)).await;
        let Some(conn) = connection.upgrade() else {
            return;
        };
        let look = {
            let state = conn.state.lock();
            let Some(child) = &state.child else {
                return;
            };
            // Reading the processes of the computer is not free, so it waits for a reason.
            let starting = !state.called_tools && state.turn.is_some();
            if !starting && !conn.is_idle(&state, limit) {
                continue;
            }
            child.look()
        };
        let Ok(running) = tokio::task::spawn_blocking(look).await else {
            return;
        };
        let mut state = conn.state.lock();
        if !state.called_tools {
            state.own.clone_from(&running);
        }
        if !conn.is_idle(&state, limit) {
            continue;
        }
        if !running.is_subset(&state.own) {
            // Looks again only after another whole limit.
            state.heard = Some(Instant::now());
            continue;
        }
        conn.release(
            &mut state,
            "O agente ficou parado e foi encerrado para liberar memória. O próximo pedido continua a mesma sessão.",
        );
    }
}

/// Where the agent looks for personal files: the person can point it to another folder.
pub(super) fn person_home(config: &AcpHarnessConfig, trust: &AdapterTrustStore) -> PathBuf {
    let name = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    let set = config.env.get(name).map(PathBuf::from);
    set.filter(|home| home.is_absolute())
        .unwrap_or_else(|| trust.home().to_owned())
}

pub(super) fn agent_command(
    config: &AcpHarnessConfig,
    launch: &ResolvedLaunch,
    isolation: &Isolation,
    cwd: &Path,
) -> Command {
    let mut cmd = Command::new(&launch.program);
    // The project goes in `session/new`.
    cmd.current_dir(launch.folder.as_deref().unwrap_or(cwd))
        .args(isolation.args_with(&launch.args))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    // Apply user env first so provider safety overrides (e.g. INITIAL_AGENT_MODE=read-only) always win.
    for (k, v) in &config.env {
        if !k.trim().is_empty() {
            cmd.env(k, v);
        }
    }
    for (k, v) in &launch.extra_env {
        if !k.trim().is_empty() {
            cmd.env(k, v);
        }
    }
    isolation.apply(&mut cmd);
    cmd
}

pub(super) fn initialize_params(writes: bool, questions: bool) -> Value {
    let mut params = json!({
        "protocolVersion": 1,
        "clientCapabilities": {
            "fs": {
                "readTextFile": true,
                "writeTextFile": writes
            },
            "terminal": false,
            "session": {"configOptions":{"boolean":{}}}
        },
        "clientInfo": {
            "name": "braid",
            "title": "Braid",
            "version": env!("CARGO_PKG_VERSION")
        }
    });
    if questions {
        // Without it, Claude Code does not even get the tool to ask something.
        params["clientCapabilities"]["elicitation"] = json!({"form": {}});
    }
    params
}

/// Braid's own server in `AcpSessionInfo::sent`. It has no content to compare: it comes with the app.
pub(crate) const SENT_BRAID: &str = "braid/mcp:braid@app";

fn forget_server(sent: &mut Vec<String>, name: &str) {
    sent.retain(|entry| sent_server(entry) != Some(name));
}

/// Only a server we actually sent can fail. Moving its id also deduplicates reports.
fn server_failed(
    area: Mode,
    name: &str,
    sent: &mut Vec<String>,
    failed: &mut Vec<String>,
) -> Option<String> {
    let entry = sent.iter().find(|entry| sent_server(entry) == Some(name))?;
    let card = area == Mode::Code && entry.starts_with("plugin:shadcn/mcp:shadcn@");
    failed.push(entry.clone());
    forget_server(sent, name);
    let name = if name == "braid" { "Braid" } else { name };
    (!card).then(|| format!("O MCP {name} não iniciou."))
}

impl Connection {
    /// The system can empty the folders of the session, and a cleanup removes the ones that nobody uses for a
    /// week. Without them the agent would work with less than what the person sees, or with its personal
    /// configuration.
    async fn keep_files(&self) -> AppResult<()> {
        let (isolation, folder) = {
            let state = self.state.lock();
            (state.isolation.clone(), state.folder.clone())
        };
        let kept = tokio::task::spawn_blocking(move || {
            isolation.keep()?;
            folder.map_or(Ok(()), |folder| folder.keep().map(drop))
        });
        if matches!(kept.await, Ok(Ok(()))) {
            return Ok(());
        }
        Err(AppError::Acp(
            "Os arquivos desta sessão foram apagados, e não foi possível criá-los de novo. Reconecte o agente para continuar.".into(),
        ))
    }

    fn respond(&self, request_id: &str, selected_option_id: Option<String>) -> AppResult<()> {
        let mut state = self.state.lock();
        let permission = state
            .permissions
            .get(request_id)
            .ok_or_else(|| AppError::NotFound("Permission request expired".into()))?;
        if let Some(id) = &selected_option_id {
            if !permission.options.iter().any(|o| o.option_id == *id) {
                return Err(AppError::InvalidInput("Unknown permission option".into()));
            }
        }
        let permission = state.permissions.remove(request_id).unwrap();
        if let Some((path, content)) = permission.write {
            let result = if selected_option_id.as_deref() == Some("write_once") {
                self.write_file(&mut state, &path, &content)
            } else {
                Err("File write rejected by user".into())
            };
            return self.respond_file(permission.rpc_id, result);
        }
        if selected_option_id.as_deref() == Some(UNTIL_RECONNECTION) {
            if let Some((allowed, once)) = permission.lasting {
                state.allowed.push(allowed);
                return self.permission_response(&permission.rpc_id, Some(once));
            }
        }
        self.permission_response(&permission.rpc_id, selected_option_id)
    }

    #[allow(clippy::too_many_arguments)]
    async fn initialize(
        &self,
        current_exe: PathBuf,
        is_mock: bool,
        config: &AcpHarnessConfig,
        has_codex_api_key: bool,
        requested_model: Option<String>,
        servers: SessionServers,
        lock: Option<CodexStart>,
    ) -> AppResult<AcpSessionInfo> {
        // 1. Handshake: `initialize`
        let init_res = self
            .rpc(
                "initialize",
                initialize_params(self.area == Mode::Code && !servers.review_only, servers.questions),
            )
            .await?;

        let agent_name = init_res
            .get("agentInfo")
            .and_then(|a| a.get("name"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let agent_version = init_res
            .get("agentInfo")
            .and_then(|a| a.get("version"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let protocol_version = init_res.get("protocolVersion").and_then(|v| v.as_u64());

        if protocol_version != Some(1) {
            return Err(AppError::Acp("Expected ACP protocol version 1".into()));
        }

        // Authenticate Codex via env-backed api-key method without placing the key on the wire.
        let offers_api_key_auth = init_res["authMethods"]
            .as_array()
            .is_some_and(|methods| {
                methods
                    .iter()
                    .any(|method| method["id"].as_str() == Some("api-key"))
            });
        if !is_mock && has_codex_api_key && offers_api_key_auth {
            let params = json!({"methodId": "api-key"});
            let accepted = self.rpc_unless_cancelled("authenticate", params, None);
            if let Err(Refused { code, error }) = accepted.await {
                // Codex does not check the key here, and its folder refuses one that would be saved. The code
                // is the same for any other internal failure.
                return Err(match code {
                    Some(-32603) => AppError::Acp(
                        "O Codex não aceitou a chave. Pode ser uma versão antiga do Codex, que tenta gravá-la neste computador, o que o Braid não permite. Atualize o Codex, confira a chave em Configurações e tente de novo.".into(),
                    ),
                    _ => error,
                });
            }
        }

        // 2. Build embedded MCP server definition for `session/new.mcpServers`
        let mut mcp_servers = Vec::new();
        let mut mcp_live = servers.bridge.is_some();
        let mut mcp_attached = mcp_live || servers.snapshot.is_some();
        let read_only_mcp = servers.read_only;
        if mcp_attached {
            let mut args = vec!["--mcp-server".to_string()];
            let mut env = Vec::new();
            if read_only_mcp {
                args.push("--read-only".into());
            }
            if let Some((addr, token)) = servers.bridge {
                args.extend(["--bridge-addr".into(), addr]);
                env.push(json!({"name":super::BRIDGE_TOKEN_ENV, "value":token}));
            } else if let Some(path) = servers.snapshot {
                args.extend(["--snapshot".into(), path.to_string_lossy().into_owned()]);
            }
            mcp_servers.push(json!({
                "name":"braid",
                "command":current_exe.to_string_lossy(),
                "args":args,
                "env":env,
            }));
        }

        let mut devtools_attached = servers.devtools.is_some();
        mcp_servers.extend(servers.devtools);
        let mut startup_errors = servers.notices;
        let mut setup = servers.setup;
        let mut not_started = Vec::new();
        let mut missing_node = Vec::new();
        let http = init_res["agentCapabilities"]["mcpCapabilities"]["http"] == true;
        let npx = servers.npx.as_deref();
        setup.servers.retain(|server| {
            let reason = match isolation::server_json(server, npx, http, &config.env) {
                Ok(server) => {
                    mcp_servers.push(server);
                    return true;
                }
                Err(MissingInput::Npx) if self.area == Mode::Code => {
                    missing_node.push(server.name.clone());
                    forget_server(&mut setup.sent, &server.name);
                    return false;
                }
                Err(MissingInput::Key(_)) => "Confira a chave em Plugins.".into(),
                Err(missing) => missing.reason(),
            };
            if server.keys.values().any(|key| matches!(key, Key::Lost | Key::Unavailable)) {
                // Nobody else reads the vault, so only this tells why the session does not have it.
                let left = setup.sent.iter().filter(|it| sent_server(it) == Some(&server.name));
                not_started.extend(left.cloned());
            }
            forget_server(&mut setup.sent, &server.name);
            startup_errors.push(format!(
                "O MCP {} ficou fora desta sessão. {reason}",
                server.name
            ));
            false
        });
        let names = setup.servers.iter().map(|server| server.name.clone());
        self.state.lock().starting_servers = names.collect();

        // 3. Create ACP session: `session/new`, or the one that the conversation had
        let mut session_params = json!({
            "cwd": self.cwd.to_string_lossy(),
            "mcpServers": mcp_servers
        });
        if !is_mock {
            isolation::session_params(
                self.provider,
                if servers.review_only {
                    Mode::Design
                } else {
                    self.area
                },
                config.permission_mode,
                servers.task,
                &setup,
                &mut session_params,
            );
        }
        let resume_method = resume::method(&init_res["agentCapabilities"]);
        let mut resumed = None;
        if let (Some(method), Some(Resume { id, .. })) = (resume_method, servers.resume) {
            let mut params = session_params.clone();
            params["sessionId"] = json!(id);
            // Whatever the reason of a refusal is, a new session either works or tells it.
            resumed = self.rpc(method, params).await.ok().map(|answer| (id, answer));
            if method != resume::RESUME {
                // The repeated conversation can have failures that are not of this connection.
                let mut state = self.state.lock();
                state.early_mcp_failures.clear();
                state.early_tool_titles.clear();
            }
        }
        let is_resumed = resumed.is_some();
        let (session_id, session_res) = match resumed {
            Some(resumed) => resumed,
            None => {
                let answer = self.rpc("session/new", session_params).await?;
                let id = answer["sessionId"].as_str().filter(|id| !id.is_empty());
                let id = id.ok_or_else(|| {
                    AppError::Acp("Agent session/new response missing 'sessionId'".into())
                })?;
                (id.to_owned(), answer)
            }
        };
        drop(lock);

        let mut details = SessionDetails::new(&init_res, &session_res);
        let isolation = self.state.lock().isolation.clone();
        let skills = tokio::task::spawn_blocking(move || isolation.skill_names()).await;
        details.skills = Arc::new(skills.map_err(|e| AppError::Acp(e.to_string()))?);
        {
            let mut state = self.state.lock();
            for (session, change) in state.early_updates.drain(..) {
                if session == session_id {
                    details.apply(change);
                }
            }
            // Abort Design before mode negotiation. Keep all startup reports until
            // negotiation completes since later notifications may still arrive.
            if mcp_attached
                && self.area != Mode::Code
                && state
                    .early_mcp_failures
                    .iter()
                    .any(|(session, title)| session == &session_id && title == BRAID_STARTUP)
            {
                return Err(AppError::Acp(
                    "O servidor MCP do Braid não iniciou nesta sessão de Design. Reconecte ou verifique o agente configurado."
                        .into(),
                ));
            }
        }

        if let Some(requested) = self.target_mode {
            // In a folder that is not trusted, Codex only leaves its strictest approval policy when a mode is
            // chosen, even if it already reports that mode.
            if self.provider == AgentProvider::Codex || details.mode() != Some(requested) {
                if !details.offers_mode(requested) {
                    let offered = details.mode_choices();
                    let label = display_name(self.provider);
                    let detail = if offered.is_empty() {
                        String::new()
                    } else {
                        format!(" (disponíveis: {})", offered.join(", "))
                    };
                    return Err(AppError::Acp(format!(
                        "{label} não oferece o modo ACP {requested}{detail}. Escolha outro modo nas configurações."
                    )));
                }
                // Keep the session unavailable until the agent confirms the change.
                let option = details.mode_option_id().map(str::to_owned);
                let res = self.request_mode(&session_id, option, requested).await?;
                details.apply_options_response(&res);
            }
        }

        if let Some(model) = requested_model {
            if details.model() != Some(model.as_str()) {
                let (method, params) = match details.model_option_id() {
                    Some(option) => (
                        "session/set_config_option",
                        json!({"sessionId": session_id, "configId": option, "value": model}),
                    ),
                    None => ("session/set_model", json!({"sessionId": session_id, "modelId": model})),
                };
                let result = self.rpc_unless_cancelled(method, params, None).await;
                match result {
                    Ok(res) => {
                        details.apply_options_response(&res);
                    }
                    Err(Refused { code, error }) => {
                        if code == Some(-32602) {
                            return Err(AppError::Acp(format!(
                                "O modelo '{model}' não está disponível na sessão de {}. Escolha outro modelo nas configurações.",
                                display_name(self.provider)
                            )));
                        }
                        return Err(error);
                    }
                }
            }
        }

        if mcp_attached {
            details.mcp_tools = if read_only_mcp {
                crate::mcp_server::code_tool_names(mcp_live)
            } else {
                crate::mcp_server::session_tool_names(mcp_live)
            };
        }

        let mut state = self.state.lock();
        if state.child.is_none() {
            return Err(AppError::Acp(
                "ACP session closed during initialization".into(),
            ));
        }
        for (session, change) in state.early_updates.drain(..) {
            if session == session_id {
                details.apply(change);
            }
        }
        let failed: BTreeSet<_> = state.early_mcp_failures.drain(..)
            .filter_map(|(session, title)| (session == session_id).then_some(title))
            .collect();
        state.early_tool_titles.clear();

        if mcp_attached && failed.contains(BRAID_STARTUP) {
            mcp_attached = false;
            mcp_live = false;
            not_started.push(SENT_BRAID.to_owned());
            details.mcp_tools.clear();
            if self.area != Mode::Code {
                return Err(AppError::Acp(
                    "O servidor MCP do Braid não iniciou nesta sessão de Design. Reconecte ou verifique o agente configurado."
                        .into(),
                ));
            }
            startup_errors.push(
                "O servidor MCP do Braid não iniciou nesta sessão de Tarefas. Ferramentas de leitura do Figma ficarão indisponíveis."
                    .to_owned(),
            );
        }
        for NamedServer { name, .. } in &setup.servers {
            if failed.contains(&format!("mcp__{name}__startup")) {
                if let Some(message) = server_failed(self.area, name, &mut setup.sent, &mut not_started) {
                    startup_errors.push(message);
                }
            }
        }
        if devtools_attached && failed.contains(DEVTOOLS_STARTUP) {
            devtools_attached = false;
            startup_errors.push(
                "O servidor Chrome DevTools MCP não iniciou nesta sessão. A inspeção do navegador compartilhado ficará indisponível."
                    .to_owned(),
            );
        }

        if mcp_attached {
            setup.sent.push(SENT_BRAID.into());
            setup.sent.sort();
        }
        let info = AcpSessionInfo {
            details: Box::new(details),
            connected: true,
            session_id: Some(session_id),
            agent_name,
            agent_version,
            protocol_version,
            cwd: self.cwd.to_string_lossy().into_owned(),
            is_mock,
            mcp_attached,
            mcp_live,
            devtools_attached,
            sent: setup.sent,
            failed: not_started,
            missing_node,
            steering: init_res["_meta"]["steering"]["supported"] == true,
            resumed: is_resumed,
            resume_key: resume_method.and(self.resume_key.clone()),
        };
        self.check_mode(&info)?;
        state.info = info.clone();
        drop(state);
        (self.emit)(AcpUiEvent::Connected { info: info.clone() });
        for message in startup_errors {
            (self.emit)(AcpUiEvent::Error { message });
        }
        Ok(info)
    }

    async fn request_mode(
        &self,
        session_id: &str,
        option: Option<String>,
        mode: &str,
    ) -> AppResult<Value> {
        let (method, params) = match option {
            Some(id) => (
                "session/set_config_option",
                json!({"sessionId": session_id, "configId": id, "value": mode}),
            ),
            None => (
                "session/set_mode",
                json!({"sessionId": session_id, "modeId": mode}),
            ),
        };
        self.rpc(method, params).await
    }

    /// An answer that ends a plan of Claude Code can leave the session in a mode that is only of that request.
    async fn restore_mode(&self, session_id: &str) -> AppResult<()> {
        let Some(requested) = self.target_mode else {
            return Ok(());
        };
        let option = {
            let state = self.state.lock();
            if self.provider != AgentProvider::ClaudeCode || self.check_mode(&state.info).is_ok() {
                return Ok(());
            }
            state.info.details.mode_option_id().map(str::to_owned)
        };
        let res = self.request_mode(session_id, option, requested).await?;
        self.state.lock().info.details.apply_options_response(&res);
        Ok(())
    }

    fn check_mode(&self, info: &AcpSessionInfo) -> AppResult<()> {
        if let Some(requested) = self.target_mode {
            let mode = info.details.mode();
            // The person can answer that the plan goes on, and it allows less than any other mode.
            let planning = self.provider == AgentProvider::ClaudeCode && mode == Some("plan");
            if mode != Some(requested) && !planning {
                let label = display_name(self.provider);
                return Err(AppError::Acp(format!(
                    "{label} não confirmou o modo ACP {requested}. Reconecte ou escolha outro modo antes de enviar."
                )));
            }
        }
        Ok(())
    }

    fn close(&self, reason: &str) {
        self.close_locked(&mut self.state.lock(), reason);
    }

    /// The process that is dropped here ends with everything that it started.
    fn close_locked(&self, state: &mut State, reason: &str) {
        // Close only once, so a stale reader cannot disconnect a new session after a reconnect.
        if state.child.take().is_none() {
            return;
        }
        for (_, tx) in state.pending.drain() {
            let _ = tx.send(Err(Refusal::Closed(reason.into())));
        }
        state.permissions.clear();
        state.questions.clear();
        state.turn = None;
        if state.info.connected {
            state.info = AcpSessionInfo::default();
            (self.emit)(AcpUiEvent::Disconnected {
                reason: reason.into(),
            });
        }
    }

    /// Nothing is happening nor waits for an answer.
    fn is_idle(&self, state: &State, limit: Duration) -> bool {
        state.turn.is_none()
            // An answer that nobody waits for anymore can never come.
            && state.pending.values().all(oneshot::Sender::is_closed)
            && self.cancellations.receiver_count() == 0
            && state.heard.is_some_and(|heard| heard.elapsed() >= limit)
    }

    async fn running(&self) -> HashSet<Process> {
        let look = self.state.lock().child.as_ref().map(AgentProcess::look);
        match look {
            Some(look) => tokio::task::spawn_blocking(look).await.unwrap_or_default(),
            None => HashSet::new(),
        }
    }

    /// Codex cancels a request and leaves its command running. ACP cannot stop one, so the agent ends with it, and
    /// the next request opens the same session again.
    async fn end_cancelled(&self, before: &HashSet<Process>) {
        if self.state.lock().info.resume_key.is_none() {
            return;
        }
        for _ in 0..4 {
            tokio::time::sleep(Duration::from_millis(250)).await;
            if self.running().await.is_subset(before) {
                return;
            }
        }
        self.release(
            &mut self.state.lock(),
            "O agente foi encerrado com o comando do pedido cancelado. O próximo pedido continua a mesma sessão.",
        );
        self.gone().await;
    }

    /// Ends an agent whose session comes back in the next request.
    fn release(&self, state: &mut State, reason: &str) {
        state.released = state.info.session_id.clone();
        self.close_locked(state, reason);
    }

    /// After the last process that the agent started.
    async fn gone(&self) {
        let _ = self.ended.clone().wait_for(|ended| *ended).await;
    }

    fn send(&self, msg: &impl serde::Serialize) -> AppResult<()> {
        self.stdin_tx
            .send(Some(serde_json::to_string(msg)?))
            .map_err(|_| AppError::Acp("ACP process stdin closed".into()))
    }

    async fn rpc(&self, method: &str, params: Value) -> AppResult<Value> {
        Ok(self.rpc_unless_cancelled(method, params, None).await?)
    }

    async fn rpc_unless_cancelled(
        &self,
        method: &str,
        mut params: Value,
        cancel: Option<&watch::Receiver<()>>,
    ) -> Result<Value, Refused> {
        let (tx, rx) = oneshot::channel();
        {
            let mut state = self.state.lock();
            // Check under the same lock as cancel_turn and session/prompt.
            // A cancellation during visual preparation must not start an edit.
            if cancel.is_some_and(|c| c.has_changed().unwrap_or(true)) {
                return Ok(json!({"stopReason":"cancelled","braid":Turn::default().summary()}));
            }
            if state.child.is_none() {
                return Err(AppError::Acp("ACP agent disconnected".into()).into());
            }
            if method == "session/prompt" {
                // A single foreground turn is valid in ACP v1.
                if state.turn.is_some() {
                    return Err(AppError::Acp("Another ACP request is already in progress".into()).into());
                }
                self.check_mode(&state.info)?;
            }
            state.next_id += 1;
            let id = state.next_id;
            let design_only = self.area != Mode::Code
                || params["prompt"][0]["text"]
                    .as_str()
                    .is_some_and(|text| text.starts_with(super::DESIGN_PREFIX));
            let mut instructions = None;
            if method == "session/prompt" {
                instructions = state.instructions.take();
                // After the check above, which is about the request of the person.
                if let (Some(text), Some(blocks)) =
                    (&instructions, params["prompt"].as_array_mut())
                {
                    blocks.insert(0, json!({"type": "text", "text": text}));
                }
            }
            self.send(&JsonRpcOutgoing {
                jsonrpc: "2.0",
                id: Some(id.into()),
                method: method.into(),
                params: Some(params),
            })?;
            if method == "session/prompt" {
                state.turn = Some(Turn {
                    id,
                    design_only,
                    instructions,
                    ..Default::default()
                });
            }
            state.pending.insert(id, tx);
            // Never copy prompt contents or MCP credentials into the wire inspector.
            (self.emit)(AcpUiEvent::RawWireLog {
                direction: "client->agent".into(),
                payload: format!("#{id} {method}"),
            });
        }
        let (error, answered) = match rx.await {
            Ok(Ok(result)) => return Ok(result),
            Ok(Err(Refusal::Agent { error, answered })) => (error, answered),
            Ok(Err(Refusal::Closed(reason))) => return Err(AppError::Acp(reason).into()),
            Err(_) => return Err(AppError::Acp("ACP request interrupted".into()).into()),
        };
        Err(Refused {
            code: error["code"].as_i64(),
            error: self.explain(&error, answered).await,
        })
    }

    /// Ends the connection of a session that the agent does not have anymore: every other request would fail.
    async fn explain(&self, error: &Value, answered: bool) -> AppError {
        let lost = failure::lost_session(error);
        let connected = self.state.lock().info.connected;
        if connected && lost && !answered {
            self.close("A sessão do agente não existe mais.");
            return AppError::SessionGone;
        }
        let message = error["message"].as_str().unwrap_or("Unknown ACP error");
        // The exact refusal of the protocol. Other failures only mention a login, and signing in
        // again would not solve them.
        if self.signs_in
            && error["code"] == -32000
            && message.starts_with("Authentication required")
        {
            return AppError::CodexSignIn;
        }
        // The stderr comes by another way, and can be late.
        tokio::time::sleep(Duration::from_millis(100)).await;
        let stderr = String::from_utf8_lossy(&self.stderr.lock()).into_owned();
        let cause = Failure { provider: self.provider, error, stderr: &stderr }.cause();
        if connected && (lost || failure::ended_session(error)) {
            self.close(cause.as_deref().unwrap_or("O agente encerrou a sessão."));
        }
        if let Some(cause) = cause {
            return AppError::Agent(cause);
        }
        let hint = if !is_auth_error(error, message) {
            String::new()
        } else if self.provider == AgentProvider::Codex && !self.signs_in {
            " Confira a chave de API em Configurações.".into()
        } else {
            format!(" {}", auth_login_hint(self.provider))
        };
        let shown = self
            .secrets
            .iter()
            .fold(message.to_owned(), |text, secret| {
                text.replace(secret, "[oculto]")
            });
        AppError::Acp(format!("{shown}{hint}"))
    }

    fn on_response(&self, state: &mut State, msg: Value) {
        let Some((id, tx)) = msg["id"].as_u64().and_then(|id| Some((id, state.pending.remove(&id)?))) else {
            return;
        };
        let mut turn = None;
        if state.turn.as_ref().is_some_and(|turn| turn.id == id) {
            self.dismiss(state);
            turn = state.turn.take();
        }
        let unanswered = turn.as_mut().filter(|turn| !turn.answered);
        let instructions = unanswered.and_then(|turn| turn.instructions.take());
        let response = if let Some(error) = msg.get("error") {
            let message = error["message"].as_str().unwrap_or("Unknown ACP error");
            // Devin reports it as a protocol error, but the session is fine and keeps the context.
            // The code is the same for every failure of the agent, so only the text tells it apart.
            if message.contains("ended its turn without a response") {
                if let Some(turn) = &turn {
                    let reason = if turn.cancelled { "cancelled" } else { "empty_response" };
                    let _ = tx.send(Ok(json!({"stopReason": reason, "braid": turn.summary()})));
                    return;
                }
            }
            Err(Refusal::Agent {
                error: error.clone(),
                answered: turn.as_ref().is_some_and(|turn| turn.answered),
            })
        } else if msg["result"].is_object() {
            let mut result = msg["result"].clone();
            if let Some(turn) = turn {
                if turn.cancelled {
                    result["stopReason"] = json!("cancelled");
                }
                result["braid"] = turn.summary();
                result["braidAnswer"] = json!(turn.answer);
            }
            Ok(result)
        } else {
            Err(Refusal::Closed("Invalid ACP response".into()))
        };
        if response.is_err() && instructions.is_some() {
            state.instructions = instructions;
        }
        (self.emit)(AcpUiEvent::RawWireLog {
            direction: "agent->client".into(),
            payload: format!(
                "#{id} {}",
                if response.is_ok() { "result" } else { "error" }
            ),
        });
        let _ = tx.send(response);
    }

    /// Nobody answers a permission or a question after its request.
    fn dismiss(&self, state: &mut State) {
        for (_, (id, _)) in state.questions.drain() {
            let _ = self.answer(&id, json!({"action": "cancel"}));
        }
        for (_, permission) in state.permissions.drain() {
            if permission.write.is_some() {
                let _ = self.respond_file(permission.rpc_id, Err("File write cancelled".into()));
            } else {
                let _ = self.permission_response(&permission.rpc_id, None);
            }
        }
    }

    fn permission_response(&self, id: &Value, selected: Option<String>) -> AppResult<()> {
        let outcome = match selected {
            Some(option) => json!({"outcome":"selected","optionId":option}),
            None => json!({"outcome":"cancelled"}),
        };
        self.answer(id, json!({"outcome": outcome}))
    }

    fn answer(&self, id: &Value, result: Value) -> AppResult<()> {
        self.send(&json!({"jsonrpc": "2.0", "id": id, "result": result}))
    }

    fn ask(&self, state: &mut State, id: Value, params: &Value) {
        let Some(fields) = question::fields(params).filter(|fields| !fields.is_empty()) else {
            let _ = self.send(&json!({"jsonrpc": "2.0", "id": id,
                "error": {"code": -32602, "message": "Unsupported form"}}));
            return;
        };
        let key = uuid::Uuid::new_v4().to_string();
        state.questions.insert(key.clone(), (id, fields.clone()));
        (self.emit)(AcpUiEvent::Question {
            request_id: key,
            session_id: state.info.session_id.clone().unwrap_or_default(),
            message: question::text(&params["message"]).unwrap_or_default(),
            fields,
        });
    }

    /// Codex gives up a question by itself after some time.
    fn withdraw(&self, state: &mut State, id: &Value) {
        let permissions = state.permissions.iter().map(|(key, it)| (key, &it.rpc_id));
        let questions = state.questions.iter().map(|(key, (id, _))| (key, id));
        let found = permissions.chain(questions).find(|(_, rpc)| *rpc == id);
        let Some(request_id) = found.map(|(key, _)| key.clone()) else {
            return;
        };
        if state.permissions.remove(&request_id).is_some() {
            let _ = self.permission_response(id, None);
        } else if state.questions.remove(&request_id).is_some() {
            let _ = self.answer(id, json!({"action": "cancel"}));
        }
        (self.emit)(AcpUiEvent::RequestWithdrawn { request_id });
    }

    fn show_quota(&self, state: &mut State, status: &Value) {
        let quota = details::quota(status);
        if state.info.connected && quota.is_some() {
            state.info.details.quota = quota;
            (self.emit)(AcpUiEvent::SessionChanged { info: state.info.clone() });
        }
    }

    /// Without a request to the model. Not every agent knows it before the first one.
    fn read_quota(self: Arc<Self>) {
        if !self.state.lock().info.details.has("quota") {
            return;
        }
        tokio::spawn(async move {
            let status = self.rpc("quota/status", json!({}));
            if let Ok(Ok(status)) = tokio::time::timeout(Duration::from_secs(30), status).await {
                self.show_quota(&mut self.state.lock(), &status);
            }
        });
    }

    /// Claude Code saves a lasting permission in `.claude/settings.local.json` of the project, which no session of
    /// Braid reads, and cites that file in the Git configuration of the person. For edits, it changes the mode of
    /// the session instead, which ends with the request. Replaces both with an option of Braid, and answers what it
    /// allows.
    fn keep_out_of_the_project(
        &self,
        tool: &Value,
        options: &mut Vec<PermissionOption>,
    ) -> Option<(Allowed, String)> {
        if self.provider != AgentProvider::ClaudeCode
            || tool["name"]
                .as_str()
                .is_some_and(|name| SESSION_ONLY.contains(&name))
        {
            return None;
        }
        let first = options
            .iter()
            .position(|option| option.kind == "allow_always")?;
        options.retain(|option| option.kind != "allow_always");
        let once = options.iter().find(|option| option.kind == "allow_once")?;
        let once = once.option_id.clone();
        let (allowed, what) = allowed_by(&self.cwd, tool)?;
        options.insert(
            first,
            PermissionOption {
                option_id: UNTIL_RECONNECTION.into(),
                kind: "allow_always".into(),
                name: format!("Não perguntar de novo {what} até a próxima conexão"),
            },
        );
        Some((allowed, once))
    }

    fn request_permission(&self, state: &mut State, id: Value, params: &Value) {
        let mut options: Vec<PermissionOption> =
            serde_json::from_value(params["options"].clone()).unwrap_or_default();
        let tool = &params["toolCall"];
        let lasting = self.keep_out_of_the_project(tool, &mut options);
        if options.is_empty() {
            let _ = self.permission_response(&id, None);
            return;
        }
        for option in &mut options {
            option.name = public_name(&option.name);
        }
        if let Some((allowed, once)) = &lasting {
            if state.allowed.contains(allowed) {
                let _ = self.permission_response(&id, Some(once.clone()));
                return;
            }
        }
        let key = uuid::Uuid::new_v4().to_string();
        let input = permission_input(&tool["rawInput"]).or_else(|| {
            let turn = state.turn.as_ref()?;
            turn.tools.get(tool["toolCallId"].as_str()?)?.input.clone()
        });
        let title = state
            .turn
            .as_ref()
            .and_then(|turn| turn.permission_title(tool))
            .unwrap_or("Execução de ferramenta do agente")
            .to_owned();
        let (description, full_command, full_function) = match input {
            Some(input) => (
                Some(input.description),
                input.full_command,
                input.full_function.filter(|_| is_devtools_evaluate_script(&title)),
            ),
            None => (None, None, None),
        };
        state.permissions.insert(
            key.clone(),
            Permission {
                rpc_id: id,
                options: options.clone(),
                write: None,
                lasting,
            },
        );
        (self.emit)(AcpUiEvent::PermissionRequest {
            request_id: key,
            session_id: state.info.session_id.clone().unwrap_or_default(),
            tool_call_id: tool["toolCallId"].as_str().map(str::to_owned),
            title: public_name(&title),
            description,
            full_command,
            full_function,
            options,
        });
    }

    fn claude_startup_failure(&self, info: &mut AcpSessionInfo, report: &Value) {
        let before = info.failed.len();
        let mut notices = Vec::new();
        let group = report["servers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str);
        for name in report["server"].as_str().into_iter().chain(group) {
            if name == "chrome-devtools" && info.devtools_attached {
                info.devtools_attached = false;
                notices.push("O MCP do Chrome DevTools não iniciou.".into());
                continue;
            }
            if name == "braid" && info.mcp_attached {
                info.mcp_attached = false;
                info.mcp_live = false;
                info.details.mcp_tools.clear();
            }
            if let Some(message) = server_failed(self.area, name, &mut info.sent, &mut info.failed) {
                notices.push(message);
            }
        }
        if info.failed.len() != before || !notices.is_empty() {
            (self.emit)(AcpUiEvent::SessionChanged { info: info.clone() });
        }
        if !notices.is_empty() {
            (self.emit)(AcpUiEvent::Error {
                message: notices.join(" "),
            });
        }
    }

    fn handle_message(&self, msg: Value) {
        let mut state = self.state.lock();
        if state.child.is_none() {
            return;
        }
        state.heard = Some(Instant::now());
        let Some(method) = msg["method"].as_str() else {
            self.on_response(&mut state, msg);
            return;
        };
        let params = &msg["params"];
        let valid_session = state.info.connected
            && params["sessionId"].as_str() == state.info.session_id.as_deref();
        let Some(id) = msg.get("id").cloned() else {
            if method == "$/cancel_request" {
                self.withdraw(&mut state, &params["requestId"]);
            } else if method == "quota/status_update" {
                self.show_quota(&mut state, params);
            }
            if method != "session/update" {
                return;
            }
            let update = &params["update"];
            let Some(session) = params["sessionId"].as_str() else {
                return;
            };
            // Claude ACP v1 reports startup on the first prompt, in a transcript chunk.
            // Its free-form content can contain diagnostics. Only match names against this session.
            let report = &update["_meta"]["claudeCode"];
            if self.provider == AgentProvider::ClaudeCode
                && update["sessionUpdate"] == "agent_message_chunk"
                && report["kind"] == "mcpServerStatus"
                && report["status"] == "failed"
            {
                if valid_session {
                    self.claude_startup_failure(&mut state.info, report);
                }
                return;
            }
            if !state.info.connected {
                if let Some(change) = Change::parse(update) {
                    if state.early_updates.len() < 64 {
                        state.early_updates.push((session.to_owned(), change));
                    }
                } else if matches!(
                    update["sessionUpdate"].as_str(),
                    Some("tool_call" | "tool_call_update")
                ) {
                    let tool_id = update["toolCallId"].as_str().map(str::to_owned);
                    let raw_title = update["title"].as_str().map(str::trim);
                    let resolved_title = match raw_title {
                        Some(title) if is_mcp_startup_title(title, &state.starting_servers) => {
                            if let Some(id) = tool_id.clone() {
                                if state.early_tool_titles.len() < 64 {
                                    state
                                        .early_tool_titles
                                        .insert((session.to_owned(), id), title.to_owned());
                                }
                            }
                            Some(title.to_owned())
                        }
                        _ => tool_id
                            .as_ref()
                            .and_then(|id| {
                                state
                                    .early_tool_titles
                                    .get(&(session.to_owned(), id.clone()))
                            })
                            .cloned(),
                    };
                    if update["status"].as_str() == Some("failed") {
                        if let Some(title) = resolved_title {
                            if state.early_mcp_failures.len() < 16 {
                                state.early_mcp_failures.push((session.to_owned(), title));
                            }
                        }
                    }
                }
            } else if valid_session {
                if let Some(change) = Change::parse(update) {
                    state.info.details.apply(change);
                    (self.emit)(AcpUiEvent::SessionChanged {
                        info: state.info.clone(),
                    });
                    return;
                }
                // The text of the reasoning stays here. A long silence is worth telling apart
                // from a stuck agent, but the text is neither an answer nor meant for the chat.
                if update["sessionUpdate"] == "agent_thought_chunk" {
                    if let Some(turn) = state.turn.as_mut().filter(|turn| !turn.thinking) {
                        turn.thinking = true;
                        turn.answered = true;
                        (self.emit)(AcpUiEvent::SessionUpdate {
                            session_id: session.to_owned(),
                            update_type: "agent_thought_chunk".into(),
                            text: None,
                            tool_call_id: None,
                            tool_title: None,
                            tool_status: None,
                            raw: json!({}),
                        });
                    }
                    return;
                }
                // Do not pass unknown metadata through the turn event channel.
                if !matches!(
                    update["sessionUpdate"].as_str(),
                    Some("tool_call" | "tool_call_update" | "plan" | "agent_message_chunk")
                ) {
                    return;
                }
                state.called_tools |= update["sessionUpdate"] == "tool_call";
                if let Some(turn) = &mut state.turn {
                    turn.thinking = false;
                    turn.answered = true;
                    turn.record(&params["update"]);
                }
                handle_session_update(params, &self.emit);
            }
            return;
        };

        let turn = state.turn.as_mut().filter(|_| valid_session);
        let in_turn = turn.is_some_and(|turn| {
            turn.answered = true;
            !turn.cancelled
        });
        if method == "session/request_permission" {
            if in_turn && !state.review_only {
                self.request_permission(&mut state, id, params);
            } else {
                let _ = self.permission_response(&id, None);
            }
            return;
        }
        if method == "elicitation/create" {
            if in_turn {
                self.ask(&mut state, id, params);
            } else {
                let _ = self.answer(&id, json!({"action": "cancel"}));
            }
            return;
        }

        let result = match method {
            "fs/read_text_file" | "fs/write_text_file" if !in_turn => {
                Err("No matching active session".to_string())
            }
            "fs/read_text_file" => {
                read_scoped_file(&self.cwd, params).map(|content| json!({"content":content}))
            }
            "fs/write_text_file" if state.review_only => Err("Read-only connection".into()),
            "fs/write_text_file"
                if self.area != Mode::Code
                    || state.turn.as_ref().is_some_and(|turn| turn.design_only) =>
            {
                Err("Design turns can only edit the canvas via MCP".into())
            }
            "fs/write_text_file" => match (params["path"].as_str(), params["content"].as_str()) {
                (Some(path), Some(content)) if self.manual_write_guard => {
                    match self.request_write(&mut state, &id, path, content) {
                        Ok(()) => return,
                        Err(message) => Err(message),
                    }
                }
                (Some(path), Some(content)) => self.write_file(&mut state, path, content),
                _ => Err("Missing path or content".into()),
            },
            _ => {
                let _ = self.send(&json!({"jsonrpc":"2.0","id":id,
                    "error":{"code":-32601, "message":"Unsupported ACP client method"}}));
                return;
            }
        };
        let _ = self.respond_file(id, result);
    }

    fn request_write(
        &self,
        state: &mut State,
        id: &Value,
        path: &str,
        content: &str,
    ) -> Result<(), String> {
        let target = super::files::scoped_path(&self.cwd, path)?;
        let pending_bytes: usize = state
            .permissions
            .values()
            .filter_map(|p| p.write.as_ref())
            .map(|(_, text)| text.len())
            .sum();
        if pending_bytes.saturating_add(content.len()) > 16 * 1024 * 1024 {
            return Err("Too much pending file content for manual approval".into());
        }
        let key = uuid::Uuid::new_v4().to_string();
        let options = vec![PermissionOption {
            option_id: "write_once".into(),
            kind: "allow_once".into(),
            name: "Permitir uma vez".into(),
        }];
        let action = if target.exists() {
            "Substituir"
        } else {
            "Criar"
        };
        let relative = target
            .strip_prefix(&self.cwd)
            .map_err(|_| "Invalid file path")?;
        state.permissions.insert(
            key.clone(),
            Permission {
                rpc_id: id.clone(),
                options: options.clone(),
                write: Some((path.to_owned(), content.to_owned())),
                lasting: None,
            },
        );
        (self.emit)(AcpUiEvent::PermissionRequest {
            request_id: key,
            session_id: state.info.session_id.clone().unwrap_or_default(),
            tool_call_id: None,
            title: format!("{action} {}?", relative.display()),
            full_command: None,
            full_function: None,
            description: Some(format!(
                "Gravação ACP · {} bytes · {} linhas",
                content.len(),
                content.lines().count()
            )),
            options,
        });
        Ok(())
    }

    fn write_file(&self, state: &mut State, path: &str, content: &str) -> Result<Value, String> {
        let turn = state
            .turn
            .as_mut()
            .filter(|turn| !turn.cancelled && !turn.design_only)
            .ok_or("No active code turn")?;
        // Resolve again after approval so a new symlink cannot redirect a write.
        let file = write_scoped_file(&self.cwd, path, content)?;
        let path = file.to_string_lossy().into_owned();
        turn.files.insert(path.clone());
        (self.emit)(AcpUiEvent::FileWritten {
            path,
            bytes: content.len(),
        });
        Ok(json!({}))
    }

    fn respond_file(&self, id: Value, result: Result<Value, String>) -> AppResult<()> {
        let (result, error) = match result {
            Ok(val) => (Some(val), None),
            Err(message) => (None, Some(json!({"code":-32000,"message":message}))),
        };
        self.send(&JsonRpcResponseOut {
            jsonrpc: "2.0",
            id,
            result,
            error,
        })
    }
}

async fn writer_loop(
    mut stdin: ChildStdin,
    mut rx: mpsc::UnboundedReceiver<Option<String>>,
    conn: Weak<Connection>,
) {
    while let Some(Some(mut line)) = rx.recv().await {
        line.push('\n');
        if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
            if let Some(conn) = conn.upgrade() {
                conn.close("Failed to send ACP request");
            }
            return;
        }
    }
}

async fn reader_loop(stdout: tokio::process::ChildStdout, conn: Weak<Connection>) {
    let mut lines = BufReader::new(stdout).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let Some(conn) = conn.upgrade() else { return };
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if matches!(
            msg["method"].as_str(),
            Some("fs/read_text_file" | "fs/write_text_file")
        ) {
            // Serialize file callbacks with updates, without blocking the async executor.
            let _ = tokio::task::spawn_blocking(move || conn.handle_message(msg)).await;
        } else {
            conn.handle_message(msg);
        }
    }
    let Some(conn) = conn.upgrade() else { return };
    // It closes the stdout a moment before it ends, and how it ended tells why.
    let mut status = None;
    for _ in 0..20 {
        let ended = conn.state.lock().child.as_mut().map(|child| child.exit_status());
        status = ended.flatten();
        if status.is_some() || ended.is_none() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let reason = failure::ended(conn.provider, status, &String::from_utf8_lossy(&conn.stderr.lock()));
    conn.close(&reason);
}

fn handle_session_update(params: &Value, emitter: &EventEmitter) {
    let session_id = params
        .get("sessionId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let update = params.get("update").unwrap_or(params);
    let update_type = update
        .get("sessionUpdate")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string();

    let text = update
        .get("content")
        .and_then(|c| c.get("text"))
        .and_then(|t| t.as_str())
        .map(|s| s.to_string())
        .or_else(|| {
            update
                .get("entries")
                .and_then(|e| serde_json::to_string(e).ok())
        });

    let tool_call_id = update
        .get("toolCallId")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let tool_title = update
        .get("title")
        .and_then(|v| v.as_str())
        .map(public_name);
    let tool_status = update
        .get("status")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let raw = if update_type == "plan" {
        json!({"entries": update["entries"]})
    } else if let (true, Some(id)) = (
        update_type == "agent_message_chunk",
        update["messageId"].as_str(),
    ) {
        // The chat joins the chunks, and needs to know where another message starts.
        json!({"messageId": id})
    } else {
        json!({})
    };
    emitter(AcpUiEvent::SessionUpdate {
        session_id,
        update_type,
        text,
        tool_call_id,
        tool_title,
        tool_status,
        raw,
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acp::protocol::PermissionMode;

    /// Without a process, for what does not talk to the agent.
    fn connection(provider: AgentProvider, signs_in: bool) -> Connection {
        Connection {
            state: Mutex::default(),
            cwd: PathBuf::new(),
            provider,
            area: Mode::Code,
            target_mode: None,
            manual_write_guard: false,
            signs_in,
            secrets: Vec::new(),
            resume_key: None,
            stdin_tx: mpsc::unbounded_channel().0,
            stderr: Arc::default(),
            ended: watch::Sender::new(true).subscribe(),
            cancellations: watch::Sender::default(),
            emit: Arc::new(|_| {}),
        }
    }

    fn chunk(text: &str, message: Option<&str>) -> Value {
        let mut update =
            json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}});
        if let Some(message) = message {
            update["messageId"] = message.into();
        }
        update
    }

    #[test]
    fn separate_messages_of_the_agent_are_not_glued() {
        let tool = json!({"sessionUpdate": "tool_call", "toolCallId": "a"});
        let done = json!({"sessionUpdate": "tool_call_update", "toolCallId": "a"});
        let answer = |updates: &[Value]| {
            let mut turn = Turn::default();
            updates.iter().for_each(|update| turn.record(update));
            turn.answer
        };
        // Without ids, what tells a new message is a tool call. Never inside one message.
        assert_eq!(answer(&[chunk("Do", None), chunk("ne.", None)]), "Done.");
        assert_eq!(answer(&[tool.clone(), chunk("A", None)]), "A");
        assert_eq!(
            answer(&[chunk("A", None), tool.clone(), chunk("B", None), done, chunk("C", None)]),
            "A\nBC"
        );
        assert_eq!(answer(&[chunk("A\n", None), tool.clone(), chunk("B", None)]), "A\nB");
        // With ids, only they tell.
        assert_eq!(
            answer(&[chunk("A", Some("1")), tool, chunk("B", Some("1")), chunk("C", Some("2"))]),
            "AB\nC"
        );
    }

    #[test]
    fn only_the_end_of_the_answer_is_kept_and_cut_at_a_character() {
        let mut turn = Turn::default();
        // Three bytes each, so that the limit falls inside one.
        turn.record(&chunk(&"€".repeat(ANSWER_TAIL), None));
        turn.record(&chunk("end", None));
        assert!(turn.answer.len() <= ANSWER_TAIL && turn.answer.len() > ANSWER_TAIL - 3);
        assert!(turn.answer.starts_with('€') && turn.answer.ends_with("€end"));
    }

    #[test]
    fn the_chat_is_told_which_message_a_chunk_belongs_to() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let events = seen.clone();
        let emitter: EventEmitter = Arc::new(move |event| events.lock().push(event));
        for update in [chunk("a", Some("m1")), chunk("b", None)] {
            handle_session_update(&json!({"sessionId": "s", "update": update}), &emitter);
        }
        let raws: Vec<Value> = seen
            .lock()
            .iter()
            .map(|event| serde_json::to_value(event).unwrap()["raw"].clone())
            .collect();
        assert_eq!(raws, [json!({"messageId": "m1"}), json!({})]);
    }

    #[test]
    fn a_home_set_for_the_agent_is_the_one_that_is_isolated() {
        let trust = AdapterTrustStore::with_path("/data/trust.json".into());
        let name = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        let other = std::env::temp_dir().join("other");
        let mut config = AcpHarnessConfig::default();
        assert_eq!(person_home(&config, &trust), Path::new("/data"));
        config
            .env
            .insert(name.into(), other.to_str().unwrap().into());
        assert_eq!(person_home(&config, &trust), other);
        config.env.insert(name.into(), "relative".into());
        assert_eq!(person_home(&config, &trust), Path::new("/data"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_personal_adapter_can_still_read_the_project_version_manager_file() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        std::fs::create_dir(&project).unwrap();
        std::fs::write(project.join(".node-version"), "22").unwrap();
        let mut launch = ResolvedLaunch {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), "test -f .node-version".into()],
            extra_env: Vec::new(),
            is_mock: false,
            folder: None,
        };
        let start = |launch: &ResolvedLaunch| agent_command(&AcpHarnessConfig::default(), launch, &Isolation::default(), &project);
        assert!(start(&launch).status().await.unwrap().success());
        launch.folder = Some(root.path().into());
        assert!(!start(&launch).status().await.unwrap().success());
    }

    #[test]
    fn only_the_adapter_of_braid_starts_away_from_the_project() {
        let started = |folder: Option<PathBuf>| {
            let launch = ResolvedLaunch {
                program: "/bin/program".into(),
                args: vec!["one".into()],
                extra_env: Vec::new(),
                is_mock: false,
                folder,
            };
            let (config, isolation) = (AcpHarnessConfig::default(), Isolation::default());
            let command = agent_command(&config, &launch, &isolation, Path::new("/project"));
            assert_eq!(command.as_std().get_args().collect::<Vec<_>>(), ["one"]);
            command.as_std().get_current_dir().unwrap().to_owned()
        };
        assert_eq!(started(None), Path::new("/project"));
        assert_eq!(started(Some("/data/adapters/one".into())), Path::new("/data/adapters/one"));
    }

    #[test]
    fn a_short_value_is_not_hidden_in_an_error() {
        let mut config = AcpHarnessConfig::default();
        for (name, value) in [("A_KEY", " é2é "), ("B_TOKEN", "é2é4"), ("C_KEY", ""), ("PLAIN", "not a secret")] {
            config.env.insert(name.into(), value.into());
        }
        assert_eq!(secrets(&config, &[]), ["é2é4"]);
    }

    #[test]
    fn preview_only_follows_file_writes_and_successful_edit_tools() {
        let mut turn = Turn::default();
        turn.record(&json!({"toolCallId":"read", "kind":"read", "status":"completed"}));
        turn.record(&json!({"toolCallId":"rejected", "kind":"edit", "status":"failed"}));
        turn.record(&json!({"toolCallId":"edit", "kind":"edit", "status":"in_progress"}));
        assert_eq!(turn.summary()["changedFiles"], false);
        turn.record(&json!({"toolCallId":"edit", "status":"completed"}));
        assert_eq!(turn.summary()["changedFiles"], true);
        let mut write = Turn::default();
        write.files.insert("index.html".into());
        assert_eq!(write.summary()["changedFiles"], true);
    }

    #[test]
    fn permission_modes_skip_the_cloud_and_the_sandbox_and_bypass_does_not_follow_a_repo_switch() {
        let mut config = AcpHarnessConfig::default();
        assert_eq!(
            target_acp_mode(&config, Mode::Code).unwrap(),
            Some("accept-edits")
        );
        assert!(enforces_manual_write_guard(&config, Mode::Code));
        config.permission_mode = Some(PermissionMode::Bypass);
        assert_eq!(target_acp_mode(&config, Mode::Code).unwrap(), Some("bypass"));
        assert!(!enforces_manual_write_guard(&config, Mode::Code));
        config.reset_bypass();
        assert_eq!(config.permission_mode, Some(PermissionMode::Manual));
        config.permission_mode = Some(PermissionMode::Edit);
        config.reset_bypass();
        assert_eq!(config.permission_mode, Some(PermissionMode::Edit));
        for flag in ["--cloud", "--sandbox", "--cloud=true"] {
            config.args.push(flag.into());
            assert_eq!(target_acp_mode(&config, Mode::Code).unwrap(), None);
            config.args.pop();
        }
        config.args.push("--permission-mode=dangerous".into());
        assert!(target_acp_mode(&config, Mode::Code).is_err());
        config.use_mock_agent = true;
        assert_eq!(target_acp_mode(&config, Mode::Code).unwrap(), None);
        config.use_mock_agent = false;
        config.binary = "another-agent".into();
        assert_eq!(target_acp_mode(&config, Mode::Code).unwrap(), None);
    }

    #[test]
    fn manual_approvals_are_scoped_to_one_pending_write_and_expire_on_cancel() {
        let root = tempfile::tempdir().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let (stdin_tx, mut stdin) = mpsc::unbounded_channel();
        let conn = Connection {
            state: Mutex::new(State {
                turn: Some(Turn::default()),
                ..Default::default()
            }),
            cwd: root.path().canonicalize().unwrap(),
            target_mode: Some("accept-edits"),
            manual_write_guard: true,
            stdin_tx,
            emit: Arc::new(move |event| tx.send(event).unwrap()),
            ..connection(AgentProvider::Devin, false)
        };
        let request = |id, n: &str| {
            conn.request_write(&mut conn.state.lock(), &json!(id), n, "<p>ok</p>")
                .unwrap();
            loop {
                if let AcpUiEvent::PermissionRequest {
                    request_id, title, ..
                } = rx.try_recv().unwrap()
                {
                    assert!(title.contains(n));
                    return request_id;
                }
            }
        };
        let a = request(1, "a.html");
        let b = request(2, "b.html");
        assert!(!conn.cwd.join("a.html").exists());
        assert!(conn.respond(&a, Some("always".into())).is_err());
        conn.respond(&b, None).unwrap();
        assert!(stdin.try_recv().unwrap().unwrap().contains("rejected"));
        assert!(!conn.cwd.join("b.html").exists());
        conn.respond(&a, Some("write_once".into())).unwrap();
        assert_eq!(
            std::fs::read_to_string(conn.cwd.join("a.html")).unwrap(),
            "<p>ok</p>"
        );
        assert!(conn.respond(&a, Some("write_once".into())).is_err());
        let c = request(3, "c.html");
        conn.dismiss(&mut conn.state.lock());
        assert!(conn.respond(&c, Some("write_once".into())).is_err());
        assert!(!conn.cwd.join("c.html").exists());
        assert!(conn
            .request_write(&mut conn.state.lock(), &json!(4), "../outside.html", "")
            .is_err());
    }

    #[test]
    fn a_credential_stays_out_of_the_name_of_a_call() {
        let (tx, rx) = std::sync::mpsc::channel();
        let emit: EventEmitter = Arc::new(move |event| tx.send(event).unwrap());
        let conn = Connection {
            state: Mutex::new(State {
                turn: Some(Turn::default()),
                ..Default::default()
            }),
            cwd: std::env::temp_dir(),
            emit: emit.clone(),
            ..connection(AgentProvider::ClaudeCode, false)
        };
        for (command, shown) in [
            ("npm test", "npm test"),
            (
                "curl -H 'Authorization: Bearer abc123' https://a.dev",
                "curl -H 'Authorization:[oculto]",
            ),
            (
                "git clone https://ada:abc123@a.dev/x",
                "git clone https[oculto]",
            ),
        ] {
            let call = json!({"toolCallId":"a","title":command,"rawInput":{"command":command}});
            let option = format!("Always allow {command}");
            let options = json!([{"optionId":"x","kind":"reject_always","name":option}]);
            let params = json!({"toolCall":call,"options":options});
            conn.request_permission(&mut conn.state.lock(), json!(1), &params);
            let mut update = call;
            update["sessionUpdate"] = json!("tool_call");
            handle_session_update(&json!({"sessionId":"s","update":update}), &emit);

            let asked = serde_json::to_value(rx.try_recv().unwrap()).unwrap();
            assert_eq!(asked["title"], shown);
            assert_eq!(asked["options"][0]["name"], format!("Always allow {shown}"));
            let told = serde_json::to_value(rx.try_recv().unwrap()).unwrap();
            assert_eq!(told["tool_title"], shown);
            assert!(!format!("{asked}{told}").contains("abc123"));
        }
    }

    #[test]
    fn claude_code_never_gets_a_permission_that_it_would_save() {
        let root = tempfile::tempdir().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let (stdin_tx, mut stdin) = mpsc::unbounded_channel();
        let connect = |provider| Connection {
            state: Mutex::new(State {
                turn: Some(Turn::default()),
                ..Default::default()
            }),
            cwd: root.path().canonicalize().unwrap(),
            stdin_tx: stdin_tx.clone(),
            emit: Arc::new({
                let tx = tx.clone();
                move |event| tx.send(event).unwrap()
            }),
            ..connection(provider, false)
        };
        let conn = connect(AgentProvider::ClaudeCode);
        // What the person sees, or `None` when Braid answers by itself.
        let ask = |conn: &Connection, name: &str, input: Value, lasting: &[&str]| {
            let mut options =
                vec![json!({"optionId":"allow-once","kind":"allow_once","name":"Yes"})];
            options.extend(lasting.iter().map(
                |id| json!({"optionId":id,"kind":"allow_always","name":"Yes, and don't ask again"}),
            ));
            options.push(json!({"optionId":"reject","kind":"reject_once","name":"No"}));
            conn.request_permission(
                &mut conn.state.lock(),
                json!(1),
                &json!({"toolCall":{"toolCallId":"a","name":name,"rawInput":input},"options":options}),
            );
            while let Ok(event) = rx.try_recv() {
                if let AcpUiEvent::PermissionRequest {
                    request_id,
                    options,
                    ..
                } = event
                {
                    return Some((request_id, options));
                }
            }
            None
        };
        let lasting = |options: &[PermissionOption]| -> Vec<(String, String)> {
            let options = options
                .iter()
                .filter(|option| option.kind == "allow_always");
            options
                .map(|option| (option.option_id.clone(), option.name.clone()))
                .collect()
        };
        let mut answer = || {
            let sent: Value = serde_json::from_str(&stdin.try_recv().unwrap().unwrap()).unwrap();
            sent["result"]["outcome"]["optionId"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let save = &["allow-with-updates"][..];
        let bash = |command: &str| json!({"command":command,"description":command.len()});

        let (id, options) = ask(&conn, "Bash", bash("npm test"), save).unwrap();
        let [(choice, name)] = &lasting(&options)[..] else {
            panic!("{options:?}")
        };
        assert_eq!(
            name,
            "Não perguntar de novo por este comando até a próxima conexão"
        );
        assert!(conn
            .respond(&id, Some("allow-with-updates".into()))
            .is_err());
        conn.respond(&id, Some(choice.clone())).unwrap();
        assert_eq!(answer(), "allow-once");

        // The description is a text of the model. Anything else makes another command.
        let again = json!({"command":"npm test","description":"Again"});
        assert!(ask(&conn, "Bash", again, save).is_none());
        assert_eq!(answer(), "allow-once");
        for other in [
            bash("npm test; rm -r dist"),
            json!({"command":"npm test","dangerouslyDisableSandbox":true}),
        ] {
            assert!(ask(&conn, "Bash", other, save).is_some());
        }
        // Claude Code asks without a lasting option when this call needs its own answer.
        assert!(ask(&conn, "Bash", bash("npm test"), &[]).is_some());

        let (id, options) = ask(&conn, "mcp__braid__get_frame", json!({"id":1}), save).unwrap();
        let [(choice, name)] = &lasting(&options)[..] else {
            panic!("{options:?}")
        };
        assert_eq!(
            name,
            "Não perguntar de novo por esta ferramenta até a próxima conexão"
        );
        conn.respond(&id, Some(choice.clone())).unwrap();
        assert_eq!(answer(), "allow-once");
        assert!(ask(&conn, "mcp__braid__get_frame", json!({"id":2}), save).is_none());
        assert_eq!(answer(), "allow-once");
        assert!(ask(&conn, "mcp__braid__other", json!({"id":1}), save).is_some());

        // A single answer stays single.
        let (id, _) = ask(&conn, "Bash", bash("date"), save).unwrap();
        conn.respond(&id, Some("allow-once".into())).unwrap();
        assert_eq!(answer(), "allow-once");
        assert!(ask(&conn, "Bash", bash("date"), save).is_some());

        // Without a name or with a wider rule, only the single answers stay.
        for (name, options) in [
            ("", save),
            ("WebFetch", save),
            ("Skill", &["allow-skill-exact", "allow-skill-prefix"][..]),
        ] {
            let (_, options) =
                ask(&conn, name, json!({"url":"https://example.com"}), options).unwrap();
            assert_eq!(options.len(), 2, "{name}");
        }
        // Its own option for the edits changes the mode of the session, and the next request would be refused.
        let edit = |name, key: &str, path: &str| {
            let path = conn.cwd.join(path).to_string_lossy().into_owned();
            ask(&conn, name, json!({key:path,"content":path}), save)
        };
        let (id, options) = edit("Write", "file_path", "src/a.ts").unwrap();
        let [(choice, name)] = &lasting(&options)[..] else {
            panic!("{options:?}")
        };
        assert_eq!(
            name,
            "Não perguntar de novo para editar arquivos desta pasta até a próxima conexão"
        );
        conn.respond(&id, Some(choice.clone())).unwrap();
        assert_eq!(answer(), "allow-once");
        for (name, key) in [
            ("Edit", "file_path"),
            ("Write", "file_path"),
            ("NotebookEdit", "notebook_path"),
        ] {
            assert!(edit(name, key, "src/b.ts").is_none(), "{name}");
            assert_eq!(answer(), "allow-once");
        }
        for outside in ["../b.ts", ".claude/settings.json", ".git/config"] {
            let (_, options) = edit("Edit", "file_path", outside).unwrap();
            assert!(lasting(&options).is_empty(), "{outside}");
        }

        // These only change the session of Claude Code.
        for name in ["Read", "ExitPlanMode"] {
            let (_, options) = ask(&conn, name, json!({"file_path":"a.ts"}), save).unwrap();
            assert_eq!(lasting(&options)[0].0, "allow-with-updates", "{name}");
        }

        // It ends with the connection, and the other agents keep their own options.
        assert!(ask(
            &connect(AgentProvider::ClaudeCode),
            "Bash",
            bash("npm test"),
            save
        )
        .is_some());
        let (_, options) = ask(
            &connect(AgentProvider::Codex),
            "Bash",
            bash("npm test"),
            save,
        )
        .unwrap();
        assert_eq!(lasting(&options)[0].0, "allow-with-updates");
    }

    #[test]
    fn simulated_bypass_requires_an_explicit_acp_confirmation() {
        let conn = Connection {
            state: Mutex::default(),
            cwd: PathBuf::new(),
            target_mode: Some("bypass"),
            emit: Arc::new(|_| {}),
            ..connection(AgentProvider::Devin, false)
        };
        let mut info = AcpSessionInfo::default();
        for mode in ["accept-edits", "smart", "bypass", "ask"] {
            info.details.apply(Change::Mode(mode.into()));
            assert_eq!(conn.check_mode(&info).is_ok(), mode == "bypass");
        }
    }

    fn permission_event(turn: Turn, tool: Value) -> AcpUiEvent {
        let (tx, rx) = std::sync::mpsc::channel();
        let conn = Connection {
            state: Mutex::default(),
            cwd: PathBuf::new(),
            emit: Arc::new(move |event| tx.send(event).unwrap()),
            ..connection(AgentProvider::Devin, false)
        };
        let mut state = State {
            turn: Some(turn),
            ..Default::default()
        };
        conn.request_permission(
            &mut state,
            json!(1),
            &json!({
                "toolCall":tool,
                "options":[{"optionId":"allow","kind":"allow_once","name":"Allow"}]
            }),
        );
        rx.try_recv().unwrap()
    }

    fn permission_description(turn: Turn, tool: Value) -> Option<Value> {
        let AcpUiEvent::PermissionRequest { description, .. } = permission_event(turn, tool) else {
            panic!("expected a permission request");
        };
        description.map(|text| {
            assert!(text.len() <= PERMISSION_INPUT_LIMIT);
            serde_json::from_str(&text).unwrap()
        })
    }

    #[test]
    fn long_command_matches_the_pending_call_and_preserves_the_entire_script() {
        let command = format!(
            "python3 - <<'PY'\n# {}\nprint('fim')\nPY",
            "ação 🎨".repeat(900)
        );
        let mut turn = Turn::default();
        turn.record(&json!({"toolCallId":"a", "rawInput":{"command":"older"}}));
        turn.record(
            &json!({"toolCallId":"a", "rawInput":{"command":command, "env":{"KEY":"PRIVATE"}}}),
        );
        turn.record(&json!({"toolCallId":"b", "rawInput":{"command":"other".repeat(200)}}));
        turn.record(&json!({"toolCallId":"a", "status":"pending"}));
        let event =
            serde_json::to_value(permission_event(turn, json!({"toolCallId":"a"}))).unwrap();
        let summary = event["description"].as_str().unwrap();
        assert!(summary.contains('…') && summary.len() <= PERMISSION_INPUT_LIMIT);
        assert!(!summary.contains("fim") && !event.to_string().contains("PRIVATE"));
        assert_eq!(
            event["full_command"].as_str().map(str::len),
            Some(command.len())
        );
        assert_eq!(event["full_command"], command);
    }

    #[test]
    fn long_command_does_not_survive_replacement_or_completion() {
        let cached = json!({"toolCallId":"a","rawInput":{"command":"echo cached".repeat(200)}});
        for status in ["completed", "cancelled", "failed"] {
            let mut turn = Turn::default();
            turn.record(&cached);
            turn.record(&json!({"toolCallId":"a", "status":status}));
            let event =
                serde_json::to_value(permission_event(turn, json!({"toolCallId":"a"}))).unwrap();
            assert!(event.get("full_command").is_none());
        }
        for command in ["date".to_owned(), "echo direct".repeat(200)] {
            let mut turn = Turn::default();
            turn.record(&cached);
            let tool = json!({"toolCallId":"a", "rawInput":{"command":command}});
            let event = serde_json::to_value(permission_event(turn, tool)).unwrap();
            assert!(!event.to_string().contains("cached"));
            assert_eq!(
                event["full_command"].as_str(),
                (command.len() > 768).then_some(command.as_str())
            );
        }
    }

    #[test]
    fn long_command_checks_sensitive_arguments_past_the_preview_boundary() {
        let prefix = "x".repeat(770);
        for input in [
            json!({"command": format!("echo {prefix}\nAPI_KEY=PRIVATE build")}),
            json!({"command": format!("cat {prefix} PRIVATE"), "path":"dir/.env.test"}),
            json!({"headers": {"command": format!("cat {prefix} PRIVATE")}}),
        ] {
            let tool = json!({"toolCallId":"a","rawInput":input});
            let event = serde_json::to_value(permission_event(Turn::default(), tool)).unwrap();
            assert!(event.get("full_command").is_none());
            assert!(event["description"].as_str().unwrap().contains("[oculto]"));
            assert!(!event.to_string().contains("PRIVATE"));
        }
    }

    #[test]
    fn long_command_reports_an_oversize_input_instead_of_offering_a_partial_script() {
        let command = "x".repeat(COMMAND_LIMIT + 1);
        let input = permission_input(&json!({"command":command})).unwrap();
        assert!(input.full_command.is_none());
        assert!(input.description.contains("acima de 256 KiB"));
    }

    #[test]
    fn devtools_function_preserves_the_script_for_only_the_matching_request() {
        let title = "Calling evaluate_script from chrome-devtools";
        let script = format!(
            "() => {{\n// {}\nreturn document.title;\n}}",
            "revisão 🎨".repeat(600)
        );
        let update = json!({"toolCallId":"js","title":title,
            "rawInput":{"function":script,"pageId":1,"waitForStableDom":false}});
        let mut turn = Turn::default();
        turn.record(&update);
        turn.record(&json!({"toolCallId":"other","rawInput":{"command":"date"}}));
        let event =
            serde_json::to_value(permission_event(turn, json!({"toolCallId":"js"}))).unwrap();
        let summary = event["description"].as_str().unwrap();
        assert!(summary.contains('…') && !summary.contains("document.title"));
        assert!(summary.len() <= PERMISSION_INPUT_LIMIT);
        assert_eq!(
            event["full_function"].as_str().map(str::len),
            Some(script.len())
        );
        assert_eq!(event["full_function"], script);
        assert!(event.get("full_command").is_none());

        let direct =
            json!({"toolCallId":"js", "title":"evaluate_script", "rawInput":{"function":script}});
        let direct = serde_json::to_value(permission_event(Turn::default(), direct)).unwrap();
        assert_eq!(direct["full_function"], script);

        let mut turn = Turn::default();
        turn.record(&update);
        let tool = json!({"toolCallId":"js","rawInput":{"function":"() => scrollY"}});
        let replaced = serde_json::to_value(permission_event(turn, tool)).unwrap();
        assert!(replaced.get("full_function").is_none());
        assert!(!replaced.to_string().contains("document.title"));
    }

    #[test]
    fn devtools_function_is_not_exposed_for_other_tools_or_hidden_inputs() {
        let script = format!("() => {{ /* {} */ return 1 }}", "x".repeat(900));
        let title = "Calling evaluate_script from chrome-devtools";
        for (name, input) in [
            (
                "Calling other from chrome-devtools",
                json!({"function":script}),
            ),
            (
                title,
                json!({"function": format!("{script}\nconst apiKey = 'PRIVATE'")}),
            ),
            (title, json!({"function":script,"file_path":".env.local"})),
            (title, json!({"headers":{"function":script}})),
            (title, json!({"function":"x".repeat(COMMAND_LIMIT + 1)})),
        ] {
            let event = serde_json::to_value(permission_event(
                Turn::default(),
                json!({
                    "toolCallId":"direct", "title":name, "rawInput":input
                }),
            ))
            .unwrap();
            assert!(event.get("full_function").is_none());
            assert!(!event.to_string().contains("PRIVATE"));
            if name == title {
                let summary = event["description"].as_str().unwrap();
                assert!(summary.contains("[oculto]") || summary.contains("acima de 256 KiB"));
            }
        }
    }

    #[test]
    fn id_only_permissions_use_the_latest_arguments_for_that_call_and_turn() {
        let mut turn = Turn::default();
        turn.record(&json!({"sessionUpdate":"tool_call", "toolCallId":"a",
            "rawInput":{"file_path":"old.tsx","content":"old"}}));
        let expected = json!({"file_path":"src/A.tsx","content":"Olá!"});
        turn.record(
            &json!({"sessionUpdate":"tool_call_update", "toolCallId":"a","rawInput":expected}),
        );
        turn.record(&json!({"sessionUpdate":"tool_call","toolCallId":"b",
            "rawInput":{"file_path":"src/B.tsx"}}));
        turn.record(
            &json!({"sessionUpdate":"tool_call_update","toolCallId":"a","status":"pending"}),
        );
        let tool = json!({"toolCallId":"a"});
        assert_eq!(permission_description(turn, tool.clone()), Some(expected));
        assert!(permission_description(Turn::default(), tool).is_none());
    }

    #[test]
    fn direct_permission_arguments_override_cached_data_and_have_the_same_redactions() {
        let mut turn = Turn::default();
        let input = json!({
            "file_path":"old.tsx","env":{"FOO":"PRIVATE"},
            "args":[{"headers":{"X-Key":"PRIVATE"},"apiKey":"PRIVATE","key":"PRIVATE",
                "access_token":"PRIVATE","password":"PRIVATE","command":"API_KEY=PRIVATE build"}],
        });
        turn.record(&json!({"sessionUpdate":"tool_call","toolCallId":"a","rawInput":input}));
        let cached = &turn.tools["a"].input.as_ref().unwrap().description;
        assert!(cached.contains("old.tsx") && !cached.contains("PRIVATE"));
        let mut direct = input;
        direct["file_path"] = json!("new.tsx");
        let details =
            permission_description(turn, json!({"toolCallId":"a","rawInput":direct})).unwrap();
        assert_eq!(details["file_path"], "new.tsx");
        assert!(!details.to_string().contains("PRIVATE"));
        // File systems that ignore case, or HFS+ for the last one, open the same files for these.
        for name in [".env.local", ".ENV", ".Env.Local", "\u{200d}.env"] {
            let env = json!({"file_path":format!("/project/{name}"),"content":"FOO=PRIVATE"});
            assert!(!permission_input(&env).unwrap().description.contains("PRIVATE"), "{name}");
        }
    }

    #[test]
    fn permission_previews_bound_large_inputs_and_release_finished_payloads() {
        let mut turn = Turn::default();
        let input = json!({"file_path":"src/App.tsx", "content":"🎨".repeat(100_000)});
        turn.record(&json!({"sessionUpdate":"tool_call","toolCallId":"a","rawInput":input}));
        let preview = &turn.tools["a"].input.as_ref().unwrap().description;
        assert!(preview.len() <= PERMISSION_INPUT_LIMIT);
        assert!(preview.contains("src/App.tsx") && preview.contains('…'));
        let nested = json!(vec![vec![vec![1; 128]; 32]; 8]);
        assert!(permission_input(&nested).unwrap().description.len() <= PERMISSION_INPUT_LIMIT);
        turn.record(&json!({"toolCallId":"a","status":"completed"}));
        turn.record(&json!({"toolCallId":"b","status":"failed","rawInput":{"path":"x"}}));
        assert_eq!(turn.summary()["completedTools"], 1);
        assert_eq!(turn.summary()["failedTools"], 1);
        assert!(turn.tools.values().all(|call| call.input.is_none()));
        assert!(permission_description(turn, json!({"toolCallId":"a"})).is_none());
    }

    #[test]
    fn permissions_match_their_own_call_even_after_interleaved_updates() {
        let mut turn = Turn::default();
        turn.record(&json!({"toolCallId":"a","title":"List frames"}));
        turn.record(&json!({"toolCallId":"b","title":"Compose frame"}));
        turn.record(&json!({"toolCallId":"a","status":"in_progress"}));
        assert_eq!(
            turn.permission_title(&json!({"toolCallId":"a"})),
            Some("List frames")
        );
        assert_eq!(
            turn.permission_title(&json!({"toolCallId":"b","title":" " })),
            Some("Compose frame")
        );
        assert_eq!(
            turn.permission_title(&json!({"toolCallId":"b","title":"Edit"})),
            Some("Edit")
        );
        assert!(turn.permission_title(&json!({"toolCallId":"c"})).is_none());
    }

    #[test]
    fn permission_input_formats_command_arrays_and_cmd_strings_with_redaction() {
        let short_arr = permission_input(&json!({"command": ["npm", "test", "--", "a b"]})).unwrap();
        assert!(short_arr.full_command.is_none());
        let long_arg = "x".repeat(800);
        let long_arr = permission_input(&json!({"command": ["echo", long_arg]})).unwrap();
        assert_eq!(
            long_arr.full_command.as_deref(),
            Some(format!("echo {long_arg}").as_str())
        );

        let prefix = "x".repeat(770);
        let cmd = permission_input(&json!({"cmd": format!("echo {prefix}")})).unwrap();
        assert_eq!(
            cmd.full_command.as_deref(),
            Some(format!("echo {prefix}").as_str())
        );
        assert!(cmd.description.contains('…'));

        for input in [
            json!({"command": ["echo", prefix, "API_KEY=PRIVATE"]}),
            json!({"cmd": format!("echo {prefix}\nAPI_KEY=PRIVATE build")}),
            json!({"command": ["cat", prefix], "path": ".env.local"}),
        ] {
            let parsed = permission_input(&input).unwrap();
            assert!(parsed.full_command.is_none());
            assert!(parsed.description.contains("[oculto]"));
            assert!(!parsed.description.contains("PRIVATE"));
        }

        let big_arr = permission_input(&json!({"command": ["echo", "x".repeat(COMMAND_LIMIT + 1)]}))
            .unwrap();
        assert!(big_arr.full_command.is_none());
        assert!(big_arr.description.contains("acima de 256 KiB"));

        let big_cmd = permission_input(&json!({"cmd": "x".repeat(COMMAND_LIMIT + 1)})).unwrap();
        assert!(big_cmd.full_command.is_none());
        assert!(big_cmd.description.contains("acima de 256 KiB"));
    }

    #[test]
    fn devtools_evaluate_script_matches_all_provider_naming_patterns() {
        let script = format!("() => {{ /* {} */ return document.title; }}", "x".repeat(900));
        for title in [
            "evaluate_script",
            "Calling evaluate_script from chrome-devtools",
            "mcp__chrome-devtools__evaluate_script",
            "chrome-devtools/evaluate_script",
            "chrome_devtools__evaluate_script",
        ] {
            let event = serde_json::to_value(permission_event(
                Turn::default(),
                json!({"toolCallId": "js", "title": title, "rawInput": {"function": script}}),
            ))
            .unwrap();
            assert_eq!(event["full_function"], script, "title={title}");
        }
    }

    #[test]
    fn turn_record_counts_direct_completed_locations_without_marking_reads_as_edits() {
        let mut turn = Turn::default();
        turn.record(&json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "patch1",
            "status": "completed",
            "locations": [{"path": "src/App.tsx"}]
        }));
        assert_eq!(turn.summary()["completedTools"], 1);
        assert_eq!(turn.summary()["changedFiles"], true);

        let mut reads = Turn::default();
        for kind in ["read", "search", "fetch"] {
            reads.record(&json!({
                "sessionUpdate": "tool_call",
                "toolCallId": kind,
                "kind": kind,
                "status": "completed",
                "locations": [{"path": "src/App.tsx"}]
            }));
        }
        reads.record(&json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "read-later",
            "kind": "read"
        }));
        reads.record(&json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "read-later",
            "status": "completed",
            "locations": [{"path": "src/App.tsx"}]
        }));
        assert_eq!(reads.summary()["completedTools"], 4);
        assert_eq!(reads.summary()["changedFiles"], false);
    }

    #[tokio::test]
    async fn an_error_appends_provider_auth_hint_for_auth_errors() {
        for (provider, signs_in, message, expected_hint) in [
            (
                AgentProvider::Devin,
                false,
                "Authentication required",
                "devin auth login",
            ),
            (
                AgentProvider::ClaudeCode,
                false,
                "Authentication required",
                "claude login",
            ),
            (
                AgentProvider::Codex,
                false,
                "Authentication required",
                "Confira a chave de API",
            ),
            (
                AgentProvider::Codex,
                true,
                "Not logged in",
                "A conta é a do Braid, não a do terminal",
            ),
            (
                AgentProvider::Custom,
                false,
                "Authentication required",
                "Verifique o login na CLI configurada",
            ),
        ] {
            let error = json!({"code": -32000, "message": message});
            let err = connection(provider, signs_in).explain(&error, false).await.to_string();
            assert!(err.contains(expected_hint), "provider={provider:?} err={err}");
            assert!(!err.contains("variáveis do agente"), "{err}");
        }

        // Structured authRequired flag and specific auth phrases receive hints;
        // generic -32000 failures and non-auth words containing "auth" do not.
        for error in [
            json!({"code": -32000, "data": {"authRequired": true}, "message": "Sign in"}),
            json!({"code": -32000, "authRequired": true, "message": "Error"}),
            json!({"code": -32000, "message": "Not logged in"}),
            json!({"code": -32000, "message": "Invalid api_key"}),
            json!({"code": -32000, "message": "Auth required"}),
        ] {
            let conn = connection(AgentProvider::ClaudeCode, false);
            let err = conn.explain(&error, false).await.to_string();
            assert!(err.contains("claude login"), "error={error} err={err}");
        }

        for error in [
            json!({"code": -32000, "message": "scripted failure"}),
            json!({"code": -32000, "message": "author not found"}),
            json!({"code": -32000, "message": "authority mismatch"}),
            json!({"code": -32000, "message": "rate limit exceeded"}),
        ] {
            let conn = connection(AgentProvider::ClaudeCode, false);
            let err = conn.explain(&error, false).await.to_string();
            assert!(!err.contains("claude login"), "error={error} err={err}");
        }
    }
}
