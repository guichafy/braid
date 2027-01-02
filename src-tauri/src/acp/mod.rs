pub(crate) mod adapter;
pub mod chat_history;
pub mod client;
pub mod config_store;
pub mod details;
pub(crate) mod devin_repository;
pub mod diagnostics;
mod failure;
pub(crate) mod images;
pub mod inventory;
pub(crate) mod isolation;
mod keyed;
pub mod mock_agent;
mod process;
pub mod protocol;
pub mod providers;
pub(crate) mod question;
pub(crate) mod resume;
pub(crate) mod sign_in;
mod skill_names;
pub mod skills;

pub(crate) mod files;
mod mock_design;
mod mock_preview;
pub(crate) mod turn;

#[cfg(all(test, unix, feature = "integration-inputs"))]
mod contract;
#[cfg(test)]
mod session_tests;
#[cfg(test)]
pub(crate) mod tests;

pub const BRIDGE_TOKEN_ENV: &str = "BRAID_MCP_BRIDGE_TOKEN";

pub const DESIGN_PREFIX: &str = "Braid mode: design\n";
