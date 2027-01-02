//! The API of GitHub. What it answers is data: an error takes one line of it, without the token.

use super::Token;
use crate::error::{AppError, AppResult};
use chrono::{DateTime, Local, TimeDelta, Utc};
use reqwest::header::HeaderMap;
use reqwest::{Method, StatusCode};
use serde_json::{json, Value};
use std::time::Duration;

const MAX_ANSWER: usize = 8 * 1024 * 1024;

pub(crate) struct Api {
    client: reqwest::Client,
    root: String,
    token: Token,
}

/// The texts come from GitHub, already safe to show, and are empty when it does not say why.
#[derive(Debug, PartialEq)]
pub(crate) enum Refusal {
    Offline,
    SignIn,
    Forbidden(String),
    NotFound,
    /// The repository has another name or owner now.
    Moved,
    /// When to try again.
    Limit(DateTime<Utc>),
    Rejected(String),
}

impl Api {
    pub(crate) fn new(token: Token) -> AppResult<Self> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .user_agent("Braid")
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| Refusal::Offline)?;
        Ok(Self {
            client,
            root: "https://api.github.com".to_owned(),
            token,
        })
    }

    #[cfg(test)]
    pub(crate) fn at(root: &str, token: Token) -> Self {
        Self {
            root: root.to_owned(),
            ..Self::new(token).unwrap()
        }
    }

    pub(crate) fn token(&self) -> &Token {
        &self.token
    }

    /// `path` has no `/` at the start. An answer without a body is `Null`.
    pub(crate) async fn rest(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, Refusal> {
        Ok(self.send(method, path, body).await?.1)
    }

    /// The `data` of the answer.
    // The reading of the pull requests will use it.
    #[allow(dead_code)]
    pub(crate) async fn graphql(&self, query: &str, variables: Value) -> Result<Value, Refusal> {
        let body = json!({ "query": query, "variables": variables });
        let (headers, mut answer) = self.send(Method::POST, "graphql", Some(body)).await?;
        if let Some(error) = answer["errors"].get(0) {
            let reason = self.reason(error);
            let limit = limit(&headers, &reason);
            return Err(match error["type"].as_str() {
                Some("NOT_FOUND") => Refusal::NotFound,
                Some("FORBIDDEN") => Refusal::Forbidden(reason),
                Some("RATE_LIMITED") => Refusal::Limit(limit.unwrap_or_else(in_a_minute)),
                _ => limit.map_or(Refusal::Rejected(reason), Refusal::Limit),
            });
        }
        Ok(answer.get_mut("data").map(Value::take).unwrap_or_default())
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<(HeaderMap, Value), Refusal> {
        let mut request = self
            .client
            .request(method, format!("{}/{path}", self.root))
            .bearer_auth(self.token.as_str())
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2026-03-10");
        if let Some(body) = body {
            request = request.json(&body);
        }
        let mut response = request.send().await.map_err(|_| Refusal::Offline)?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| Refusal::Offline)? {
            if bytes.len() + chunk.len() > MAX_ANSWER {
                return Err(Refusal::Rejected(String::new()));
            }
            bytes.extend_from_slice(&chunk);
        }
        let answer = match bytes.is_empty() {
            true => Ok(Value::Null),
            false => serde_json::from_slice(&bytes),
        };
        let (status, headers) = (response.status(), response.headers());
        if status.is_success() {
            let answer = answer.map_err(|_| Refusal::Rejected(String::new()))?;
            return Ok((headers.clone(), answer));
        }
        // A server with a problem can answer with a page.
        let reason = self.reason(&answer.unwrap_or_default());
        let limit = limit(headers, &reason);
        Err(match status {
            StatusCode::UNAUTHORIZED => Refusal::SignIn,
            StatusCode::NOT_FOUND => Refusal::NotFound,
            StatusCode::MOVED_PERMANENTLY => Refusal::Moved,
            StatusCode::FORBIDDEN => limit.map_or(Refusal::Forbidden(reason), Refusal::Limit),
            StatusCode::TOO_MANY_REQUESTS => Refusal::Limit(limit.unwrap_or_else(in_a_minute)),
            _ => Refusal::Rejected(reason),
        })
    }

    /// Why GitHub refused, as one short line of plain text without the token.
    fn reason(&self, answer: &Value) -> String {
        // `message` only says that something is wrong when there are `errors`.
        let errors = answer["errors"].as_array().into_iter().flatten();
        let errors: Vec<_> = errors
            .filter_map(|error| error["message"].as_str().or(error.as_str()))
            .collect();
        let text = match errors.is_empty() {
            true => answer["message"].as_str().unwrap_or_default().to_owned(),
            false => errors.join("; "),
        };
        self.token.hidden_in(&text)
    }
}

