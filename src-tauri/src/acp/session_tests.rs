//! The life of a session with a scripted agent: how it ends, fails, comes back and talks during a request.
use super::client::{AcpClientManager, EventEmitter, SessionServers};
use super::config_store::AdapterTrustStore;
use super::protocol::{AcpHarnessConfig, AcpSessionInfo, AcpUiEvent, AgentProvider};
use super::resume::Resume;
use super::turn::Mode;
use crate::error::{AppError, AppResult};
use serde_json::{json, Value};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::time::timeout;

const NAME: &str = "acp::session_tests::scripted_agent";

/// The agent of these tests. The text of a request tells what it does with it.
#[test]
fn scripted_agent() {
    let Ok(folder) = std::env::var("BRAID_TEST_SESSION") else {
        return;
    };
    if folder == "command" {
        std::thread::sleep(Duration::from_secs(60));
        return;
    }
    println!();
    let folder = PathBuf::from(folder);
    let given = |name: &str| -> Value {
        let text = std::env::var(name).unwrap_or_default();
        serde_json::from_str(&text).unwrap_or_default()
    };
    let send = |message: Value| {
        println!("{message}");
        std::io::stdout().flush().unwrap();
    };
    let say = |session: &Value, text: &str| {
        let update = json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}});
        send(json!({"method": "session/update", "params": {"sessionId": session, "update": update}}));
    };
    let mut mode = given("BRAID_TEST_MODE").as_str().unwrap_or("default").to_owned();
    let (mut dead, mut running) = (false, None);
    for line in std::io::stdin().lines() {
        let message: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let mut log = std::fs::OpenOptions::new().create(true).append(true).open(folder.join("log")).unwrap();
        writeln!(log, "{message}").unwrap();
        let (id, params) = (&message["id"], &message["params"]);
        let session = &params["sessionId"];
        let options = |mode: &str| {
            let modes = ["default", "acceptEdits", "bypassPermissions", "agent", "workspace-write"];
            let modes = modes.map(|mode| json!({"value": mode, "name": mode}));
            json!([{"id": "mode", "category": "mode", "currentValue": mode, "options": modes}])
        };
        let result = match message["method"].as_str() {
            // What the person answered to the question of the running request.
            None if id == 500 => {
                let Some((prompt, session)): Option<(Value, Value)> = running.take() else {
                    continue;
                };
                say(&session, &format!("answer:{}", message["result"]));
                send(json!({"id": prompt, "result": {"stopReason": "end_turn"}}));
                continue;
            }
            Some("initialize") => {
                if let Some(text) = given("BRAID_TEST_STDERR").as_str() {
                    eprintln!("{text}");
                }
                json!({
                    "protocolVersion": 1,
                    "agentCapabilities": given("BRAID_TEST_CAPABILITIES"),
                    "_meta": {"steering": {"supported": true}},
                })
            }
            Some("session/new") if given("BRAID_TEST_NEW")["error"].is_object() => {
                send(json!({"id": id, "error": given("BRAID_TEST_NEW")["error"]}));
                continue;
            }
            Some("session/new") => json!({"sessionId": "fresh", "configOptions": options(&mode)}),
            Some("session/resume" | "session/load") if session == "lost" => {
                send(json!({"id": id, "error": {"code": -32002, "message": "Resource not found"}}));
                continue;
            }
            Some(method @ ("session/resume" | "session/load")) => {
                if method == "session/load" {
                    say(session, "an answer of the past");
                    let update = json!({"sessionUpdate": "tool_call", "toolCallId": "old", "title": "mcp__braid__startup", "status": "failed"});
                    send(json!({"method": "session/update", "params": {"sessionId": session, "update": update}}));
                }
                json!({"configOptions": options(&mode)})
            }
            Some("session/set_config_option") => {
                mode = params["value"].as_str().unwrap().into();
                json!({"configOptions": options(&mode)})
            }
            Some("quota/status") => given("BRAID_TEST_QUOTA"),
            Some("session/cancel") => {
                let (prompt, _) = running.take().unwrap();
                send(json!({"id": prompt, "result": {"stopReason": "cancelled"}}));
                continue;
            }
            Some("_session/steering") => match &running {
                None => json!({"outcome": "promptRequired", "reason": "noRunningTurn"}),
                Some((prompt, session)) => {
                    send(json!({"id": id, "result": {"outcome": "injected"}}));
                    say(session, params["prompt"][0]["text"].as_str().unwrap());
                    send(json!({"id": prompt, "result": {"stopReason": "end_turn"}}));
                    running = None;
                    continue;
                }
            },
            Some("session/prompt") => {
                let blocks = params["prompt"].as_array().unwrap();
                let texts = blocks.iter().rev().filter_map(|block| block["text"].as_str());
                let text = texts.last().unwrap();
                if dead {
                    send(json!({"id": id, "error": {"code": -32002, "message": "Resource not found"}}));
                    continue;
                }
                match text.split_once(' ').unwrap_or((text, "")) {
                    ("hang", _) => {
                        command(&folder);
                        continue;
                    }
                    (text @ ("wait" | "run"), _) => {
                        if text == "run" {
                            command(&folder);
                        }
                        running = Some((id.clone(), session.clone()));
                        continue;
                    }
                    ("leave", _) => {
                        command(&folder);
                        json!({"stopReason": "end_turn"})
                    }
                    ("tool", _) => {
                        let update = json!({"sessionUpdate": "tool_call", "toolCallId": "t", "title": "Run", "status": "completed"});
                        send(json!({"method": "session/update", "params": {"sessionId": session, "update": update}}));
                        std::thread::sleep(Duration::from_millis(50));
                        command(&folder);
                        json!({"stopReason": "end_turn"})
                    }
                    ("crash", _) => {
                        dead = true;
                        let text = "Internal error: The Claude Agent process exited unexpectedly. Please start a new session.";
                        send(json!({"id": id, "error": {"code": -32603, "message": text}}));
                        continue;
                    }
                    ("error", error) => {
                        send(json!({"id": id, "error": serde_json::from_str::<Value>(error).unwrap()}));
                        continue;
                    }
                    ("exit", code) => std::process::exit(code.parse().unwrap()),
                    ("ask", form) => {
                        running = Some((id.clone(), session.clone()));
                        let mut params: Value = serde_json::from_str(form).unwrap();
                        params["sessionId"] = session.clone();
                        send(json!({"id": 500, "method": "elicitation/create", "params": params}));
                        if params["withdrawn"] == true {
                            send(json!({"method": "$/cancel_request", "params": {"requestId": 500}}));
                        }
                        continue;
                    }
                    ("permit", command) => {
                        running = Some((id.clone(), session.clone()));
                        let kinds = ["allow_once", "allow_always", "reject_once"];
                        let options = kinds.map(|kind| json!({"optionId": kind, "name": kind, "kind": kind}));
                        let call = json!({"toolCallId": "t", "name": "Bash", "title": command, "rawInput": {"command": command}});
                        let params = json!({"sessionId": session, "toolCall": call, "options": options});
                        send(json!({"id": 500, "method": "session/request_permission", "params": params}));
                        continue;
                    }
                    _ => json!({"stopReason": "end_turn"}),
                }
            }
            _ => continue,
        };
        send(json!({"id": id, "result": result}));
    }
    std::process::exit(0);
}

