//! Signs in to the ChatGPT account of Codex, in the folder that the sessions of Braid use. The adapter opens
//! the browser and Codex keeps the login, so nothing of it passes through here.

use super::client::{agent_command, initialize_params, person_home};
use super::config_store::AdapterTrustStore;
use super::isolation;
use super::protocol::{AcpHarnessConfig, AgentProvider};
use super::providers::{resolve_launch, CODEX_KEYS};
use super::turn::Mode;
use crate::design_systems::plugins::Setup;
use crate::dev_server::runner::ProcessGroup;
use crate::error::{AppError, AppResult};
use crate::ManagedAppState;
use serde_json::{json, Value};
use std::process::Stdio;
use std::time::Duration;
use tauri::State;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout};
use tokio::sync::{watch, Mutex};
use tokio::time::timeout;

const LIMIT: Duration = Duration::from_secs(5 * 60);
/// As in a connection. Until `initialize` is answered, no other session of Codex can start.
const START_LIMIT: Duration = Duration::from_secs(45);

/// At most one runs in the whole app.
#[derive(Default)]
pub(crate) struct CodexSignIn {
    running: Mutex<()>,
    cancelled: watch::Sender<()>,
}

impl CodexSignIn {
    pub async fn run(
        &self,
        config: AcpHarnessConfig,
        trust: &AdapterTrustStore,
        limit: Duration,
    ) -> AppResult<()> {
        // Before everything else, so that no cancellation is missed.
        let mut cancelled = self.cancelled.subscribe();
        let _running = self.running.try_lock().map_err(|_| {
            AppError::Acp("O login do Codex já está em andamento. Conclua no navegador.".into())
        })?;
        // Out of the race below, to wait for its end.
        let mut adapter = None;
        let done = tokio::select! {
            _ = cancelled.changed() => Err(AppError::Acp("O login do Codex foi cancelado.".into())),
            done = timeout(limit, sign_in(config, trust, &mut adapter)) => done.unwrap_or_else(|_| {
                Err(AppError::Acp("O tempo para entrar no Codex acabou. Tente de novo.".into()))
            }),
        };
        if let Some(adapter) = adapter {
            adapter.end().await;
        }
        done
    }

    /// Returns when the process has ended, so that the person can try again at once.
    pub async fn cancel(&self) {
        self.cancelled.send_replace(());
        let _ended = self.running.lock().await;
    }
}

struct Adapter {
    // It starts the server of Codex, which `kill_on_drop` does not reach. Before `child`, because fields are
    // dropped in this order and Windows only finds the tree while the adapter is there.
    group: ProcessGroup,
    child: Child,
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
}

impl Adapter {
    /// `None` when it refuses or ends. Its message can have an address with a token, so it goes nowhere.
    async fn ask(&mut self, id: u64, method: &str, params: Value) -> Option<()> {
        let request = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        let request = format!("{request}\n");
        self.stdin.write_all(request.as_bytes()).await.ok()?;
        while let Ok(Some(line)) = self.lines.next_line().await {
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if message["id"] == id && message.get("method").is_none() {
                return message["result"].is_object().then_some(());
            }
        }
        None
    }

    async fn end(mut self) {
        // Codex answers only after it has saved the login, so there is nothing to wait for.
        self.group.kill();
        let _ = self.child.wait().await;
    }
}

async fn sign_in(
    mut config: AcpHarnessConfig,
    trust: &AdapterTrustStore,
    slot: &mut Option<Adapter>,
) -> AppResult<()> {
    if config.use_mock_agent || config.effective_provider() != AgentProvider::Codex {
        return Err(AppError::Acp(
            "Escolha o Codex em Configurações para entrar na conta.".into(),
        ));
    }
    // The key has a folder of its own, where Codex does not keep a login.
    config
        .env
        .retain(|name, _| !CODEX_KEYS.contains(&name.as_str()));
    let not_started = || {
        AppError::Acp(
            "Não foi possível iniciar o Codex. Confira a instalação em Configurações.".into(),
        )
    };
    let exe = std::env::current_exe().map_err(|_| not_started())?;
    let folder = tempfile::tempdir()?;
    let cwd = folder.path().canonicalize()?;
    // The most restricted area: no session opens here.
    let launch = resolve_launch(&config, Mode::Design, &exe, trust, &cwd)?;
    let home = person_home(&config, trust);
    let setup = Setup::default();
    let mut isolation =
        isolation::prepare(&config, Mode::Design, &home, trust.folder(), &cwd, &setup).await?;
    let lock = isolation.take_lock();

    let mut command = agent_command(&config, &launch, &isolation, &cwd, trust.folder())?;
    command.stderr(Stdio::null());
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command.spawn().map_err(|_| not_started())?;
    let group = ProcessGroup(child.id());
    let stdin = child.stdin.take().ok_or_else(not_started)?;
    let stdout = child.stdout.take().ok_or_else(not_started)?;
    let adapter = slot.insert(Adapter {
        group,
        child,
        stdin,
        lines: BufReader::new(stdout).lines(),
    });

    let started = adapter.ask(1, "initialize", initialize_params(false));
    let started = timeout(START_LIMIT, started).await;
    started.ok().flatten().ok_or_else(not_started)?;
    // Codex has read its files. The wait is long, and another session can start meanwhile: it writes the same
    // files again and never touches the login.
    drop(lock);
    let accepted = adapter.ask(2, "authenticate", json!({"methodId": "chat-gpt"}));
    accepted.await.ok_or_else(|| {
        AppError::Acp(
            "Não foi possível entrar no Codex. Tente de novo ou escolha outro agente.".into(),
        )
    })
}

/// Does not take the turn, because the person can work with another agent while the browser waits.
#[tauri::command]
pub(crate) async fn acp_sign_in(
    state: State<'_, ManagedAppState>,
    sign_in: State<'_, CodexSignIn>,
) -> AppResult<()> {
    let config = state.workspace.lock().acp_config.clone();
    sign_in
        .run(config, &AdapterTrustStore::default_store()?, LIMIT)
        .await
}

#[tauri::command]
pub(crate) async fn acp_cancel_sign_in(sign_in: State<'_, CodexSignIn>) -> AppResult<()> {
    sign_in.cancel().await;
    Ok(())
}
