//! What Braid needs from the real adapters, with a model of this computer: no account, and nothing leaves it. Only npm
//! is used, for the versions that Braid installs. Run it with `pnpm test:agents` before changing one of them.
use super::adapter::{Adapter, AdapterInstaller};
use super::client::{AcpClientManager, EventEmitter, SessionServers};
use super::config_store::AdapterTrustStore;
use super::images::Image;
use super::protocol::{AcpHarnessConfig, AcpSessionInfo, AcpUiEvent, AgentProvider};
use super::question::Field;
use super::resume::Resume;
use super::turn::Mode;
use crate::error::AppResult;
use parking_lot::Mutex;
use serde_json::json;
use std::io::{BufRead, BufReader};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, OnceCell};
use tokio::time::{sleep, timeout};

const LIMIT: Duration = Duration::from_secs(60);

/// The same versions as in the app, kept for the next run.
async fn store() -> AdapterTrustStore {
    static INSTALLED: OnceCell<()> = OnceCell::const_new();
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/agent-contract");
    std::fs::create_dir_all(&folder).unwrap();
    let trust = AdapterTrustStore::with_path(folder.join("trust.json"));
    let install = || async {
        for provider in [AgentProvider::ClaudeCode, AgentProvider::Codex] {
            let config = AcpHarnessConfig { provider: Some(provider), binary: String::new(), ..Default::default() };
            AdapterInstaller::default().ensure(&config, &trust, None, || {}).await.unwrap();
        }
    };
    INSTALLED.get_or_init(install).await;
    trust
}

struct Bench {
    client: Arc<AcpClientManager>,
    config: AcpHarnessConfig,
    folder: tempfile::TempDir,
    trust: AdapterTrustStore,
    /// Ends with its input.
    _model: Child,
    url: String,
    emit: EventEmitter,
    said: Arc<Mutex<String>>,
    asked: Arc<Mutex<Option<(String, Vec<Field>)>>>,
}

impl Bench {
    async fn new(provider: AgentProvider) -> Self {
        Self::with_client(provider, AcpClientManager::default()).await
    }

