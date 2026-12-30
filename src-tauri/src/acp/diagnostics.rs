//! A disposable ACP client and a separate read-only MCP bridge. No project, events or inference.
use super::{
    client::{AcpClientManager, SessionServers},
    config_store::AdapterTrustStore,
    isolation,
    protocol::{AcpHarnessConfig, AgentProvider, PermissionMode},
    providers,
    turn::Mode,
};
use crate::{
    error::{AppError, AppResult},
    mcp_server::{start_guarded_mcp_bridge, LiveBridgeEndpoint},
    workspace::WorkspaceState,
    ManagedAppState,
};
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::{atomic::AtomicBool, Arc},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub directories: Vec<String>,
    pub executable: bool,
    pub login: Option<bool>,
    pub acp: bool,
    pub version: Option<String>,
    pub mcp_tools: Option<usize>,
    /// The test does not download: only saving the agent does.
    pub needs_install: bool,
}

fn unavailable() -> AppError {
    AppError::Acp("Não foi possível preparar o diagnóstico local.".into())
}

fn version(raw: &str) -> Option<String> {
    let v = raw.trim_start_matches('v').split(['-', '+']).next()?;
    let parts = v.split('.').collect::<Vec<_>>();
    ((2..=4).contains(&parts.len())
        && parts
            .iter()
            .all(|n| !n.is_empty() && n.len() <= 5 && n.bytes().all(|c| c.is_ascii_digit())))
    .then(|| v.to_string())
}

async fn check_login(
    config: &AcpHarnessConfig,
    cli: &Path,
    dir: &Path,
    trust: &AdapterTrustStore,
) -> Option<bool> {
    // There is no account to ask about, and only a request to the model tells whether a key works.
    if providers::uses_codex_key(config) {
        return None;
    }
    let args = match config.effective_provider() {
        AgentProvider::Devin | AgentProvider::ClaudeCode => ["auth", "status"],
        AgentProvider::Codex => ["login", "status"],
        AgentProvider::Custom => return None,
    };
    let mut command = Command::new(cli);
    command
        .args(args)
        .current_dir(dir)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if config.effective_provider() == AgentProvider::Codex {
        // The session does not use the login of the terminal.
        command.envs(&config.env);
        isolation::codex_account(config, trust.folder())
            .ok()?
            .apply(&mut command);
    }
    let status = timeout(Duration::from_secs(6), command.status())
        .await
        .ok()?
        .ok()?;
    match status.code() {
        Some(0) => Some(true),
        Some(1) => Some(false),
        _ => None,
    }
}