/// A process that does not look at anything, as a command that the agent runs.
fn command(folder: &std::path::Path) {
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([NAME, "--exact"])
        .env("BRAID_TEST_SESSION", "command")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    std::fs::write(folder.join("partial"), child.id().to_string()).unwrap();
    std::fs::rename(folder.join("partial"), folder.join("pid")).unwrap();
}

struct Agent {
    client: Arc<AcpClientManager>,
    folder: tempfile::TempDir,
    config: AcpHarnessConfig,
    events: mpsc::UnboundedReceiver<AcpUiEvent>,
    emit: EventEmitter,
}

impl Agent {
    fn new(provider: AgentProvider, env: &[(&str, Value)]) -> Self {
        let folder = tempfile::tempdir().unwrap();
        std::fs::create_dir(folder.path().join("repo")).unwrap();
        let mut config = AcpHarnessConfig {
            provider: Some(provider),
            binary: std::env::current_exe().unwrap().to_string_lossy().into_owned(),
            args: [NAME, "--exact", "--nocapture"].map(Into::into).into(),
            ..Default::default()
        };
        config.env.insert("BRAID_TEST_SESSION".into(), folder.path().to_string_lossy().into_owned());
        config.env.extend(env.iter().map(|(name, value)| (name.to_string(), value.to_string())));
        let (tx, events) = mpsc::unbounded_channel();
        let emit: EventEmitter = Arc::new(move |event| {
            let _ = tx.send(event);
        });
        Self { client: Arc::default(), folder, config, events, emit }
    }

