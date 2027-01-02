//! The session of the agent that a conversation goes on with, in another process.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::Path;

use super::protocol::AcpHarnessConfig;
use super::providers::{credentials, ResolvedLaunch};
use super::turn::Mode;
use crate::design_systems::plugins::hex;

/// What a saved conversation has of its session. Nothing here is private.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Resume {
    pub id: String,
    /// Of `key`, when the session was open.
    pub key: String,
}

impl Resume {
    /// A file of this computer can have been changed by hand.
    pub fn is_valid(&self) -> bool {
        let name = |text: &str| {
            let plain = |it: u8| it.is_ascii_alphanumeric() || matches!(it, b'-' | b'_');
            (1..=128).contains(&text.len()) && text.bytes().all(plain)
        };
        name(&self.id) && name(&self.key)
    }
}

/// What a session cannot change: the same agent, account, folder, chat, items and right to write. Only the names of the
/// credentials count, because a digest of their values could be tried.
pub(super) fn key(
    config: &AcpHarnessConfig,
    launch: &ResolvedLaunch,
    area: Mode,
    review_only: bool,
    cwd: &Path,
    task: bool,
    sent: &[String],
) -> String {
    let provider = config.effective_provider();
    let given = |name: &&&str| config.env.get(**name).is_some_and(|value| !value.trim().is_empty());
    let account: Vec<_> = credentials(provider).iter().filter(given).collect();
    let parts = serde_json::json!([provider, launch.program, area, review_only, cwd, task, account, sent]);
    hex(&Sha256::digest(parts.to_string()))
}

/// How the agent opens it again. The first one does not repeat the conversation.
pub(super) fn method(capabilities: &Value) -> Option<&'static str> {
    if capabilities["sessionCapabilities"]["resume"].is_object() {
        Some(RESUME)
    } else {
        (capabilities["loadSession"] == true).then_some("session/load")
    }
}

pub(super) const RESUME: &str = "session/resume";