async fn probe_mcp(exe: &Path, dir: &Path, bridge: &LiveBridgeEndpoint) -> Option<usize> {
    let mut child = Command::new(exe)
        .args(["--mcp-server", "--read-only", "--bridge-addr", &bridge.addr])
        .env(super::BRIDGE_TOKEN_ENV, &bridge.token)
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    let mut output = BufReader::new(child.stdout.take()?).lines();
    let messages = [
        json!({"id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"braid","version":"1"}}}),
        json!({"method":"notifications/initialized"}),
        json!({"id":2,"method":"tools/list","params":{}}),
        json!({"id":3,"method":"tools/call","params":{"name":"list_frames","arguments":{}}}),
    ];
    let mut count = None;
    for mut message in messages {
        message["jsonrpc"] = json!("2.0");
        stdin
            .write_all(format!("{message}\n").as_bytes())
            .await
            .ok()?;
        let Some(id) = message["id"].as_u64() else {
            continue;
        };
        let reply: Value = serde_json::from_str(&output.next_line().await.ok()??).ok()?;
        if reply["id"] != id || reply.get("error").is_some() {
            return None;
        }
        let result = &reply["result"];
        match id {
            1 => {
                result["protocolVersion"].as_str()?;
            }
            2 => {
                let tools = result["tools"].as_array()?;
                if !tools.iter().any(|t| t["name"] == "list_frames")
                    || tools.iter().any(|t| t["name"] == "compose_frame")
                {
                    return None;
                }
                count = Some(tools.len());
            }
            _ => {
                if result["isError"] == true || result["content"][0]["text"] != "[]" {
                    return None;
                }
            }
        }
    }
    drop(stdin);
    child
        .wait()
        .await
        .ok()?
        .success()
        .then_some(count)
        .flatten()
}

/// The session of Codex uses the account that `asked` is about, so its answer is worth more. Without the CLI
/// there is no other.
fn login_after(
    config: &AcpHarnessConfig,
    asked: Option<bool>,
    connected: Result<(), &AppError>,
) -> Option<bool> {
    let account = config.effective_provider() == AgentProvider::Codex
        && !config.use_mock_agent
        && !providers::uses_codex_key(config);
    match connected {
        Ok(()) if account => Some(true),
        Err(AppError::CodexSignIn) => Some(false),
        _ => asked,
    }
}

pub async fn diagnose(mut config: AcpHarnessConfig, exe: PathBuf) -> AppResult<Diagnostic> {
    config.permission_mode = Some(PermissionMode::Manual);
    let (dir, trust, mut report, cli) = tokio::task::spawn_blocking({
        let config = config.clone();
        let exe = exe.clone();
        move || {
            let dir = tempfile::tempdir().map_err(|_| unavailable())?;
            let trust = AdapterTrustStore::default_store().map_err(|_| unavailable())?;
            let (report, cli) = providers::diagnostic_paths(&config, &exe, &trust);
            Ok::<_, AppError>((dir, trust, report, cli))
        }
    })
    .await
    .map_err(|_| unavailable())??;
    let bridge = start_guarded_mcp_bridge(
        Arc::new(Mutex::new(WorkspaceState::empty())),
        |_| {},
        Arc::new(AtomicBool::new(false)),
    )
    .await
    .map_err(|_| unavailable())?;
    report.mcp_tools = timeout(Duration::from_secs(8), probe_mcp(&exe, dir.path(), &bridge))
        .await
        .ok()
        .flatten();
    if let Some(cli) = cli {
        report.login = check_login(&config, &cli, dir.path(), &trust).await;
    }
    if !report.executable {
        return Ok(report);
    }
    let client = AcpClientManager::default();
    let servers = SessionServers {
        bridge: Some((bridge.addr.clone(), bridge.token.clone())),
        read_only: true,
        ..Default::default()
    };
    let connection = client.connect_for_area(
        config.clone(),
        Mode::Design,
        dir.path().to_owned(),
        servers,
        &trust,
        Arc::new(|_| {}),
    );
    if let Ok(connected) = timeout(Duration::from_secs(30), connection).await {
        report.login = login_after(&config, report.login, connected.as_ref().map(|_| ()));
        if let Ok(info) = connected {
            report.acp = info.connected && info.protocol_version == Some(1) && info.mcp_live;
            report.version = info.agent_version.as_deref().and_then(version);
        }
    }
    client.disconnect().await;
    Ok(report)
}

#[tauri::command]
pub(crate) async fn diagnose_agent(
    mut config: AcpHarnessConfig,
    state: tauri::State<'_, ManagedAppState>,
) -> AppResult<Diagnostic> {
    let _turn = state.reserve_turn()?;
    config.keep_sandbox_setting(&state.workspace.lock().acp_config);
    diagnose(config, std::env::current_exe().map_err(|_| unavailable())?).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn the_login_of_codex_is_the_one_of_the_session() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let trust = AdapterTrustStore::with_path(temp.path().join("trust.json"));
        let cli = temp.path().join("codex");
        // Signed in only in the folder that it receives, and with the environment of the person.
        let script = "#!/bin/sh\n[ \"$1 $2\" = 'login status' ] && [ -z \"$CODEX_CONFIG\" ] && [ \"$GIVEN\" = 1 ] && [ -f \"$CODEX_HOME/auth.json\" ]\n";
        std::fs::write(&cli, script).unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
        let personal = temp.path().join("personal");
        let own = temp.path().join("codex-home");
        for folder in [&personal, &own] {
            std::fs::create_dir(folder).unwrap();
        }
        std::fs::write(personal.join("auth.json"), "").unwrap();
        let mut config = AcpHarnessConfig {
            provider: Some(AgentProvider::Codex),
            ..Default::default()
        };
        let env = &mut config.env;
        env.insert("CODEX_HOME".into(), personal.to_str().unwrap().into());
        env.insert("CODEX_CONFIG".into(), "{}".into());
        env.insert("GIVEN".into(), "1".into());
        let check = |config: AcpHarnessConfig| {
            let (cli, dir, trust) = (&cli, temp.path(), &trust);
            async move { check_login(&config, cli, dir, trust).await }
        };
        assert_eq!(check(config.clone()).await, Some(false));
        std::fs::write(own.join("auth.json"), "").unwrap();
        assert_eq!(check(config.clone()).await, Some(true));
        // The session uses the key, and not the account.
        config
            .env
            .insert("CODEX_API_KEY".into(), "sk-PRIVATE".into());
        assert_eq!(check(config).await, None);
    }

    #[test]
    fn a_connection_of_codex_tells_whether_there_is_a_login() {
        let mut config = AcpHarnessConfig {
            provider: Some(AgentProvider::Codex),
            use_mock_agent: false,
            ..Default::default()
        };
        // Without a CLI to ask, or with another answer from it.
        for asked in [None, Some(true), Some(false)] {
            assert_eq!(login_after(&config, asked, Ok(())), Some(true));
            let refused = AppError::CodexSignIn;
            assert_eq!(login_after(&config, asked, Err(&refused)), Some(false));
            let other = AppError::Acp("x".into());
            assert_eq!(login_after(&config, asked, Err(&other)), asked);
        }
        config
            .env
            .insert("OPENAI_API_KEY".into(), "sk-PRIVATE".into());
        assert_eq!(login_after(&config, None, Ok(())), None);
        config.env.clear();
        config.provider = Some(AgentProvider::ClaudeCode);
        assert_eq!(login_after(&config, None, Ok(())), None);
        config.provider = Some(AgentProvider::Codex);
        config.use_mock_agent = true;
        assert_eq!(login_after(&config, None, Ok(())), None);
    }

    #[test]
    fn version_is_numeric_only() {
        assert_eq!(version("v1.2.3-alpha").as_deref(), Some("1.2.3"));
        for raw in ["1.2.3 text", "1.2.3/extra", "other", "1..3", "123456789"] {
            assert!(version(raw).is_none());
        }
    }
}