    async fn with_client(provider: AgentProvider, client: AcpClientManager) -> Self {
        let trust = store().await;
        let folder = tempfile::tempdir().unwrap();
        let place = |name: &str| {
            let path = folder.path().join(name);
            std::fs::create_dir(&path).unwrap();
            path
        };
        let home = place("home");
        let init = Command::new("git").args(["init", "-q"]).arg(place("repo")).status();
        assert!(init.unwrap().success());
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/fake-model.mjs");
        let mut model = Command::new("node").arg(script).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let mut url = String::new();
        BufReader::new(model.stdout.take().unwrap()).read_line(&mut url).unwrap();
        let url = url.trim().to_owned();

        let mut config = AcpHarnessConfig { provider: Some(provider), binary: String::new(), ..Default::default() };
        let mut give = |name: &str, value: &str| config.env.insert(name.into(), value.into());
        give("HOME", home.to_str().unwrap());
        if provider == AgentProvider::ClaudeCode {
            give("ANTHROPIC_BASE_URL", &url);
            give("ANTHROPIC_API_KEY", "local");
            give("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
            give("CLAUDE_CODE_EXECUTABLE", own_program(&trust, provider).to_str().unwrap());
        } else {
            // The configuration of Codex is the one that Braid writes, so the model goes in the command.
            give("CODEX_PATH", local_codex(&trust, folder.path(), &url).to_str().unwrap());
        }

        let client = Arc::new(client);
        let (tx, mut events) = mpsc::unbounded_channel();
        let (said, asked) = (Arc::<Mutex<String>>::default(), Arc::<Mutex<Option<_>>>::default());
        let (person, text, question) = (Arc::downgrade(&client), said.clone(), asked.clone());
        tokio::spawn(async move {
            while let Some(event) = events.recv().await {
                match event {
                    AcpUiEvent::PermissionRequest { request_id, options, .. } => {
                        let once = options.into_iter().find(|it| it.kind == "allow_once").map(|it| it.option_id);
                        let _ = person.upgrade().unwrap().respond_permission(&request_id, once).await;
                    }
                    AcpUiEvent::Question { request_id, fields, .. } => *question.lock() = Some((request_id, fields)),
                    AcpUiEvent::SessionUpdate { update_type, text: Some(more), .. } if update_type == "agent_message_chunk" => {
                        text.lock().push_str(&more);
                    }
                    _ => {}
                }
            }
        });
        let emit: EventEmitter = Arc::new(move |event| drop(tx.send(event)));
        Self { client, config, folder, trust, _model: model, url, emit, said, asked }
    }

    async fn open(&self, area: Mode, resume: Option<Resume>) -> AcpSessionInfo {
        let servers = SessionServers { resume, questions: true, ..Default::default() };
        let (config, repo) = (self.config.clone(), self.folder.path().join("repo"));
        self.client.connect_for_area(config, area, repo, servers, &self.trust, self.emit.clone()).await.unwrap()
    }

    fn start(&self, text: &str) -> tokio::task::JoinHandle<AppResult<String>> {
        let (client, said, text) = (self.client.clone(), self.said.clone(), text.to_owned());
        said.lock().clear();
        tokio::spawn(async move {
            let result = client.send_prompt(text, Arc::new(|_| {})).await?;
            // The last text can come right after the end.
            sleep(Duration::from_millis(200)).await;
            Ok(format!("{} {}", result["stopReason"].as_str().unwrap(), said.lock()))
        })
    }

    /// Why the request ended, and what the agent wrote.
    async fn ask(&self, text: &str) -> AppResult<String> {
        timeout(LIMIT, self.start(text)).await.expect("the request did not end").unwrap()
    }
}

/// The program that comes with the adapter, and not the one of this computer, which can be any.
fn own_program(trust: &AdapterTrustStore, provider: AgentProvider) -> PathBuf {
    let (_, folder) = Adapter::of(provider).unwrap().installed(trust.folder()).unwrap();
    let modules = folder.join("node_modules");
    if provider == AgentProvider::Codex {
        return modules.join(".bin/codex");
    }
    let found = std::fs::read_dir(modules.join("@anthropic-ai")).unwrap().flatten().map(|it| it.path().join("claude"));
    found.filter(|it| it.is_file()).next().unwrap()
}

fn local_codex(trust: &AdapterTrustStore, folder: &Path, url: &str) -> PathBuf {
    let codex = own_program(trust, AgentProvider::Codex);
    let provider = format!(r#"model_providers.local={{name="local",base_url="{url}/v1",wire_api="responses"}}"#);
    // Another model has other tools.
    let model = r#"-c 'model="gpt-5"' -c 'model_provider="local"'"#;
    // When a command is stopped, its sandbox leaves an empty `.git` in every folder that it can write to.
    let sandbox = "-c sandbox_workspace_write.exclude_slash_tmp=true -c sandbox_workspace_write.exclude_tmpdir_env_var=true";
    let script = format!("#!/bin/sh\nexec '{}' {model} -c '{provider}' {sandbox} \"$@\"\n", codex.display());
    let path = folder.join("codex");
    std::fs::write(&path, script).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

/// Codex can write a warning before it.
#[track_caller]
fn says(answer: AppResult<String>, text: &str) {
    let answer = answer.unwrap();
    assert!(answer.starts_with("end_turn") && answer.ends_with(text), "{answer}");
}

fn saved(info: &AcpSessionInfo) -> Option<Resume> {
    Some(Resume { id: info.session_id.clone().unwrap(), key: info.resume_key.clone().unwrap() })
}

/// A command that no other process of this computer has.
fn long_command() -> String {
    format!("sleep {}", 100_000 + u32::from_str_radix(&uuid::Uuid::new_v4().simple().to_string()[..6], 16).unwrap())
}

fn is_running(command: &str) -> bool {
    Command::new("pgrep").args(["-f", &format!("^{command}$")]).stdout(Stdio::null()).status().unwrap().success()
}

async fn until(what: &str, mut done: impl FnMut() -> bool) {
    let wait = async {
        while !done() {
            sleep(Duration::from_millis(50)).await;
        }
    };
    timeout(LIMIT, wait).await.unwrap_or_else(|_| panic!("{what} did not happen"));
}

async fn ends_with_its_commands(provider: AgentProvider) {
    let bench = Bench::new(provider).await;
    bench.open(Mode::Code, None).await;
    let command = long_command();
    let request = bench.start(&format!("RUN: {command}"));
    until("the command", || is_running(&command)).await;
    bench.client.disconnect().await;
    assert!(!is_running(&command));
    assert!(request.await.unwrap().is_err());
}

async fn cancels_and_goes_on(provider: AgentProvider) {
    let bench = Bench::new(provider).await;
    let first = bench.open(Mode::Code, None).await;
    let command = long_command();
    let request = bench.start(&format!("RUN: {command}"));
    until("the command", || is_running(&command)).await;
    // Codex does end one that has just started.
    sleep(Duration::from_secs(1)).await;
    bench.client.cancel_turn().await.unwrap();
    let ended = timeout(LIMIT, request).await.unwrap().unwrap().unwrap();
    assert!(ended.starts_with("cancelled"), "{ended}");
    assert!(!is_running(&command));
    if !bench.client.status().await.connected {
        assert!(bench.open(Mode::Code, saved(&first)).await.resumed);
    }
    says(bench.ask(&format!("FIND: {command}")).await, "found");
}

async fn resumes_with_what_the_tools_said(provider: AgentProvider) {
    let bench = Bench::new(provider).await;
    let first = bench.open(Mode::Code, None).await;
    assert!(!first.resumed);
    bench.ask("RUN: echo secret-$((6*7))").await.unwrap();
    bench.client.disconnect().await;

    let second = bench.open(Mode::Code, saved(&first)).await;
    assert!(second.resumed);
    assert_eq!(second.session_id, first.session_id);
    says(bench.ask("FIND: secret-42").await, "found");

    // The other chat never gets it.
    assert!(!bench.open(Mode::Design, saved(&first)).await.resumed);
    says(bench.ask("FIND: secret-42").await, "missing");
}

async fn starts_over_without_the_session(provider: AgentProvider) {
    let bench = Bench::new(provider).await;
    let mut lost = saved(&bench.open(Mode::Code, None).await).unwrap();
    bench.client.disconnect().await;
    lost.id = uuid::Uuid::new_v4().to_string();
    let info = bench.open(Mode::Code, Some(lost.clone())).await;
    assert!(!info.resumed);
    assert_ne!(info.session_id, Some(lost.id));
    says(bench.ask("SAY: new").await, "new");
}

async fn comes_back_after_the_agent_dies(provider: AgentProvider) {
    let bench = Bench::new(provider).await;
    let first = bench.open(Mode::Code, None).await;
    bench.ask("SAY: before").await.unwrap();
    let request = if provider == AgentProvider::ClaudeCode {
        bench.start("RUN: kill -9 $PPID")
    } else {
        let request = bench.start("SLOW: 30");
        until("the answer", || !bench.said.lock().is_empty()).await;
        // Only the program of Codex has the address of the model, and not the adapter.
        assert!(Command::new("pkill").args(["-KILL", "-f", &bench.url]).status().unwrap().success());
        request
    };
    let error = timeout(LIMIT, request).await.expect("the request did not end").unwrap().unwrap_err();
    assert!(error.to_string().contains("encerrou"), "{error}");
    // The adapter of Codex starts its program again, and then the session is still open.
    if !bench.client.status().await.connected {
        assert!(bench.open(Mode::Code, saved(&first)).await.resumed);
    }
    says(bench.ask("FIND: before").await, "found");
}

async fn tells_about_the_limit(provider: AgentProvider) {
    let bench = Bench::new(provider).await;
    bench.open(Mode::Code, None).await;
    let error = bench.ask("LIMIT: now").await.unwrap_err().to_string();
    // With a key, Claude Code only tells when the limit of an account ends in some versions.
    let told = error.contains("Ele volta às") || (provider == AgentProvider::ClaudeCode && error.contains("excesso de uso"));
    assert!(told, "{error}");
    assert!(!error.contains("RAW-LIMIT"), "{error}");
}

async fn takes_a_message_during_the_request(provider: AgentProvider) {
    let bench = Bench::new(provider).await;
    assert!(bench.open(Mode::Code, None).await.steering);
    let command = "sleep 4.125";
    let request = bench.start(&format!("RUN: {command}"));
    until("the command", || is_running(command)).await;
    assert!(bench.client.steer("use the blue one".into()).await.unwrap());
    assert!(timeout(LIMIT, request).await.unwrap().unwrap().unwrap().starts_with("end_turn"));
    says(bench.ask("FIND: use the blue one").await, "found");
    assert!(!bench.client.steer("too late".into()).await.unwrap());
}

async fn takes_images(provider: AgentProvider) {
    let bench = Bench::new(provider).await;
    bench.open(Mode::Code, None).await;
    let pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let image = Image { mime_type: "image/png".into(), data: pixel.into() };
    let (client, cancel) = (&bench.client, bench.client.cancellation());
    client.send_prepared_prompt("IMAGES: how many".into(), vec![image], Arc::new(|_| {}), &cancel).await.unwrap();
    until("the answer", || bench.said.lock().contains("1 images")).await;
}

async fn is_released_and_comes_back(provider: AgentProvider) {
    let client = AcpClientManager::with_idle_limit(Duration::from_secs(4));
    let bench = Bench::with_client(provider, client).await;
    let first = bench.open(Mode::Code, None).await;
    bench.ask("SAY: before").await.unwrap();
    let wait = async {
        while bench.client.status().await.connected {
            sleep(Duration::from_millis(200)).await;
        }
    };
    timeout(LIMIT, wait).await.expect("the agent was not released");
    assert!(bench.open(Mode::Code, saved(&first)).await.resumed);
    says(bench.ask("FIND: before").await, "found");
}

macro_rules! contract {
    ($($name:ident),+ $(,)?) => {$(
        mod $name {
            use super::AgentProvider;

            #[tokio::test(flavor = "multi_thread")]
            #[ignore = "installs the adapters"]
            async fn claude_code() {
                super::$name(AgentProvider::ClaudeCode).await;
            }

            #[tokio::test(flavor = "multi_thread")]
            #[ignore = "installs the adapters"]
            async fn codex() {
                super::$name(AgentProvider::Codex).await;
            }
        }
    )+};
}

contract!(
    ends_with_its_commands,
    cancels_and_goes_on,
    resumes_with_what_the_tools_said,
    starts_over_without_the_session,
    comes_back_after_the_agent_dies,
    tells_about_the_limit,
    takes_a_message_during_the_request,
    takes_images,
    is_released_and_comes_back,
);

/// Codex only asks in its plan mode, which Braid does not use.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "installs the adapters"]
async fn claude_code_asks_and_gets_the_answer() {
    let bench = Bench::new(AgentProvider::ClaudeCode).await;
    bench.open(Mode::Code, None).await;
    let request = bench.start("ASK: a color");
    until("the question", || bench.asked.lock().is_some()).await;
    let (id, fields) = bench.asked.lock().take().unwrap();
    assert!(fields.len() == 2 && fields[0].options.len() == 2 && fields[1].note, "{fields:?}");
    let answer = json!({ &fields[0].key: fields[0].options[1].value });
    bench.client.answer_question(&id, answer.as_object().cloned()).unwrap();
    assert!(timeout(LIMIT, request).await.unwrap().unwrap().unwrap().starts_with("end_turn"));
    says(bench.ask("FIND: Verde").await, "found");
}
