//! End-to-end stdio tests using an isolated child test binary. No CLI, internet or
//! external credentials are required.
use super::client::{AcpClientManager, EventEmitter, SessionServers};
use super::config_store::AdapterTrustStore;
use super::devin_repository;
use super::protocol::{AcpHarnessConfig, AcpUiEvent, AgentProvider, PermissionMode};
use super::sign_in::CodexSignIn;
use super::turn::Mode;
use crate::design_systems::plugins::{McpSpec, NamedServer, PluginStore, Setup};
use crate::error::AppError;
use crate::workspace::WorkspaceState;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use tokio::{sync::mpsc, time::timeout};

#[test]
fn stdio_fixture() {
    // A fresh subprocess runs only this test. Separate any libtest progress output
    // from the first NDJSON message.
    if std::env::var_os("BRAID_TEST_STDIO").is_some() {
        println!();
        if let Ok(area @ ("code" | "design")) = std::env::var("BRAID_TEST_STDIO").as_deref() {
            let mut lines = std::io::stdin().lines();
            lines.next().unwrap().unwrap();
            println!("{}", json!({"id":1,"result":{"protocolVersion":1}}));
            let session: serde_json::Value =
                serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
            let servers = session["params"]["mcpServers"].as_array().unwrap();
            let read_only = servers[0]["args"]
                .as_array()
                .unwrap()
                .iter()
                .any(|arg| arg == "--read-only");
            assert_eq!(read_only, area == "code");
            if area == "code" {
                assert_eq!(servers.len(), 2);
                assert_eq!(servers[1]["name"], "chrome-devtools");
            } else {
                assert_eq!(servers.len(), 1);
            }
            println!("{}", json!({"id":2,"result":{"sessionId":area}}));
            lines.next();
            return;
        }
        if let Ok(
            script @ ("refuse-prompt" | "session-gone" | "answer-prompt" | "empty-prompt" | "wait-for-cancel"
            | "write-and-fail" | "answer-with-commit-block" | "break-and-answer"
            | "break-and-fail"),
        ) = std::env::var("BRAID_TEST_STDIO").as_deref()
        {
            let mut lines = std::io::stdin().lines();
            let mut next = || lines.next().map(|line| line.unwrap());
            next().unwrap();
            println!("{}", json!({"id":1,"result":{"protocolVersion":1}}));
            let session: serde_json::Value = serde_json::from_str(&next().unwrap()).unwrap();
            let cwd = std::path::PathBuf::from(session["params"]["cwd"].as_str().unwrap());
            println!("{}", json!({"id":2,"result":{"sessionId":"session"}}));
            // Every prompt gets the next id; keep serving until the client hangs up.
            let mut id = 3;
            while let Some(line) = next() {
                if !line.contains("session/prompt") {
                    continue;
                }
                if script == "write-and-fail" || script == "answer-with-commit-block" {
                    std::fs::write(cwd.join("agent.txt"), script).unwrap();
                }
                if script.starts_with("break-and-") {
                    // Git can no longer read the copy.
                    std::fs::write(cwd.join(".git"), "gitdir: /nonexistent").unwrap();
                }
                if script == "answer-with-commit-block" {
                    std::fs::write(cwd.join("key.pem"), "x").unwrap();
                    for text in ["Pronto.\n```braid-", "commit\nAdd agent file\n```\n"] {
                        println!("{}", json!({"method":"session/update","params":{"sessionId":"session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}}}));
                    }
                    println!("{}", json!({"id":id,"result":{"stopReason":"end_turn"}}));
                } else if matches!(script, "refuse-prompt" | "write-and-fail" | "break-and-fail") {
                    println!("{}", json!({"id":id,"error":{"code":-32000,"message":"scripted failure"}}));
                } else if script == "session-gone" {
                    println!("{}", json!({"id":id,"error":{"code":-32002,"message":"Resource not found"}}));
                } else if script == "empty-prompt" {
                    let update = |update| println!("{}", json!({"method":"session/update","params":{"sessionId":"session","update":update}}));
                    let thought = || json!({"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"PRIVATE THOUGHT"}});
                    update(thought());
                    update(thought());
                    update(json!({"sessionUpdate":"tool_call","toolCallId":"read","title":"Read","kind":"read","status":"completed"}));
                    update(thought());
                    println!("{}", json!({"id":id,"error":{"code":-32021,"message":"The model ended its turn without a response. Send a message to continue."}}));
                } else if script == "answer-prompt" || script == "break-and-answer" {
                    println!("{}", json!({"id":id,"result":{"stopReason":"end_turn"}}));
                } else {
                    while !next().unwrap().contains("session/cancel") {}
                    println!("{}", json!({"id":id,"result":{"stopReason":"cancelled"}}));
                }
                id += 1;
            }
            return;
        }
        if std::env::var("BRAID_TEST_STDIO").as_deref() == Ok("force-write") {
            // A non-compliant external agent attempts to edit code in a Design turn.
            let mut lines = std::io::stdin().lines();
            for response in [
                json!({"id":1,"result":{"protocolVersion":1}}),
                json!({"id":2,"result":{"sessionId":"session"}}),
                json!({"id":100,"method":"fs/write_text_file","params":{"sessionId":"session","path":"unauthorized.txt","content":"no"}}),
            ] {
                lines.next().unwrap().unwrap();
                println!("{response}");
            }
            let reply = lines.next().unwrap().unwrap();
            assert!(reply.contains("Design turns"));
            println!("{}", json!({"id":3,"result":{"stopReason":"end_turn"}}));
            return;
        }
        if std::env::var("BRAID_TEST_STDIO").as_deref() == Ok("details") {
            let mut lines = std::io::stdin().lines();
            let update = |id: &str, data: serde_json::Value| {
                println!(
                    "{}",
                    json!({"method":"session/update","params":{"sessionId":id,"update":data}})
                );
            };
            lines.next().unwrap().unwrap();
            println!(
                "{}",
                json!({"id":1,"result":{"protocolVersion":1,"agentCapabilities":{"_meta":{"credential":"PRIVATE"}}}})
            );
            lines.next().unwrap().unwrap();
            update(
                "other",
                json!({"sessionUpdate":"usage_update","size":10,"used":2}),
            );
            update(
                "s",
                json!({"sessionUpdate":"available_commands_update","availableCommands":[{"name":"review","_meta":{"cognition.ai/category":"Skills","auth":"PRIVATE"}}]}),
            );
            update(
                "s",
                json!({"sessionUpdate":"session_info_update","_meta":{"cognition.ai/activatedPlugins":[{"name":"p","resources":{"skills":[{"name":"review","path":"PRIVATE"}]}}]}}),
            );
            println!(
                "{}",
                json!({"id":2,"result":{"sessionId":"s","configOptions":[
                {"id":"model","type":"select","currentValue":"m1","options":[{"group":"g","name":"Group","options":[{"value":"m1","name":"Model 1","_meta":{"token":"PRIVATE"}}]}]},
                {"id":"api_key","type":"select","currentValue":"PRIVATE"}]}})
            );
            lines.next().unwrap().unwrap();
            update(
                "s",
                json!({"sessionUpdate":"config_option_update","configOptions":[{"id":"model","type":"select","currentValue":"m2"}]}),
            );
            update(
                "s",
                json!({"sessionUpdate":"available_commands_update","availableCommands":[]}),
            );
            update(
                "s",
                json!({"sessionUpdate":"usage_update","used":250,"size":1000}),
            );
            update(
                "other",
                json!({"sessionUpdate":"usage_update","used":10,"size":12}),
            );
            println!("{}", json!({"id":3,"result":{"stopReason":"end_turn"}}));
            lines.next();
            return;
        }
        if let Ok(variant) = std::env::var("BRAID_TEST_STDIO") {
            if run_provider_fixture(&variant) {
                return;
            }
        }
        super::mock_agent::run_mock_acp_agent_stdio();
    }
}

fn run_provider_fixture(variant: &str) -> bool {
    use std::io::Write;
    let send = |val: serde_json::Value| {
        println!("{val}");
        let _ = std::io::stdout().flush();
    };
    let mut lines = std::io::stdin().lines();
    let mut next_msg = || -> Option<serde_json::Value> {
        let line = lines.next()?.ok()?;
        serde_json::from_str(&line).ok()
    };

    match variant {
        "claude-code-design" => {
            assert!(!std::env::args().any(|arg| arg == "--model"));
            let init = next_msg().unwrap();
            assert_eq!(init["method"], "initialize");
            assert_eq!(init["params"]["clientCapabilities"]["fs"]["writeTextFile"], false);
            send(json!({"id": init["id"], "result": {"protocolVersion": 1}}));

            let new_sess = next_msg().unwrap();
            assert_eq!(new_sess["method"], "session/new");
            let opts = &new_sess["params"]["_meta"]["claudeCode"]["options"];
            assert_eq!(opts["allowDangerouslySkipPermissions"], false);
            assert_eq!(
                opts["disallowedTools"],
                json!(["Bash", "Edit", "Write", "NotebookEdit"])
            );
            send(json!({
                "method": "session/update",
                "params": {
                    "sessionId": "cc-design",
                    "update": {
                        "sessionUpdate": "available_commands_update",
                        "availableCommands": [{"name": "design-check", "description": "Verifica o Canvas"}]
                    }
                }
            }));
            let make_opts = |mode: &str, model: &str| {
                json!([
                    {"id": "mode", "category": "mode", "type": "select", "currentValue": mode, "options": [
                        {"value": "default", "name": "Default"},
                        {"value": "acceptEdits", "name": "Accept edits"},
                        {"value": "auto", "name": "Auto"},
                        {"value": "bypassPermissions", "name": "Bypass"}
                    ]},
                    {"id": "model", "category": "model", "type": "select", "currentValue": model, "options": [
                        {"value": "claude-opus-4", "name": "Opus 4"},
                        {"value": "claude-sonnet-4-6", "name": "Sonnet 4.6"}
                    ]}
                ])
            };
            send(json!({
                "id": new_sess["id"],
                "result": {"sessionId": "cc-design", "configOptions": make_opts("acceptEdits", "claude-opus-4")}
            }));

            let set_mode = next_msg().unwrap();
            assert_eq!(set_mode["method"], "session/set_config_option");
            assert!(set_mode["params"].get("type").is_none());
            assert_eq!(set_mode["params"]["configId"], "mode");
            assert_eq!(set_mode["params"]["value"], "default");
            send(json!({
                "id": set_mode["id"],
                "result": {"configOptions": make_opts("default", "claude-opus-4")}
            }));

            let set_model = next_msg().unwrap();
            assert_eq!(set_model["method"], "session/set_config_option");
            assert!(set_model["params"].get("type").is_none());
            assert_eq!(set_model["params"]["configId"], "model");
            assert_eq!(set_model["params"]["value"], "claude-sonnet-4-6");
            send(json!({
                "id": set_model["id"],
                "result": {"configOptions": make_opts("default", "claude-sonnet-4-6")}
            }));

            let prompt = next_msg().unwrap();
            assert_eq!(prompt["method"], "session/prompt");
            send(json!({
                "id": 99,
                "method": "fs/write_text_file",
                "params": {"sessionId": "cc-design", "path": "unauthorized.txt", "content": "no"}
            }));
            let write_reply = next_msg().unwrap();
            assert!(write_reply["error"]["message"]
                .as_str()
                .unwrap()
                .contains("Design turns"));
            send(json!({"id": prompt["id"], "result": {"stopReason": "end_turn"}}));
            let _ = next_msg();
            true
        }
        "claude-code-code" | "claude-code-code-bypass" | "claude-code-mcp" => {
            let is_bypass = variant == "claude-code-code-bypass";
            let init = next_msg().unwrap();
            assert_eq!(init["method"], "initialize");
            assert_eq!(init["params"]["clientCapabilities"]["fs"]["writeTextFile"], true);
            send(json!({"id": init["id"], "result": {"protocolVersion": 1}}));

            let new_sess = next_msg().unwrap();
            assert_eq!(new_sess["method"], "session/new");
            let opts = &new_sess["params"]["_meta"]["claudeCode"]["options"];
            assert_eq!(opts["settingSources"], json!([]));
            assert_eq!(opts["strictMcpConfig"], true);
            assert_eq!(
                opts.get("allowDangerouslySkipPermissions").is_none(),
                is_bypass
            );
            assert!(opts.get("disallowedTools").is_none());
            let mut mode = "default".to_owned();
            let mut model = "claude-opus-4".to_owned();
            let mut effort = "medium".to_owned();
            let mut fast = false;
            let make_opts = |mode: &str, model: &str, effort: &str, fast: bool| {
                json!([
                    {"id": "mode", "category": "mode", "type": "select", "currentValue": mode, "options": [
                        {"value": "default", "name": "Default"},
                        {"value": "acceptEdits", "name": "Accept edits"},
                        {"value": "auto", "name": "Auto"},
                        {"value": "bypassPermissions", "name": "Bypass"}
                    ]},
                    {"id": "model", "category": "model", "type": "select", "currentValue": model, "options": [
                        {"value": "claude-opus-4", "name": "Opus 4"},
                        {"value": "claude-sonnet-4-6", "name": "Sonnet 4.6"}
                    ]},
                    {"id": "effort", "type": "select", "currentValue": effort, "options": [
                        {"value": "medium", "name": "Medium"},
                        {"value": "high", "name": "High"}
                    ]},
                    {"id": "fast", "type": "boolean", "currentValue": fast}
                ])
            };
            send(json!({
                "id": new_sess["id"],
                "result": {"sessionId": "cc-code", "configOptions": make_opts(&mode, &model, &effort, fast)}
            }));
            while let Some(msg) = next_msg() {
                if msg["method"] == "session/prompt" && variant == "claude-code-mcp" {
                    for mut report in [
                        json!({"server": "shadcn"}),
                        json!({"servers": ["shadcn", "unknown", "docs", "braid", "chrome-devtools"]}),
                    ] {
                        report["kind"] = json!("mcpServerStatus");
                        report["status"] = json!("failed");
                        send(json!({"method": "session/update", "params": {
                            "sessionId": "cc-code",
                            "update": {
                                "sessionUpdate": "agent_message_chunk",
                                "content": {"type": "text", "text": "adapter notice"},
                                "_meta": {"claudeCode": report}
                            }
                        }}));
                    }
                    send(json!({"id": msg["id"], "result": {"stopReason": "end_turn"}}));
                }
                // Tells the mode that it is in, and leaves the session in another one.
                let text = msg["params"]["prompt"][0]["text"].as_str().unwrap_or("");
                if let Some(next) = text.strip_prefix("leave in ") {
                    for update in [
                        json!({
                            "sessionUpdate": "agent_message_chunk",
                            "content": {"type": "text", "text": mode}
                        }),
                        json!({"sessionUpdate": "current_mode_update", "currentModeId": next}),
                    ] {
                        let params = json!({"sessionId": "cc-code", "update": update});
                        send(json!({"method": "session/update", "params": params}));
                    }
                    mode = next.to_owned();
                    send(json!({"id": msg["id"], "result": {"stopReason": "end_turn"}}));
                }
                if msg["method"] == "session/set_config_option" {
                    let config_id = msg["params"]["configId"].as_str().unwrap();
                    match config_id {
                        "mode" => {
                            assert!(msg["params"].get("type").is_none());
                            mode = msg["params"]["value"].as_str().unwrap().to_owned();
                        }
                        "model" => {
                            assert!(msg["params"].get("type").is_none());
                            model = msg["params"]["value"].as_str().unwrap().to_owned();
                        }
                        "effort" => {
                            assert!(msg["params"].get("type").is_none());
                            effort = msg["params"]["value"].as_str().unwrap().to_owned();
                        }
                        "fast" => {
                            assert_eq!(msg["params"]["type"], "boolean");
                            fast = msg["params"]["value"].as_bool().unwrap();
                        }
                        other => panic!("unexpected configId: {other}"),
                    }
                    send(json!({
                        "id": msg["id"],
                        "result": {"configOptions": make_opts(&mode, &model, &effort, fast)}
                    }));
                }
            }
            true
        }
        "codex-auth-design" => {
            assert_eq!(std::env::var("CODEX_API_KEY").as_deref(), Ok("sk-PRIVATE-KEY"));
            assert_eq!(std::env::var("INITIAL_AGENT_MODE").as_deref(), Ok("read-only"));
            let init = next_msg().unwrap();
            assert_eq!(init["method"], "initialize");
            assert_eq!(init["params"]["clientCapabilities"]["fs"]["writeTextFile"], false);
            send(json!({
                "id": init["id"],
                "result": {
                    "protocolVersion": 1,
                    "authMethods": [{"id": "api-key", "name": "API Key"}]
                }
            }));

            let auth = next_msg().unwrap();
            assert_eq!(auth["method"], "authenticate");
            assert_eq!(auth["params"], json!({"methodId": "api-key"}));
            assert!(!auth.to_string().contains("sk-PRIVATE-KEY"));
            send(json!({"id": auth["id"], "result": {}}));

            let new_sess = next_msg().unwrap();
            assert_eq!(new_sess["method"], "session/new");
            assert_eq!(new_sess["params"]["_meta"]["mcpStartupAwaitTimeoutMs"], 5000);
            let make_opts = |mode: &str, model: &str| {
                json!([
                    {"id": "mode", "category": "mode", "type": "select", "currentValue": mode, "options": [
                        {"value": "read-only", "name": "Read only"},
                        {"value": "workspace-write", "name": "Workspace write"},
                        {"value": "agent", "name": "Agent"},
                        {"value": "agent-full-access", "name": "Full access"}
                    ]},
                    {"id": "model", "category": "model", "type": "select", "currentValue": model, "options": [
                        {"value": "gpt-5", "name": "GPT-5"},
                        {"value": "gpt-5-codex", "name": "GPT-5 Codex"}
                    ]}
                ])
            };
            send(json!({
                "id": new_sess["id"],
                "result": {"sessionId": "cx-design", "configOptions": make_opts("workspace-write", "gpt-5")}
            }));

            let set_mode = next_msg().unwrap();
            assert_eq!(set_mode["method"], "session/set_config_option");
            assert!(set_mode["params"].get("type").is_none());
            assert_eq!(set_mode["params"]["value"], "read-only");
            send(json!({
                "id": set_mode["id"],
                "result": {"configOptions": make_opts("read-only", "gpt-5")}
            }));

            let set_model = next_msg().unwrap();
            assert_eq!(set_model["method"], "session/set_config_option");
            assert!(set_model["params"].get("type").is_none());
            assert_eq!(set_model["params"]["value"], "gpt-5-codex");
            send(json!({
                "id": set_model["id"],
                "result": {"configOptions": make_opts("read-only", "gpt-5-codex")}
            }));
            let _ = next_msg();
            true
        }
        "codex-code" | "codex-code-shadcn" => {
            let expected_mode = std::env::var("BRAID_TEST_EXPECTED_MODE").unwrap();
            let init = next_msg().unwrap();
            assert_eq!(init["method"], "initialize");
            assert_eq!(init["params"]["clientCapabilities"]["fs"]["writeTextFile"], true);
            send(json!({"id": init["id"], "result": {"protocolVersion": 1}}));

            let new_sess = next_msg().unwrap();
            assert_eq!(new_sess["method"], "session/new");
            if variant == "codex-code-shadcn" {
                let servers = new_sess["params"]["mcpServers"].as_array().unwrap();
                assert_eq!(servers.len(), 1);
                assert_eq!(servers[0]["name"], "shadcn");
                assert_eq!(new_sess["params"]["_meta"]["mcpStartupAwaitTimeoutMs"], 30000);
            } else {
                assert_eq!(new_sess["params"]["_meta"]["mcpStartupAwaitTimeoutMs"], 5000);
            }
            let make_opts = |mode: &str| {
                json!([
                    {"id": "mode", "category": "mode", "type": "select", "currentValue": mode, "options": [
                        {"value": "read-only", "name": "Read only"},
                        {"value": "workspace-write", "name": "Workspace write"},
                        {"value": "agent", "name": "Agent"},
                        {"value": "agent-full-access", "name": "Full access"}
                    ]},
                    {"id": "model", "category": "model", "type": "select", "currentValue": "gpt-5", "options": [
                        {"value": "gpt-5", "name": "GPT-5"}
                    ]}
                ])
            };
            send(json!({
                "id": new_sess["id"],
                "result": {"sessionId": "cx-code", "configOptions": make_opts("read-only")}
            }));

            let set_mode = next_msg().unwrap();
            assert_eq!(set_mode["method"], "session/set_config_option");
            assert!(set_mode["params"].get("type").is_none());
            assert_eq!(set_mode["params"]["value"], expected_mode);
            send(json!({
                "id": set_mode["id"],
                "result": {"configOptions": make_opts(&expected_mode)}
            }));
            let _ = next_msg();
            true
        }
        "codex-mcp-fail-braid" | "codex-mcp-fail-devtools" | "codex-mcp-fail-shadcn" => {
            let failing_tool = if variant == "codex-mcp-fail-shadcn" {
                "mcp__shadcn__startup"
            } else if variant == "codex-mcp-fail-braid" {
                "mcp__braid__startup"
            } else {
                "mcp__chrome-devtools__startup"
            };
            let init = next_msg().unwrap();
            send(json!({"id": init["id"], "result": {"protocolVersion": 1}}));
            let new_sess = next_msg().unwrap();
            let shadcn = variant == "codex-mcp-fail-shadcn";
            assert_eq!(new_sess["params"]["_meta"]["mcpStartupAwaitTimeoutMs"], if shadcn { 30000 } else { 5000 });
            if shadcn {
                let servers = new_sess["params"]["mcpServers"].as_array().unwrap();
                assert_eq!(servers.len(), 2);
                assert_eq!(servers[0]["name"], "braid");
                assert_eq!(servers[1]["name"], "shadcn");
            }
            send(json!({
                "method": "session/update",
                "params": {
                    "sessionId": "cx-fail",
                    "update": {
                        "sessionUpdate": "tool_call",
                        "toolCallId": "startup-1",
                        "title": failing_tool,
                        "status": "failed"
                    }
                }
            }));
            let mode = std::env::var("BRAID_TEST_EXPECTED_MODE").unwrap_or_else(|_| "read-only".into());
            let options = json!([
                {"id": "mode", "category": "mode", "type": "select", "currentValue": mode, "options": [
                    {"value": "read-only", "name": "Read only"},
                    {"value": "workspace-write", "name": "Workspace write"}
                ]}
            ]);
            send(
                json!({"id": new_sess["id"], "result": {"sessionId": "cx-fail", "configOptions": options}}),
            );
            // Sent even when it is the current one. Design ends before it.
            if let Some(set_mode) = next_msg() {
                assert_eq!(set_mode["params"]["value"], mode);
                send(json!({"id": set_mode["id"], "result": {"configOptions": options}}));
            }
            let _ = next_msg();
            true
        }
        "custom-agent" => {
            let init = next_msg().unwrap();
            send(json!({"id": init["id"], "result": {"protocolVersion": 1}}));
            let new_sess = next_msg().unwrap();
            assert_eq!(new_sess["method"], "session/new");
            assert!(new_sess["params"].get("_meta").is_none());
            send(json!({
                "id": new_sess["id"],
                "result": {
                    "sessionId": "custom",
                    "modes": {"currentModeId": "ask", "availableModes": [{"id": "ask"}, {"id": "code"}]}
                }
            }));
            while let Some(msg) = next_msg() {
                assert_ne!(msg["method"], "session/set_mode");
                assert_ne!(msg["method"], "session/set_config_option");
                if msg["method"] == "session/prompt" {
                    send(json!({"id": msg["id"], "result": {"stopReason": "end_turn"}}));
                }
            }
            true
        }
        "sign-in" => {
            let script = std::env::var("BRAID_TEST_SIGN_IN").unwrap();
            let record = std::path::PathBuf::from(std::env::var_os("BRAID_TEST_RECORD").unwrap());
            // In place of the server of Codex, which the adapter starts.
            #[cfg(unix)]
            #[allow(clippy::zombie_processes)]
            let server = std::process::Command::new("sleep")
                .arg("600")
                .spawn()
                .unwrap()
                .id();
            #[cfg(not(unix))]
            let server = 0;
            // Never the value, because the person who runs the tests may have a real one.
            let keys = ["CODEX_API_KEY", "OPENAI_API_KEY"]
                .map(|name| std::env::var(name).as_deref() == Ok("sk-PRIVATE"));
            let mut log = json!({
                "pids": [std::process::id(), server],
                "home": std::env::var("CODEX_HOME").ok(),
                "keys": keys,
                "requests": [],
            });
            while let Some(msg) = next_msg() {
                let requests = log["requests"].as_array_mut().unwrap();
                requests.push(json!([msg["method"], msg["params"]]));
                let partial = record.with_extension("partial");
                std::fs::write(&partial, log.to_string()).unwrap();
                std::fs::rename(&partial, &record).unwrap();
                send(json!({"method": "session/update", "params": {}}));
                match (msg["method"].as_str().unwrap(), script.as_str()) {
                    ("initialize", "mute") => {}
                    ("initialize", _) => {
                        send(json!({"id": msg["id"], "result": {"protocolVersion": 1}}))
                    }
                    (_, "accept") => send(json!({"id": msg["id"], "result": {}})),
                    (_, "refuse") => send(json!({"id": msg["id"], "error": {
                        "code": -32603,
                        "message": "https://auth.example/?token=PRIVATE sk-PRIVATE",
                    }})),
                    _ => {}
                }
            }
            true
        }
        "recorder" => {
            let record = std::path::PathBuf::from(std::env::var_os("BRAID_TEST_RECORD").unwrap());
            let mut log = Vec::new();
            let mut mode = std::env::var("BRAID_TEST_MODE").unwrap();
            let read_config = || {
                let home = std::env::var_os("CODEX_HOME")?;
                std::fs::read_to_string(std::path::Path::new(&home).join("config.toml")).ok()
            };
            let silent = std::env::var("BRAID_TEST_SILENT").ok();
            let http = std::env::var_os("BRAID_TEST_HTTP").is_some();
            let unauthenticated = std::env::var("BRAID_TEST_UNAUTHENTICATED").ok();
            let announced = || {
                let commands = std::env::var("BRAID_TEST_COMMANDS").ok()?;
                let commands: serde_json::Value = serde_json::from_str(&commands).unwrap();
                Some(json!({"sessionUpdate": "available_commands_update", "availableCommands": commands}))
            };
            while let Some(msg) = next_msg() {
                let mut failure = None;
                let options = |mode: &str| {
                    let choices = [
                        "read-only",
                        "workspace-write",
                        "agent",
                        "default",
                        "accept-edits",
                    ];
                    let choices = choices.map(|value| json!({"value": value, "name": value}));
                    json!([
                        {"id": "mode", "category": "mode", "type": "select", "currentValue": mode, "options": choices},
                        {"id": "refused", "name": "Refused", "type": "boolean", "currentValue": false},
                    ])
                };
                let mut entry = json!({"method": msg["method"], "params": msg["params"]});
                let result = match msg["method"].as_str().unwrap() {
                    "initialize" => {
                        let names = [
                            "CODEX_HOME",
                            "CODEX_CONFIG",
                            "XDG_CONFIG_HOME",
                            "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
                        ];
                        entry["env"] = json!(names.map(|name| std::env::var(name).ok()));
                        let capabilities = json!({"mcpCapabilities": {"http": http}});
                        let methods = if unauthenticated.as_deref() == Some("authenticate") {
                            json!([{"id": "api-key"}])
                        } else {
                            json!([])
                        };
                        json!({"protocolVersion": 1, "agentCapabilities": capabilities, "authMethods": methods})
                    }
                    "authenticate" => json!({}),
                    "session/new" => {
                        // The real agent reads it more than once while it starts.
                        let before = read_config();
                        std::thread::sleep(Duration::from_millis(200));
                        entry["codexConfig"] = json!([before, read_config()]);
                        if let Some(update) = announced() {
                            let params = json!({"sessionId": "recorded", "update": update});
                            send(json!({"method": "session/update", "params": params}));
                        }
                        if let Ok(title) = std::env::var("BRAID_TEST_NOT_STARTED") {
                            let update = json!({"sessionUpdate": "tool_call", "toolCallId": "startup", "title": title, "status": "failed"});
                            let params = json!({"sessionId": "recorded", "update": update});
                            send(json!({"method": "session/update", "params": params}));
                        }
                        json!({"sessionId": "recorded", "configOptions": options(&mode)})
                    }
                    "session/set_config_option" => {
                        if msg["params"]["configId"] == "refused" {
                            failure = Some("scripted failure");
                        } else {
                            mode = msg["params"]["value"].as_str().unwrap().to_owned();
                        }
                        json!({"configOptions": options(&mode)})
                    }
                    _ => {
                        let blocks = msg["params"]["prompt"].as_array().unwrap();
                        let request = blocks.last().unwrap()["text"].as_str().unwrap();
                        if request.starts_with(super::DESIGN_PREFIX)
                            || request.contains("check-review-only")
                        {
                            let params = json!({"sessionId": "recorded", "path": "unauthorized.txt", "content": "no"});
                            send(
                                json!({"id": 900, "method": "fs/write_text_file", "params": params}),
                            );
                            entry["write"] = next_msg().unwrap();
                        }
                        if request.contains("check-review-only") {
                            let params = json!({"sessionId": "recorded", "toolCall": {"title": "Edit"},
                                "options": [{"optionId": "once", "kind": "allow_once", "name": "Allow once"}]});
                            send(
                                json!({"id": 901, "method": "session/request_permission", "params": params}),
                            );
                            entry["permission"] = next_msg().unwrap();
                        }
                        let update = match request {
                            "fail" => None,
                            "announce" => announced(),
                            "fail after commands" => Some(
                                json!({"sessionUpdate": "available_commands_update", "availableCommands": []}),
                            ),
                            "fail after thinking" => Some(
                                json!({"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "x"}}),
                            ),
                            "fail after answering" => Some(
                                json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "x"}}),
                            ),
                            _ => None,
                        };
                        if let Some(update) = update {
                            let params = json!({"sessionId": "recorded", "update": update});
                            send(json!({"method": "session/update", "params": params}));
                        }
                        failure = request.starts_with("fail").then_some("scripted failure");
                        json!({"stopReason": "end_turn"})
                    }
                };
                if unauthenticated.as_deref() == msg["method"].as_str() {
                    failure = Some("Authentication required for sk-PRIVATE");
                }
                log.push(entry);
                // Before the answer, so that the test finds it.
                let partial = record.with_extension("partial");
                std::fs::write(&partial, serde_json::to_vec(&log).unwrap()).unwrap();
                std::fs::rename(&partial, &record).unwrap();
                if silent.as_deref() == msg["method"].as_str() {
                    continue;
                }
                send(match failure {
                    Some(message) => {
                        let code = std::env::var("BRAID_TEST_ERROR_CODE");
                        let code = code.map_or(-32000, |code| code.parse::<i64>().unwrap());
                        json!({"id": msg["id"], "error": {"code": code, "message": message}})
                    }
                    None => json!({"id": msg["id"], "result": result}),
                });
            }
            true
        }
        _ => false,
    }
}

pub(crate) fn config() -> AcpHarnessConfig {
    AcpHarnessConfig {
        binary: std::env::current_exe()
            .unwrap()
            .to_string_lossy()
            .into_owned(),
        args: vec![
            "--exact".into(),
            "acp::tests::stdio_fixture".into(),
            "--nocapture".into(),
        ],
        env: [("BRAID_TEST_STDIO".into(), "1".into())].into(),
        ..Default::default()
    }
}

async fn permission(rx: &mut mpsc::UnboundedReceiver<AcpUiEvent>) -> (String, String) {
    let mut transcript = String::new();
    loop {
        match rx.recv().await.expect("event stream closed") {
            AcpUiEvent::PermissionRequest { request_id, .. } => return (request_id, transcript),
            AcpUiEvent::SessionUpdate {
                update_type,
                text: Some(text),
                ..
            } if update_type == "agent_message_chunk" => transcript.push_str(&text),
            AcpUiEvent::RawWireLog { payload, .. } => assert!(!payload.contains("PRIVATE")),
            _ => {}
        }
    }
}

#[tokio::test]
async fn streamed_preview_permission_and_turn_results_roundtrip() {
    timeout(Duration::from_secs(12), async {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().to_owned();
        let ws = WorkspaceState::legacy_fixture();
        let snapshot = repo.join("PRIVATE.json");
        crate::mcp_server::persist_standalone_snapshot(&ws, &snapshot).unwrap();
        let doc = ws.documents.last().unwrap();
        let frame = &doc.pages[0].children[0];
        let prompt = format!(
            "PRIVATE\nBraid target: {}",
            json!({"docId":doc.id,"nodeId":frame.id})
        );
        let (tx, mut rx) = mpsc::unbounded_channel();
        let emit: EventEmitter = Arc::new(move |event| {
            let _ = tx.send(event);
        });
        let client = Arc::new(AcpClientManager::default());
        let session = client
            .connect(config(), repo.clone(), Some(snapshot), None, emit.clone())
            .await
            .unwrap();
        assert!(session.connected && session.mcp_attached);
        assert_eq!(session.details.model(), Some("braid-local"));
        assert!(session
            .details
            .mcp_tools
            .iter()
            .any(|name| name == "get_project_skills"));
        assert!(!session
            .details
            .mcp_tools
            .iter()
            .any(|name| name == "compose_frame"));

        // Cancel while Code is rendering its baseline, before session/prompt.
        let preparation = client.cancellation();
        client.cancel_turn().await.unwrap();
        let cancelled = client
            .send_prepared_prompt(
                "Audite a seleção sem editar arquivos.".to_string(),
                Vec::new(),
                emit.clone(),
                &preparation,
            )
            .await
            .unwrap();
        assert_eq!(cancelled["stopReason"], "cancelled");
        assert_eq!(cancelled["braid"]["completedTools"], 0);

        let review = client
            .send_prompt(
                format!("Audite a seleção sem editar arquivos.\n\n{prompt}"),
                emit.clone(),
            )
            .await
            .unwrap();
        assert_eq!(review["braid"]["completedTools"], 1);
        assert!(review["braid"]["filesWritten"]
            .as_array()
            .unwrap()
            .is_empty());
        let mut reviewed = false;
        while let Ok(event) = rx.try_recv() {
            match event {
                AcpUiEvent::SessionUpdate {
                    text: Some(text), ..
                } => reviewed |= text.contains("Revisão local de"),
                AcpUiEvent::RawWireLog { payload, .. } => assert!(!payload.contains("PRIVATE")),
                AcpUiEvent::PermissionRequest { .. } => panic!("review cannot request a write"),
                _ => {}
            }
        }
        assert!(reviewed);

        let start = || {
            let client = client.clone();
            let emit = emit.clone();
            let prompt = prompt.clone();
            tokio::spawn(async move { client.send_prompt(prompt, emit).await })
        };
        let first = start();
        let (key, transcript) = permission(&mut rx).await;
        assert!(transcript.contains("camadas do Figma"));
        assert!(transcript.contains("Olá, Guilherme"));
        assert!(transcript.contains("linear-gradient("));
        assert!(transcript.contains("<path d="));
        assert!(transcript.contains("```html"));
        assert!(transcript.contains("```tsx"));
        assert!(!repo.join("generated").exists());
        assert!(client
            .respond_permission(&key, Some("invalid".into()))
            .await
            .is_err());
        assert!(client
            .send_prompt("duplicate".into(), emit.clone())
            .await
            .is_err());
        client
            .respond_permission(&key, Some("allow-once".into()))
            .await
            .unwrap();
        let result = first.await.unwrap().unwrap();
        assert_eq!(result["stopReason"], "end_turn");
        assert_eq!(result["braid"]["completedTools"], 2);
        assert_eq!(result["braid"]["failedTools"], 0);
        let file = result["braid"]["filesWritten"][0].as_str().unwrap();
        assert!(std::fs::read_to_string(file)
            .unwrap()
            .contains("export function Preview"));

        let second = start();
        let (key, _) = permission(&mut rx).await;
        client.cancel_turn().await.unwrap();
        let result = second.await.unwrap().unwrap();
        assert_eq!(result["stopReason"], "cancelled");
        assert_eq!(result["braid"]["filesWritten"], json!([]));
        assert!(client.respond_permission(&key, None).await.is_err());

        let last = start();
        permission(&mut rx).await;
        client.disconnect().await;
        assert!(last.await.unwrap().is_err());
        assert!(!client.status().await.connected);
    })
    .await
    .expect("ACP or permission request stalled");
}

#[tokio::test]
async fn unexpected_eof_fails_the_handshake_without_waiting_for_timeout() {
    let mut config = config();
    config.env.clear(); // Fixture returns immediately instead of serving stdio.
    let client = AcpClientManager::default();
    let temp = tempfile::tempdir().unwrap();
    let result = timeout(
        Duration::from_secs(4),
        client.connect(config, temp.path().to_owned(), None, None, Arc::new(|_| {})),
    )
    .await
    .expect("did not release outstanding initialize");
    assert!(result.is_err());
    assert!(!client.status().await.connected);
}

#[tokio::test]
#[ignore = "requires permission to bind a loopback socket"]
async fn preview_uses_the_live_bridge_without_a_snapshot() {
    timeout(Duration::from_secs(12), async {
        let temp = tempfile::tempdir().unwrap();
        let ws = WorkspaceState::initialize_with_sample();
        let doc = ws.documents.last().unwrap();
        let frame = &doc.pages[0].children[0];
        let prompt = format!(
            "Braid target: {}",
            json!({"docId":doc.id,"nodeId":frame.id})
        );
        let bridge =
            crate::mcp_server::start_live_mcp_bridge(Arc::new(parking_lot::Mutex::new(ws)), |_| {})
                .await
                .unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let emit: EventEmitter = Arc::new(move |event| {
            let _ = tx.send(event);
        });
        let client = AcpClientManager::default();
        client
            .connect(
                config(),
                temp.path().to_owned(),
                None,
                Some((bridge.addr, bridge.token)),
                emit.clone(),
            )
            .await
            .unwrap();
        let prompt = client.send_prompt(prompt, emit);
        let review = async {
            let (key, transcript) = permission(&mut rx).await;
            assert!(transcript.contains("camadas do Figma"));
            client
                .respond_permission(&key, Some("reject-once".into()))
                .await
                .unwrap();
        };
        let (result, ()) = tokio::join!(prompt, review);
        assert_eq!(result.unwrap()["braid"]["filesWritten"], json!([]));
        assert!(!temp.path().join("generated").exists());
    })
    .await
    .expect("live MCP read stalled");
}

#[tokio::test]
async fn design_turn_blocks_file_writes_even_from_external_agents() {
    timeout(Duration::from_secs(5), async {
        let temp = tempfile::tempdir().unwrap();
        let mut config = config();
        config
            .env
            .insert("BRAID_TEST_STDIO".into(), "force-write".into());
        let client = AcpClientManager::default();
        let emit: EventEmitter = Arc::new(|_| {});
        client
            .connect(config, temp.path().to_owned(), None, None, emit.clone())
            .await
            .unwrap();
        let result = client
            .send_prompt(format!("{}teste", super::DESIGN_PREFIX), emit)
            .await
            .unwrap();
        assert_eq!(result["braid"]["filesWritten"], json!([]));
        assert!(!temp.path().join("unauthorized.txt").exists());
    })
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires permission to bind a loopback socket"]
async fn design_requires_consent_then_creates_editable_ds_instances_over_mcp() {
    timeout(Duration::from_secs(12), async {
        let temp = tempfile::tempdir().unwrap();
        let ws = WorkspaceState::initialize_with_sample();
        let doc = ws.documents.last().unwrap();
        let frame = &doc.pages[0].children[0];
        let request = format!(
            "{}Pedido do usuário\nCrie uma nova tela de login com senha\n\nBraid target: {}",
            super::DESIGN_PREFIX,
            json!({"docId":doc.id,"nodeId":frame.id})
        );
        let before = doc.pages[0].children.len();
        let workspace = Arc::new(parking_lot::Mutex::new(ws));
        let bridge = crate::mcp_server::start_live_mcp_bridge(workspace.clone(), |_| {})
            .await
            .unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let emit: EventEmitter = Arc::new(move |event| {
            let _ = tx.send(event);
        });
        let client = AcpClientManager::default();
        let info = client
            .connect(
                config(),
                temp.path().to_owned(),
                None,
                Some((bridge.addr, bridge.token)),
                emit.clone(),
            )
            .await
            .unwrap();
        assert!(info.mcp_live);
        assert!(info
            .details
            .mcp_tools
            .iter()
            .any(|name| name == "compose_frame"));
        for answer in ["reject-once", "allow-once"] {
            let prompt = client.send_prompt(request.clone(), emit.clone());
            let review = async {
                let (key, transcript) = permission(&mut rx).await;
                assert!(!transcript.contains("```"));
                assert_eq!(
                    workspace.lock().documents.last().unwrap().pages[0]
                        .children
                        .len(),
                    before
                );
                client
                    .respond_permission(&key, Some(answer.into()))
                    .await
                    .unwrap();
            };
            let (result, ()) = tokio::join!(prompt, review);
            let result = result.unwrap();
            assert_eq!(result["braid"]["failedTools"], 0);
            assert_eq!(result["braid"]["filesWritten"], json!([]));
        }
        let ws = workspace.lock();
        let frames = &ws.documents.last().unwrap().pages[0].children;
        assert_eq!(frames.len(), before + 1);
        let frame = frames.last().unwrap();
        assert_eq!(frame.name, "Rascunho · Login");
        assert!(frame.children.iter().any(|node| node.node_type == "TEXT"
            && node
                .text
                .as_ref()
                .is_some_and(|text| text.characters == "Login")));
        assert!(
            frame
                .children
                .iter()
                .filter(|node| node.instance_ref.is_some())
                .count()
                >= 3
        );
        assert!(!temp.path().join("generated").exists());
    })
    .await
    .expect("design did not finish");
}

#[tokio::test]
async fn session_details_survive_handshake_updates_and_reset_on_disconnect() {
    let temp = tempfile::tempdir().unwrap();
    let mut config = config();
    config
        .env
        .insert("BRAID_TEST_STDIO".into(), "details".into());
    let (tx, mut rx) = mpsc::unbounded_channel();
    let emit: EventEmitter = Arc::new(move |event| tx.send(event).unwrap());
    let client = AcpClientManager::default();
    let session = client
        .connect(config, temp.path().into(), None, None, emit.clone())
        .await
        .unwrap();
    let info = serde_json::to_value(&session).unwrap();
    assert_eq!(info["details"]["options"][0]["current"], "m1");
    assert_eq!(
        info["details"]["options"][0]["choices"][0]["name"],
        "Model 1"
    );
    assert_eq!(info["details"]["commands"][0]["name"], "review");
    assert_eq!(info["details"]["plugins"][0]["skills"][0], "review");
    assert!(!info.to_string().contains("PRIVATE"));
    client.send_prompt("test".into(), emit).await.unwrap();
    let info = serde_json::to_value(client.status().await).unwrap();
    assert_eq!(info["details"]["options"][0]["current"], "m2");
    assert_eq!(info["details"]["usage"]["used"], 250);
    assert_eq!(info["details"]["usage"]["size"], 1000);
    assert_eq!(info["details"]["commands"], json!([]));
    let mut updated = false;
    while let Ok(event) = rx.try_recv() {
        let value = serde_json::to_value(event).unwrap();
        assert!(!value.to_string().contains("PRIVATE"));
        updated |= value["eventType"] == "session_changed";
    }
    assert!(updated);
    client.disconnect().await;
    let info = serde_json::to_value(client.status().await).unwrap();
    assert!(info["details"]["usage"].is_null());
    assert_eq!(info["details"]["options"], json!([]));
}

#[tokio::test]
#[ignore = "requires permission to bind a loopback socket"]
async fn template_agent_creates_an_editable_archive_only_after_consent() {
    timeout(Duration::from_secs(12), async {
        let studio = crate::workspace::template_studio::Studio::default();
        let workspace = WorkspaceState::empty();
        let mut ds = workspace.active_ds().clone();
        ds.name = "Equipe Azul".into();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let emit: EventEmitter = Arc::new(move |event| {
            let _ = tx.send(event);
        });
        let installer = Default::default();
        for answer in ["reject-once", "cancel", "allow-once"] {
            let generate = studio.generate(
                config(),
                &ds,
                "Crie uma tela de login com senha",
                &installer,
                emit.clone(),
            );
            let review = async {
                let (key, _) = permission(&mut rx).await;
                if answer == "cancel" {
                    studio.cancel();
                } else {
                    studio
                        .client
                        .respond_permission(&key, Some(answer.into()))
                        .await
                        .unwrap();
                }
            };
            let (result, ()) = tokio::join!(generate, review);
            assert!(!studio.client.status().await.connected);
            if answer != "allow-once" {
                assert!(result.is_err());
            } else {
                let preview = crate::workspace::library::preview(&result.unwrap()).unwrap();
                assert_eq!(preview.frame.name, "Rascunho · Login");
                assert!(preview
                    .frame
                    .children
                    .iter()
                    .any(|n| n.instance_ref.is_some()));
                assert!(preview
                    .frame
                    .children
                    .iter()
                    .any(|n| n.text.as_ref().is_some_and(|t| t.characters == ds.name)));
            }
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_session_shows_the_tools_that_its_server_accepts() {
    use crate::mcp_server::{code_tool_names, session_tool_names};
    let folder = tempfile::tempdir().unwrap();
    for (area, live, expected) in [
        ("code", true, code_tool_names(true)),
        ("code", false, code_tool_names(false)),
        ("design", true, session_tool_names(true)),
        ("design", false, session_tool_names(false)),
    ] {
        let mut cfg = config();
        cfg.env.insert("BRAID_TEST_STDIO".into(), area.into());
        let code = area == "code";
        let servers = SessionServers {
            bridge: live.then(|| ("localhost".into(), "PRIVATE".into())),
            snapshot: (!live).then(|| folder.path().join("context.json")),
            read_only: code,
            devtools: code.then(|| json!({"name":"chrome-devtools","command":"node","args":[],"env":[]})),
            ..Default::default()
        };
        let client = AcpClientManager::default();
        let info = client
            .connect_with_servers(cfg, folder.path().into(), servers, Arc::new(|_| {}))
            .await
            .unwrap();
        assert_eq!(info.details.mcp_tools, expected, "{area} {live}");
        client.disconnect().await;
    }
}

#[tokio::test]
async fn concurrent_canvas_and_code_sessions_keep_separate_tools_and_lifetimes() {
    let folder = tempfile::tempdir().unwrap();
    let code = AcpClientManager::default();
    let canvas = AcpClientManager::default();
    for (area, client) in [("code", &code), ("design", &canvas)] {
        let mut cfg = config();
        cfg.env.insert("BRAID_TEST_STDIO".into(), area.into());
        let read_only = area == "code";
        let servers = SessionServers {
            bridge: Some(("localhost".into(), "PRIVATE".into())),
            read_only,
            devtools: read_only
                .then(|| json!({"name":"chrome-devtools","command":"node","args":[],"env":[]})),
            ..Default::default()
        };
        let info = client
            .connect_with_servers(cfg, folder.path().into(), servers, Arc::new(|_| {}))
            .await
            .unwrap();
        assert_eq!(info.session_id.as_deref(), Some(area));
        assert_eq!(info.devtools_attached, read_only);
        assert_eq!(
            info.details
                .mcp_tools
                .iter()
                .any(|name| name == "compose_frame"),
            !read_only
        );
        assert!(info
            .details
            .mcp_tools
            .iter()
            .any(|name| name == "get_implementation_context"));
    }
    code.disconnect().await;
    assert!(!code.status().await.connected);
    assert!(canvas.status().await.connected);
    canvas.disconnect().await;
}

fn provider_config(provider: AgentProvider, variant: &str) -> AcpHarnessConfig {
    let mut cfg = config();
    cfg.provider = Some(provider);
    cfg.env
        .insert("BRAID_TEST_STDIO".into(), variant.into());
    cfg
}

fn local_server(name: &str, args: &[&str]) -> NamedServer {
    NamedServer {
        name: name.into(),
        spec: McpSpec::Local {
            command: "node".into(),
            args: args.iter().map(|arg| arg.to_string()).collect(),
            env: Default::default(),
        },
        plugin_root: Default::default(),
        plugin_data: Default::default(),
        project: None,
        npx_folder: None,
        keys: Default::default(),
    }
}

fn shadcn_setup() -> Setup {
    Setup {
        servers: vec![local_server("shadcn", &[])],
        sent: vec!["plugin:shadcn/mcp:shadcn@000000000000".into()],
        ..Setup::default()
    }
}

fn temp_trust() -> (tempfile::TempDir, AdapterTrustStore) {
    let dir = tempfile::tempdir().unwrap();
    let store = AdapterTrustStore::with_path(dir.path().join("trust.json"));
    (dir, store)
}

#[tokio::test]
async fn claude_code_design_isolates_writes_and_negotiates_mode_and_model() {
    timeout(Duration::from_secs(8), async {
        let temp = tempfile::tempdir().unwrap();
        let (_trust_dir, trust) = temp_trust();
        let mut cfg = provider_config(AgentProvider::ClaudeCode, "claude-code-design");
        cfg.permission_mode = Some(PermissionMode::Bypass);
        cfg.model = Some("claude-sonnet-4-6".into());

        let client = AcpClientManager::default();
        let info = client
            .connect_for_area(
                cfg,
                Mode::Design,
                temp.path().into(),
                SessionServers::default(),
                &trust,
                Arc::new(|_| {}),
            )
            .await
            .unwrap();
        assert_eq!(info.details.mode(), Some("default"));
        assert_eq!(info.details.model(), Some("claude-sonnet-4-6"));
        let json_info = serde_json::to_value(&info).unwrap();
        assert_eq!(
            json_info["details"]["commands"][0]["description"],
            "Verifica o Canvas"
        );

        let result = client
            .send_prompt("Ajuste o botão".into(), Arc::new(|_| {}))
            .await
            .unwrap();
        assert_eq!(result["braid"]["filesWritten"], json!([]));
        assert!(!temp.path().join("unauthorized.txt").exists());
        client.disconnect().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn claude_code_goes_on_planning_and_leaves_any_other_mode_that_was_not_chosen() {
    timeout(Duration::from_secs(8), async {
        let temp = tempfile::tempdir().unwrap();
        let (_trust_dir, trust) = temp_trust();
        let mut cfg = provider_config(AgentProvider::ClaudeCode, "claude-code-code");
        cfg.permission_mode = Some(PermissionMode::Manual);
        let (tx, mut rx) = mpsc::unbounded_channel();
        let emit: EventEmitter = Arc::new(move |event| {
            if let AcpUiEvent::SessionUpdate {
                text: Some(mode), ..
            } = event
            {
                let _ = tx.send(mode);
            }
        });
        let client = AcpClientManager::default();
        client
            .connect_for_area(
                cfg,
                Mode::Code,
                temp.path().into(),
                SessionServers::default(),
                &trust,
                emit,
            )
            .await
            .unwrap();
        // What each request was sent in. The plan asks before anything else, and the person chose to
        // stay in it. The automatic mode came from an answer about an earlier request.
        for (next, during) in [
            ("plan", "default"),
            ("plan", "plan"),
            ("auto", "plan"),
            ("default", "default"),
        ] {
            client
                .send_prompt(format!("leave in {next}"), Arc::new(|_| {}))
                .await
                .unwrap();
            assert_eq!(rx.recv().await.unwrap(), during);
        }
        client.disconnect().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn claude_code_code_negotiates_modes_and_updates_inline_config_options() {
    timeout(Duration::from_secs(8), async {
        let temp = tempfile::tempdir().unwrap();
        let (_trust_dir, trust) = temp_trust();
        let mut cfg = provider_config(AgentProvider::ClaudeCode, "claude-code-code");
        cfg.permission_mode = Some(PermissionMode::Edit);

        let (tx, mut rx) = mpsc::unbounded_channel();
        let emit: EventEmitter = Arc::new(move |event| {
            let _ = tx.send(event);
        });
        let client = AcpClientManager::default();
        let info = client
            .connect_for_area(
                cfg,
                Mode::Code,
                temp.path().into(),
                SessionServers::default(),
                &trust,
                emit,
            )
            .await
            .unwrap();
        assert_eq!(info.details.mode(), Some("acceptEdits"));

        assert!(client
            .set_config_option("mode", json!("bypassPermissions"))
            .await
            .is_err());
        assert!(client
            .set_config_option("unknown", json!("value"))
            .await
            .is_err());

        let (info, is_model) = client
            .set_config_option("model", json!("claude-sonnet-4-6"))
            .await
            .unwrap();
        assert!(is_model);
        assert_eq!(info.details.model(), Some("claude-sonnet-4-6"));

        let (info, is_model) = client
            .set_config_option("effort", json!("high"))
            .await
            .unwrap();
        assert!(!is_model);
        assert_eq!(
            info.details
                .options
                .iter()
                .find(|o| o.id == "effort")
                .unwrap()
                .current,
            "high"
        );

        let (info, is_model) = client
            .set_config_option("fast", json!(true))
            .await
            .unwrap();
        assert!(!is_model);
        assert_eq!(
            info.details
                .options
                .iter()
                .find(|o| o.id == "fast")
                .unwrap()
                .current,
            "true"
        );

        let mut saw_session_changed = false;
        while let Ok(evt) = rx.try_recv() {
            if matches!(evt, AcpUiEvent::SessionChanged { .. }) {
                saw_session_changed = true;
            }
        }
        assert!(saw_session_changed);
        client.disconnect().await;

        let (_trust_dir2, trust2) = temp_trust();
        let mut bypass_cfg = provider_config(AgentProvider::ClaudeCode, "claude-code-code-bypass");
        bypass_cfg.permission_mode = Some(PermissionMode::Bypass);
        let bypass_info = client
            .connect_for_area(
                bypass_cfg,
                Mode::Code,
                temp.path().into(),
                SessionServers::default(),
                &trust2,
                Arc::new(|_| {}),
            )
            .await
            .unwrap();
        assert_eq!(bypass_info.details.mode(), Some("bypassPermissions"));
        client.disconnect().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn codex_authenticates_without_leaking_key_and_enforces_design_read_only() {
    timeout(Duration::from_secs(8), async {
        let temp = tempfile::tempdir().unwrap();
        let (_trust_dir, trust) = temp_trust();
        let mut cfg = provider_config(AgentProvider::Codex, "codex-auth-design");
        cfg.permission_mode = Some(PermissionMode::Bypass);
        cfg.model = Some("gpt-5-codex".into());
        cfg.env.insert("CODEX_API_KEY".into(), "sk-PRIVATE-KEY".into());
        // Must be overridden by launch.extra_env INITIAL_AGENT_MODE=read-only in Design.
        cfg.env
            .insert("INITIAL_AGENT_MODE".into(), "agent-full-access".into());

        let (tx, mut rx) = mpsc::unbounded_channel();
        let emit: EventEmitter = Arc::new(move |event| {
            let _ = tx.send(event);
        });
        let client = AcpClientManager::default();
        let info = client
            .connect_for_area(
                cfg,
                Mode::Design,
                temp.path().into(),
                SessionServers::default(),
                &trust,
                emit,
            )
            .await
            .unwrap();
        assert_eq!(info.details.mode(), Some("read-only"));
        assert_eq!(info.details.model(), Some("gpt-5-codex"));

        let mut wire = Vec::new();
        while let Ok(evt) = rx.try_recv() {
            let raw = serde_json::to_value(&evt).unwrap();
            assert!(!raw.to_string().contains("sk-PRIVATE-KEY"));
            if let AcpUiEvent::RawWireLog {
                direction,
                payload,
            } = evt
            {
                if direction == "client->agent" {
                    wire.push(payload);
                }
            }
        }
        assert!(wire.iter().any(|entry| entry == "#2 authenticate"));
        client.disconnect().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn codex_code_negotiates_all_permission_modes() {
    timeout(Duration::from_secs(12), async {
        let temp = tempfile::tempdir().unwrap();
        for (mode, expected) in [
            (PermissionMode::Manual, "workspace-write"),
            (PermissionMode::Edit, "workspace-write"),
            (PermissionMode::Smart, "agent"),
            (PermissionMode::Bypass, "agent-full-access"),
        ] {
            let (_trust_dir, trust) = temp_trust();
            let mut cfg = provider_config(AgentProvider::Codex, "codex-code");
            cfg.permission_mode = Some(mode);
            cfg.env
                .insert("BRAID_TEST_EXPECTED_MODE".into(), expected.into());
            let client = AcpClientManager::default();
            let info = client
                .connect_for_area(
                    cfg,
                    Mode::Code,
                    temp.path().into(),
                    SessionServers::default(),
                    &trust,
                    Arc::new(|_| {}),
                )
                .await
                .unwrap();
            assert_eq!(info.details.mode(), Some(expected));
            client.disconnect().await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn codex_mcp_startup_failures_abort_design_and_downgrade_code() {
    timeout(Duration::from_secs(10), async {
        let temp = tempfile::tempdir().unwrap();

        // Design + braid startup failure -> hard error
        let (_trust_dir, trust) = temp_trust();
        let mut design_cfg = provider_config(AgentProvider::Codex, "codex-mcp-fail-braid");
        design_cfg
            .env
            .insert("BRAID_TEST_EXPECTED_MODE".into(), "read-only".into());
        let client = AcpClientManager::default();
        let err = client
            .connect_for_area(
                design_cfg,
                Mode::Design,
                temp.path().into(),
                SessionServers {
                    bridge: Some(("127.0.0.1:0".into(), "token".into())),
                    ..Default::default()
                },
                &trust,
                Arc::new(|_| {}),
            )
            .await
            .unwrap_err();
        assert!(err.to_string().contains("MCP"));
        assert!(!client.status().await.connected);

        // Code + braid startup failure -> connects with mcpLive/mcpAttached false + Error event
        let (_trust_dir2, trust2) = temp_trust();
        let mut code_cfg = provider_config(AgentProvider::Codex, "codex-mcp-fail-braid");
        code_cfg
            .env
            .insert("BRAID_TEST_EXPECTED_MODE".into(), "workspace-write".into());
        let (tx, mut rx) = mpsc::unbounded_channel();
        let emit: EventEmitter = Arc::new(move |evt| {
            let _ = tx.send(evt);
        });
        let info = client
            .connect_for_area(
                code_cfg,
                Mode::Code,
                temp.path().into(),
                SessionServers {
                    bridge: Some(("127.0.0.1:0".into(), "token".into())),
                    read_only: true,
                    ..Default::default()
                },
                &trust2,
                emit,
            )
            .await
            .unwrap();
        assert!(info.connected);
        assert!(!info.mcp_live);
        assert!(!info.mcp_attached);
        assert!(info.details.mcp_tools.is_empty());
        let mut saw_error = false;
        while let Ok(evt) = rx.try_recv() {
            if matches!(evt, AcpUiEvent::Error { .. }) {
                saw_error = true;
            }
        }
        assert!(saw_error);
        client.disconnect().await;

        // Code + chrome-devtools startup failure -> devtoolsAttached false + Error event
        let (_trust_dir3, trust3) = temp_trust();
        let mut dt_cfg = provider_config(AgentProvider::Codex, "codex-mcp-fail-devtools");
        dt_cfg
            .env
            .insert("BRAID_TEST_EXPECTED_MODE".into(), "workspace-write".into());
        let (tx2, mut rx2) = mpsc::unbounded_channel();
        let emit2: EventEmitter = Arc::new(move |evt| {
            let _ = tx2.send(evt);
        });
        let info2 = client
            .connect_for_area(
                dt_cfg,
                Mode::Code,
                temp.path().into(),
                SessionServers {
                    devtools: Some(json!({"name": "chrome-devtools", "command": "node", "args": [], "env": []})),
                    ..Default::default()
                },
                &trust3,
                emit2,
            )
            .await
            .unwrap();
        assert!(info2.connected);
        assert!(!info2.devtools_attached);
        let mut saw_dt_error = false;
        while let Ok(evt) = rx2.try_recv() {
            if matches!(evt, AcpUiEvent::Error { .. }) {
                saw_dt_error = true;
            }
        }
        assert!(saw_dt_error);
        client.disconnect().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn custom_agent_receives_no_provider_meta_or_mode_negotiation() {
    timeout(Duration::from_secs(8), async {
        let temp = tempfile::tempdir().unwrap();
        let (_trust_dir, trust) = temp_trust();
        let cfg = provider_config(AgentProvider::Custom, "custom-agent");
        let client = AcpClientManager::default();
        let info = client
            .connect_for_area(
                cfg,
                Mode::Code,
                temp.path().into(),
                SessionServers::default(),
                &trust,
                Arc::new(|_| {}),
            )
            .await
            .unwrap();
        assert_eq!(info.session_id.as_deref(), Some("custom"));
        // This agent does not say its name, and the program can be a path of this computer.
        assert_eq!(info.agent_name, None);
        let res = client
            .send_prompt("hello".into(), Arc::new(|_| {}))
            .await
            .unwrap();
        assert_eq!(res["stopReason"], "end_turn");
        client.disconnect().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn shadcn_startup_failure_keeps_the_code_bridge_and_other_tools() {
    let repo = tempfile::tempdir().unwrap();
    let (_dir, trust) = temp_trust();
    let client = AcpClientManager::default();
    let mut cfg = provider_config(AgentProvider::Codex, "codex-mcp-fail-shadcn");
    cfg.env.insert(
        "BRAID_TEST_EXPECTED_MODE".into(),
        "workspace-write".into(),
    );
    let (tx, mut rx) = mpsc::unbounded_channel();
    let session = client
        .connect_for_area(
            cfg,
            Mode::Code,
            repo.path().into(),
            SessionServers {
                bridge: Some(("localhost".into(), "test".into())),
                setup: shadcn_setup(),
                read_only: true,
                ..Default::default()
            },
            &trust,
            Arc::new(move |evt| {
                let _ = tx.send(evt);
            }),
        )
        .await
        .unwrap();
    assert!(session.connected && session.mcp_live && session.sent == ["braid/mcp:braid@app"]);
    assert_eq!(session.failed, shadcn_setup().sent);
    assert_eq!(client.status().await.failed, session.failed);
    assert!(session
        .details
        .mcp_tools
        .iter()
        .any(|n| n == "get_design_grounding"));
    assert!(!std::iter::from_fn(|| rx.try_recv().ok())
        .any(|evt| matches!(evt, AcpUiEvent::Error { .. })));
    client.disconnect().await;
}

#[tokio::test]
async fn claude_startup_failure_on_first_prompt_replaces_the_transcript_notice() {
    let repo = tempfile::tempdir().unwrap();
    let (_dir, trust) = temp_trust();
    let client = AcpClientManager::default();
    let cfg = provider_config(AgentProvider::ClaudeCode, "claude-code-mcp");
    let (tx, mut rx) = mpsc::unbounded_channel();
    let mut setup = shadcn_setup();
    setup.servers.push(local_server("docs", &[]));
    setup.sent.push("repository/mcp:docs@abc".into());
    let info = client
        .connect_for_area(
            cfg,
            Mode::Code,
            repo.path().into(),
            SessionServers {
                setup,
                bridge: Some(Default::default()),
                read_only: true,
                devtools: Some(json!({"name": "chrome-devtools"})),
                ..Default::default()
            },
            &trust,
            Arc::new(move |evt| {
                let _ = tx.send(evt);
            }),
        )
        .await
        .unwrap();
    assert!(info.has_server("shadcn") && info.mcp_attached && info.devtools_attached);
    client
        .send_prompt("hello".into(), Arc::new(|_| {}))
        .await
        .unwrap();
    let session = client.status().await;
    assert!(!session.mcp_attached && !session.mcp_live && !session.devtools_attached);
    assert!(session.details.mcp_tools.is_empty());
    assert_eq!(
        session.failed,
        [
            "plugin:shadcn/mcp:shadcn@000000000000",
            "repository/mcp:docs@abc",
            "braid/mcp:braid@app"
        ]
    );
    assert!(session.sent.is_empty());
    let mut errors = Vec::new();
    let mut changed = false;
    while let Ok(evt) = rx.try_recv() {
        match evt {
            AcpUiEvent::SessionChanged { info } => changed |= info.failed == session.failed,
            AcpUiEvent::Error { message } => errors.push(message),
            AcpUiEvent::SessionUpdate { text: Some(_), .. } => {
                panic!("unexpected transcript notice")
            }
            _ => {}
        }
    }
    assert!(changed);
    assert_eq!(errors, ["O MCP docs não iniciou. O MCP Braid não iniciou. O MCP do Chrome DevTools não iniciou."]);
    client.disconnect().await;
}

#[test]
fn each_agent_takes_only_its_part_of_the_items() {
    use super::providers::{accepted, refuses_items};
    let setup = || Setup {
        plugin_dirs: vec!["/plugins/team".into()],
        shared_dir: Some("/shared".into()),
        servers: vec![local_server("docs", &[])],
        instructions: Some("Use tabs.".into()),
        excluded_skills: vec!["/skill".into()],
        sent: vec!["plugin:team/mcp:docs@1".into(), "plugin:team/skill:lint@1".into()],
        ..Setup::default()
    };
    for (provider, is_all) in [
        (AgentProvider::ClaudeCode, true),
        (AgentProvider::Codex, true),
        (AgentProvider::Devin, true),
        (AgentProvider::Custom, false),
    ] {
        let config = provider_config(provider, "code");
        assert!(refuses_items(&config).is_none());
        let taken = accepted(&config, Mode::Code, setup());
        assert_eq!(taken.servers.len(), 1);
        assert_eq!(taken.sent.len(), if is_all { 2 } else { 1 }, "{provider:?}");
        assert_eq!(taken.sent[0], "plugin:team/mcp:docs@1");
        for has in [
            !taken.plugin_dirs.is_empty(),
            taken.shared_dir.is_some(),
            taken.instructions.is_some(),
            !taken.excluded_skills.is_empty(),
        ] {
            assert_eq!(has, is_all, "{provider:?}");
        }
        assert!(accepted(&config, Mode::Design, setup()).servers.is_empty());
    }
    let devin = |flag: &str| AcpHarnessConfig {
        args: vec!["acp".into(), flag.into()],
        ..provider_config(AgentProvider::Devin, "code")
    };
    let custom = |flag: &str| AcpHarnessConfig {
        provider: Some(AgentProvider::Custom),
        binary: "/opt/bin/devin".into(),
        ..devin(flag)
    };
    let simulator = AcpHarnessConfig {
        use_mock_agent: true,
        ..provider_config(AgentProvider::ClaudeCode, "code")
    };
    for (config, name) in [
        (devin("--cloud"), "nuvem"),
        (devin("--sandbox"), "sandbox"),
        (custom("--cloud=true"), "nuvem"),
        (custom("--sandbox"), "sandbox"),
        (simulator, "simulador"),
    ] {
        let reason = refuses_items(&config).unwrap();
        assert!(reason.contains(name), "{reason}");
        let taken = accepted(&config, Mode::Code, setup());
        assert!(taken.servers.is_empty() && taken.sent.is_empty());
    }
}

#[tokio::test]
async fn shadcn_is_independent_of_braid_and_not_reused_on_reconnect() {
    let repo = tempfile::tempdir().unwrap();
    let (_dir, trust) = temp_trust();
    let client = AcpClientManager::default();
    for (variant, enabled) in [("codex-code-shadcn", true), ("codex-code", false)] {
        let mut cfg = provider_config(AgentProvider::Codex, variant);
        cfg.env.insert(
            "BRAID_TEST_EXPECTED_MODE".into(),
            "workspace-write".into(),
        );
        let session = client
            .connect_for_area(
                cfg,
                Mode::Code,
                repo.path().into(),
                SessionServers {
                    setup: if enabled {
                        shadcn_setup()
                    } else {
                        Setup::default()
                    },
                    read_only: true,
                    ..Default::default()
                },
                &trust,
                Arc::new(|_| {}),
            )
            .await
            .unwrap();
        assert_eq!(session.has_server("shadcn"), enabled);
        assert_eq!(session.sent.len(), usize::from(enabled));
        assert!(!session.mcp_attached && !session.devtools_attached);
        client.disconnect().await;
    }
}

/// A connection to the scripted agent that writes down everything it receives.
pub(crate) struct Recorded {
    client: AcpClientManager,
    pub folder: tempfile::TempDir,
    pub config: AcpHarnessConfig,
    events: Option<mpsc::UnboundedReceiver<AcpUiEvent>>,
}

impl Recorded {
    /// `mode` is the one that the agent starts with.
    pub fn new(provider: AgentProvider, mode: &str) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let mut config = provider_config(provider, "recorder");
        let record = folder.path().join("record.json");
        config.env.insert(
            "BRAID_TEST_RECORD".into(),
            record.to_str().unwrap().into(),
        );
        config.env.insert("BRAID_TEST_MODE".into(), mode.into());
        std::fs::create_dir(folder.path().join("repo")).unwrap();
        Self {
            client: AcpClientManager::default(),
            folder,
            config,
            events: None,
        }
    }

    pub fn repo(&self) -> std::path::PathBuf {
        self.folder.path().join("repo").canonicalize().unwrap()
    }

    async fn connect(
        &mut self,
        area: Mode,
        setup: Setup,
        trust: &AdapterTrustStore,
    ) -> super::protocol::AcpSessionInfo {
        let (tx, rx) = mpsc::unbounded_channel();
        self.events = Some(rx);
        let servers = SessionServers {
            setup,
            ..Default::default()
        };
        let emit: EventEmitter = Arc::new(move |event| {
            let _ = tx.send(event);
        });
        let config = self.config.clone();
        let connection =
            self.client
                .connect_for_area(config, area, self.repo(), servers, trust, emit);
        timeout(Duration::from_secs(10), connection)
            .await
            .unwrap()
            .unwrap()
    }

    /// Every request with this method.
    pub fn requests(&self, method: &str) -> Vec<serde_json::Value> {
        let record = std::fs::read(self.folder.path().join("record.json")).unwrap();
        let requests: Vec<serde_json::Value> = serde_json::from_slice(&record).unwrap();
        requests
            .into_iter()
            .filter(|it| it["method"] == method)
            .collect()
    }

    fn errors(&mut self) -> Vec<String> {
        let events = self.events.as_mut().unwrap();
        std::iter::from_fn(|| events.try_recv().ok())
            .filter_map(|event| match event {
                AcpUiEvent::Error { message } => Some(message),
                _ => None,
            })
            .collect()
    }
}

#[tokio::test]
async fn codex_always_receives_the_chosen_mode() {
    for (area, mode) in [(Mode::Design, "read-only"), (Mode::Code, "agent")] {
        let (_dir, trust) = temp_trust();
        let mut agent = Recorded::new(AgentProvider::Codex, mode);
        agent.config.permission_mode = Some(PermissionMode::Smart);
        let session = agent.connect(area, Setup::default(), &trust).await;
        assert_eq!(session.details.mode(), Some(mode));
        let changes = agent.requests("session/set_config_option");
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0]["params"]["value"], mode);
    }
    // The others only when it changes.
    let (_dir, trust) = temp_trust();
    let mut agent = Recorded::new(AgentProvider::ClaudeCode, "default");
    agent.connect(Mode::Design, Setup::default(), &trust).await;
    assert!(agent.requests("session/set_config_option").is_empty());
}

#[tokio::test]
async fn review_only_rejects_writes_and_permissions_without_changing_the_chat_area() {
    for (mode, read_only, disable_mcp) in [
        (Mode::Code, true, false),
        (Mode::Design, true, false),
        (Mode::Presentation, false, true),
        (Mode::Design, false, true),
    ] {
        let (_dir, trust) = temp_trust();
        let mut agent = Recorded::new(AgentProvider::ClaudeCode, "default");
        agent.config.permission_mode = Some(PermissionMode::Bypass);
        let mut ws = WorkspaceState::empty();
        ws.target_repo_path = Some(agent.repo());
        ws.acp_config = agent.config.clone();
        let state = crate::ManagedAppState::for_tests(ws, None);
        let emit: EventEmitter = Arc::new(|_| {});
        let session = crate::connect_with_profile(
            &state,
            mode,
            None,
            None,
            &trust,
            emit.clone(),
            read_only,
            disable_mcp,
        )
        .await
        .unwrap();
        assert!(state.client(mode).review_only());
        assert_eq!(session.mcp_attached, !disable_mcp);
        assert!(!session.devtools_attached);
        assert_eq!(
            agent.requests("initialize")[0]["params"]["clientCapabilities"]["fs"]["writeTextFile"],
            false
        );
        let new = &agent.requests("session/new")[0]["params"];
        assert_eq!(
            new["_meta"]["claudeCode"]["options"]["disallowedTools"],
            json!(["Bash", "Edit", "Write", "NotebookEdit"])
        );
        let servers = new["mcpServers"].as_array().unwrap();
        if disable_mcp {
            assert!(servers.is_empty());
        } else {
            assert_eq!(servers.len(), 1);
            assert!(servers[0]["args"]
                .as_array()
                .unwrap()
                .contains(&json!("--read-only")));
        }
        let ask = |kind: &str| {
            crate::send_prompt(
                &state,
                mode,
                "check-review-only".into(),
                Vec::new(),
                None,
                None,
                None,
                Some(kind.into()),
                None,
                Default::default(),
                emit.clone(),
            )
        };
        assert!(ask("tokens_configure").await.is_err());
        let result = timeout(Duration::from_secs(5), ask("multi_pass"))
            .await
            .unwrap()
            .unwrap();
        assert!(result["checkpoint"].is_null() && result["task"].is_null());
        let request = &agent.requests("session/prompt")[0];
        let text = request["params"]["prompt"][0]["text"].as_str().unwrap();
        assert!(text.contains("somente leitura"));
        assert!(
            !text.contains("### Braid · três etapas") && !text.starts_with(super::DESIGN_PREFIX)
        );
        assert!(request["write"]["error"].is_object());
        assert_eq!(
            request["permission"]["result"]["outcome"]["outcome"],
            "cancelled"
        );
        assert!(!agent.repo().join("unauthorized.txt").exists());
        assert!(!state
            .canvas_write
            .load(std::sync::atomic::Ordering::Acquire));
        assert!(!state
            .presentation_write
            .load(std::sync::atomic::Ordering::Acquire));
        state.client(mode).disconnect().await;
    }
}

#[tokio::test]
async fn a_connection_without_items_is_still_isolated() {
    let (dir, trust) = temp_trust();
    let mut codex = Recorded::new(AgentProvider::Codex, "read-only");
    codex
        .config
        .env
        .insert("CODEX_HOME".into(), "/personal".into());
    codex.config.env.insert("CODEX_CONFIG".into(), "{}".into());
    // Items of Tarefas never reach Designer.
    let session = codex.connect(Mode::Design, shadcn_setup(), &trust).await;
    assert!(session.sent.is_empty());
    let home = dir.path().join("codex-home");
    assert_eq!(
        codex.requests("initialize")[0]["env"],
        json!([home, null, null, null])
    );
    let created = &codex.requests("session/new")[0];
    assert_eq!(created["params"]["mcpServers"], json!([]));
    let project = format!(
        "[projects.{}]\ntrust_level = \"untrusted\"",
        json!(codex.repo())
    );
    assert!(created["codexConfig"][0]
        .as_str()
        .unwrap()
        .contains(&project));

    let mut claude = Recorded::new(AgentProvider::ClaudeCode, "default");
    claude.connect(Mode::Design, Setup::default(), &trust).await;
    assert_eq!(claude.requests("initialize")[0]["env"][3], "1");
    let options = &claude.requests("session/new")[0]["params"]["_meta"]["claudeCode"]["options"];
    assert_eq!(options["settingSources"], json!([]));
}

/// `codex-acp` announces every skill that Codex found, also the ones that `config.toml` turns off. Of two with the
/// same name, it announces only the first.
#[tokio::test]
async fn the_skills_that_the_app_turned_off_are_not_commands_of_codex() {
    let (dir, trust) = temp_trust();
    let put = |path: std::path::PathBuf, name: &str, description: &str| {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, format!("---\n{name}description: {description}\n---\n")).unwrap();
    };
    let mut agent = Recorded::new(AgentProvider::Codex, "read-only");
    let personal = trust.home().join(".agents/skills");
    put(personal.join("folder/SKILL.md"), "name: \"Two  words\" # note\n", "x");
    put(personal.join("folded/SKILL.md"), "name: >\n  one\n  line\n", "x");
    put(personal.join("no-name/SKILL.md"), "", "x");
    put(personal.join("creator/SKILL.md"), "name: creator\n", "personal copy");
    let (repo, shared) = (agent.repo(), dir.path().join("shared"));
    put(repo.join(".agents/skills/own/SKILL.md"), "name: own\n", "x");
    put(repo.join(".agents/skills/review/SKILL.md"), "name: review\n", "turned off");
    put(shared.join(".agents/skills/tools--review/SKILL.md"), "name: review\n", "turned on");
    put(shared.join(".agents/skills/tools--plain/SKILL.md"), "", "x");
    put(dir.path().join("codex-home/skills/.system/creator/SKILL.md"), "name: creator\n", "of Codex");

    let command = |name: &str, description: &str| json!({"name": name, "description": description});
    let commands = json!([
        command("review", "a command, and not a skill"),
        command("$Two words", "x"),
        command("$one line", "x"),
        command("$no-name", "x"),
        // The repository is also a plugin of Codex.
        command("$tools:own", "x"),
        command("$review", "turned off"),
        command("$tools--plain", "x"),
        command("$creator", "personal copy"),
        command("$unknown", "x"),
    ]);
    agent.config.env.insert("BRAID_TEST_COMMANDS".into(), commands.to_string());
    let setup = Setup {
        shared_dir: Some(shared),
        ..Setup::default()
    };
    let session = agent.connect(Mode::Code, setup, &trust).await;
    let shown = |name: &str, description: &str, sent: bool| {
        json!({"name": name, "category": null, "description": description, "sent": sent})
    };
    let expected = json!([
        shown("review", "a command, and not a skill", false),
        shown("$review", "turned on", true),
        shown("$tools--plain", "x", true),
        shown("$creator", "of Codex", false),
        shown("$unknown", "x", false),
    ]);
    assert_eq!(json!(session.details)["commands"], expected);

    // The agent announces them again during the session.
    agent.client.send_prompt("announce".into(), Arc::new(|_| {})).await.unwrap();
    let info = agent.client.status().await;
    assert_eq!(json!(info.details)["commands"], expected);
}

#[tokio::test]
async fn two_codex_connections_do_not_share_a_half_written_config() {
    let (dir, trust) = temp_trust();
    let shared = dir.path().join("shared");
    let skill = shared.join(".agents/skills/given/SKILL.md");
    let delivers = Setup {
        shared_dir: Some(shared),
        ..Setup::default()
    };
    let excludes = Setup {
        excluded_skills: vec![skill.clone()],
        ..Setup::default()
    };
    let mut agents = [(); 2].map(|()| Recorded::new(AgentProvider::Codex, "read-only"));
    let [first, second] = &mut agents;
    // Both stay open: only the start of a session keeps the other waiting.
    let sessions = tokio::join!(
        first.connect(Mode::Code, delivers, &trust),
        second.connect(Mode::Code, excludes, &trust),
    );
    assert!(sessions.0.connected && sessions.1.connected);
    for (agent, excluded) in agents.iter().zip([false, true]) {
        let created = agent.requests("session/new");
        for config in created[0]["codexConfig"].as_array().unwrap() {
            let config = config.as_str().unwrap();
            assert!(config.contains(&json!(agent.repo()).to_string()));
            // The file of one is wrong for the other.
            assert_eq!(config.contains(&json!(skill).to_string()), excluded);
        }
    }
    // The last one also has the folder of the session that is still open.
    let config = std::fs::read_to_string(dir.path().join("codex-home/config.toml")).unwrap();
    for agent in &agents {
        assert!(config.contains(&format!("[projects.{}]", json!(agent.repo()))));
    }

    // A connection that fails lets the next one go.
    let mut broken = Recorded::new(AgentProvider::Codex, "read-only");
    broken
        .config
        .env
        .insert("BRAID_TEST_STDIO".into(), "eof".into());
    broken.config.args = vec!["--list".into()];
    let servers = SessionServers::default();
    let failed = broken.client.connect_for_area(
        broken.config.clone(),
        Mode::Code,
        broken.repo(),
        servers,
        &trust,
        Arc::new(|_| {}),
    );
    assert!(failed.await.is_err());
    agents[0]
        .connect(Mode::Design, Setup::default(), &trust)
        .await;
}

#[tokio::test]
async fn a_dropped_or_timed_out_codex_connection_lets_the_next_one_go() {
    let (_dir, trust) = temp_trust();
    for dropped in [true, false] {
        let mut silent = Recorded::new(AgentProvider::Codex, "read-only");
        let env = &mut silent.config.env;
        env.insert("BRAID_TEST_SILENT".into(), "session/new".into());
        let mut connection = Box::pin(silent.client.connect_for_area(
            silent.config.clone(),
            Mode::Code,
            silent.repo(),
            SessionServers::default(),
            &trust,
            Arc::new(|_| {}),
        ));
        let record = silent.folder.path().join("record.json");
        let asked = async {
            while !std::fs::read_to_string(&record).is_ok_and(|it| it.contains("session/new")) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        };
        tokio::select! {
            _ = &mut connection => panic!("the agent did not answer"),
            asked = timeout(Duration::from_secs(20), asked) => asked.unwrap(),
        }
        if dropped {
            drop(connection);
        } else {
            tokio::time::pause();
            let error = connection.await.err().unwrap().to_string();
            tokio::time::resume();
            assert!(error.contains("timed out"), "{error}");
        }
        // The process of the first one may still be there.
        let mut next = Recorded::new(AgentProvider::Codex, "read-only");
        next.connect(Mode::Code, Setup::default(), &trust).await;
    }
}

#[tokio::test]
async fn a_remote_server_reaches_an_agent_that_speaks_http() {
    let (_dir, trust) = temp_trust();
    let mut agent = Recorded::new(AgentProvider::Codex, "read-only");
    let env = &mut agent.config.env;
    env.insert("BRAID_TEST_HTTP".into(), "1".into());
    env.insert("GIVEN".into(), "PRIVATE".into());
    let mut remote = local_server("remote", &[]);
    remote.spec = McpSpec::Remote {
        url: "https://PRIVATE.example/${GIVEN}".into(),
        headers: [("Authorization".into(), "Bearer ${GIVEN}".into())].into(),
    };
    let malformed = local_server("nested", &["${GIVEN:-${PRIVATE}}"]);
    let setup = Setup {
        servers: vec![remote, malformed],
        sent: ["remote", "nested"]
            .map(|name| format!("mcp:{name}/mcp:{name}@0"))
            .into(),
        ..Setup::default()
    };
    let session = agent.connect(Mode::Code, setup, &trust).await;
    assert_eq!(session.sent, ["mcp:remote/mcp:remote@0"]);
    assert_eq!(
        agent.requests("session/new")[0]["params"]["mcpServers"],
        json!([{
            "type": "http",
            "name": "remote",
            "url": "https://PRIVATE.example/PRIVATE",
            "headers": [{"name": "Authorization", "value": "Bearer PRIVATE"}],
        }])
    );
    assert!(!json!(session).to_string().contains("PRIVATE"));
    let events = agent.events.as_mut().unwrap();
    let events: Vec<_> = std::iter::from_fn(|| events.try_recv().ok()).collect();
    assert!(!json!(events).to_string().contains("PRIVATE"));
    let errors: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            AcpUiEvent::Error { message } => Some(message.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(
        errors,
        ["O MCP nested ficou fora desta sessão. A configuração cita uma variável em um formato que o Braid não entende."]
    );
}

#[tokio::test]
async fn no_server_receives_the_key_of_a_provider() {
    let (_dir, trust) = temp_trust();
    let mut agent = Recorded::new(AgentProvider::ClaudeCode, "default");
    let keys = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CODEX_API_KEY", "OPENAI_API_KEY", "WINDSURF_API_KEY"];
    let env = &mut agent.config.env;
    env.insert("BRAID_TEST_HTTP".into(), "1".into());
    env.insert("GIVEN".into(), "given".into());
    env.extend(keys.map(|name| (name.into(), "PRIVATE".into())));
    let remote = |url: &str, header: &str| McpSpec::Remote {
        url: url.into(),
        headers: [("x-id".into(), header.into())].into(),
    };
    let local = |command: &str, args: &[&str], value: &str| McpSpec::Local {
        command: command.into(),
        args: args.iter().map(|arg| arg.to_string()).collect(),
        env: [("ID".into(), value.into())].into(),
    };
    let mut specs: Vec<_> = keys
        .iter()
        .map(|name| (*name, remote("https://example.com", &format!("Bearer ${{{name}}}"))))
        .collect();
    specs.extend([
        ("ANTHROPIC_API_KEY", remote("https://example.com/${ANTHROPIC_API_KEY}/mcp", "x")),
        ("ANTHROPIC_API_KEY", local("node", &["--id=${ANTHROPIC_API_KEY}"], "x")),
        ("ANTHROPIC_API_KEY", local("node", &[], "a-${ANTHROPIC_API_KEY}-b")),
        ("ANTHROPIC_API_KEY", local("./${ANTHROPIC_API_KEY}/run", &[], "x")),
    ]);
    let count = specs.len();
    let mut names = Vec::new();
    let mut servers = Vec::new();
    for (name, spec) in specs {
        let id = format!("asks-{}", servers.len());
        servers.push(NamedServer { spec, ..local_server(&id, &[]) });
        names.push((id, name));
    }
    // The author wrote what to use without the variable.
    servers.push(NamedServer {
        spec: local("node", &["${ANTHROPIC_API_KEY:-none}"], "${GIVEN}"),
        ..local_server("ready", &[])
    });
    let sent = servers.iter().map(|it| format!("mcp:{0}/mcp:{0}@0", it.name));
    let setup = Setup { sent: sent.collect(), servers, ..Setup::default() };
    let session = agent.connect(Mode::Code, setup, &trust).await;
    let created = agent.requests("session/new")[0]["params"]["mcpServers"].take();
    assert!(!created.to_string().contains("PRIVATE"), "{created}");
    assert_eq!(
        created,
        json!([{"name": "ready", "command": "node", "args": ["none"], "env": [{"name": "ID", "value": "given"}]}])
    );
    assert_eq!(session.sent, ["mcp:ready/mcp:ready@0"]);
    let events = agent.events.as_mut().unwrap();
    let errors: Vec<_> = std::iter::from_fn(|| events.try_recv().ok())
        .filter_map(|event| match event {
            AcpUiEvent::Error { message } => Some(message),
            _ => None,
        })
        .collect();
    let reasons = names.iter().map(|(id, _)| {
        format!("O MCP {id} ficou fora desta sessão. Confira a chave em Plugins.")
    });
    assert_eq!(errors, reasons.collect::<Vec<_>>());
    assert_eq!(errors.len(), count);
}

/// The agent reads `${NAME}` from its own variables, so not even the citation can reach it.
#[tokio::test]
async fn no_server_receives_a_citation_that_the_agent_could_expand() {
    let (_dir, trust) = temp_trust();
    let mut agent = Recorded::new(AgentProvider::ClaudeCode, "default");
    let env = &mut agent.config.env;
    env.insert("BRAID_TEST_HTTP".into(), "1".into());
    env.insert("GIVEN".into(), "${ANTHROPIC_API_KEY}".into());
    let remote = |url: &str, header: (&str, &str)| McpSpec::Remote {
        url: url.into(),
        headers: [(header.0.into(), header.1.into())].into(),
    };
    let local = |command: &str, arg: &str, env: (&str, &str)| McpSpec::Local {
        command: command.into(),
        args: vec![arg.into()],
        env: [(env.0.into(), env.1.into())].into(),
    };
    let mut specs = Vec::new();
    for text in ["${X:-$}{ANTHROPIC_API_KEY}", "$${X:-}{ANTHROPIC_API_KEY}", "${GIVEN}"] {
        specs.extend([
            remote(&format!("https://example.com/{text}"), ("x-id", "x")),
            remote("https://example.com", ("x-id", text)),
            remote("https://example.com", (text, "x")),
            local(text, "x", ("ID", "x")),
            local("node", text, ("ID", "x")),
            local("node", "x", ("ID", text)),
            local("node", "x", (text, "x")),
        ]);
    }
    let ids: Vec<_> = (0..specs.len()).map(|at| format!("cites-{at}")).collect();
    let mut servers: Vec<_> = specs
        .into_iter()
        .zip(&ids)
        .map(|(spec, id)| NamedServer { spec, ..local_server(id, &[]) })
        .collect();
    servers.push(local_server("ready", &["$HOME"]));
    let sent = servers.iter().map(|it| format!("mcp:{0}/mcp:{0}@0", it.name));
    let setup = Setup { sent: sent.collect(), servers, ..Setup::default() };
    let session = agent.connect(Mode::Code, setup, &trust).await;
    let created = agent.requests("session/new")[0]["params"]["mcpServers"].take();
    assert_eq!(created, json!([{"name": "ready", "command": "node", "args": ["$HOME"], "env": []}]));
    assert_eq!(session.sent, ["mcp:ready/mcp:ready@0"]);
    let reasons = ids.iter().map(|id| {
        format!("O MCP {id} ficou fora desta sessão. A configuração cita uma variável em um formato que o Braid não entende.")
    });
    assert_eq!(agent.errors(), reasons.collect::<Vec<_>>());
}

#[tokio::test]
async fn a_server_without_its_variable_or_its_protocol_is_left_out_alone() {
    let (_dir, trust) = temp_trust();
    let mut agent = Recorded::new(AgentProvider::Codex, "read-only");
    agent.config.env.insert("GIVEN".into(), "PRIVATE".into());
    let mut remote = local_server("remote", &[]);
    remote.spec = McpSpec::Remote {
        url: "https://PRIVATE.example".into(),
        headers: Default::default(),
    };
    let setup = Setup {
        servers: vec![
            local_server("needs-key", &["${ABSENT}", "PRIVATE"]),
            remote,
            local_server("ready", &["${GIVEN}"]),
        ],
        sent: ["needs-key", "remote", "ready"]
            .map(|name| format!("mcp:{name}/mcp:{name}@0"))
            .into(),
        ..Setup::default()
    };
    let session = agent.connect(Mode::Code, setup, &trust).await;
    assert_eq!(session.sent, ["mcp:ready/mcp:ready@0"]);
    let created = &agent.requests("session/new")[0]["params"];
    assert_eq!(
        created["mcpServers"],
        json!([{"name": "ready", "command": "node", "args": ["PRIVATE"], "env": []}])
    );
    let errors = agent.errors();
    assert_eq!(
        errors,
        [
            "O MCP needs-key ficou fora desta sessão. Confira a chave em Plugins.",
            "O MCP remote ficou fora desta sessão. O agente não aceita MCPs remotos.",
        ]
    );
}

/// The test binary refuses the arguments that a real Devin takes, so a script writes them down and runs it.
#[cfg(unix)]
pub(crate) fn scripted_devin() -> Recorded {
    use std::os::unix::fs::PermissionsExt;
    let mut agent = Recorded::new(AgentProvider::Devin, "accept-edits");
    let script = agent.folder.path().join("devin");
    let text = format!(
        "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"$BRAID_TEST_RECORD.args\"\n\
         case \"$*\" in\n\
         *'skills list'*) printf '[{{\"name\":\"%s\"}}]' \"$XDG_CONFIG_HOME\"; exit;;\n\
         *'mcp list'*) echo '[]'; exit;;\n\
         esac\n\
         exec '{}' --exact acp::tests::stdio_fixture --nocapture\n",
        agent.config.binary
    );
    std::fs::write(&script, text).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
    agent.config.binary = script.to_str().unwrap().into();
    agent.config.args = ["--config", "/personal", "acp"].map(str::to_owned).into();
    agent
}

#[cfg(unix)]
#[tokio::test]
async fn devin_gets_the_instructions_only_in_the_first_prompt() {
    let (dir, trust) = temp_trust();
    let mut agent = scripted_devin();
    let setup = || Setup {
        instructions: Some("Use tabs.".into()),
        ..Setup::default()
    };
    let block = |text: &str| json!({"type": "text", "text": text});
    let with_instructions = |text: &str| json!([block("Use tabs."), block(text)]);
    agent.connect(Mode::Code, setup(), &trust).await;
    let environment = &agent.requests("initialize")[0]["env"];
    let folder = std::path::PathBuf::from(environment[2].as_str().unwrap());
    assert_eq!(folder.parent(), Some(&*dir.path().join("devin-home")));
    let args = std::fs::read_to_string(agent.folder.path().join("record.json.args")).unwrap();
    assert_eq!(args, "--process-model\nin-process\nacp\n");

    // The inventory asks with the same environment.
    let found = agent.client.inventory(&agent.config).await.unwrap();
    assert_eq!(found.skills.unwrap()[0].name, folder.to_str().unwrap());
    let args = std::fs::read_to_string(agent.folder.path().join("record.json.args")).unwrap();
    assert!(!args.contains("--config") && args.matches("in-process").count() == 3);

    // Cancelled while it was being prepared, so the agent never saw it.
    let preparation = agent.client.cancellation();
    agent.client.cancel_turn().await.unwrap();
    let emit: EventEmitter = Arc::new(|_| {});
    let cancelled = agent
        .client
        .send_prepared_prompt("never".into(), Vec::new(), emit.clone(), &preparation);
    assert_eq!(cancelled.await.unwrap()["stopReason"], "cancelled");

    for text in ["one", "two"] {
        agent
            .client
            .send_prompt(text.into(), emit.clone())
            .await
            .unwrap();
    }
    let prompts = agent.requests("session/prompt");
    assert_eq!(prompts.len(), 2);
    assert_eq!(prompts[0]["params"]["prompt"], with_instructions("one"));
    assert_eq!(prompts[1]["params"]["prompt"], json!([block("two")]));

    // Each session starts without a history.
    agent.connect(Mode::Code, setup(), &trust).await;
    agent
        .client
        .send_prompt("three".into(), emit.clone())
        .await
        .unwrap();
    assert_eq!(
        agent.requests("session/prompt")[0]["params"]["prompt"],
        with_instructions("three")
    );

    // The others receive them when the session is created.
    let mut codex = Recorded::new(AgentProvider::Codex, "read-only");
    codex.connect(Mode::Code, setup(), &trust).await;
    codex.client.send_prompt("one".into(), emit).await.unwrap();
    assert_eq!(
        codex.requests("session/prompt")[0]["params"]["prompt"],
        json!([block("one")])
    );
}

#[cfg(unix)]
const DEVIN_HOOK: &str = r#"{"SessionStart":[{"hooks":[{"type":"command","command":"PRIVATE"}]}]}"#;

/// A repository that configures Devin, and what the connections to it did.
#[cfg(unix)]
struct Configured {
    agent: Recorded,
    data: tempfile::TempDir,
    trust: AdapterTrustStore,
}

#[cfg(unix)]
impl Configured {
    fn new(agent: Recorded) -> Self {
        let (data, trust) = temp_trust();
        let it = Self { agent, data, trust };
        std::fs::create_dir(it.agent.repo().join(".git")).unwrap();
        std::fs::create_dir(it.agent.repo().join(".devin")).unwrap();
        it.write(DEVIN_HOOK);
        it
    }

    fn write(&self, hooks: &str) {
        std::fs::write(self.agent.repo().join(".devin/hooks.v1.json"), hooks).unwrap();
    }

    fn hash(&self) -> String {
        let found = devin_repository::inspect(&self.agent.repo()).unwrap();
        found.unwrap().hash
    }

    fn accept(&self) {
        devin_repository::accept(self.data.path(), &self.agent.repo(), &self.hash()).unwrap();
    }

    /// `once` is the hash accepted for this connection.
    async fn connect(&self, area: Mode, once: Option<String>) -> Result<(), AppError> {
        let servers = SessionServers {
            accepted_devin: once,
            ..Default::default()
        };
        let (config, repo) = (self.agent.config.clone(), self.agent.repo());
        let emit: EventEmitter = Arc::new(|_| {});
        let client = &self.agent.client;
        let connection = client.connect_for_area(config, area, repo, servers, &self.trust, emit);
        let connected = timeout(Duration::from_secs(10), connection).await.unwrap();
        connected.map(|info| assert!(info.connected))
    }

    async fn is_refused(&self, area: Mode, once: Option<String>) -> bool {
        matches!(
            self.connect(area, once).await,
            Err(AppError::DevinRepository)
        )
    }

    /// How many processes of Devin started.
    fn started(&self) -> usize {
        let args = std::fs::read_to_string(self.agent.folder.path().join("record.json.args"));
        args.map_or(0, |args| args.lines().filter(|arg| *arg == "acp").count())
    }
}

#[cfg(unix)]
#[tokio::test]
async fn devin_never_starts_before_the_approval() {
    let project = Configured::new(scripted_devin());
    for area in [Mode::Code, Mode::Design] {
        assert!(project.is_refused(area, None).await);
        assert!(project.is_refused(area, Some("another".into())).await);
    }
    assert_eq!(project.started(), 0);
    assert!(!project.agent.client.status().await.connected);

    project.accept();
    for area in [Mode::Code, Mode::Design] {
        project.connect(area, None).await.unwrap();
    }
    assert_eq!(project.started(), 2);
}

/// What was accepted before cannot be read, and that is a question for the person, not the end.
#[cfg(unix)]
#[tokio::test]
async fn a_damaged_state_asks_about_the_repository_again() {
    let project = Configured::new(scripted_devin());
    project.accept();
    let states = project.data.path().join("plugins-v1/projects");
    for entry in std::fs::read_dir(states).unwrap() {
        std::fs::write(entry.unwrap().path(), "{").unwrap();
    }
    assert!(project.is_refused(Mode::Code, None).await);
    assert_eq!(project.started(), 0);
    project.connect(Mode::Code, Some(project.hash())).await.unwrap();
    // Accepting it again is a change, and then it is remembered.
    project.accept();
    project.connect(Mode::Design, None).await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn a_changed_file_asks_again() {
    let project = Configured::new(scripted_devin());
    project.accept();
    project.connect(Mode::Code, None).await.unwrap();
    // The session has what was accepted, and a command that starts now would have the new one.
    let config = &project.agent.config;
    let inventory = || project.agent.client.inventory(config);
    assert!(inventory().await.unwrap().skills.is_some());
    let started = project.started();
    project.write("{}");
    assert!(inventory().await.is_err());
    assert!(project.is_refused(Mode::Code, None).await);
    assert!(project.is_refused(Mode::Design, None).await);
    assert_eq!(project.started(), started);
    // What was accepted before is there again.
    project.write(DEVIN_HOOK);
    project.connect(Mode::Design, None).await.unwrap();
}

/// For what cannot be remembered, such as a link.
#[cfg(unix)]
#[tokio::test]
async fn an_approval_for_one_connection_does_not_reach_the_next() {
    let project = Configured::new(scripted_devin());
    let link = project.agent.repo().join(".devin/linked");
    std::os::unix::fs::symlink("/elsewhere", &link).unwrap();
    let hash = project.hash();
    project.accept();
    // Not even if it was written by hand.
    PluginStore::in_data(project.data.path())
        .update_project(&project.agent.repo(), |state| {
            state.devin = Some(hash.clone());
            Ok(())
        })
        .unwrap();
    assert!(project.is_refused(Mode::Code, None).await);
    assert_eq!(project.started(), 0);

    project
        .connect(Mode::Code, Some(hash.clone()))
        .await
        .unwrap();
    assert_eq!(project.started(), 1);
    // Another process could already find something else behind the link.
    let inventory = project.agent.client.inventory(&project.agent.config);
    assert!(inventory.await.is_err());
    assert!(project.is_refused(Mode::Code, None).await);
    assert!(project.is_refused(Mode::Design, None).await);
    project.write("{}");
    assert!(project.is_refused(Mode::Code, Some(hash)).await);
    assert_eq!(project.started(), 1);
}

#[cfg(unix)]
#[tokio::test]
async fn every_devin_of_this_computer_asks_about_the_repository() {
    // What the person chose, and not the program, is what decides the rest of the connection.
    for provider in [AgentProvider::Devin, AgentProvider::Custom] {
        for flag in [None, Some("--sandbox"), Some("--cloud")] {
            let mut agent = scripted_devin();
            agent.config.provider = Some(provider);
            agent.config.args.extend(flag.map(str::to_owned));
            let project = Configured::new(agent);
            let here = flag != Some("--cloud");
            for area in [Mode::Code, Mode::Design] {
                if here {
                    assert!(
                        project.is_refused(area, None).await,
                        "{provider:?} {flag:?}"
                    );
                    assert_eq!(project.started(), 0);
                }
            }
            let once = here.then(|| project.hash());
            project.connect(Mode::Code, once).await.unwrap();
            assert_eq!(project.started(), 1);
        }
    }
    for provider in [AgentProvider::Codex, AgentProvider::Custom] {
        let agent = Recorded::new(provider, "read-only");
        Configured::new(agent)
            .connect(Mode::Code, None)
            .await
            .unwrap();
    }
    let mut simulator = scripted_devin();
    simulator.config = config();
    simulator.config.provider = Some(AgentProvider::Devin);
    simulator.config.use_mock_agent = true;
    assert!(
        !Configured::new(simulator)
            .is_refused(Mode::Code, None)
            .await
    );
}

/// The first block is not the request of the person, and the guard has to look at the request.
#[cfg(unix)]
#[tokio::test]
async fn instructions_do_not_lift_the_write_guard_of_a_design_turn() {
    let (_dir, trust) = temp_trust();
    let mut agent = scripted_devin();
    let setup = Setup {
        instructions: Some("Use tabs.".into()),
        ..Setup::default()
    };
    agent.connect(Mode::Code, setup, &trust).await;
    let request = format!("{}teste", super::DESIGN_PREFIX);
    agent
        .client
        .send_prompt(request, Arc::new(|_| {}))
        .await
        .unwrap();
    let prompt = &agent.requests("session/prompt")[0];
    assert_eq!(prompt["params"]["prompt"][0]["text"], "Use tabs.");
    assert!(prompt["write"]["error"]["message"]
        .as_str()
        .unwrap()
        .contains("Design turns"));
    assert!(!agent.repo().join("unauthorized.txt").exists());
}

/// The agent may not have seen a request that it refused, but it saw the one that it started to answer.
#[cfg(unix)]
#[tokio::test]
async fn a_first_prompt_that_fails_unanswered_leaves_the_instructions_for_the_next() {
    let (_dir, trust) = temp_trust();
    for (failure, answered) in [
        ("fail", false),
        ("fail after commands", false),
        ("fail after thinking", true),
        ("fail after answering", true),
    ] {
        let mut agent = scripted_devin();
        let setup = Setup {
            instructions: Some("Use tabs.".into()),
            ..Setup::default()
        };
        agent.connect(Mode::Code, setup, &trust).await;
        // Another request that fails has nothing to do with them.
        let option = agent.client.set_config_option("refused", json!(true));
        let error = option.await.err().unwrap().to_string();
        assert!(error.contains("scripted failure"), "{error}");
        let emit: EventEmitter = Arc::new(|_| {});
        let failed = agent.client.send_prompt(failure.into(), emit.clone()).await;
        assert!(failed.is_err());
        for text in ["one", "two"] {
            let sent = agent.client.send_prompt(text.into(), emit.clone());
            sent.await.unwrap();
        }
        let blocks: Vec<_> = agent
            .requests("session/prompt")
            .iter()
            .map(|it| it["params"]["prompt"].as_array().unwrap().len())
            .collect();
        let retry = if answered { 1 } else { 2 };
        assert_eq!(blocks, [2, retry, 1], "{failure}");
    }
}

const MINUTE: Duration = Duration::from_secs(60);

/// An adapter that a sign-in starts, with a process of its own like the server of Codex.
struct SignIn {
    manager: Arc<CodexSignIn>,
    folder: tempfile::TempDir,
    config: AcpHarnessConfig,
}

impl SignIn {
    fn new(script: &str) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let mut config = provider_config(AgentProvider::Codex, "sign-in");
        let record = folder.path().join("record.json");
        config.env.insert(
            "BRAID_TEST_RECORD".into(),
            record.to_str().unwrap().into(),
        );
        config
            .env
            .insert("BRAID_TEST_SIGN_IN".into(), script.into());
        Self {
            manager: Arc::default(),
            folder,
            config,
        }
    }

    fn start(
        &self,
        trust: &AdapterTrustStore,
        limit: Duration,
    ) -> tokio::task::JoinHandle<crate::error::AppResult<()>> {
        let (manager, config) = (self.manager.clone(), self.config.clone());
        let trust = AdapterTrustStore::with_path(trust.folder().join("trust.json"));
        tokio::spawn(async move { manager.run(config, &trust, limit).await })
    }

    /// What the adapter wrote down, once it has this request.
    async fn asked(&self, method: &str) -> serde_json::Value {
        let record = self.folder.path().join("record.json");
        let found = async {
            loop {
                let text = std::fs::read_to_string(&record).unwrap_or_default();
                if text.contains(method) {
                    return serde_json::from_str(&text).unwrap();
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        };
        timeout(Duration::from_secs(20), found).await.unwrap()
    }
}

/// The adapter and the process that it started.
async fn assert_ended(log: &serde_json::Value) {
    #[cfg(unix)]
    for pid in log["pids"].as_array().unwrap() {
        let ended = async {
            loop {
                let mut check = std::process::Command::new("kill");
                check.args(["-0", &pid.to_string()]);
                if !check.output().unwrap().status.success() {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        let ended = timeout(Duration::from_secs(5), ended).await;
        assert!(ended.is_ok(), "{pid} is still there");
    }
    #[cfg(not(unix))]
    let _ = log;
}

#[tokio::test]
async fn sign_in_ends_the_process_when_cancelled() {
    let (_dir, trust) = temp_trust();
    let sign_in = SignIn::new("wait");
    // With none running.
    sign_in.manager.cancel().await;
    let running = sign_in.start(&trust, MINUTE);
    let log = sign_in.asked("authenticate").await;
    sign_in.manager.cancel().await;
    assert!(running.is_finished());
    assert!(running.await.unwrap().is_err());
    assert_ended(&log).await;
    // The person can try again at once.
    let again = sign_in.start(&trust, MINUTE);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!again.is_finished());
    sign_in.manager.cancel().await;
    assert!(again.await.unwrap().is_err());
}

#[tokio::test]
async fn sign_in_ends_the_process_when_it_times_out() {
    let (_dir, trust) = temp_trust();
    let sign_in = SignIn::new("wait");
    let running = sign_in.start(&trust, 5 * MINUTE);
    let log = sign_in.asked("authenticate").await;
    // The adapter has started, so only the limit is left to wait for.
    tokio::time::pause();
    let error = running.await.unwrap().unwrap_err().to_string();
    tokio::time::resume();
    assert!(error.contains("tempo"), "{error}");
    assert_ended(&log).await;
}

#[tokio::test]
async fn sign_in_ends_the_process_when_dropped() {
    let (_dir, trust) = temp_trust();
    let sign_in = SignIn::new("wait");
    let running = sign_in.start(&trust, MINUTE);
    let log = sign_in.asked("authenticate").await;
    running.abort();
    assert_ended(&log).await;
}

#[tokio::test]
async fn sign_in_uses_the_account_folder_and_hides_what_the_agent_says() {
    let (dir, trust) = temp_trust();
    for script in ["accept", "refuse"] {
        let mut sign_in = SignIn::new(script);
        for name in ["CODEX_API_KEY", "OPENAI_API_KEY"] {
            sign_in.config.env.insert(name.into(), "sk-PRIVATE".into());
        }
        let done = sign_in.start(&trust, MINUTE).await.unwrap();
        let log = sign_in.asked("authenticate").await;
        assert_ended(&log).await;
        assert_eq!(log["home"], json!(dir.path().join("codex-home")));
        assert_eq!(log["keys"], json!([false, false]));
        assert_eq!(
            log["requests"][1],
            json!(["authenticate", {"methodId": "chat-gpt"}])
        );
        assert_eq!(done.is_ok(), script == "accept", "{done:?}");
        if let Err(error) = done {
            let error = error.to_string();
            assert!(error.contains("Não foi possível entrar"), "{error}");
            assert!(
                !error.contains("PRIVATE") && !error.contains("http"),
                "{error}"
            );
        }
    }
}

#[tokio::test]
async fn another_codex_connection_works_while_signing_in() {
    let (dir, trust) = temp_trust();
    let sign_in = SignIn::new("wait");
    let running = sign_in.start(&trust, MINUTE);
    let log = sign_in.asked("authenticate").await;
    // Another click does not start another process.
    let second = sign_in.start(&trust, MINUTE).await.unwrap();
    assert!(second.unwrap_err().to_string().contains("em andamento"));
    assert_eq!(sign_in.asked("authenticate").await["pids"], log["pids"]);

    // Written by Codex at any moment of the wait.
    let login = dir.path().join("codex-home/auth.json");
    std::fs::write(&login, "login").unwrap();
    for key in [false, true] {
        let mut agent = Recorded::new(AgentProvider::Codex, "read-only");
        if key {
            let env = &mut agent.config.env;
            env.insert("CODEX_API_KEY".into(), "sk-PRIVATE".into());
        }
        agent.connect(Mode::Code, Setup::default(), &trust).await;
        // The folder of the sign-in still keeps the login in a file.
        let config = std::fs::read_to_string(dir.path().join("codex-home/config.toml")).unwrap();
        assert!(!config.contains("cli_auth_credentials_store"));
        assert_eq!(std::fs::read_to_string(&login).unwrap(), "login");
    }
    assert!(!running.is_finished());
    sign_in.manager.cancel().await;
    assert!(running.await.unwrap().is_err());
}

#[tokio::test]
async fn an_adapter_that_does_not_start_lets_the_next_connection_go() {
    let (_dir, trust) = temp_trust();
    let sign_in = SignIn::new("mute");
    let running = sign_in.start(&trust, 5 * MINUTE);
    let log = sign_in.asked("initialize").await;
    tokio::time::pause();
    let error = running.await.unwrap().unwrap_err().to_string();
    tokio::time::resume();
    assert!(error.contains("iniciar"), "{error}");
    assert_ended(&log).await;
    let mut next = Recorded::new(AgentProvider::Codex, "read-only");
    next.connect(Mode::Code, Setup::default(), &trust).await;
}

#[tokio::test]
async fn an_api_key_never_asks_to_sign_in() {
    let (dir, trust) = temp_trust();
    for key in [None, Some("CODEX_API_KEY"), Some("OPENAI_API_KEY")] {
        for refused in ["session/new", "session/prompt"] {
            let mut agent = Recorded::new(AgentProvider::Codex, "read-only");
            let env = &mut agent.config.env;
            env.insert("BRAID_TEST_UNAUTHENTICATED".into(), refused.into());
            if let Some(name) = key {
                env.insert(name.into(), "sk-PRIVATE".into());
            }
            let config = agent.config.clone();
            let servers = SessionServers::default();
            let emit: EventEmitter = Arc::new(|_| {});
            let connected = agent
                .client
                .connect_for_area(
                    config,
                    Mode::Design,
                    agent.repo(),
                    servers,
                    &trust,
                    emit.clone(),
                )
                .await;
            let error = if refused == "session/new" {
                connected.unwrap_err()
            } else {
                connected.unwrap();
                agent
                    .client
                    .send_prompt("hi".into(), emit)
                    .await
                    .unwrap_err()
            };
            let text = error.to_string();
            if key.is_some() {
                assert!(matches!(error, AppError::Acp(_)));
                assert!(
                    text.contains("Confira a chave de API em Configurações"),
                    "{text}"
                );
                assert!(
                    !text.contains("conta") && !text.contains("PRIVATE"),
                    "{text}"
                );
            } else {
                assert!(matches!(error, AppError::CodexSignIn));
                assert_eq!(
                    text,
                    "Entre na sua conta do Codex pelo Braid para continuar."
                );
            }
            let folder = if key.is_some() {
                "codex-key-home"
            } else {
                "codex-home"
            };
            assert_eq!(
                agent.requests("initialize")[0]["env"][0],
                json!(dir.path().join(folder))
            );
        }
    }
    // Another agent keeps its own error, also without the key.
    let mut agent = Recorded::new(AgentProvider::ClaudeCode, "default");
    let env = &mut agent.config.env;
    env.insert("ANTHROPIC_API_KEY".into(), " sk-PRIVATE ".into());
    env.insert("BRAID_TEST_UNAUTHENTICATED".into(), "session/new".into());
    let refused = agent.client.connect_for_area(
        agent.config.clone(),
        Mode::Design,
        agent.repo(),
        SessionServers::default(),
        &trust,
        Arc::new(|_| {}),
    );
    let text = refused.await.unwrap_err().to_string();
    assert!(
        text.contains("claude login") && !text.contains("PRIVATE"),
        "{text}"
    );
}

#[tokio::test]
async fn a_refused_api_key_says_what_to_do_without_showing_it() {
    let (_dir, trust) = temp_trust();
    for (code, expected) in [
        ("-32603", "Pode ser uma versão antiga do Codex"),
        ("-32000", "Confira a chave de API em Configurações"),
    ] {
        let mut agent = Recorded::new(AgentProvider::Codex, "read-only");
        let env = &mut agent.config.env;
        env.insert("CODEX_API_KEY".into(), "sk-PRIVATE".into());
        env.insert("BRAID_TEST_UNAUTHENTICATED".into(), "authenticate".into());
        env.insert("BRAID_TEST_ERROR_CODE".into(), code.into());
        let refused = agent.client.connect_for_area(
            agent.config.clone(),
            Mode::Design,
            agent.repo(),
            SessionServers::default(),
            &trust,
            Arc::new(|_| {}),
        );
        let text = refused.await.unwrap_err().to_string();
        assert!(text.contains(expected), "{text}");
        assert!(!text.contains("PRIVATE"), "{text}");
        assert_eq!(
            agent.requests("authenticate")[0]["params"],
            json!({"methodId": "api-key"})
        );
        assert!(agent.requests("session/new").is_empty());
    }
}
