use super::host::{document_policy, PreparedPage};
use crate::error::{AppError, AppResult};
use axum::{
    extract::Request,
    http::{header, Method, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use std::sync::{Arc, Mutex};
use tokio::{net::TcpListener, task::JoinHandle};
use uuid::Uuid;

type Document = Arc<Mutex<Option<(PreparedPage, String)>>>;

pub(crate) struct PreviewHost {
    document: Document,
    pub frame_url: String,
    task: JoinHandle<()>,
}

impl PreviewHost {
    pub(crate) async fn start(page: PreparedPage) -> AppResult<Self> {
        // Opaque origins and CSP cannot enforce a native navigation or IPC policy.
        let permitted = page.html == include_bytes!("../../../../tests/studio/registry-probe.html");
        if !permitted {
            return Err(AppError::InvalidInput(
                "Prévia externa indisponível. O isolamento do WebView não foi validado nesta plataforma.".into(),
            ));
        }
        let policy = document_policy(&page.html)?;
        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let authority = listener.local_addr()?.to_string();
        let path = format!("/{}", Uuid::new_v4());
        let frame_url = format!("http://{authority}{path}");
        let document = Arc::new(Mutex::new(Some((page, policy))));
        let shared = document.clone();
        let router = Router::new().fallback(move |request: Request| {
            let (path, authority, document) = (path.clone(), authority.clone(), shared.clone());
            async move {
                let headers = request.headers();
                if request.method() != Method::GET
                    || request.uri().path() != path
                    || request.uri().query().is_some()
                    || headers.get(header::HOST).and_then(|v| v.to_str().ok()) != Some(&authority)
                    || headers.contains_key(header::COOKIE)
                    || headers.contains_key(header::AUTHORIZATION)
                {
                    return StatusCode::NOT_FOUND.into_response();
                }
                let item = document.lock().unwrap().take();
                item.map_or_else(
                    || StatusCode::NOT_FOUND.into_response(),
                    |(page, policy)| document_response(page, &policy),
                )
            }
        });
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        Ok(Self {
            frame_url,
            task,
            document,
        })
    }

    fn revoke(&self) {
        // Accepted connections outlive axum's listener.
        self.document.lock().unwrap().take();
        self.task.abort();
    }

    pub(crate) async fn stop(mut self) {
        self.revoke();
        let _ = (&mut self.task).await;
    }
}

impl Drop for PreviewHost {
    fn drop(&mut self) {
        self.revoke();
    }
}

fn document_response(page: PreparedPage, policy: &str) -> Response {
    (
        [
            ("content-type", "text/html; charset=utf-8"),
            ("content-security-policy", policy),
            ("permissions-policy", "camera=(), microphone=(), geolocation=(), display-capture=(), payment=(), usb=(), clipboard-read=(), clipboard-write=()"),
            ("cache-control", "no-store"),
            ("referrer-policy", "no-referrer"),
            ("x-content-type-options", "nosniff"),
            ("x-preview-revision", &page.revision),
            ("connection", "close"),
        ],
        page.html,
    ).into_response()
}