    fn claude(env: &[(&str, Value)]) -> Self {
        Self::new(AgentProvider::ClaudeCode, env)
    }

    async fn connect(&self) -> AppResult<AcpSessionInfo> {
        self.connect_with(Mode::Code, SessionServers { questions: true, ..Default::default() }).await
    }

    async fn connect_with(&self, area: Mode, servers: SessionServers) -> AppResult<AcpSessionInfo> {
        let trust = AdapterTrustStore::with_path(self.folder.path().join("trust.json"));
        let (config, cwd) = (self.config.clone(), self.folder.path().join("repo"));
        let connection = self.client.connect_for_area(config, area, cwd, servers, &trust, self.emit.clone());
        timeout(Duration::from_secs(20), connection).await.unwrap()
    }

    async fn resume(&self, area: Mode, session: &str, key: &str) -> AcpSessionInfo {
        let resume = Some(Resume { id: session.into(), key: key.into() });
        self.connect_with(area, SessionServers { resume, questions: true, ..Default::default() }).await.unwrap()
    }

    fn start(&self, text: &str) -> tokio::task::JoinHandle<AppResult<Value>> {
        let (client, text) = (self.client.clone(), text.to_owned());
        tokio::spawn(async move { client.send_prompt(text, Arc::new(|_| {})).await })
    }

    async fn send(&self, text: &str) -> AppResult<Value> {
        timeout(Duration::from_secs(20), self.start(text)).await.unwrap().unwrap()
    }

