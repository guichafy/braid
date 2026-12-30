pub(crate) mod adapter;
pub mod chat_history;
pub mod client;
pub mod config_store;
pub mod details;
pub(crate) mod devin_repository;
pub mod diagnostics;
pub mod inventory;
pub(crate) mod isolation;
mod keyed;
pub mod mock_agent;
pub mod protocol;
pub mod providers;
pub(crate) mod sign_in;
mod skill_names;
pub mod skills;

pub(crate) mod files;
mod mock_design;
mod mock_preview;
pub(crate) mod turn;

#[cfg(test)]
pub(crate) mod tests;

pub const BRIDGE_TOKEN_ENV: &str = "BRAID_MCP_BRIDGE_TOKEN";

pub const DESIGN_PREFIX: &str = "Braid mode: design\n";
