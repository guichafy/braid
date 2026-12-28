//! Resources that a local Devin CLI finds, asked with the environment of the session. They are configured,
//! which is not evidence that the agent connected to a server or invoked a skill. Claude Code and Codex only
//! have what the session sent.
use super::isolation::Isolation;
use super::protocol::{AcpHarnessConfig, AgentProvider};
use super::providers;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

#[derive(Debug, Clone, Serialize)]
pub struct Inventory {
    pub provider: AgentProvider,
    pub skills: Option<Vec<Skill>>,
    pub servers: Option<Vec<Server>>,
}

// Deliberately omit URLs, env, paths, command lines, errors and headers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Skill {
    pub name: String,
    pub provider: Option<String>,
    #[serde(default)]
    pub triggers: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Server {
    pub name: String,
    pub transport: Option<String>,
    pub enabled: Option<bool>,
}

pub fn supported(config: &AcpHarnessConfig) -> bool {
    !config.use_mock_agent
        && config.effective_provider() == AgentProvider::Devin
        && !providers::is_devin_cloud(config)
}

async fn list<T: serde::de::DeserializeOwned>(
    config: &AcpHarnessConfig,
    cwd: &Path,
    isolation: &Isolation,
    resource: &str,
) -> Option<Vec<T>> {
    let mut cmd = Command::new(providers::resolve_devin_binary(config));
    // Preserve an explicit CLI config file where the session does, but never replay arbitrary ACP flags.
    let mut args = Vec::new();
    if let Some(path) = config.args.windows(2).find(|p| p[0] == "--config") {
        args.extend_from_slice(path);
    } else if let Some(arg) = config.args.iter().find(|a| a.starts_with("--config=")) {
        args.push(arg.clone());
    }
    cmd.args(isolation.args_with(&args)).envs(&config.env);
    isolation.apply(&mut cmd);
    let mut child = cmd
        .args([resource, "list", "--json"])
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut buf = Vec::new();
    let limit = 4 * 1024 * 1024;
    child
        .stdout
        .take()?
        .take(limit)
        .read_to_end(&mut buf)
        .await
        .ok()?;
    if buf.len() as u64 == limit || !child.wait().await.ok()?.success() {
        return None;
    }
    serde_json::from_slice(&buf).ok()
}

pub(crate) async fn load(
    config: &AcpHarnessConfig,
    cwd: &Path,
    isolation: &Isolation,
) -> Inventory {
    let provider = config.effective_provider();
    if !supported(config) {
        return Inventory {
            provider,
            skills: None,
            servers: None,
        };
    }
    let deadline = Duration::from_secs(12);
    let (skills, servers) = tokio::join!(
        tokio::time::timeout(deadline, list(config, cwd, isolation, "skills")),
        tokio::time::timeout(deadline, list(config, cwd, isolation, "mcp")),
    );
    Inventory {
        provider,
        skills: skills.unwrap_or_default(),
        servers: servers.unwrap_or_default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn provider_config(
        provider: Option<AgentProvider>,
        binary: &str,
        args: &[&str],
    ) -> AcpHarnessConfig {
        AcpHarnessConfig {
            provider,
            binary: binary.into(),
            args: args.iter().map(|s| (*s).to_owned()).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn only_a_local_devin_is_supported() {
        assert!(supported(&AcpHarnessConfig::default()));
        assert!(supported(&provider_config(
            Some(AgentProvider::Devin),
            "",
            &["acp"]
        )));
        for provider in [AgentProvider::ClaudeCode, AgentProvider::Codex] {
            assert!(!supported(&provider_config(Some(provider), "", &[])));
        }

        let mut mock = AcpHarnessConfig::default();
        mock.use_mock_agent = true;
        assert!(!supported(&mock));

        assert!(!supported(&provider_config(
            Some(AgentProvider::Devin),
            "/bin/devin",
            &["acp", "--cloud"]
        )));
        assert!(!supported(&provider_config(
            None,
            "/bin/devin",
            &["acp", "--cloud=true"]
        )));
        assert!(!supported(&provider_config(
            Some(AgentProvider::Custom),
            "my-agent",
            &[]
        )));
        assert!(!supported(&provider_config(None, "other", &[])));
    }

    #[test]
    fn local_inventory_is_scoped_and_strips_command_details() {
        let inventory = Inventory {
            provider: AgentProvider::Devin,
            skills: serde_json::from_str(
                r#"[{"name":"review","base_dir":"PRIVATE","provider":"devin","triggers":["user"]}]"#,
            )
            .unwrap(),
            servers: serde_json::from_str(
                r#"[{"name":"repo","enabled":false,"command":"PRIVATE","env":{"TOKEN":"PRIVATE"},"url":"PRIVATE","args":["PRIVATE"]}]"#,
            )
            .unwrap(),
        };
        let value = serde_json::to_value(inventory).unwrap();
        assert_eq!(value["provider"], "devin");
        assert!(!value.to_string().contains("PRIVATE"));
        assert_eq!(value["servers"][0]["enabled"], false);
        assert_eq!(value["skills"][0]["name"], "review");
    }
}
