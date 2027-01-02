//! How a request to the agent ends: whatever happens, the Canvas stops accepting edits and the
//! next request is accepted.
use super::*;
use crate::figma::prototype::context::Reach;
use std::time::Duration;
use tokio::time::timeout;

async fn connected(script: &str, repo: &std::path::Path) -> Arc<ManagedAppState> {
    connected_as(Mode::Design, script, repo).await
}

async fn connected_as(mode: Mode, script: &str, repo: &std::path::Path) -> Arc<ManagedAppState> {
    connected_with(mode, script, repo, silent()).await
}

/// The emitter of the connection gets the updates of the agent, and the one of the request its end.
async fn connected_with(
    mode: Mode,
    script: &str,
    repo: &std::path::Path,
    emitter: EventEmitter,
) -> Arc<ManagedAppState> {
    let mut config = acp::tests::config();
    config.env.insert("BRAID_TEST_STDIO".into(), script.into());
    let mut workspace = WorkspaceState::empty();
    workspace.target_repo_path = Some(repo.to_path_buf());
    workspace.acp_config = config.clone();
    let state = Arc::new(ManagedAppState::for_tests(workspace, None));
    let servers = SessionServers {
        bridge: Some(("http://127.0.0.1:1".into(), "token".into())),
        ..Default::default()
    };
    let trust_dir = tempfile::tempdir().unwrap();
    let trust = acp::config_store::AdapterTrustStore::with_path(trust_dir.path().join("trust.json"));
    state
        .client(mode)
        .connect_for_area(config, mode, repo.to_path_buf(), servers, &trust, emitter)
        .await
        .unwrap();
    state
}

fn silent() -> EventEmitter {
    Arc::new(|_| {})
}

async fn ask(state: Arc<ManagedAppState>) -> AppResult<Value> {
    ask_as(Mode::Design, state, silent()).await
}

async fn ask_as(
    mode: Mode,
    state: Arc<ManagedAppState>,
    emitter: EventEmitter,
) -> AppResult<Value> {
    let prompt = send_prompt(&state, mode, "Crie um botão".into(), Vec::new(), None, None, None, None, None, Reach::Selection, emitter);
    timeout(Duration::from_secs(20), prompt).await.expect("the request never ended")
}