    /// The process that the agent started.
    async fn command(&self) -> u32 {
        for _ in 0..400 {
            if let Ok(pid) = std::fs::read_to_string(self.folder.path().join("pid")) {
                return pid.parse().unwrap();
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("the agent did not run its command");
    }

    fn received(&self, method: &str) -> Vec<Value> {
        let log = std::fs::read_to_string(self.folder.path().join("log")).unwrap_or_default();
        let messages = log.lines().map(|line| serde_json::from_str::<Value>(line).unwrap());
        messages.filter(|message| message["method"] == method).collect()
    }

    async fn until_received(&self, method: &str) {
        for _ in 0..400 {
            if !self.received(method).is_empty() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("the agent did not receive {method}");
    }

    /// The first event that `pick` takes.
    async fn until_told<T>(&mut self, pick: impl Fn(&AcpUiEvent) -> Option<T>) -> T {
        let wait = async {
            loop {
                if let Some(found) = pick(&self.events.recv().await.unwrap()) {
                    return found;
                }
            }
        };
        timeout(Duration::from_secs(20), wait).await.expect("the event did not come")
    }

    fn told(&mut self) -> Vec<AcpUiEvent> {
        std::iter::from_fn(|| self.events.try_recv().ok()).collect()
    }
}

fn refused(answer: AppResult<Value>) -> String {
    answer.unwrap_err().to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_request_that_is_closed_ends_only_after_the_command_of_the_agent() {
    let agent = Agent::claude(&[]);
    agent.connect().await.unwrap();
    let request = agent.start("hang");
    let command = agent.command().await;
    assert!(super::process::is_alive(command));
    agent.client.close();
    assert!(!agent.client.status().await.connected);
    assert!(timeout(Duration::from_secs(10), request).await.unwrap().unwrap().is_err());
    assert!(!super::process::is_alive(command));
}

#[tokio::test(flavor = "multi_thread")]
async fn another_connection_waits_for_the_last_agent_to_end() {
    let agent = Agent::claude(&[]);
    agent.connect().await.unwrap();
    let request = agent.start("hang");
    let command = agent.command().await;
    agent.client.close();
    agent.connect().await.unwrap();
    assert!(!super::process::is_alive(command));
    assert!(request.await.unwrap().is_err());
    assert!(agent.client.status().await.connected);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_that_lost_its_session_is_not_connected() {
    let mut agent = Agent::claude(&[]);
    agent.connect().await.unwrap();
    let error = refused(agent.send("crash").await);
    assert!(error.contains("O Claude Code encerrou no meio do pedido"), "{error}");
    assert!(!agent.client.status().await.connected);
    assert!(agent.told().iter().any(|event| matches!(event, AcpUiEvent::Disconnected { .. })));
    // The next one works, without opening the app again.
    agent.connect().await.unwrap();
    assert_eq!(agent.send("hello").await.unwrap()["stopReason"], "end_turn");
    assert_eq!(agent.received("session/prompt").len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_request_that_found_no_session_says_that_it_was_not_read() {
    for error in [
        json!({"code": -32002, "message": "Resource not found"}),
        json!({"code": -32603, "message": "Internal error", "data": {"details": "thread not found: 01a2"}}),
    ] {
        let agent = Agent::new(AgentProvider::Codex, &[("BRAID_TEST_MODE", json!("agent"))]);
        agent.connect().await.unwrap();
        let answer = agent.send(&format!("error {error}")).await;
        assert!(matches!(answer, Err(AppError::SessionGone)), "{answer:?}");
        assert!(!agent.client.status().await.connected);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failure_is_told_in_the_words_of_braid_without_what_the_agent_wrote() {
    let private = "PRIVATE spawn /home/someone/claude ENOENT";
    let mut agent = Agent::claude(&[
        ("BRAID_TEST_STDERR", json!(private)),
        ("BRAID_TEST_NEW", json!({"error": {"code": -32603, "message": "Internal error",
            "data": {"details": "Claude Code native binary not found at /PRIVATE/claude."}}})),
    ]);
    let error = agent.connect().await.unwrap_err().to_string();
    assert!(error.starts_with("O Claude Code não foi encontrado neste computador."), "{error}");
    agent.config.env.remove("BRAID_TEST_NEW");
    agent.connect().await.unwrap();
    let unknown = json!({"code": -32603, "message": "Internal error", "data": {"details": "PRIVATE"}});
    let unknown = refused(agent.send(&format!("error {unknown}")).await);
    assert!(unknown.contains("O Claude Code falhou e não disse o motivo"), "{unknown}");
    let ended = refused(agent.send("exit 3").await);
    assert!(ended.contains("código 3"), "{ended}");
    let told = serde_json::to_string(&agent.told()).unwrap();
    for text in [error, unknown, ended, told] {
        assert!(!text.contains("PRIVATE") && !text.contains("ENOENT"), "{text}");
    }
    // Nor in the files of the app, apart from the log that this test writes.
    for entry in walkdir::WalkDir::new(agent.folder.path()) {
        let entry = entry.unwrap();
        if entry.file_type().is_file() && entry.file_name() != "log" {
            let content = std::fs::read(entry.path()).unwrap();
            assert!(!String::from_utf8_lossy(&content).contains("PRIVATE"), "{:?}", entry.path());
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn codex_without_its_program_says_so_from_what_only_the_stderr_has() {
    let text = "[SYSTEM_ERROR] [APP-SERVER EXIT] The Codex app-server could not be started (spawn /x ENOENT): {}";
    let agent = Agent::new(AgentProvider::Codex, &[
        ("BRAID_TEST_STDERR", json!(text)),
        ("BRAID_TEST_NEW", json!({"error": {"code": -32603, "message": "Internal error",
            "data": {"details": "Connection is disposed."}}})),
    ]);
    let error = agent.connect().await.unwrap_err().to_string();
    assert!(error.starts_with("O Codex não foi encontrado neste computador."), "{error}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_reaches_the_request_in_progress() {
    let mut agent = Agent::claude(&[]);
    assert!(agent.connect().await.unwrap().steering);
    assert!(!agent.client.steer("too early".into()).await.unwrap());
    let request = agent.start("wait");
    agent.until_received("session/prompt").await;
    // Only one request at a time, whatever else is asked meanwhile.
    assert!(refused(agent.send("another").await).contains("already in progress"));
    assert!(agent.client.steer("use blue".into()).await.unwrap());
    assert_eq!(request.await.unwrap().unwrap()["stopReason"], "end_turn");
    assert!(agent.told().iter().any(|event| matches!(event,
        AcpUiEvent::SessionUpdate { text: Some(text), .. } if text == "use blue")));
    assert!(!agent.client.steer("too late".into()).await.unwrap());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_command_that_outlives_its_cancelled_request_ends_with_the_agent() {
    let agent = Agent::claude(&[resumes()]);
    let info = agent.connect().await.unwrap();
    let request = agent.start("run");
    let command = agent.command().await;
    agent.client.cancel_turn().await.unwrap();
    assert_eq!(request.await.unwrap().unwrap()["stopReason"], "cancelled");
    assert!(!super::process::is_alive(command));
    assert!(!agent.client.status().await.connected);
    assert!(agent.resume(Mode::Code, "fresh", &info.resume_key.unwrap()).await.resumed);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancelled_request_does_not_end_what_an_earlier_one_left_running() {
    let agent = Agent::claude(&[resumes()]);
    agent.connect().await.unwrap();
    agent.send("leave").await.unwrap();
    let server = agent.command().await;
    let request = agent.start("wait");
    for _ in 0..400 {
        if agent.received("session/prompt").len() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    agent.client.cancel_turn().await.unwrap();
    assert_eq!(request.await.unwrap().unwrap()["stopReason"], "cancelled");
    assert!(super::process::is_alive(server));
    assert!(agent.client.status().await.connected);
}

fn resumes() -> (&'static str, Value) {
    ("BRAID_TEST_CAPABILITIES", json!({"sessionCapabilities": {"resume": {}}, "loadSession": true}))
}

#[tokio::test(flavor = "multi_thread")]
async fn a_conversation_goes_on_in_another_process_with_everything_that_isolates_it() {
    let agent = Agent::claude(&[resumes()]);
    let first = agent.connect().await.unwrap();
    assert!(!first.resumed);
    let key = first.resume_key.unwrap();
    let again = agent.resume(Mode::Code, "earlier", &key).await;
    assert!(again.resumed && again.connected);
    assert_eq!(again.session_id.as_deref(), Some("earlier"));
    assert_eq!(again.resume_key, Some(key));
    // The adapter does not keep what Braid sends with a session.
    let mut resumed = agent.received("session/resume").remove(0)["params"].take();
    assert_eq!(resumed.as_object_mut().unwrap().remove("sessionId"), Some(json!("earlier")));
    let new = agent.received("session/new");
    assert_eq!(new.len(), 1);
    assert_eq!(resumed, new[0]["params"]);
    assert_eq!(resumed["_meta"]["claudeCode"]["options"]["settingSources"], json!([]));
    assert!(agent.received("session/load").is_empty());
    agent.send("hello").await.unwrap();
    assert_eq!(agent.received("session/prompt")[0]["params"]["sessionId"], "earlier");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_mode_of_the_settings_wins_over_the_one_of_the_earlier_session() {
    // The agent comes back in the mode where it was.
    let agent = Agent::claude(&[resumes(), ("BRAID_TEST_MODE", json!("bypassPermissions"))]);
    let key = agent.connect().await.unwrap().resume_key.unwrap();
    let info = agent.resume(Mode::Code, "earlier", &key).await;
    assert_eq!(info.details.mode(), Some("default"));
    assert_eq!(agent.received("session/set_config_option").last().unwrap()["params"]["sessionId"], "earlier");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_of_other_circumstances_does_not_come_back() {
    let mut agent = Agent::claude(&[resumes()]);
    let key = agent.connect().await.unwrap().resume_key.unwrap();
    let design = agent.resume(Mode::Design, "earlier", &key).await;
    assert!(!design.resumed);
    assert_ne!(design.resume_key.as_ref(), Some(&key));
    assert!(!agent.resume(Mode::Presentation, "earlier", design.resume_key.as_ref().unwrap()).await.resumed);
    // One that could write, in a connection that only reads.
    let only_reads = |key: &str| SessionServers {
        review_only: true,
        resume: Some(Resume { id: "earlier".into(), key: key.into() }),
        ..Default::default()
    };
    let review = agent.connect_with(Mode::Code, only_reads(&key)).await.unwrap();
    assert!(!review.resumed);
    let review_key = review.resume_key.unwrap();
    assert!(!agent.resume(Mode::Code, "earlier", &review_key).await.resumed);
    // Another account, which is another place for the sessions.
    agent.config.env.insert("ANTHROPIC_API_KEY".into(), "PRIVATE-KEY".into());
    let other = agent.resume(Mode::Code, "earlier", &key).await;
    assert!(!other.resumed);
    assert_ne!(other.resume_key.as_ref(), Some(&key));
    // The saved key never tells a value, and another value is the same account type.
    agent.config.env.insert("ANTHROPIC_API_KEY".into(), "ANOTHER-KEY".into());
    assert_eq!(agent.connect().await.unwrap().resume_key, other.resume_key);
    agent.config.env.remove("ANTHROPIC_API_KEY");
    // Written by hand in the saved conversation.
    assert!(!agent.resume(Mode::Code, "../earlier", &key).await.resumed);
    assert!(agent.received("session/resume").is_empty());

    assert!(agent.connect_with(Mode::Code, only_reads(&review_key)).await.unwrap().resumed);
    let resumed = agent.received("session/resume").remove(0);
    let refused = &resumed["params"]["_meta"]["claudeCode"]["options"]["disallowedTools"];
    assert_eq!(refused, &json!(["Bash", "Edit", "Write", "NotebookEdit"]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_that_is_gone_gives_its_place_to_a_new_one() {
    let agent = Agent::claude(&[resumes()]);
    let key = agent.connect().await.unwrap().resume_key.unwrap();
    let info = agent.resume(Mode::Code, "lost", &key).await;
    assert!(info.connected && !info.resumed);
    assert_eq!(info.session_id.as_deref(), Some("fresh"));
    assert_eq!(agent.send("hello").await.unwrap()["stopReason"], "end_turn");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_that_repeats_the_conversation_does_not_show_it_again() {
    let mut agent = Agent::claude(&[("BRAID_TEST_CAPABILITIES", json!({"loadSession": true}))]);
    let bridge = || Some(("127.0.0.1:1".to_owned(), "token".to_owned()));
    let servers = SessionServers { bridge: bridge(), ..Default::default() };
    let key = agent.connect_with(Mode::Code, servers).await.unwrap().resume_key.unwrap();
    agent.told();
    let resume = Some(Resume { id: "earlier".into(), key });
    let servers = SessionServers { bridge: bridge(), resume, ..Default::default() };
    let info = agent.connect_with(Mode::Code, servers).await.unwrap();
    assert!(info.resumed);
    // An old failure is not one of this connection.
    assert!(info.mcp_attached && info.failed.is_empty());
    assert!(!agent.told().iter().any(|event| matches!(event,
        AcpUiEvent::SessionUpdate { .. } | AcpUiEvent::Error { .. })));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_that_cannot_resume_gives_no_key() {
    let agent = Agent::claude(&[]);
    assert_eq!(agent.connect().await.unwrap().resume_key, None);
}

/// With an agent that is left alone for so long that it ends.
fn idle(env: &[(&str, Value)]) -> Agent {
    let mut agent = Agent::claude(env);
    agent.client = Arc::new(AcpClientManager::with_idle_limit(Duration::from_millis(400)));
    agent
}

impl Agent {
    async fn is_released(&self, within: Duration) -> bool {
        let start = std::time::Instant::now();
        while start.elapsed() < within {
            if !self.client.status().await.connected {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        false
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_that_nobody_uses_ends_and_its_session_goes_on() {
    let mut agent = idle(&[resumes()]);
    let key = agent.connect().await.unwrap().resume_key.unwrap();
    agent.send("hello").await.unwrap();
    assert!(agent.is_released(Duration::from_secs(10)).await);
    assert!(agent.told().iter().any(|event| matches!(event,
        AcpUiEvent::Disconnected { reason } if reason.contains("liberar memória"))));
    assert!(agent.resume(Mode::Code, "fresh", &key).await.resumed);
    agent.send("hello").await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_is_not_released_while_it_works_or_waits_for_the_person() {
    let agent = idle(&[resumes()]);
    agent.connect().await.unwrap();
    let request = agent.start("wait");
    assert!(!agent.is_released(Duration::from_millis(1500)).await);
    assert!(agent.client.steer("end".into()).await.unwrap());
    request.await.unwrap().unwrap();
    // While the app prepares a request, which the agent does not know about yet.
    let preparing = agent.client.cancellation();
    assert!(!agent.is_released(Duration::from_millis(1500)).await);
    drop(preparing);
    assert!(agent.is_released(Duration::from_secs(10)).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_agent_left_running_keeps_it_open() {
    let agent = idle(&[resumes()]);
    agent.connect().await.unwrap();
    agent.send("tool").await.unwrap();
    let command = agent.command().await;
    assert!(!agent.is_released(Duration::from_millis(1500)).await);
    assert!(super::process::is_alive(command));
    super::process::end(command);
    assert!(agent.is_released(Duration::from_secs(10)).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_agent_runs_for_itself_does_not_keep_it_open() {
    let agent = idle(&[resumes()]);
    agent.connect().await.unwrap();
    // As an MCP server, which starts without a tool being called.
    agent.send("leave").await.unwrap();
    assert!(agent.is_released(Duration::from_secs(10)).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_that_would_lose_its_session_is_never_released() {
    let agent = idle(&[]);
    agent.connect().await.unwrap();
    assert!(!agent.is_released(Duration::from_millis(1500)).await);
}

fn permission(event: &AcpUiEvent) -> Option<(String, Vec<String>)> {
    let AcpUiEvent::PermissionRequest { request_id, options, .. } = event else {
        return None;
    };
    Some((request_id.clone(), options.iter().map(|it| it.option_id.clone()).collect()))
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_person_allowed_survives_a_release_and_not_a_disconnection() {
    let mut agent = idle(&[resumes()]);
    let key = agent.connect().await.unwrap().resume_key.unwrap();
    let request = agent.start("permit ls");
    let (id, options) = agent.until_told(permission).await;
    agent.client.respond_permission(&id, Some(options[1].clone())).await.unwrap();
    request.await.unwrap().unwrap();
    assert!(agent.is_released(Duration::from_secs(10)).await);
    assert!(agent.resume(Mode::Code, "fresh", &key).await.resumed);
    agent.told();
    agent.send("permit ls").await.unwrap();
    assert!(!agent.told().iter().any(|event| permission(event).is_some()));
    agent.client.disconnect().await;
    assert!(agent.resume(Mode::Code, "fresh", &key).await.resumed);
    let request = agent.start("permit ls");
    let (id, _) = agent.until_told(permission).await;
    agent.client.respond_permission(&id, None).await.unwrap();
    request.await.unwrap().unwrap();
}

fn question(event: &AcpUiEvent) -> Option<(String, String, Vec<super::question::Field>)> {
    let AcpUiEvent::Question { request_id, message, fields, .. } = event else {
        return None;
    };
    Some((request_id.clone(), message.clone(), fields.clone()))
}

fn answer(events: &[AcpUiEvent]) -> Value {
    let texts = events.iter().filter_map(|event| match event {
        AcpUiEvent::SessionUpdate { text: Some(text), .. } => text.strip_prefix("answer:"),
        _ => None,
    });
    serde_json::from_str(texts.last().unwrap()).unwrap()
}

/// As `AskUserQuestion` of Claude Code arrives.
fn form() -> Value {
    let options = json!([{"const": "Blue", "title": "Blue", "description": "The brand"}, {"const": "Red", "title": "Red"}]);
    json!({"mode": "form", "message": "Which color?", "requestedSchema": {"type": "object", "properties": {
        "question_0": {"type": "string", "title": "Color", "oneOf": options},
        "question_0_custom": {"type": "string", "title": "Other", "description": "Type your own answer"},
    }}})
}

#[tokio::test(flavor = "multi_thread")]
async fn the_person_answers_a_question_of_the_agent() {
    let mut agent = Agent::claude(&[]);
    agent.connect().await.unwrap();
    let declared = &agent.received("initialize")[0]["params"]["clientCapabilities"];
    assert_eq!(declared["elicitation"], json!({"form": {}}));
    let request = agent.start(&format!("ask {}", form()));
    let (id, message, fields) = agent.until_told(question).await;
    assert_eq!(message, "Which color?");
    assert_eq!(fields.len(), 2);
    let given = json!({"question_0": "Green"}).as_object().cloned();
    assert!(agent.client.answer_question(&id, given).is_err());
    let given = json!({"question_0": "Blue", "question_0_custom": "A dark one"}).as_object().cloned();
    agent.client.answer_question(&id, given.clone()).unwrap();
    assert_eq!(request.await.unwrap().unwrap()["stopReason"], "end_turn");
    assert_eq!(answer(&agent.told()), json!({"action": "accept", "content": given}));
    assert!(agent.client.answer_question(&id, None).is_err());
    // The generation of a template has nowhere to show one.
    agent.connect_with(Mode::Code, SessionServers::default()).await.unwrap();
    assert!(agent.received("initialize")[1]["params"]["clientCapabilities"]["elicitation"].is_null());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_question_can_be_skipped_and_ends_with_the_request() {
    let mut agent = Agent::claude(&[]);
    agent.connect().await.unwrap();
    let request = agent.start(&format!("ask {}", form()));
    let (id, ..) = agent.until_told(question).await;
    agent.client.answer_question(&id, None).unwrap();
    request.await.unwrap().unwrap();
    assert_eq!(answer(&agent.told()), json!({"action": "decline"}));
    let request = agent.start(&format!("ask {}", form()));
    let (id, ..) = agent.until_told(question).await;
    agent.client.cancel_turn().await.unwrap();
    assert_eq!(request.await.unwrap().unwrap()["stopReason"], "cancelled");
    assert!(agent.client.answer_question(&id, None).is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_question_that_the_agent_takes_back_leaves_the_screen() {
    let mut agent = Agent::new(AgentProvider::Codex, &[("BRAID_TEST_MODE", json!("agent"))]);
    agent.connect().await.unwrap();
    let mut form = form();
    form["withdrawn"] = json!(true);
    let request = agent.start(&format!("ask {form}"));
    let (id, ..) = agent.until_told(question).await;
    let gone = agent.until_told(|event| match event {
        AcpUiEvent::RequestWithdrawn { request_id } => Some(request_id.clone()),
        _ => None,
    });
    assert_eq!(gone.await, id);
    request.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn the_limits_of_the_account_come_after_the_connection_and_each_request() {
    let quota = json!({"pools": [{"poolId": "codex", "state": "ok", "meters": [
        {"meterId": "primary", "label": "Weekly limit", "usedPercent": 42.4, "window": "P7D", "resetsAt": "2027-01-09T12:00:00Z"},
    ]}], "account": "PRIVATE"});
    let mut agent = Agent::new(AgentProvider::Codex, &[
        ("BRAID_TEST_MODE", json!("agent")),
        ("BRAID_TEST_QUOTA", quota),
        ("BRAID_TEST_CAPABILITIES", json!({"quota": {}})),
    ]);
    agent.connect().await.unwrap();
    let limits = agent.until_told(|event| match event {
        AcpUiEvent::SessionChanged { info } => info.details.quota.clone(),
        _ => None,
    });
    let limits = serde_json::to_value(limits.await).unwrap();
    assert_eq!(limits[0]["meters"][0], json!({"label": "Weekly limit", "usedPercent": 42.4,
        "remaining": null, "unit": null, "resetsAt": "2027-01-09T12:00:00Z", "status": null}));
    assert!(!limits.to_string().contains("PRIVATE"));
    agent.send("hello").await.unwrap();
    for _ in 0..200 {
        if agent.received("quota/status").len() == 2 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the limits were not read again");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_image_goes_with_the_request_only_to_an_agent_that_takes_it() {
    let image = || vec![super::images::Image { mime_type: "image/png".into(), data: "iVBORw0KGgo=".into() }];
    let (agent, none) = (Agent::claude(&[("BRAID_TEST_CAPABILITIES", json!({"promptCapabilities": {"image": true}}))]), Agent::claude(&[]));
    agent.connect().await.unwrap();
    none.connect().await.unwrap();
    let send = |agent: &Agent| {
        let (client, images) = (agent.client.clone(), image());
        async move { client.send_prepared_prompt("look".into(), images, Arc::new(|_| {}), &client.cancellation()).await }
    };
    send(&agent).await.unwrap();
    assert_eq!(agent.received("session/prompt")[0]["params"]["prompt"], json!([
        {"type": "text", "text": "look"},
        {"type": "image", "mimeType": "image/png", "data": "iVBORw0KGgo="},
    ]));
    assert!(send(&none).await.unwrap_err().to_string().contains("não recebe imagens"));
    assert!(none.received("session/prompt").is_empty());
}
