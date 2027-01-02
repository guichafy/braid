//! Why an agent failed, in the words of Braid. What the agent wrote can have variables, requests and tokens, so it
//! is only read here, in memory, and never shown, logged or saved.
use super::protocol::AgentProvider;
use super::providers::display_name;
use chrono::{DateTime, Local, NaiveTime};
use serde_json::Value;
use std::process::ExitStatus;

/// The end of what the agent wrote in its stderr that is kept in memory.
pub(super) const STDERR_TAIL: usize = 8 * 1024;

/// The error of a limit of use, which the adapters answer since Claude Code and Codex have one.
const LIMIT: i64 = -32003;
const NOT_FOUND: i64 = -32002;

pub(super) fn keep_tail(tail: &mut Vec<u8>, new: &[u8]) {
    tail.extend_from_slice(new);
    let cut = tail.len().saturating_sub(STDERR_TAIL);
    tail.drain(..cut);
}

/// What the agent told about its failure.
pub(super) struct Failure<'a> {
    pub provider: AgentProvider,
    pub error: &'a Value,
    pub stderr: &'a str,
}

/// The session of the error does not exist in the agent, so the request was not read.
pub(super) fn lost_session(error: &Value) -> bool {
    let details = error["data"]["details"].as_str().unwrap_or_default();
    error["code"] == NOT_FOUND
        || ["thread not found", "no rollout found"].iter().any(|text| details.contains(text))
}

/// The adapter goes on, but without the program that had the session.
pub(super) fn ended_session(error: &Value) -> bool {
    let message = error["message"].as_str().unwrap_or_default();
    message.contains("Please start a new session")
}

fn missing_program(text: &str) -> bool {
    text.contains("native binary not found")
        || (text.contains("app-server could not be started") && text.contains("ENOENT"))
}

fn out_of_memory(text: &str) -> bool {
    ["ran out of memory", "heap out of memory", "\"likelyOutOfMemory\":true", "terminated by signal SIGKILL"]
        .iter()
        .any(|found| text.contains(found))
}

fn refused_settings(text: &str) -> bool {
    let text = text.to_lowercase();
    ["config.toml", "settings.json", "configuration file"].iter().any(|name| text.contains(name))
        && ["invalid", "error loading", "failed to load", "failed to parse", "malformed", "unknown variant"]
            .iter()
            .any(|what| text.contains(what))
}

/// When the limit ends, in the time of this computer.
fn limit_ends(error: &Value) -> Option<String> {
    if let Some(time) = error["data"]["resetsAt"].as_str() {
        let time = DateTime::parse_from_rfc3339(time).ok()?.with_timezone(&Local);
        let format = if time.date_naive() == Local::now().date_naive() { "%H:%M" } else { "%H:%M de %d/%m" };
        return Some(time.format(format).to_string());
    }
    // Codex only has it in the text, and with the day when it is not today.
    let (_, time) = error["message"].as_str()?.rsplit_once("try again at ")?;
    let time = NaiveTime::parse_from_str(time.trim_end_matches('.').trim(), "%I:%M %p").ok()?;
    Some(time.format("%H:%M").to_string())
}

impl Failure<'_> {
    /// `None` when Braid does not know it.
    pub fn cause(&self) -> Option<String> {
        let name = display_name(self.provider);
        let message = self.error["message"].as_str().unwrap_or_default();
        let data = &self.error["data"];
        let details = data["details"].as_str().unwrap_or_default();
        if self.error["code"] == LIMIT {
            let when = limit_ends(self.error).map_or(String::new(), |time| format!(" Ele volta às {time}."));
            return Some(format!("Você atingiu o limite de uso do {name}.{when}"));
        }
        let refusal = match data["errorKind"].as_str().unwrap_or_default() {
            "rate_limit" => Some("recusou o pedido por excesso de uso. Espere um pouco e envie de novo."),
            "overloaded" | "server_error" => Some("está sobrecarregado ou fora do ar. Espere um pouco e envie de novo."),
            "billing_error" => Some("recusou o pedido por um problema de cobrança. Confira a sua conta e envie de novo."),
            _ => None,
        };
        if let Some(refusal) = refusal {
            return Some(format!("O serviço do {name} {refusal}"));
        }
        if out_of_memory(message) || data["signal"] == "SIGKILL" {
            return Some(self.memory());
        }
        // The stderr has the notices of the whole session, so it only explains an error that says nothing.
        let silent = ended_session(self.error) || message.trim_end_matches('.') == "Internal error";
        let about = [message, details, if silent { self.stderr } else { "" }];
        let any = |test: fn(&str) -> bool| about.iter().any(|text| test(text));
        if any(missing_program) {
            return Some(format!(
                "O {name} não foi encontrado neste computador. Instale-o ou confira o executável em Configurações."
            ));
        }
        if any(refused_settings) || !data["settingsErrors"].is_null() {
            return Some(format!(
                "O {name} recusou um arquivo de configuração dele. Corrija o arquivo e conecte de novo."
            ));
        }
        if silent && out_of_memory(self.stderr) {
            return Some(self.memory());
        }
        if ended_session(self.error) {
            return Some(format!("O {name} encerrou no meio do pedido. O próximo pedido abre o agente de novo."));
        }
        silent.then(|| format!("O {name} falhou e não disse o motivo. Reconecte o agente e tente de novo."))
    }

    fn memory(&self) -> String {
        format!(
            "O sistema encerrou o {}, provavelmente por falta de memória. Feche outros programas e envie o pedido de novo.",
            display_name(self.provider)
        )
    }
}

