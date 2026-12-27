use super::{PreparedPage, PreviewHost};

#[tokio::test]
async fn serves_one_document_and_revokes_it_on_stop() {
    let expected_revision = "fixture-v1";
    let html = include_bytes!("../../../../tests/studio/registry-probe.html");
    let host = PreviewHost::start(PreparedPage {
        html: html.to_vec(),
        revision: expected_revision.into(),
    })
    .await
    .unwrap();
    let url = host.frame_url.clone();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    assert_eq!(
        client
            .get(format!("{url}/extra"))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    for request in [
        client.get(&url).header("cookie", "test=1"),
        client.get(&url).header("host", "example.invalid"),
        client.post(&url),
        client.get(format!("{url}?test")),
    ] {
        assert_eq!(request.send().await.unwrap().status(), 404);
    }
    let response = client.get(&url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    let headers = response.headers();
    let served_revision = headers["x-preview-revision"].to_str().unwrap();
    assert_eq!(served_revision, expected_revision);
    assert_eq!(headers["cache-control"], "no-store");
    assert!(!headers.contains_key("set-cookie"));
    assert!(headers["content-security-policy"]
        .to_str()
        .unwrap()
        .contains("sandbox allow-scripts;"));
    assert_eq!(response.bytes().await.unwrap().as_ref(), html);
    assert_eq!(client.get(&url).send().await.unwrap().status(), 404);
    host.stop().await;
    let closed = client.get(url).send().await.is_err();
    assert!(closed);
}

#[tokio::test]
async fn refuses_unverified_native_surfaces() {
    let result = PreviewHost::start(PreparedPage {
        html: b"<script>void 0</script>".to_vec(),
        revision: "other".into(),
    })
    .await;
    assert!(
        matches!(result, Err(crate::error::AppError::InvalidInput(message)) if message.contains("isolamento"))
    );
}

#[test]
fn production_policy_binds_the_page_to_an_isolated_surface() {
    let page = PreparedPage {
        html: include_bytes!("../../../../tests/studio/registry-probe.html").to_vec(),
        revision: "fixture-v1".into(),
    };
    assert!(super::host::native_document(&page, false).is_err());
    assert_eq!(
        super::host::native_document(&page, super::NativeSurface::supported()).is_ok(),
        super::NativeSurface::supported()
    );
    let doc = super::host::native_document(&page, true).unwrap();
    assert!(doc.contains(r#"sandbox="allow-scripts""#));
    assert!(doc.contains("connect-src 'none'"));
    assert!(doc.contains("sha256-"));
    assert!(!doc.contains("<button>"));
}

#[cfg(all(
    target_os = "macos",
    target_arch = "aarch64",
    feature = "integration-inputs"
))]
#[test]
#[ignore = "requires macOS 26 arm64 with an AppKit session and Xcode"]
fn registry_preview_native_surface() {
    use std::{fs, net::TcpListener, process::Command};
    assert!(super::NativeSurface::supported());
    let dir = tempfile::tempdir().unwrap();
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src/design_systems/registry_preview");
    let exe = dir.path().join("proof");
    assert!(Command::new("clang")
        .current_dir(source)
        .args([
            "-fobjc-arc",
            "-framework",
            "WebKit",
            "-framework",
            "Cocoa",
            "proof.m",
            "-o"
        ])
        .arg(&exe)
        .status()
        .unwrap()
        .success());
    let observer = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    observer.set_nonblocking(true).unwrap();
    let origin = format!("http://{}", observer.local_addr().unwrap());
    let marker = dir.path().join("synthetic-project.txt");
    fs::write(&marker, "fixture").unwrap();
    let html = include_str!("../../../../tests/studio/registry-probe.html")
        .replace("/observe", &format!("{origin}/@vite/client"))
        .replace(
            "send(\"ready\");",
            r#"
          port.onmessage = async ({data}) => {
            if (data.revision !== revision || data.type !== "example") return;
            if (data.tree.check && button.textContent === "Alterado") return send("stillHere");
            if (data.tree.fail) return setTimeout(() => send("error"), 300);
            if (!data.tree.click) return;
            if (button.dataset.isolated !== "true") return;
            if (typeof RTCPeerConnection !== "undefined" || typeof webkitRTCPeerConnection !== "undefined") return;
            if (typeof WebTransport !== "undefined" || typeof navigator.mediaDevices !== "undefined") return;
            try { await fetch("MARKER"); return } catch {}
            button.click();
            location.assign("DESTINATION");
          };
          send("ready");"#,
        )
        .replace("MARKER", &format!("file://{}", marker.display()))
        .replace("DESTINATION", &format!("{origin}/navigate"));
    let doc = super::host::native_document(
        &PreparedPage {
            html: html.into_bytes(),
            revision: "fixture-v1".into(),
        },
        true,
    )
    .unwrap();
    let channel = include_str!("channel.js").replace(
        "if (data.type === \"error\")",
        r#"if (data.type === "changed") window.changed = ready;
        if (data.type === "stillHere") window.stillHere = window.changed;
        if (data.type === "error")"#,
    );
    let page = dir.path().join("page");
    let script = dir.path().join("channel");
    fs::write(&page, doc).unwrap();
    fs::write(&script, channel).unwrap();
    let status = Command::new(exe).arg(page).arg(script).status().unwrap();
    assert_eq!(
        observer.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    assert!(status.success(), "native proof {status}");
}

#[tokio::test]
async fn registry_preview_consent_is_bound_to_content() {
    use super::*;
    let manager = RegistryPreviewManager::default();
    let id = format!("1:{}", uuid::Uuid::new_v4());
    let ticket = manager.begin("scope", &id).unwrap();
    let mut build_count = 0;
    let revision = library_store::digest(b"first source + graph + profile");
    manager
        .offer(&ticket, "@team/button", &revision, vec!["button".into()])
        .unwrap();
    assert_eq!(build_count, 0);
    let consent = manager.consent("scope", &id, &revision, "button").unwrap();
    let changed_revision = consent
        .build(&library_store::digest(b"other source"), async {
            build_count += 1;
            Ok(())
        })
        .await;
    assert!(changed_revision.is_err());
    assert_eq!(build_count, 0);
    assert!(manager.consent("scope", &id, &revision, "button").is_err());
}

#[test]
fn registry_preview_rejects_unapproved_child_exports_and_executable_props() {
    use serde_json::json;
    let approved = std::collections::BTreeSet::from(["button".to_owned()]);
    let node = json!({"exportKey":"button","props":{"disabled":true},"children":["ABC"]});
    assert!(super::valid_tree(&node, &approved, 0));
    let mut other = node.clone();
    other["children"] = json!([{"exportKey":"unknown","props":{},"children":[]}]);
    assert!(!super::valid_tree(&other, &approved, 0));
    other = node;
    other["props"] = json!({"dangerouslySetInnerHTML":"ignored"});
    assert!(!super::valid_tree(&other, &approved, 0));
}

#[test]
fn registry_preview_rejects_cancelled_and_superseded_begins() {
    let manager = super::RegistryPreviewManager::default();
    let a = format!("1:{}", uuid::Uuid::new_v4());
    let b = format!("2:{}", uuid::Uuid::new_v4());
    manager.stop("scope", &a);
    assert!(manager.begin("scope", &a).is_err());
    let other = super::RegistryPreviewManager::default();
    other.stop("scope", &a);
    let active = other.begin("scope", &b).unwrap();
    assert!(other.begin("scope", &a).is_err());
    other.stop("scope", &a);
    assert!(other.modify(&active, |_| {}).is_ok());
    let third = super::RegistryPreviewManager::default();
    let latest = third.begin("scope", &b).unwrap();
    assert!(third.begin("scope", &a).is_err());
    assert!(third.modify(&latest, |_| {}).is_ok());
}
