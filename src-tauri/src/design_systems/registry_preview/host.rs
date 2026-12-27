use crate::error::{AppError, AppResult};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
pub(crate) struct PreparedPage {
    pub html: Vec<u8>,
    pub revision: String,
}

pub(super) fn document_policy(html: &[u8]) -> AppResult<String> {
    // The packager emits exactly one inline script, with LF line endings.
    let script = std::str::from_utf8(html)
        .ok()
        .and_then(|doc| doc.split_once("<script>"))
        .and_then(|(_, body)| body.split_once("</script>"))
        .filter(|(script, tail)| !script.is_empty() && !tail.contains("<script>"))
        .ok_or_else(|| AppError::InvalidInput("Pacote de prévia inválido.".into()))?
        .0;
    let hash = STANDARD.encode(Sha256::digest(script));
    Ok(include_str!("policy.txt").trim().replace("{hash}", &hash))
}

pub(super) fn unavailable() -> AppError {
    AppError::InvalidInput(
        "Prévia externa indisponível. O isolamento do WebView não foi validado nesta plataforma."
            .into(),
    )
}

// Only the fixed wrapper runs at top level. srcdoc inherits the parent's CSP;
// the child's tighter policy also forbids nesting. Sandbox is an iframe attribute
// because CSP sandbox cannot be delivered via a meta element.
pub(super) fn native_document(page: &PreparedPage, supported: bool) -> AppResult<String> {
    if !supported {
        return Err(unavailable());
    }
    let policy = document_policy(&page.html)?;
    let policy = policy
        .strip_prefix("sandbox allow-scripts; ")
        .ok_or_else(unavailable)?;
    let outer = policy.replace("frame-src 'none'", "frame-src about:");
    let html = std::str::from_utf8(&page.html).map_err(|_| unavailable())?;
    let child = format!(
        r#"<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="{policy}">{html}"#
    );
    let escaped = child
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    Ok(format!(
        r#"<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="{outer}"><style>iframe{{position:fixed;inset:0;width:100%;height:100%;border:0}}</style><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; payment 'none'; clipboard-read 'none'; clipboard-write 'none'" srcdoc="{escaped}"></iframe>"#
    ))
}