/// Why the process ended by itself.
pub(super) fn ended(provider: AgentProvider, status: Option<ExitStatus>, stderr: &str) -> String {
    #[cfg(unix)]
    let killed = status.and_then(|it| std::os::unix::process::ExitStatusExt::signal(&it)) == Some(9);
    #[cfg(not(unix))]
    let killed = false;
    let error = serde_json::json!({"message": "Internal error"});
    let failure = Failure { provider, error: &error, stderr };
    if killed || out_of_memory(stderr) {
        return failure.memory();
    }
    if missing_program(stderr) || refused_settings(stderr) {
        return failure.cause().unwrap_or_default();
    }
    let code = status.and_then(|status| status.code()).filter(|code| *code != 0);
    let code = code.map_or(String::new(), |code| format!(" com o código {code}"));
    format!("O agente encerrou a conexão{code}. Confira os argumentos e o login em Configurações.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cause(provider: AgentProvider, error: Value, stderr: &str) -> String {
        Failure { provider, error: &error, stderr }.cause().unwrap_or_default()
    }

    #[test]
    fn a_limit_tells_when_it_ends() {
        let later = Local::now() + chrono::Duration::days(2);
        let error = json!({"code": -32003, "message": "You've hit your limit", "data": {"resetsAt": later.to_rfc3339()}});
        let text = cause(AgentProvider::ClaudeCode, error, "");
        assert!(text.ends_with(&format!("volta às {}.", later.format("%H:%M de %d/%m"))), "{text}");
        let codex = |message| cause(AgentProvider::Codex, json!({"code": -32003, "message": message}), "");
        assert_eq!(
            codex("You’ve hit your usage limit. Upgrade to Pro or try again at 5:24 PM."),
            "Você atingiu o limite de uso do Codex. Ele volta às 17:24."
        );
        // Another day has a date that is not worth guessing.
        assert_eq!(codex("Limit. try again at Jan 5th, 2027 5:24 AM."), "Você atingiu o limite de uso do Codex.");
    }

    #[test]
    fn the_service_that_refuses_a_request_is_told_in_the_words_of_braid() {
        let claude = |kind: &str| {
            let error = json!({"code": -32603, "message": "Internal error: API Error: RAW", "data": {"errorKind": kind}});
            cause(AgentProvider::ClaudeCode, error, "")
        };
        assert_eq!(claude("rate_limit"), "O serviço do Claude Code recusou o pedido por excesso de uso. Espere um pouco e envie de novo.");
        assert!(claude("overloaded").contains("fora do ar") && claude("server_error").contains("fora do ar"));
        assert!(claude("billing_error").contains("cobrança"));
        assert_eq!(claude("invalid_request"), "");
    }

    #[test]
    fn a_process_that_the_system_killed_is_about_memory() {
        let codex = json!({"code": 1001, "message": "The Codex app-server was killed by SIGKILL, which usually means it ran out of memory.", "data": {"signal": "SIGKILL"}});
        assert!(cause(AgentProvider::Codex, codex, "").contains("falta de memória"));
        let claude = json!({"code": -32603, "message": "Internal error: The Claude Agent process exited unexpectedly. Please start a new session."});
        let stderr = "Session 1: Claude Agent process died: Claude Code process terminated by signal SIGKILL";
        assert!(cause(AgentProvider::ClaudeCode, claude.clone(), stderr).contains("falta de memória"));
        assert!(cause(AgentProvider::ClaudeCode, claude, "").contains("encerrou no meio do pedido"));
    }

    #[test]
    fn an_old_notice_does_not_explain_an_error_that_has_its_own_text() {
        let error = json!({"code": -32603, "message": "The model is overloaded"});
        let stderr = "The Codex app-server could not be started (spawn /x ENOENT)";
        assert_eq!(cause(AgentProvider::Codex, error, stderr), "");
        // An MCP server that was not found says nothing about the agent.
        let silent = json!({"code": -32603, "message": "Internal error"});
        assert!(cause(AgentProvider::Codex, silent, "mcp spawn npx ENOENT").contains("não disse o motivo"));
    }

    #[test]
    fn a_refused_configuration_is_told_apart() {
        let error = json!({"code": -32603, "message": "Internal error"});
        let stderr = "error loading config: /home/x/config.toml:3:1: invalid type";
        assert!(cause(AgentProvider::Codex, error, stderr).contains("arquivo de configuração"));
        assert!(ended(AgentProvider::Codex, None, stderr).contains("arquivo de configuração"));
    }

    #[test]
    fn only_the_end_of_the_stderr_is_kept() {
        let mut tail = vec![];
        keep_tail(&mut tail, &[b'a'; STDERR_TAIL]);
        keep_tail(&mut tail, b"the end");
        assert_eq!(tail.len(), STDERR_TAIL);
        assert!(tail.ends_with(b"the end"));
    }
}