/// When GitHub takes requests again, if the answer is about one of its limits.
fn limit(headers: &HeaderMap, reason: &str) -> Option<DateTime<Utc>> {
    let number = |name: &str| headers.get(name)?.to_str().ok()?.parse::<i64>().ok();
    let wait = number("retry-after").and_then(TimeDelta::try_seconds);
    let has_none_left = number("x-ratelimit-remaining") == Some(0);
    let reset = number("x-ratelimit-reset").filter(|_| has_none_left);
    // The secondary limit can come without a header.
    let is_secondary = reason.to_lowercase().contains("secondary rate limit");
    wait.and_then(|wait| Utc::now().checked_add_signed(wait))
        .or_else(|| DateTime::from_timestamp(reset?, 0))
        .or_else(|| is_secondary.then(in_a_minute))
}

/// What GitHub asks for when it does not say until when.
fn in_a_minute() -> DateTime<Utc> {
    Utc::now() + TimeDelta::minutes(1)
}

impl From<Refusal> for AppError {
    fn from(refusal: Refusal) -> Self {
        Self::GitHub(match refusal {
            Refusal::Offline => "Não foi possível acessar o GitHub. Confira a conexão e tente de novo.".to_owned(),
            Refusal::SignIn => "O GitHub não aceitou o login do GitHub CLI. Use gh auth login no terminal e tente de novo.".to_owned(),
            Refusal::Forbidden(why) => format!("Sua conta do GitHub não tem permissão para isto. Confira o acesso ao repositório e tente de novo. {why}").trim_end().to_owned(),
            Refusal::NotFound => "O GitHub não encontrou o que foi pedido, ou sua conta não tem acesso. Confira o repositório e a conta.".to_owned(),
            Refusal::Moved => "O repositório mudou de nome ou de dono no GitHub. Escolha-o de novo com o endereço atual.".to_owned(),
            Refusal::Limit(when) => format!(
                "Sua conta chegou ao limite de pedidos do GitHub. Tente de novo depois das {}.",
                // Up to the next minute, because the seconds are not shown.
                (when + TimeDelta::milliseconds(59_999)).with_timezone(&Local).format("%H:%M")
            ),
            Refusal::Rejected(why) if why.is_empty() => "O GitHub não completou o pedido. Tente de novo em alguns minutos.".to_owned(),
            Refusal::Rejected(why) => format!("O GitHub recusou o pedido. Confira o motivo e tente de novo: {why}"),
        })
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Uri;
    use axum::response::{AppendHeaders, Redirect};
    use axum::routing::{any, post};
    use axum::{Json, Router};
    use chrono::TimeZone;
    use futures_util::stream;

    const TOKEN: &str = "gho_secret0123456789";

    fn at(root: &str) -> Api {
        Api::at(root, Token::new(TOKEN.to_owned()).unwrap())
    }

    pub(in crate::github) async fn serve(router: Router) -> Api {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let root = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router).await });
        at(&root)
    }

    /// Every request gets this answer.
    async fn answering(status: u16, headers: &[(&'static str, &'static str)], body: &str) -> Api {
        let status = StatusCode::from_u16(status).unwrap();
        let (headers, body) = (headers.to_vec(), body.to_owned());
        let answer = move || async move { (status, AppendHeaders(headers), body) };
        serve(Router::new().fallback(answer)).await
    }

    async fn refused(api: Api) -> Refusal {
        api.rest(Method::GET, "user", None).await.unwrap_err()
    }

    #[test]
    fn a_limit_tells_the_local_time_to_try_again() {
        for ((hour, minute, second), shown) in [
            ((14, 35, 0), "14:35"),
            ((14, 35, 1), "14:36"),
            ((23, 59, 30), "00:00"),
        ] {
            let when = Local
                .with_ymd_and_hms(2027, 1, 2, hour, minute, second)
                .unwrap();
            let text = AppError::from(Refusal::Limit(when.to_utc())).to_string();
            let end = format!("Tente de novo depois das {shown}.");
            assert!(text.ends_with(&end), "{text}");
        }
    }

    #[test]
    fn a_refusal_without_a_reason_is_a_whole_sentence() {
        for refusal in [
            Refusal::Forbidden(String::new()),
            Refusal::Rejected(String::new()),
        ] {
            let text = AppError::from(refusal).to_string();
            assert!(text.ends_with('.'), "{text:?}");
        }
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_request_goes_only_to_the_api() {
        let seen = |headers: HeaderMap| async move {
            let header = |name: &str| headers[name].to_str().unwrap().to_owned();
            let names = ["user-agent", "authorization", "x-github-api-version"];
            Json(json!(names.map(header)))
        };
        let router = Router::new()
            .route("/user", any(seen))
            .route("/moved", any(|| async { Redirect::temporary("/user") }))
            .route("/empty", any(|| async { StatusCode::NO_CONTENT }))
            .route("/page", any(|| async { "<html>" }))
            .fallback(|uri: Uri| async move { Json(uri.path().to_owned()) });
        let api = serve(router).await;
        let get = |path| api.rest(Method::GET, path, None);
        assert_eq!(
            get("user").await,
            Ok(json!(["Braid", format!("Bearer {TOKEN}"), "2026-03-10"]))
        );
        // Not a part of the name of the server.
        for path in [".evil.invalid/user", "@evil.invalid/user"] {
            assert_eq!(get(path).await, Ok(json!(format!("/{path}"))));
        }
        assert_eq!(get("empty").await, Ok(Value::Null));
        for path in ["moved", "page"] {
            assert_eq!(
                get(path).await,
                Err(Refusal::Rejected(String::new())),
                "{path}"
            );
        }
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn each_refusal_says_what_to_do() {
        const LEFT: (&str, &str) = ("x-ratelimit-remaining", "12");
        const NONE_LEFT: (&str, &str) = ("x-ratelimit-remaining", "0");
        const RESET: (&str, &str) = ("x-ratelimit-reset", "1893456000");
        let reset = DateTime::from_timestamp(1_893_456_000, 0).unwrap();
        let why = r#"{ "message": "Not allowed" }"#;
        let invalid = r#"{ "message": "Validation Failed", "errors": [
            { "code": "custom", "message": "name already exists on this account" }, "Title is too long"
        ] }"#;
        let rejected = |why: &str| Refusal::Rejected(why.to_owned());
        for (status, headers, body, refusal, says) in [
            (401, vec![], why, Refusal::SignIn, "gh auth login"),
            (
                403,
                vec![LEFT, RESET],
                why,
                Refusal::Forbidden("Not allowed".to_owned()),
                "Not allowed",
            ),
            (404, vec![], why, Refusal::NotFound, "Confira o repositório"),
            (
                301,
                vec![("location", "/user")],
                why,
                Refusal::Moved,
                "mudou de nome ou de dono",
            ),
            (
                403,
                vec![NONE_LEFT, RESET],
                why,
                Refusal::Limit(reset),
                "depois das",
            ),
            (
                429,
                vec![NONE_LEFT, RESET],
                why,
                Refusal::Limit(reset),
                "depois das",
            ),
            (
                422,
                vec![],
                invalid,
                rejected("name already exists on this account; Title is too long"),
                "name already exists on this account",
            ),
            (409, vec![], why, rejected("Not allowed"), "Not allowed"),
            (502, vec![], "<html>", rejected(""), "em alguns minutos."),
        ] {
            let found = refused(answering(status, &headers, body).await).await;
            assert_eq!(found, refusal, "{status}");
            let text = AppError::from(found).to_string();
            assert!(text.contains(says), "{text}");
        }

        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let closed = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let found = refused(at(&closed)).await;
        assert_eq!(found, Refusal::Offline);
        assert!(AppError::from(found)
            .to_string()
            .contains("Confira a conexão"));
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_limit_that_gives_no_date_is_a_limit_too() {
        const WAIT: (&str, &str) = ("retry-after", "60");
        let other = json!({ "message": "Not now" });
        let secondary = json!({ "message": "You have exceeded a Secondary rate limit." });
        let kind = json!({ "type": "RATE_LIMITED", "message": "Not now" });
        for (status, headers, error) in [
            (403, vec![WAIT], &other),
            (403, vec![], &secondary),
            (429, vec![], &other),
            (200, vec![WAIT], &other),
            (200, vec![], &secondary),
            (200, vec![], &kind),
        ] {
            let body = json!({ "errors": [error] }).to_string();
            let api = answering(status, &headers, &body).await;
            let found = api.graphql("query", json!({})).await.unwrap_err();
            let wait = match &found {
                Refusal::Limit(when) => (*when - Utc::now()).num_seconds(),
                _ => 0,
            };
            assert!(
                (50..=60).contains(&wait),
                "{status} {headers:?} {error}: {found:?}"
            );
        }
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn an_error_never_has_the_token() {
        let hidden = TOKEN.replace("secret", "sec\u{200b}ret");
        for (message, shown) in [
            (
                format!("Bad\r\nkey\u{1b}[31m \u{202e}{TOKEN}\u{2028}{hidden}"),
                "Bad key [31m [oculto] [oculto]".to_owned(),
            ),
            (
                format!("{} {TOKEN} {}", "a".repeat(285), "b".repeat(300)),
                format!("{} [oculto] bbbbb…", "a".repeat(285)),
            ),
        ] {
            let plain = json!({ "message": message });
            let listed = json!({ "message": "Failed", "errors": [plain] });
            for (status, body, refusal) in [
                (403, &plain, Refusal::Forbidden(shown.clone())),
                (409, &plain, Refusal::Rejected(shown.clone())),
                (422, &listed, Refusal::Rejected(shown.clone())),
                (200, &listed, Refusal::Rejected(shown.clone())),
            ] {
                let api = answering(status, &[], &body.to_string()).await;
                let found = api.graphql("query", json!({})).await.unwrap_err();
                assert_eq!(found, refusal, "{status}");
                assert!(AppError::from(found).to_string().ends_with(&shown));
            }
        }
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn a_graphql_error_is_a_refusal() {
        let echo =
            |Json(asked): Json<Value>| async move { Json(json!({ "data": asked, "errors": [] })) };
        let api = serve(Router::new().route("/graphql", post(echo))).await;
        assert_eq!(
            api.graphql("query", json!({ "number": 7 })).await,
            Ok(json!({ "query": "query", "variables": { "number": 7 } }))
        );

        let why = "Something is wrong".to_owned();
        let reset = DateTime::from_timestamp(1_893_456_000, 0).unwrap();
        for (kind, left, refusal) in [
            ("NOT_FOUND", "0", Refusal::NotFound),
            ("FORBIDDEN", "0", Refusal::Forbidden(why.clone())),
            ("UNPROCESSABLE", "12", Refusal::Rejected(why.clone())),
            ("UNPROCESSABLE", "0", Refusal::Limit(reset)),
            ("RATE_LIMITED", "0", Refusal::Limit(reset)),
        ] {
            let body = json!({ "data": { "a": null }, "errors": [{ "type": kind, "message": why }, { "message": "b" }] });
            let headers = [
                ("x-ratelimit-remaining", left),
                ("x-ratelimit-reset", "1893456000"),
            ];
            let api = answering(200, &headers, &body.to_string()).await;
            let found = api.graphql("query", json!({})).await;
            assert_eq!(found, Err(refusal), "{kind} {left}");
        }
        // The last request that fits in the limit is an ordinary one.
        let last = answering(200, &[("x-ratelimit-remaining", "0")], r#"{ "data": 1 }"#).await;
        assert_eq!(last.graphql("query", json!({})).await, Ok(json!(1)));
    }

    #[tokio::test]
    #[ignore = "requires permission to bind a loopback socket"]
    async fn an_answer_past_the_limit_stops() {
        let fits = format!("\"{}\"", "a".repeat(8 * 1024 * 1024 - 2));
        let api = answering(200, &[], &fits).await;
        assert!(api.rest(Method::GET, "user", None).await.is_ok());

        // It has no end, so only who stops while reading gets here.
        let endless = || async {
            Body::from_stream(stream::repeat_with(|| {
                Ok::<_, std::io::Error>(vec![b'a'; 64 * 1024])
            }))
        };
        let refusal = refused(serve(Router::new().fallback(endless)).await).await;
        assert_eq!(refusal, Refusal::Rejected(String::new()));
    }
}