async fn until_editable(state: &ManagedAppState) {
    timeout(Duration::from_secs(10), async {
        while !state.canvas_write.load(Ordering::Acquire) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("the Canvas never became editable");
}

fn idle(state: &ManagedAppState) -> bool {
    !state.canvas_write.load(Ordering::Acquire) && state.turn.try_lock().is_ok()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refusal_names_what_holds_the_turn() {
    let repo = tempfile::tempdir().unwrap();
    let state = connected("answer-prompt", repo.path()).await;
    let opening = state.reserve_page_opening().unwrap();
    assert!(matches!(state.reserve_turn(), Err(AppError::PageOpening)));
    let error = ask(state.clone()).await.unwrap_err();
    assert!(matches!(error, AppError::PageOpening), "{error}");
    drop(opening);

    // The page has opened, and now an agent holds the turn.
    let turn = state.reserve_turn().unwrap();
    let error = state.reserve_turn().unwrap_err();
    assert_eq!(error.to_string(), "ACP protocol error: Aguarde a execução atual.");
    assert!(matches!(state.reserve_page_opening(), Err(AppError::Acp(_))));
    drop(turn);
    assert!(state.reserve_page_opening().is_ok());
    assert!(idle(&state));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_canvas_chat_analyzes_tokens_without_editing_and_refuses_to_configure() {
    let repo = tempfile::tempdir().unwrap();
    let state = connected("wait-for-cancel", repo.path()).await;
    let request = |kind: &str| {
        let state = state.clone();
        let kind = Some(kind.to_string());
        async move {
            send_prompt(
                &state,
                Mode::Design,
                "Analise os tokens".into(),
                Vec::new(),
                None,
                None,
                None,
                kind,
                None,
                Reach::Selection,
                silent(),
            )
            .await
        }
    };

    let error = request("tokens_configure").await.unwrap_err().to_string();
    assert!(error.contains("chat de Tarefas"), "{error}");
    assert!(idle(&state));

    let running = tokio::spawn(request("tokens_suggest"));
    // The script holds the turn until it is cancelled, so there is time to look at the gate.
    for _ in 0..100 {
        assert!(!state.canvas_write.load(Ordering::Acquire), "an analysis must not edit the Canvas");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    cancel_turn(&state, Mode::Design).await.unwrap();
    assert_eq!(running.await.unwrap().unwrap()["stopReason"], "cancelled");
    assert!(idle(&state));
    state.design.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_error_closes_the_canvas_and_frees_the_turn() {
    let repo = tempfile::tempdir().unwrap();
    let state = connected("refuse-prompt", repo.path()).await;
    for _ in 0..2 {
        let error = ask(state.clone()).await.unwrap_err().to_string();
        assert!(error.contains("scripted failure"), "{error}");
        assert!(idle(&state));
    }
    state.design.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_a_running_request_closes_the_canvas_at_once() {
    let repo = tempfile::tempdir().unwrap();
    let state = connected("wait-for-cancel", repo.path()).await;
    for _ in 0..2 {
        let running = tokio::spawn(ask(state.clone()));
        until_editable(&state).await;
        let second = ask(state.clone()).await.unwrap_err().to_string();
        assert!(second.contains("Já existe uma execução"), "{second}");
        assert!(state.canvas_write.load(Ordering::Acquire), "a refused request must not revoke");

        cancel_turn(&state, Mode::Design).await.unwrap();
        assert!(!state.canvas_write.load(Ordering::Acquire));
        assert_eq!(running.await.unwrap().unwrap()["stopReason"], "cancelled");
        assert!(idle(&state));
    }
    state.design.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_presentation_turn_only_opens_its_own_canvas_bridge() {
    let repo = tempfile::tempdir().unwrap();
    let state = connected_as(Mode::Presentation, "wait-for-cancel", repo.path()).await;
    let running = tokio::spawn(ask_as(Mode::Presentation, state.clone(), silent()));
    timeout(Duration::from_secs(10), async {
        while !state.presentation_write.load(Ordering::Acquire) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    assert!(!state.canvas_write.load(Ordering::Acquire));
    assert!(!state.design.status().await.connected);
    assert!(ask(state.clone()).await.is_err());
    cancel_turn(&state, Mode::Presentation).await.unwrap();
    assert!(!state.presentation_write.load(Ordering::Acquire));
    assert_eq!(running.await.unwrap().unwrap()["stopReason"], "cancelled");
    assert!(idle(&state));
    state.presentation.disconnect().await;
}

// The guard is held across the await on purpose: cancelling does not need the workspace.
#[allow(clippy::await_holding_lock)]
#[tokio::test(flavor = "multi_thread")]
async fn cancelling_while_the_request_is_prepared_never_sends_it() {
    let repo = tempfile::tempdir().unwrap();
    let state = connected("wait-for-cancel", repo.path()).await;
    // Preparation needs the workspace, so holding it keeps the request before the send.
    let workspace = state.workspace.clone();
    let held = workspace.lock();
    let running = tokio::spawn(ask(state.clone()));
    std::thread::sleep(Duration::from_millis(300));
    cancel_turn(&state, Mode::Design).await.unwrap();
    drop(held);
    // The agent answers a prompt only after a cancel notification, so a sent one would hang here.
    assert_eq!(running.await.unwrap().unwrap()["stopReason"], "cancelled");
    assert!(idle(&state));
    state.design.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn code_turn_and_install_exclude_each_other() {
    let repo = tempfile::tempdir().unwrap();
    let state = connected_as(Mode::Code, "answer-prompt", repo.path()).await;
    // The agent has just answered and the request is still being finished.
    let held = Arc::new(AtomicBool::new(false));
    let (seen, node_modules) = (held.clone(), state.node_modules.clone());
    let emitter: EventEmitter = Arc::new(move |event| {
        if matches!(event, AcpUiEvent::TurnCompleted { .. }) {
            seen.store(node_modules.try_lock().is_err(), Ordering::Release);
        }
    });

    // An install is running. The refused request must not keep the turn either.
    let install = state.node_modules.clone().try_lock_owned().unwrap();
    let refused = ask_as(Mode::Code, state.clone(), emitter.clone()).await.unwrap_err();
    // The chat shows the whole text.
    let shown = refused.to_string();
    assert_eq!(shown, "Aguarde a instalação das dependências para enviar o pedido.");
    assert!(idle(&state));
    assert!(!held.load(Ordering::Acquire), "the agent was asked");
    drop(install);

    let answer = ask_as(Mode::Code, state.clone(), emitter).await.unwrap();
    assert_eq!(answer["stopReason"], "end_turn");
    assert!(held.load(Ordering::Acquire), "an install could start while the agent works");
    assert!(state.node_modules.try_lock().is_ok());
    state.code.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn canvas_turn_is_allowed_during_install() {
    let repo = tempfile::tempdir().unwrap();
    let state = connected("wait-for-cancel", repo.path()).await;
    let _install = state.node_modules.clone().try_lock_owned().unwrap();
    let running = tokio::spawn(ask(state.clone()));
    until_editable(&state).await;
    cancel_turn(&state, Mode::Design).await.unwrap();
    assert_eq!(running.await.unwrap().unwrap()["stopReason"], "cancelled");
    state.design.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn code_prompt_records_changes_before_returning_and_design_has_no_checkpoint() {
    let repo = tempfile::tempdir().unwrap();
    std::fs::write(repo.path().join(".git"), b"linked marker").unwrap();
    let state = connected_as(Mode::Code, "answer-prompt", repo.path()).await;
    let root = repo.path().to_owned();
    let emitter: EventEmitter = Arc::new(move |event| {
        if matches!(event, AcpUiEvent::TurnCompleted { .. }) {
            acp::files::write_scoped_file(&root, "src/App.tsx", "edited").unwrap();
        }
    });
    let response = ask_as(Mode::Code, state.clone(), emitter).await.unwrap();
    assert!(response["checkpoint"]["id"].is_string());
    assert_eq!(
        response["checkpoint"]["files"],
        serde_json::json!([{"kind":"added","path":"src/App.tsx"}])
    );
    state.code.disconnect().await;
    workspace::iteration::clear_test_checkpoints(repo.path());

    let design = connected("answer-prompt", repo.path()).await;
    let response = ask(design.clone()).await.unwrap();
    assert!(response["checkpoint"].is_null());
    design.design.disconnect().await;
}

#[test]
fn multi_pass_guidance_is_ordered_and_scoped_to_area_and_visual_authority() {
    let design = skills::multi_pass(Mode::Design, true, false);
    assert!(design.find("design_skeleton").unwrap() < design.find("design_content").unwrap());
    assert!(design.find("design_content").unwrap() < design.find("design_refine").unwrap());
    assert!(design.contains("lint_document") && design.contains("Nunca grave arquivos"));
    assert!(!design.contains("compare_preview_to_figma"));
    let code = skills::multi_pass(Mode::Code, true, true);
    assert!(code.find("planning").unwrap() < code.find("chunk").unwrap());
    assert!(code.find("chunk").unwrap() < code.find("assembly").unwrap());
    assert!(code.contains("compare_preview_to_figma") && code.contains("1×"));
    for (mcp, visual) in [(false, true), (true, false)] {
        let detached = skills::multi_pass(Mode::Code, mcp, visual);
        assert!(!detached.contains("compare_preview_to_figma"));
        assert!(!detached.contains("design_refine"));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_turn_without_an_answer_is_reported_the_same_way_with_or_without_a_checkpoint() {
    for with_checkpoint in [false, true] {
        let repo = tempfile::tempdir().unwrap();
        if with_checkpoint {
            std::fs::write(repo.path().join(".git"), b"linked marker").unwrap();
        }
        let events = Arc::new(Mutex::new(Vec::new()));
        let seen = events.clone();
        let emitter: EventEmitter = Arc::new(move |event| {
            seen.lock().push(serde_json::to_value(event).unwrap());
        });
        let state = connected_with(Mode::Code, "empty-prompt", repo.path(), emitter).await;
        let answer = ask_as(Mode::Code, state.clone(), silent()).await.unwrap();
        assert_eq!(answer["stopReason"], "empty_response");
        assert_eq!(answer["checkpoint"].is_null(), !with_checkpoint);
        assert_eq!(answer["activity"]["completedTools"], 1);
        assert!(answer["tokenBaseline"].is_null());

        // The start of each stretch of reasoning is reported, and its text never is.
        let events = events.lock().clone();
        let updates: Vec<_> = events.iter().filter_map(|e| e["update_type"].as_str()).collect();
        assert_eq!(updates, ["agent_thought_chunk", "tool_call", "agent_thought_chunk"]);
        assert!(!json_text(&events).contains("PRIVATE THOUGHT"));
        // The session goes on, so the next request reaches the same agent.
        assert!(idle(&state));
        assert_eq!(ask_as(Mode::Code, state.clone(), silent()).await.unwrap()["stopReason"], "empty_response");
        state.code.disconnect().await;
    }
}

fn json_text(events: &[Value]) -> String {
    serde_json::to_string(events).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_token_request_returns_what_the_agent_was_shown() {
    let repo = tempfile::tempdir().unwrap();
    std::fs::write(repo.path().join("theme.css"), ":root { --brand: #FFFFFF; }").unwrap();
    let state = connected_as(Mode::Code, "answer-prompt", repo.path()).await;
    let kind = Some("tokens_suggest".into());
    let answer = send_prompt(&state, Mode::Code, "Analise".into(), Vec::new(), None, None, None, kind, None, Reach::Selection, silent()).await.unwrap();
    assert_eq!(answer["tokenBaseline"]["targetFiles"], serde_json::json!(["theme.css"]));
    state.code.disconnect().await;
}

/// The person chooses the reach for one request. Nothing outlives it, however it ends.
#[tokio::test(flavor = "multi_thread")]
async fn the_reach_of_the_prototype_lasts_as_long_as_the_request_of_code() {
    let repo = tempfile::tempdir().unwrap();
    let sample = |state: &ManagedAppState| {
        let mut ws = state.workspace.lock();
        ws.documents = WorkspaceState::initialize_with_sample().documents;
        prototype_context::link_sample(&mut ws.documents[1]).0
    };
    let ask = |state: &Arc<ManagedAppState>, mode: Mode, doc: Option<&str>, reach: Reach| {
        let (state, doc) = (state.clone(), doc.map(str::to_owned));
        let node = doc.is_some().then(|| "2:18".to_owned());
        tokio::spawn(async move {
            send_prompt(
                &state,
                mode,
                "Implemente".into(),
                Vec::new(),
                doc,
                node,
                None,
                None,
                None,
                reach,
                silent(),
            )
            .await
        })
    };

    let state = connected_as(Mode::Code, "wait-for-cancel", repo.path()).await;
    let doc = sample(&state);
    for reach in [Reach::Selection, Reach::File] {
        let running = ask(&state, Mode::Code, Some(&doc), reach);
        timeout(Duration::from_secs(10), async {
            while state.prototype.lock().is_none() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the turn never opened the prototype");
        let grant = state.prototype.lock().clone().unwrap();
        assert_eq!(
            (grant.doc_id.as_str(), grant.node_id.as_str(), grant.reach),
            (doc.as_str(), "2:18", reach)
        );
        cancel_turn(&state, Mode::Code).await.unwrap();
        assert!(
            state.prototype.lock().is_none(),
            "cancelling closes it at once"
        );
        assert_eq!(running.await.unwrap().unwrap()["stopReason"], "cancelled");
    }
    // Without an attached layer there is no document to read.
    let running = ask(&state, Mode::Code, None, Reach::File);
    for _ in 0..60 {
        assert!(state.prototype.lock().is_none());
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    cancel_turn(&state, Mode::Code).await.unwrap();
    running.await.unwrap().unwrap();
    state.code.disconnect().await;

    for script in ["answer-prompt", "refuse-prompt"] {
        let state = connected_as(Mode::Code, script, repo.path()).await;
        let doc = sample(&state);
        let answer = ask(&state, Mode::Code, Some(&doc), Reach::File)
            .await
            .unwrap();
        assert_eq!(answer.is_ok(), script == "answer-prompt");
        assert!(state.prototype.lock().is_none(), "{script}");
        state.code.disconnect().await;
    }

    let state = connected("wait-for-cancel", repo.path()).await;
    let doc = sample(&state);
    let running = ask(&state, Mode::Design, Some(&doc), Reach::File);
    until_editable(&state).await;
    assert!(
        state.prototype.lock().is_none(),
        "Designer has no reach to choose"
    );
    cancel_turn(&state, Mode::Design).await.unwrap();
    running.await.unwrap().unwrap();
    state.design.disconnect().await;
}

#[test]
fn the_input_of_an_answer_counts_what_came_from_the_cache() {
    let input = |usage| input_tokens(&usage);
    // Claude Code and Codex report the cache apart from the input.
    let usage = serde_json::json!({"inputTokens":4, "cachedReadTokens":40_000, "cachedWriteTokens":2_000, "outputTokens":300});
    assert_eq!(input(usage), Some(42_004));
    assert_eq!(input(serde_json::json!({"inputTokens":120})), Some(120));
    assert_eq!(
        input(serde_json::json!({"inputTokens":120, "cachedReadTokens":null})),
        Some(120)
    );
    assert_eq!(input(serde_json::json!({"cachedReadTokens":40_000})), None);
    assert_eq!(input(serde_json::json!(null)), None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_request_that_found_no_session_is_refused_and_not_told_as_an_answer() {
    let repo = tempfile::tempdir().unwrap();
    // With a restore point, any other failure is a warning in the answer.
    std::fs::write(repo.path().join(".git"), b"linked marker").unwrap();
    let state = connected_as(Mode::Code, "session-gone", repo.path()).await;
    for _ in 0..2 {
        let refused = ask_as(Mode::Code, state.clone(), silent()).await;
        assert!(matches!(refused, Err(AppError::SessionGone)), "{refused:?}");
        assert!(!state.code.status().await.connected);
        assert!(idle(&state));
    }
    workspace::iteration::clear_test_checkpoints(repo.path());
}
