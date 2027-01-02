//! Typed Agent Client Protocol (ACP v1) JSON-RPC 2.0 wire types and UI event models.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentProvider {
    #[default]
    Devin,
    ClaudeCode,
    Codex,
    Custom,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionMode {
    #[default]
    Manual,
    Edit,
    Smart,
    Bypass,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpHarnessConfig {
    /// Explicit provider preset. When `None` (legacy payloads), inferred from `binary`/`args`.
    #[serde(default)]
    pub provider: Option<AgentProvider>,
    /// Executable name or absolute path (default: "devin")
    pub binary: String,
    /// Subcommand & flags passed before session args (default: ["acp"])
    pub args: Vec<String>,
    #[serde(default)]
    pub permission_mode: Option<PermissionMode>,
    /// Optional model override (passed as `--model <model>` for `devin acp`)
    pub model: Option<String>,
    /// Optional agent type override (passed as `--agent-type <type>` for `devin acp`)
    pub agent_type: Option<String>,
    /// When true, spawns Braid's built-in ACP v1 stdio simulator (uses the real JSON-RPC stdio client)
    pub use_mock_agent: bool,
    /// Optional extra environment variables (e.g. WINDSURF_API_KEY)
    #[serde(flatten, with = "agent_env")]
    pub env: HashMap<String, String>,
}

pub(super) const DEVIN_SANDBOX: &str = "DEVIN_SANDBOX";

pub(super) fn sandbox_env(env: &HashMap<String, String>) -> bool {
    env.get(DEVIN_SANDBOX).map_or_else(
        || std::env::var_os(DEVIN_SANDBOX).is_some_and(|value| !value.is_empty()),
        |value| !value.is_empty(),
    )
}

// Only the decision goes to the window. Never trust it on the way back.
mod agent_env {
    use super::*;

    #[derive(Deserialize)]
    struct Input {
        env: HashMap<String, String>,
    }

    pub fn deserialize<'de, D: serde::Deserializer<'de>>(d: D) -> Result<HashMap<String, String>, D::Error> {
        Ok(Input::deserialize(d)?.env)
    }

    pub fn serialize<S: serde::Serializer>(env: &HashMap<String, String>, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut out = s.serialize_map(Some(2))?;
        out.serialize_entry("devinSandboxEnv", &sandbox_env(env))?;
        let visible: HashMap<_, _> = env.iter().filter(|(name, _)| *name != DEVIN_SANDBOX).collect();
        out.serialize_entry("env", &visible)?;
        out.end()
    }
}

impl AcpHarnessConfig {
    pub(crate) fn keep_sandbox_setting(&mut self, previous: &Self) {
        if self.effective_provider() == previous.effective_provider() {
            if let Some(value) = previous.env.get(DEVIN_SANDBOX) {
                self.env.entry(DEVIN_SANDBOX.into()).or_insert_with(|| value.clone());
            }
        }
    }

    pub fn effective_provider(&self) -> AgentProvider {
        self.provider
            .unwrap_or_else(|| super::providers::infer_provider(&self.binary, &self.args))
    }

    pub(crate) fn reset_bypass(&mut self) {
        if self.permission_mode == Some(PermissionMode::Bypass) {
            self.permission_mode = Some(PermissionMode::Manual);
        }
    }
}

impl Default for AcpHarnessConfig {
    fn default() -> Self {
        Self {
            // Leave `None` so callers overriding only `binary`/`args` infer their actual provider.
            provider: None,
            binary: "devin".into(),
            args: vec!["acp".into()],
            permission_mode: Some(PermissionMode::Manual),
            model: None,
            agent_type: None,
            use_mock_agent: false,
            env: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionInfo {
    pub connected: bool,
    pub session_id: Option<String>,
    pub agent_name: Option<String>,
    pub agent_version: Option<String>,
    pub protocol_version: Option<u64>,
    pub cwd: String,
    pub is_mock: bool,
    pub mcp_attached: bool,
    #[serde(default)]
    pub mcp_live: bool,
    #[serde(default)]
    pub devtools_attached: bool,
    /// What was sent of the plugins, skills and MCP servers, as in `Setup::sent`.
    #[serde(default)]
    pub sent: Vec<String>,
    /// MCP servers that did not start, as they would be in `sent`.
    #[serde(default)]
    pub failed: Vec<String>,
    /// Names for the retry card. These servers were never sent to the agent.
    #[serde(default)]
    pub missing_node: Vec<String>,
    /// Takes what the person writes during a request.
    #[serde(default)]
    pub steering: bool,
    /// The conversation goes on where the agent left it, and not in a new session.
    #[serde(default)]
    pub resumed: bool,
    /// To go on with this session later, as in `Resume::key`. `None` when the agent cannot.
    #[serde(default)]
    pub resume_key: Option<String>,
    #[serde(default)]
    pub details: Box<super::details::SessionDetails>,
}

/// Name of the MCP server in an entry of `sent`.
pub(crate) fn sent_server(entry: &str) -> Option<&str> {
    let (_, item) = entry.split_once('/')?;
    item.rsplit_once('@')?.0.strip_prefix("mcp:")
}

impl AcpSessionInfo {
    pub(crate) fn has_server(&self, name: &str) -> bool {
        self.sent
            .iter()
            .any(|entry| sent_server(entry) == Some(name))
    }

    /// `id` is `<package>/<item>`, without the digits of the content.
    pub(crate) fn has_item(&self, id: &str) -> bool {
        self.sent
            .iter()
            .any(|entry| entry.rsplit_once('@').is_some_and(|(sent, _)| sent == id))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionOption {
    pub option_id: String,
    pub name: String,
    /// allow_once | allow_always | reject_once | reject_always
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "eventType", rename_all = "snake_case")]
pub enum AcpUiEvent {
    Connected {
        info: AcpSessionInfo,
    },
    SessionChanged {
        info: AcpSessionInfo,
    },
    /// The connection waits for the adapter of the agent, which can take minutes.
    InstallingAdapter,
    /// What was missing is there, and the connection goes on.
    AdapterInstalled,
    SessionUpdate {
        session_id: String,
        update_type: String,
        text: Option<String>,
        tool_call_id: Option<String>,
        tool_title: Option<String>,
        tool_status: Option<String>,
        raw: Value,
    },
    PermissionRequest {
        request_id: String,
        session_id: String,
        tool_call_id: Option<String>,
        title: String,
        description: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        full_command: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        full_function: Option<String>,
        options: Vec<PermissionOption>,
    },
    /// The agent waits for the answers, or for the person to skip them.
    Question {
        request_id: String,
        session_id: String,
        message: String,
        fields: Vec<super::question::Field>,
    },
    /// The agent does not wait anymore for the answer to a permission or a question.
    RequestWithdrawn {
        request_id: String,
    },
    FileWritten {
        path: String,
        bytes: usize,
    },
    TurnCompleted {
        session_id: String,
        stop_reason: String,
    },
    RawWireLog {
        direction: String,
        payload: String,
    },
    Disconnected {
        reason: String,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcOutgoing {
    pub jsonrpc: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<Value>,
    pub method: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcResponseOut {
    pub jsonrpc: &'static str,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Value>,
}
