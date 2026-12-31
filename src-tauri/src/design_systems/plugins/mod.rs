//! What an agent can receive from a plugin, a loose skill or a loose MCP server, all as one
//! `Package`: a set of files with a digest and the items that a project can turn on.

mod active;
mod address;
mod assemble;
mod by_hand;
pub(crate) mod catalog;
mod changes;
mod cited;
pub(crate) mod commands;
pub(crate) mod download;
mod format;
mod pin;
mod project;
mod repository;
pub(crate) mod review;
mod secrets;
mod session;
mod store;

pub(crate) use active::{lenient_choice, Choice};
pub(crate) use assemble::{remove_stale, Downloads, SessionFolder};
pub(crate) use format::{clean, digest, exact, hex, read_package, skill_identity, skill_permissions, sorted};
pub(crate) use pin::{is_npx, npx_packages};
pub(crate) use project::{connect_created, keep_braid, Current, Place};
pub(crate) use secrets::{read_keys, Key};
pub(crate) use session::{guidance, plan};
pub(crate) use store::{
    is_executable, not_saved, read_tree, read_up_to, Approval, PluginStore,
    Scope, SetupScope,
};
#[cfg(test)]
pub(crate) use store::ProjectState;

use crate::error::{AppError, AppResult};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Arc;

pub(crate) const MAX_FILES: usize = 300;
pub(crate) const MAX_BYTES: u64 = 4 * 1024 * 1024;
/// The plugin that Braid writes in a session, with everything that is not a plugin of someone else.
const OWN: &str = "braid";

#[derive(Clone)]
pub(crate) struct PackageFile {
    pub path: PathBuf,
    pub bytes: Vec<u8>,
    pub executable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PackageKind {
    Plugin,
    Skill,
    Mcp,
    /// Items found in the project, never named in a choice.
    Repository,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ItemKind {
    Skill,
    Mcp,
    Command,
    Agent,
    Hook,
}

impl ItemKind {
    pub fn id(self) -> &'static str {
        match self {
            Self::Skill => "skill",
            Self::Mcp => "mcp",
            Self::Command => "command",
            Self::Agent => "agent",
            Self::Hook => "hook",
        }
    }
}

impl PackageKind {
    /// Chooses between a text about a skill, which is feminine, and one about the others, which has `{}` in the place
    /// of the kind.
    fn told(self, skill: &str, other: &str) -> String {
        match self {
            Self::Skill => skill.into(),
            Self::Mcp => other.replace("{}", "MCP"),
            Self::Plugin | Self::Repository => other.replace("{}", "plugin"),
        }
    }
}

/// Has no `Debug`, like every type that holds it: arguments, addresses, variables and headers may
/// carry secrets.
#[derive(Clone, PartialEq)]
pub(crate) enum McpSpec {
    Local {
        command: String,
        args: Vec<String>,
        env: BTreeMap<String, String>,
    },
    Remote {
        url: String,
        headers: BTreeMap<String, String>,
    },
}

/// Paths are relative to the package. An empty folder path is the package itself.
#[derive(Clone, PartialEq)]
pub(crate) enum Content {
    Folder(PathBuf),
    File(PathBuf),
    Hook {
        event: String,
        matcher: Option<String>,
        hook: Value,
    },
    Mcp(McpSpec),
}

#[derive(Clone, PartialEq)]
pub(crate) struct Item {
    pub id: String,
    pub kind: ItemKind,
    pub name: String,
    pub summary: String,
    pub warnings: Vec<String>,
    pub content: Content,
}

#[derive(Clone, PartialEq)]
pub(crate) struct Package {
    pub kind: PackageKind,
    pub name: String,
    pub summary: String,
    pub version: Option<String>,
    pub items: Vec<Item>,
    /// Readable names of what the package has and Braid does not deliver.
    pub unsupported: Vec<String>,
}

impl Package {
    pub fn key(&self) -> String {
        match self.kind {
            PackageKind::Plugin => format!("plugin:{}", self.name),
            PackageKind::Skill => format!("skill:{}", self.name),
            PackageKind::Mcp => format!("mcp:{}", self.name),
            PackageKind::Repository => "repository".into(),
        }
    }
}

/// A package and the ids of the items that a session uses. Ids that the package does not have are ignored.
pub(crate) struct Selected {
    pub package: Package,
    pub files: Vec<PackageFile>,
    pub on: BTreeSet<String>,
    /// Item id of a server → its variables that have a key, with the id in the vault.
    pub keys: BTreeMap<String, BTreeMap<String, String>>,
}

/// Variables such as `${CLAUDE_PLUGIN_ROOT}` are still in `spec`: only who knows the agent expands them.
pub(crate) struct NamedServer {
    pub name: String,
    pub spec: McpSpec,
    pub plugin_root: PathBuf,
    pub plugin_data: PathBuf,
    /// The opened folder, only for a server that the repository configures.
    pub project: Option<PathBuf>,
    /// What `npx` takes for the project, so that the settings and the packages of the opened one do not choose what is
    /// downloaded. Only for a server of a package.
    pub npx_folder: Option<PathBuf>,
    /// By the name of the variable. The names come from what was approved, and the values only when an agent
    /// connects.
    pub keys: BTreeMap<String, Key>,
}

/// What a session receives. Paths are absolute.
#[derive(Default)]
pub(crate) struct Setup {
    /// For Claude Code. Plugins that only have MCP servers stay out, because it does not load those.
    pub plugin_dirs: Vec<PathBuf>,
    /// Holds `.agents/skills`, for Codex and Devin.
    pub shared_dir: Option<PathBuf>,
    pub servers: Vec<NamedServer>,
    pub instructions: Option<String>,
    /// `SKILL.md` files that Codex must not read.
    pub excluded_skills: Vec<PathBuf>,
    /// `<package key>/<item id>@<first 12 digits of the digest>`. For an item of the repository, the digits are
    /// the ones of its hash.
    pub sent: Vec<String>,
    /// Where the files above are. It must stay as it is while the session is open.
    pub folder: Option<Arc<SessionFolder>>,
}

fn invalid(message: impl Into<String>) -> AppError {
    AppError::InvalidInput(message.into())
}

/// Takes totals, so that a caller can stop before it reads a file that does not fit.
fn check_limits(files: usize, bytes: u64) -> AppResult<()> {
    if files > MAX_FILES || bytes > MAX_BYTES {
        return Err(invalid(format!(
            "O pacote passa do limite de {MAX_FILES} arquivos ou {} MiB.",
            MAX_BYTES / (1024 * 1024)
        )));
    }
    Ok(())
}

/// Checks the text instead of `Path::components`, which drops `.` and repeated separators.
/// `:` covers Windows drives and alternate streams.
fn is_safe_path(path: &str) -> bool {
    path.split('/').all(|part| {
        !matches!(part, "" | "." | "..")
            && !part.contains(['\\', ':'])
            && !part.contains(char::is_control)
    })
}

/// Names become folder names and ids.
fn is_valid_name(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && !name.starts_with(['.', '-'])
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}
