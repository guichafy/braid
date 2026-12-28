use super::*;

#[test]
fn validates_loopback_and_rejects_reserved_ports_and_credentials() {
    for url in [
        "http://localhost:5173/home",
        "https://127.0.0.1:3000",
        "http://[::1]:8080/",
    ] {
        assert!(local_url(url, 9222).is_ok(), "{url}");
    }
    for url in [
        "https://example.org:3000",
        "https://localhost.test:3000",
        "file:///tmp/a",
        "data:text/html,ok",
        "http://127.0.0.1",
        "http://127.0.0.1:0",
        "http://localhost:9222/json",
        "https://[::1]:1420/",
        "http://user@127.0.0.1:5000",
        "http://localhost:3333@example.org:8080",
        "http://127.0.0.1:1420",
    ] {
        assert!(local_url(url, 9222).is_err(), "{url}");
    }
    for (w, h) in [(0, 500), (1024, 0), (u32::MAX, 2), (3840, 2161)] {
        assert!(viewport(w, h).is_err());
    }
}

#[test]
fn preview_url_limit_reports_bytes_without_echoing_the_address() {
    let prefix = "http://127.0.0.1:5173/#privado-";
    let address = format!("{prefix}{}", "a".repeat(8192 - prefix.len()));
    assert!(local_url(&address, 9222).is_ok());
    for longer in [format!("{address}a"), format!("{}é", &address[..8191])] {
        let message = local_url(&longer, 9222).unwrap_err().to_string();
        assert!(message.contains("8.192 bytes"), "{message}");
        assert!(!message.contains("privado"));
    }
}

#[test]
fn browser_actions_use_only_typed_events() {
    let key = json!({"kind":"key","event":"keyDown","key":"a","code":"KeyA","keyCode":65,"text":"a","modifiers":0});
    let action: BrowserAction = serde_json::from_value(key.clone()).unwrap();
    assert_eq!(serde_json::to_value(action).unwrap(), key);
    assert!(serde_json::from_value::<BrowserAction>(
        json!({"kind":"Runtime.evaluate","params":{}})
    )
    .is_err());
}

#[test]
fn reference_fragment_is_static_and_cannot_navigate() {
    for html in [
        "",
        r#"<meta http-equiv=refresh content="0; URL=http://localhost:5000/">"#,
        "<META/HTTP-EQUIV=refresh>",
        "<link rel=preconnect href='https://example.org'>",
        "<iframe srcdoc=''></iframe>",
        "<script>alert(1)</script>",
        "<svg><foreignObject/></svg>",
    ] {
        assert!(validate_reference(html).is_err(), "{html}");
    }
    assert!(validate_reference(
        "<style>body{margin:0}</style><div><!-- -->&lt;script&gt;<svg><defs><linearGradient><stop/></linearGradient></defs><path/></svg></div>"
    ).is_ok());
}

#[test]
fn reference_blocks_even_loopback_requests() {
    let request = json!({"method":"Fetch.requestPaused","params":{
        "requestId":"request", "request":{"url":"http://127.0.0.1:5000/"}
    }});
    let (commit, _) = watch::channel(());
    let (loading, _) = watch::channel(PageLoad::Idle);
    let action = |reference| on_event(&request, 9222, None, &commit, &loading, reference).unwrap();
    assert_eq!(action(true)["method"], "Fetch.failRequest");
    assert_eq!(action(false)["method"], "Fetch.continueRequest");
}

#[test]
fn child_frame_route_changes_do_not_invalidate_the_page() {
    let (commit, mut page) = watch::channel(());
    let (loading, _) = watch::channel(PageLoad::Idle);
    for id in ["child", "main"] {
        let event = json!({"method":"Page.navigatedWithinDocument","params":{"frameId":id}});
        on_event(&event, 9222, Some(&json!("main")), &commit, &loading, false);
        assert_eq!(page.has_changed().unwrap(), id == "main");
        page.borrow_and_update();
    }
}

#[test]
fn unpaired_surrogates_from_the_page_do_not_invalidate_a_message() {
    for (name, expected) in [
        (r"half \ud83d", "half \u{fffd}"),
        (r"\uDE00 half", "\u{fffd} half"),
        (r"\ud83d\ud83d\ude00", "\u{fffd}\u{1f600}"),
        (r"\ud83d\u0041\n", "\u{fffd}A\n"),
        // This is an escaped backslash followed by plain text.
        (r"\\ud83d \ud83d", "\\ud83d \u{fffd}"),
        (r"\ud83d\ude00 é", "\u{1f600} é"),
    ] {
        let raw = format!(r#"{{"id":7,"result":{{"name":"{name}"}}}}"#);
        let msg = parse_message(&raw).unwrap_or_else(|| panic!("{raw}"));
        assert_eq!(msg["id"], 7);
        assert_eq!(msg["result"]["name"], expected);
    }
    for raw in ["", "{", r#"{"id":"\"#, r#"{"id":"\é"}"#, r#"{"a":"\ud83"}"#] {
        assert!(parse_message(raw).is_none(), "{raw}");
    }
}

fn test_browser(
    requests: mpsc::Sender<Request>,
    committed: watch::Receiver<()>,
    loading: watch::Receiver<PageLoad>,
) -> Browser {
    Browser {
        port: 9222,
        chrome: Arc::new(Mutex::new(None)),
        preview: None,
        page: Connection {
            requests,
            committed,
            loading,
            session: "main".into(),
            worker: tokio::spawn(async {}),
        },
        diagnostics: Default::default(),
    }
}

#[tokio::test]
async fn history_waits_for_the_main_page_to_become_active_without_reloading() {
    use futures_util::FutureExt;
    let url = "http://localhost:5173/home";
    let target = |id: &str, url: &str| {
        json!({
            "method":"Target.targetInfoChanged",
            "params":{"targetInfo":{"type":"page","targetId":id,"url":url}}
        })
    };
    let stopped = |id: &str| json!({"method":"Page.frameStoppedLoading","params":{"frameId":id}});
    for (early, ready) in [
        (false, target("main", url)),
        (true, target("main", "http://localhost:5173/home#fragment")),
        (false, stopped("main")),
    ] {
        let (requests, mut rx) = mpsc::channel::<Request>(2);
        let (commit, committed) = watch::channel(());
        let (loading_tx, loading) = watch::channel(PageLoad::Idle);
        let mut browser = test_browser(requests, committed, loading);
        let main = json!("main");
        let event = |msg: Value| {
            on_event(&msg, 9222, Some(&main), &commit, &loading_tx, false);
        };
        let read = browser.action(BrowserAction::Navigate {
            url: "http://localhost:5173/redirect".into(),
        });
        tokio::pin!(read);
        assert!(read.as_mut().now_or_never().is_none());
        let (request, reply) = rx.try_recv().unwrap();
        assert_eq!(request["method"], "Page.navigate");
        event(json!({"method":"Page.frameStartedLoading","params":{"frameId":"main"}}));
        reply
            .send(json!({"result":{"frameId":"main","loaderId":"next"}}))
            .unwrap();
        // A title change can announce the old URL during navigation.
        event(target("main", "http://localhost:5173/previous"));
        if early {
            event(ready.clone());
        }
        event(json!({"method":"Page.frameNavigated","params":{"frame":{"id":"main","url":url}}}));
        if !early {
            event(target("other", url));
            event(target("main", "http://localhost:5173/previous"));
            event(target("main", "about:blank"));
            event(stopped("child"));
            assert!(read.as_mut().now_or_never().is_none());
            assert!(
                rx.try_recv().is_err(),
                "history requested before activation"
            );
            event(ready);
        }
        assert!(read.as_mut().now_or_never().is_none());
        let (request, _) = rx.try_recv().expect("history ready without any timer");
        assert_eq!(request["method"], "Page.getNavigationHistory");
    }
}

enum CapturePath {
    Interactive(BrowserAction),
    SavedPreview,
    Comparison,
}

// A navigation can leave a CDP screenshot without a reply. Drive the real
// Browser methods at their request channel so the race needs no sleeps.
async fn capture_across_navigation(path: CapturePath, invalidate: &[usize]) -> Vec<String> {
    let (requests, mut rx) = mpsc::channel::<Request>(2);
    let (commit, committed) = watch::channel(());
    let (_loading, loading) = watch::channel(PageLoad::Idle);
    let mut browser = test_browser(requests, committed, loading);
    let mut actions = Vec::new();
    let mut stale: Option<oneshot::Sender<Value>> = None;
    let mut shots = 0;
    let mut document = 0;
    let read = async {
        match path {
            CapturePath::Interactive(action) => browser.action(action).await,
            CapturePath::SavedPreview => browser.preview_capture().await,
            CapturePath::Comparison => browser.comparison_capture().await,
        }
    };
    tokio::pin!(read);
    let frame = loop {
        let (request, reply) = tokio::select! {
            result = &mut read => break result.unwrap(),
            request = rx.recv() => request.unwrap(),
        };
        if let Some(old) = stale.take() {
            assert!(old.is_closed(), "the previous screenshot must be abandoned");
        }
        let url = format!("http://localhost:5173/{document}");
        let result = match request["method"].as_str().unwrap() {
            method @ ("Input.dispatchMouseEvent" | "Page.reload") => {
                actions.push(method.to_owned());
                if method == "Page.reload" {
                    commit.send(()).unwrap();
                }
                json!({})
            }
            "Page.getFrameTree" => json!({"frameTree":{"frame":{"id":"main","url":url}}}),
            "Page.createIsolatedWorld" => json!({"executionContextId":document+1}),
            "Runtime.evaluate" => json!({"result":{"value":true}}),
            "Page.getNavigationHistory" => json!({"currentIndex":0,"entries":[{"url":url}]}),
            "Page.getLayoutMetrics" => {
                json!({"cssVisualViewport":{"clientWidth":390,"clientHeight":844}})
            }
            "Page.captureScreenshot" => {
                shots += 1;
                if invalidate.contains(&shots) {
                    stale = Some(reply);
                    document += 1;
                    commit.send(()).unwrap();
                    continue;
                }
                json!({"data":format!("image{document}")})
            }
            other => panic!("unexpected CDP method {other}"),
        };
        // Restoration of a cancelled comparison has no waiting receiver.
        let _ = reply.send(json!({"result":result}));
    };
    assert_eq!(document, invalidate.len());
    assert_eq!(frame.url, format!("http://localhost:5173/{document}"));
    assert!(frame.image.ends_with(&format!(",image{document}")));
    actions
}

#[tokio::test]
async fn navigation_replaces_pending_frame_without_replaying_mouse_or_reload() {
    let click = BrowserAction::Mouse {
        event: "mouseReleased".into(),
        x: 10.,
        y: 10.,
        delta_x: 0.,
        delta_y: 0.,
        buttons: 0,
        click_count: 1,
    };
    for (action, expected) in [
        (click, "Input.dispatchMouseEvent"),
        (BrowserAction::Reload, "Page.reload"),
    ] {
        assert_eq!(
            capture_across_navigation(CapturePath::Interactive(action), &[1, 2, 3, 4]).await,
            [expected]
        );
    }
}

#[tokio::test]
async fn navigation_replaces_the_pending_saved_preview() {
    assert!(capture_across_navigation(CapturePath::SavedPreview, &[1])
        .await
        .is_empty());
}

#[tokio::test]
async fn navigation_during_second_comparison_image_restarts_the_sample() {
    assert!(capture_across_navigation(CapturePath::Comparison, &[2])
        .await
        .is_empty());
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_comparison_waits_for_reload_then_renders_only_static_pixels() {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", server.local_addr().unwrap());
    let (requested, mut requests) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        let first = Arc::new(std::sync::atomic::AtomicBool::new(true));
        while let Ok((mut client, _)) = server.accept().await {
            let requested = requested.clone();
            let first = first.clone();
            tokio::spawn(async move {
                let mut buf = [0; 4096];
                let Ok(n) = client.read(&mut buf).await else {
                    return;
                };
                let path = String::from_utf8_lossy(&buf[..n])
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("")
                    .to_string();
                if path.is_empty() {
                    return;
                }
                let _ = requested.send(path.clone());
                let html = match path.as_str() {
                    "/" => {
                        if first.swap(false, std::sync::atomic::Ordering::Relaxed) {
                            "<body style='background:red'>"
                        } else {
                            sleep(Duration::from_millis(350)).await;
                            "<body style='background:red'><img hidden src='/broken' onerror='document.body.style.background=\"green\"'>"
                        }
                    }
                    "/broken" => {
                        sleep(Duration::from_millis(140)).await;
                        "not an image"
                    }
                    _ => "",
                };
                let _ = client.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{html}").as_bytes()).await;
            });
        }
    });
    let mut site = Browser::open(&url, 51, 47).await.unwrap();
    let initial = site.comparison_capture().await.unwrap();
    // External DevTools reload. The old document remains visible while the
    // server delays the new response and the broken image resolves.
    site.call("Page.reload", json!({})).await.unwrap();
    let actual = site.comparison_capture().await.unwrap();
    assert_ne!(initial.image, actual.image);
    assert_eq!(actual.url, url);
    assert_eq!((actual.width, actual.height), (51, 47));
    let green = render_reference("<style>body{background:green}</style>", 51, 47)
        .await
        .unwrap();
    use base64::{engine::general_purpose::STANDARD, Engine};
    let png = STANDARD
        .decode(green.strip_prefix("data:image/png;base64,").unwrap())
        .unwrap();
    assert_eq!(png[16..20], 51u32.to_be_bytes());
    assert_eq!(png[20..24], 47u32.to_be_bytes());
    assert_eq!(actual.image, green);
    let html = format!(
        r#"
        <style>@import url('{url}forbidden');body {{margin:0;background:red}}</style>
        <div style="width:51px;height:47px;background-image:url({green})">
          <svg width="1" height="1" onload="document.body.innerHTML=''"></svg>
        </div>
    "#
    );
    let reference = render_reference(&html, 51, 47).await.unwrap();
    assert_eq!(reference, green);
    let mut paths = Vec::new();
    while let Ok(path) = requests.try_recv() {
        paths.push(path);
    }
    assert_eq!(paths.iter().filter(|s| *s == "/").count(), 2);
    assert!(paths.iter().any(|s| s == "/broken"));
    assert!(!paths.iter().any(|s| s == "/forbidden"));
    assert_eq!(site.comparison_capture().await.unwrap().image, actual.image);
}

#[test]
fn history_hides_initial_blank_and_nonlocal_entries() {
    let mut state = json!({"currentIndex":1,"entries":[
        {"id":1,"url":"about:blank"},
        {"id":2,"url":"http://localhost:3000/"},
        {"id":3,"url":"http://localhost:3000/orders"},
        {"id":4,"url":"http://example.org:3000"}
    ]});
    assert_eq!(neighbors(&state, 9222), (None, Some(3)));
    state["currentIndex"] = json!(2);
    assert_eq!(neighbors(&state, 9222), (Some(2), None));
}

#[cfg(feature = "integration-inputs")]
async fn check_shared_page(port: u16, url: &str) {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../node_modules");
    let server = super::code_browser::devtools_server(&root, port).unwrap();
    let mut process = tokio::process::Command::new(server["command"].as_str().unwrap());
    for var in server["env"].as_array().unwrap() {
        process.env(
            var["name"].as_str().unwrap(),
            var["value"].as_str().unwrap(),
        );
    }
    let mut child = process
        .args(
            server["args"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap()),
        )
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let tool = |id: i32, name: &str, args: Value| {
        json!({
            "jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":args}
        })
    };
    for message in [
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "protocolVersion":"2025-06-18","capabilities":{},
            "clientInfo":{"name":"braid-test","version":"1"}
        }}),
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        tool(2, "list_pages", json!({})),
        tool(3, "take_snapshot", json!({"pageId":1})),
        tool(
            4,
            "navigate_page",
            json!({"pageId":1,"type":"url","url":format!("{url}/via-mcp")}),
        ),
        tool(5, "list_console_messages", json!({"pageId":1})),
        tool(6, "list_network_requests", json!({"pageId":1})),
        tool(7, "take_screenshot", json!({"pageId":1})),
    ] {
        stdin
            .write_all(format!("{message}\n").as_bytes())
            .await
            .unwrap();
        let Some(id) = message["id"].as_u64() else {
            continue;
        };
        loop {
            let response: Value =
                serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
            if response["id"] != id {
                continue;
            }
            assert!(
                response["error"].is_null() && response["result"]["isError"] != true,
                "{response}"
            );
            let content = &response["result"]["content"];
            match id {
                2 => assert!(content.to_string().contains(url)),
                3 => assert!(content.to_string().contains("braid-test")),
                7 => assert!(content
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|item| item["type"] == "image")),
                _ => {}
            }
            break;
        }
    }
    child.kill().await.unwrap();
}

#[cfg(feature = "integration-inputs")]
async fn preview_server() -> String {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", server.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut client, _)) = server.accept().await {
            tokio::spawn(async move {
                let mut request = [0; 4096];
                let _ = client.read(&mut request).await;
                let response = if request.starts_with(b"GET /redirect ") {
                    "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1420/rejected\r\nConnection: close\r\n\r\n"
                } else if request.starts_with(b"GET /home ") {
                    "HTTP/1.1 302 Found\r\nLocation: /#home\r\nConnection: close\r\n\r\n"
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<input autofocus oninput='document.title=this.value'><a href='/next' style='display:block;height:300px'>Next</a>"
                };
                let _ = client.write_all(response.as_bytes()).await;
            });
        }
    });
    url
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_recovers_the_same_page_after_a_transport_loss() {
    let url = preview_server().await;
    let mut site = Browser::open(&url, 390, 844).await.unwrap();
    site.action(BrowserAction::Resize {
        width: 420,
        height: 720,
    })
    .await
    .unwrap();
    let port = site.port();
    site.call("Runtime.evaluate", json!({
        "expression": "window.clicks = 0; document.onclick = () => window.clicks++; document.body.click()"
    })).await.unwrap();

    for _ in 0..2 {
        let session = site.page.session.clone();
        site.page.worker.abort();
        site.page.requests.closed().await;
        let frame = site.action(BrowserAction::Frame).await.unwrap();
        assert_ne!(site.page.session, session);
        assert_eq!(site.port(), port);
        assert_eq!(frame.url, url);
        assert_eq!((frame.width, frame.height), (420, 720));
        let state = site
            .call("Runtime.evaluate", json!({"expression":"window.clicks"}))
            .await
            .unwrap();
        assert_eq!(state["result"]["value"], 1);
    }
    assert!(site
        .action(BrowserAction::Navigate {
            url: format!("{url}redirect")
        })
        .await
        .is_err());
    assert_eq!(site.action(BrowserAction::Frame).await.unwrap().url, url);
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_first_capture_after_local_redirect_needs_no_retry_or_reload() {
    let url = preview_server().await;
    let mut site = Browser::open(&format!("{url}home"), 390, 844)
        .await
        .unwrap();
    // Bypass the interactive retry loop so the very first history read must succeed.
    let frame = timeout(Duration::from_secs(10), site.capture(false))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(frame.url, format!("{url}#home"));
    assert!(!frame.can_back && !frame.can_forward);
    let navigation = site.call("Runtime.evaluate", json!({
        "expression":"performance.getEntriesByType('navigation').map(n => [n.type, n.redirectCount])",
        "returnByValue":true
    })).await.unwrap();
    assert_eq!(navigation["result"]["value"], json!([["navigate", 1]]));
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_stays_open_when_the_page_uses_an_unpaired_surrogate() {
    let url = preview_server().await;
    let mut site = Browser::open(&url, 390, 844).await.unwrap();
    site.preview_capture().await.unwrap();
    let state = site
        .call(
            "Runtime.evaluate",
            json!({"userGesture":true, "awaitPromise":true, "returnByValue":true, "expression":r#"(async () => {
                const frame = document.createElement('iframe');
                frame.name = 'half \ud83d';
                frame.src = '/child';
                const loaded = new Promise(resolve => frame.onload = resolve);
                document.body.append(frame);
                await loaded;
                window.open('/popup', 'half \ud83d');
                return ['half \ud83d', performance.timeOrigin];
            })()"#}),
        )
        .await
        .unwrap();
    // Replies are normalized as well, not only notifications.
    assert_eq!(state["result"]["value"][0], "half \u{fffd}");
    let frame = site.action(BrowserAction::Frame).await.unwrap();
    assert_eq!(frame.url, url);
    let origin = site
        .call(
            "Runtime.evaluate",
            json!({"expression":"performance.timeOrigin"}),
        )
        .await
        .unwrap();
    assert_eq!(state["result"]["value"][1], origin["result"]["value"]);
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_preview_url_limit_allows_recovery_in_the_same_document() {
    let url = preview_server().await;
    let mut site = Browser::open(&url, 390, 844).await.unwrap();
    site.preview_capture().await.unwrap();
    let initial = site
        .call(
            "Runtime.evaluate",
            json!({"expression": "history.replaceState(null, '', '#' + 'p'.repeat(8300)); performance.timeOrigin"}),
        )
        .await
        .unwrap();
    let error = site.action(BrowserAction::Frame).await.err().unwrap();
    assert!(error.to_string().contains("8.192 bytes"), "{error}");
    let restored = site
        .call(
            "Runtime.evaluate",
            json!({"expression": "history.replaceState(null, '', location.pathname); performance.timeOrigin"}),
        )
        .await
        .unwrap();
    assert_eq!(site.action(BrowserAction::Frame).await.unwrap().url, url);
    assert!(initial["result"]["value"].is_number());
    assert_eq!(initial["result"]["value"], restored["result"]["value"]);
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_unstable_comparison_is_withheld_and_the_preview_still_works() {
    let url = preview_server().await;
    let mut site = Browser::open(&url, 120, 80).await.unwrap();
    site.comparison_capture().await.unwrap();
    site.call(
        "Runtime.evaluate",
        json!({"expression":r#"(() => {
        document.body.innerHTML = '<main style="height:600px"></main>';
        scrollTo(0,150);
        let n = 0;
        function draw() {
            document.body.style.backgroundColor = 'rgb(' + (++n % 255) + ',0,0)';
            requestAnimationFrame(draw);
        }
        draw();
    })()"#}),
    )
    .await
    .unwrap();
    let result = site.comparison_capture().await;
    assert!(result
        .err()
        .is_some_and(|e| e.to_string().contains("instável")));
    assert!(site
        .action(BrowserAction::Capture)
        .await
        .unwrap()
        .image
        .starts_with("data:image/png"));
    let y = site
        .call("Runtime.evaluate", json!({"expression":"scrollY"}))
        .await
        .unwrap();
    assert_eq!(y["result"]["value"], 150);
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_comparison_preserves_the_current_scroll_when_a_route_changes() {
    let url = preview_server().await;
    let mut site = Browser::open(&url, 120, 80).await.unwrap();
    site.preview_capture().await.unwrap();
    for y in [150, 60] {
        let setup = format!(
            r#"
            scrollTo(0, {y});
            addEventListener('scroll', function changeRoute() {{
                if (scrollY !== 0) return;
                removeEventListener('scroll', changeRoute);
                history.replaceState(null, '', '#route-{y}');
            }});
            scrollY
        "#
        );
        let before = site
            .call("Runtime.evaluate", json!({"expression":setup}))
            .await
            .unwrap();
        assert_eq!(before["result"]["value"], y);
        let frame = site.comparison_capture().await.unwrap();
        assert_eq!(frame.url, format!("{url}#route-{y}"));
        let after = site
            .call("Runtime.evaluate", json!({"expression":"scrollY"}))
            .await
            .unwrap();
        assert_eq!(after["result"]["value"], y);
    }
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_comparison_restores_nested_scroll_and_web_animations() {
    let url = preview_server().await;
    let mut site = Browser::open(&url, 120, 80).await.unwrap();
    site.comparison_capture().await.unwrap();
    let setup = r#"(() => {
        document.body.innerHTML = `<style>
            *{scroll-behavior:smooth}
            body{margin:0;height:600px;width:800px;background:red}
            section{width:120px;height:80px;overflow:auto;background:blue}
            main{height:400px;width:400px}
            div{background:lime;height:80px;width:120px;outline:none}
            main{animation:arrive 60s forwards paused}
            @keyframes arrive {from{transform:translateY(80px)}to{transform:translateY(0)}}
        </style>
        <section><main><div tabindex="0"></div></main></section>`;
        const el = document.querySelector('div');
        el.focus();
        const pulse = el.animate([{opacity:0},{opacity:1}], {duration:1000, iterations:Infinity});
        pulse.pause();
        pulse.currentTime = 300;
        document.querySelector('section').scrollTo({left:70,top:100,behavior:'instant'});
        scrollTo({left:100,top:200,behavior:'instant'});
        return true;
    })()"#;
    site.call("Runtime.evaluate", json!({"expression":setup}))
        .await
        .unwrap();
    let state = r#"(() => {
        const section = document.querySelector('section');
        const [anim] = document.activeElement.getAnimations();
        return [scrollX, scrollY, section.scrollLeft, section.scrollTop, document.activeElement.tagName,
            anim.playState, anim.currentTime, getComputedStyle(document.activeElement).opacity,
            document.adoptedStyleSheets.length, document.getAnimations().length];
    })()"#;
    let expected = json!([100, 200, 70, 100, "DIV", "paused", 300, "0.3", 0, 2]);
    let green = render_reference("<style>body{background:lime}</style>", 120, 80)
        .await
        .unwrap();
    for _ in 0..2 {
        let shot = site.comparison_capture().await.unwrap();
        let after = site
            .call(
                "Runtime.evaluate",
                json!({"expression":state, "returnByValue":true}),
            )
            .await
            .unwrap();
        assert_eq!(after["result"]["value"], expected);
        assert_eq!(
            super::visual_diff::compare(&green, &shot.image, 120, 80, &[])
                .unwrap()
                .above16,
            0
        );
    }

    // Signal the exact moment the capture reaches the origin. Dropping the
    // future here reproduces a cancelled turn without racing a wall clock.
    site.call(
        "Runtime.evaluate",
        json!({"expression":r#"
        addEventListener('scroll', () => {
            if (!scrollY) history.replaceState({}, '', '#comparing');
        });
    "#}),
    )
    .await
    .unwrap();
    let mut signal = site.page.committed.clone();
    signal.borrow_and_update();
    tokio::select! {
        _ = signal.changed() => {},
        _ = site.comparison_capture() => panic!("expected intermediate scroll signal"),
    }
    let after = site
        .call(
            "Runtime.evaluate",
            json!({"expression":state, "returnByValue":true}),
        )
        .await
        .unwrap();
    assert_eq!(after["result"]["value"], expected);
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local, Node, chrome-devtools-mcp e sockets loopback"]
async fn chrome_preview_navigation_and_input() {
    use BrowserAction::*;
    let url = preview_server().await;
    let mut chrome = Browser::open(&url, 640, 480).await.unwrap();
    let port = chrome.port();
    let frame = chrome.action(Frame).await.unwrap();
    assert!(frame.image.starts_with("data:image/jpeg;base64,/9j"));
    assert!(chrome
        .action(Capture)
        .await
        .unwrap()
        .image
        .starts_with("data:image/png;base64,iVBOR"));
    assert_eq!(frame.url, url);
    assert!(!frame.can_back && !frame.can_forward);
    for event in ["mousePressed", "mouseReleased"] {
        chrome
            .action(Mouse {
                event: event.into(),
                x: 48.0,
                y: 110.0,
                buttons: u8::from(event == "mousePressed"),
                click_count: 1,
                delta_x: 0.,
                delta_y: 0.,
            })
            .await
            .unwrap();
    }
    let next = chrome.action(Frame).await.unwrap();
    assert_eq!(next.url, format!("{url}next"));
    assert!(next.can_back);
    assert!(chrome.action(Back).await.unwrap().can_forward);
    assert_eq!(chrome.action(Forward).await.unwrap().url, next.url);
    assert_eq!(chrome.action(Reload).await.unwrap().url, next.url);
    let resized = chrome
        .action(Resize {
            width: 390,
            height: 844,
        })
        .await
        .unwrap();
    assert_eq!((resized.width, resized.height), (390, 844));
    assert!(chrome
        .action(Navigate {
            url: format!("{url}redirect")
        })
        .await
        .is_err());
    assert_eq!(chrome.action(Frame).await.unwrap().url, next.url);
    for event in ["keyDown", "keyUp"] {
        chrome
            .action(Key {
                event: event.into(),
                key: "b".into(),
                code: "KeyB".into(),
                modifiers: 0,
                key_code: 66,
                text: if event == "keyDown" {
                    "b".into()
                } else {
                    String::new()
                },
            })
            .await
            .unwrap();
    }
    chrome
        .action(Insert {
            text: "raid-test".to_owned(),
        })
        .await
        .unwrap();
    timeout(Duration::from_secs(20), check_shared_page(port, &next.url))
        .await
        .unwrap();
    assert_eq!(
        chrome.action(Frame).await.unwrap().url,
        format!("{}/via-mcp", next.url)
    );
    // The app owns the PNG and its destination. Capture the page after MCP
    // navigated it, without passing a repository path to the MCP server.
    let repo_dir = tempfile::tempdir().unwrap();
    let preview = crate::acp::turn::Preview::new(repo_dir.path());
    let frame = chrome.action(Capture).await.unwrap();
    assert_eq!(frame.url, format!("{}/via-mcp", next.url));
    assert_eq!((frame.width, frame.height), (resized.width, resized.height));
    preview.save_capture(&frame.image).unwrap();
    assert_eq!(
        preview.read().unwrap().as_deref(),
        Some(frame.image.as_str())
    );
    let mut files = std::fs::read_dir(repo_dir.path().join(".braid")).unwrap();
    let file = files.next().unwrap().unwrap().path();
    assert!(files.next().is_none());
    assert!(file.is_file() && file.extension().is_some_and(|ext| ext == "png"));
    let png = std::fs::read(file).unwrap();
    assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
    assert_eq!(png[16..20], frame.width.to_be_bytes());
    assert_eq!(png[20..24], frame.height.to_be_bytes());

    let profile = chrome.chrome.lock().as_ref().unwrap().profile.clone();
    drop(chrome);
    assert!(!profile.exists());
    assert!(tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .is_err());
    // Also exercise immediate teardown, e.g. when the first URL fails.
    let (started, _, _) = timeout(Duration::from_secs(10), Chrome::start(false))
        .await
        .unwrap()
        .unwrap();
    let profile = started.profile.clone();
    drop(started);
    sleep(Duration::from_millis(100)).await;
    assert!(!profile.exists());
}

#[test]
fn inspect_point_validation_and_source_location_sanitization_protect_boundaries() {
    assert_eq!(inspect::validate_inspect_point(120.5, 240.0).unwrap(), (120.5, 240.0));
    for (x, y) in [(-1.0, 10.0), (10.0, -0.5), (3841.0, 10.0), (10.0, 2161.0), (f64::NAN, 10.0), (f64::INFINITY, 0.0)] {
        assert!(inspect::validate_inspect_point(x, y).is_err(), "{x},{y}");
    }

    let root = tempfile::tempdir().unwrap();
    let repo = root.path();
    assert_eq!(
        inspect::sanitize_source_location(
            Some(&format!("{}/src/components/Button.tsx:42:13", repo.display())),
            Some(repo),
        )
        .as_deref(),
        Some("src/components/Button.tsx:42:13")
    );
    // Outside paths must never expose home directories or absolute paths.
    assert_eq!(
        inspect::sanitize_source_location(
            Some("/Users/alice/secret/private-lib/Widget.tsx:18"),
            Some(repo),
        )
        .as_deref(),
        Some("Widget.tsx:18")
    );
    assert_eq!(
        inspect::sanitize_source_location(Some("src/App.tsx?t=1234:15"), Some(repo)).as_deref(),
        Some("src/App.tsx:15")
    );
    assert_eq!(inspect::sanitize_source_location(Some(""), Some(repo)), None);
    assert_eq!(inspect::sanitize_source_location(None, Some(repo)), None);
}

#[test]
fn a_module_of_the_page_is_a_file_of_the_project_or_nothing() {
    let folder = tempfile::tempdir().unwrap();
    let outside = folder.path().canonicalize().unwrap();
    let repo = outside.join("Meu projeto");
    let web = repo.join("apps/web");
    for file in [
        "src/App.tsx", "src/Root.tsx", "apps/web/src/App.tsx", "apps/web/src/C#.tsx", "apps/web/src/50%.tsx",
        "apps/web/src/(app)/Página inicial.tsx", "packages/ui/Button.tsx", "../Outside.tsx",
    ] {
        let path = repo.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "").unwrap();
    }
    let project = inspect::Project { root: &repo, server: Some((5173, &web)) };
    let encoded = |path: &std::path::Path| reqwest::Url::from_file_path(path).unwrap().path().to_owned();
    for (path, expected) in [
        ("/src/App.tsx?t=123", Some("apps/web/src/App.tsx")),
        ("/src/C%23.tsx", Some("apps/web/src/C#.tsx")),
        ("/src/50%25.tsx", Some("apps/web/src/50%.tsx")),
        ("/src/(app)/P%C3%A1gina%20inicial.tsx", Some("apps/web/src/(app)/Página inicial.tsx")),
        (&format!("/@fs{}", encoded(&repo.join("packages/ui/Button.tsx"))), Some("packages/ui/Button.tsx")),
        (&format!("/@fs{}", encoded(&outside.join("Outside.tsx"))), None),
        ("/@fs/", None),
        // It is in the root, which is not what the server serves.
        ("/src/Root.tsx", None),
        ("/src/Missing.tsx", None),
        ("/src", None),
        ("/", None),
        ("/..%2F..%2F..%2FOutside.tsx", None),
        ("/src%2F..%2Fsrc%2FApp.tsx", None),
    ] {
        assert_eq!(project.file(&format!("http://localhost:5173{path}")).as_deref(), expected, "{path}");
    }
    // Another server, of which nothing is known.
    assert_eq!(project.file("http://localhost:4000/src/App.tsx").as_deref(), Some("src/App.tsx"));
    let project = inspect::Project { root: &repo, server: None };
    assert_eq!(project.file("http://localhost:5173/src/App.tsx").as_deref(), Some("src/App.tsx"));
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_inspects_element_and_walks_parents_without_mutating_page() {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    let html = r#"<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>
        body { margin: 0; font-family: sans-serif; }
        .card { position: absolute; left: 40px; top: 40px; width: 260px; height: 140px; padding: 16px; background: rgb(245, 247, 250); border-radius: 12px; }
        #cta { width: 180px; height: 44px; background: rgb(72, 59, 232); color: rgb(255, 255, 255); border: 0; border-radius: 8px; }
        #secret { position: absolute; left: 40px; top: 220px; width: 180px; height: 32px; }
    </style></head><body>
        <section class="card" data-testid="checkout-card">
            <button id="cta" aria-label="Finalizar compra" onclick="window.__clicked = true">Finalizar</button>
        </section>
        <input id="secret" type="password" value="super-secret-token" />
        <div id="form" style="position: absolute; left: 340px; top: 40px; width: 200px">
            <div id="note" contenteditable style="height: 40px">typed-note</div>
            <textarea>typed-draft</textarea>
        </div>
    </body></html>"#;

    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/checkout", server.local_addr().unwrap());
    let body = html.to_owned();
    tokio::spawn(async move {
        while let Ok((mut client, _)) = server.accept().await {
            let body = body.clone();
            tokio::spawn(async move {
                let mut buf = [0; 4096];
                if let Ok(1..) = client.read(&mut buf).await {
                    let _ = client
                        .write_all(
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}"
                            )
                            .as_bytes(),
                        )
                        .await;
                }
            });
        }
    });

    let mut chrome = Browser::open(&url, 640, 400).await.unwrap();
    let button = chrome
        .inspect_element(100.0, 72.0, 0, None)
        .await
        .unwrap()
        .expect("button element should be found");
    assert_eq!(button.tag, "button");
    assert_eq!(button.id.as_deref(), Some("cta"));
    assert_eq!(button.aria_label.as_deref(), Some("Finalizar compra"));
    assert_eq!(button.text_preview.as_deref(), Some("Finalizar"));
    assert!(button.has_parent);
    assert_eq!(button.page_url, url);

    // Walking up one ancestor selects the enclosing card section without clicking the button.
    let card = chrome
        .inspect_element(100.0, 72.0, 1, None)
        .await
        .unwrap()
        .expect("parent card should be found");
    assert_eq!(card.tag, "section");
    assert_eq!(card.test_id.as_deref(), Some("checkout-card"));
    assert_eq!(card.ancestor_depth, 1);

    // Password inputs must NEVER expose their value in textPreview.
    let password = chrome
        .inspect_element(80.0, 232.0, 0, None)
        .await
        .unwrap()
        .expect("input element should be found");
    assert_eq!(password.tag, "input");
    assert_eq!(password.text_preview, None);
    let serialized = serde_json::to_string(&password).unwrap();
    assert!(!serialized.contains("super-secret-token"));

    // Neither may a parent repeat what was typed in the fields inside it.
    let form = chrome
        .inspect_element(360.0, 60.0, 1, None)
        .await
        .unwrap()
        .expect("parent of the editable text should be found");
    assert_eq!(form.id.as_deref(), Some("form"));
    assert_eq!(form.text_preview, None);
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_picker_crosses_frames_and_shadow_and_restores_motion_without_leaking_errors() {
    let mut chrome = Browser::open(&preview_server().await, 640, 400).await.unwrap();
    let setup = r#"(() => {
        document.body.innerHTML = '<iframe style="position:absolute;left:40px;top:30px;border:4px solid"></iframe><div style="position:fixed;inset:0"></div><vite-error-overlay></vite-error-overlay>';
        const root = document.querySelector('iframe').contentDocument.body.attachShadow({mode:"open"});
        root.innerHTML = '<button id="buy" style="width:160px;height:60px">Buy</button><textarea>private-data</textarea>';
        root.firstChild.__reactFiber$test = {type:function Buy(){},_debugSource:{fileName:"src/Buy.tsx",lineNumber:4,columnNumber:7}};
        window.motion = document.body.animate({opacity:[.9,1]}, {duration:6000,iterations:Infinity});
        window.paused = document.body.animate({opacity:[.9,1]}, {duration:6000,iterations:Infinity});
        paused.pause();
        console.error("private-data");
        setTimeout(() => {throw new TypeError("private-data")}, 5);
    })()"#;
    let result = chrome.call("Runtime.evaluate", json!({"expression":setup})).await.unwrap();
    assert!(result["exceptionDetails"].is_null(), "{result}");
    chrome.freeze_picker(true).await.unwrap();
    sleep(Duration::from_millis(150)).await;
    let states = json!({"expression":"motion.playState + ',' + paused.playState"});
    assert_eq!(chrome.call("Runtime.evaluate",states.clone()).await.unwrap()["result"]["value"], "paused,paused");
    let item = chrome.inspect_element(74.,60.,0,None).await.unwrap().unwrap();
    assert_eq!(item.component_name.as_deref(),Some("Buy"));
    assert_eq!(item.source_location.as_deref(),Some("src/Buy.tsx:4:7"));
    assert!(item.selector.contains(" >>iframe>> ") && item.selector.contains(" >>> "), "{}",item.selector);
    assert_eq!((item.rect.x,item.rect.y),(52.,42.));
    assert_eq!(chrome.inspect_element(74.,60.,2,None).await.unwrap().unwrap().tag,"iframe");
    chrome.freeze_picker(false).await.unwrap();
    assert_eq!(chrome.call("Runtime.evaluate",states).await.unwrap()["result"]["value"], "running,paused");
    chrome.check_overlay().await;
    let log = serde_json::to_string(&chrome.diagnostics.lock().since(0)).unwrap();
    assert!(log.contains("TypeError") && log.contains("Erro no console") && log.contains("Vite"),"{log}");
    assert!(!log.contains("private-data"));
}

/// A React app that Vite serves from a folder of a repository of its own, open in Chrome.
#[cfg(feature = "integration-inputs")]
struct ReactPage {
    repo: std::path::PathBuf,
    app: std::path::PathBuf,
    port: u16,
    chrome: Browser,
    vite: tokio::process::Child,
    _folder: tempfile::TempDir,
}

#[cfg(feature = "integration-inputs")]
impl ReactPage {
    async fn open(app: &str, files: &[(&str, &str)]) -> Self {
        let repository = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
        // Inside this repository, so that the app finds its packages.
        let folder = tempfile::Builder::new().prefix(".braid-react-test-").tempdir_in(repository).unwrap();
        let repo = folder.path().canonicalize().unwrap();
        let app = repo.join(app);
        for (name, text) in [
            ("package.json", r#"{"type":"module","private":true}"#),
            ("vite.config.mjs", "import react from '@vitejs/plugin-react';\nexport default { plugins: [react()] };"),
            ("index.html", "<!doctype html><style>*{margin:0}</style><div id=root></div><script type=module src=/src/main.tsx></script>"),
        ].iter().chain(files) {
            let path = app.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let (vite, port) = crate::dev_server::tests::temporary_vite(&app).await;
        let chrome = Browser::open(&format!("http://127.0.0.1:{port}/"), 800, 600).await.unwrap();
        Self { repo, app, port, chrome, vite, _folder: folder }
    }

    async fn value(&mut self, expression: &str) -> Value {
        let call = json!({"expression":expression,"returnByValue":true});
        self.chrome.call("Runtime.evaluate", call).await.unwrap()["result"]["value"].take()
    }

    async fn wait_for(&mut self, condition: &str) {
        for _ in 0..200 {
            if self.value(&format!("!!({condition})")).await == true { return; }
            sleep(Duration::from_millis(50)).await;
        }
        panic!("{condition}");
    }

    async fn point(&mut self, id: &str) -> (f64, f64) {
        let rect = self.value(&format!("(({{x, y}}) => [x + 2, y + 2])(document.getElementById('{id}').getBoundingClientRect())")).await;
        (rect[0].as_f64().unwrap(), rect[1].as_f64().unwrap())
    }

    async fn location(&mut self, id: &str) -> Option<String> {
        let (x, y) = self.point(id).await;
        let project = inspect::Project { root: &self.repo, server: Some((self.port, &self.app)) };
        let element = self.chrome.pick_element(x, y, 0, Some(project)).await.unwrap().unwrap();
        assert_eq!(element.id.as_deref(), Some(id));
        element.source_location
    }
}

/// Compares the places of all elements at once, so that a failure shows every wrong one.
#[cfg(feature = "integration-inputs")]
async fn places(page: &mut ReactPage, expected: Vec<(&str, Option<String>)>) {
    let mut found = Vec::new();
    for (id, _) in &expected {
        found.push((*id, page.location(id).await));
    }
    assert_eq!(found, expected);
}

/// Where a file has an element, which is alone in its line.
#[cfg(feature = "integration-inputs")]
fn line_of(file: &str, text: &str, id: &str) -> Option<String> {
    let (line, content) = text.lines().enumerate().find(|(_, line)| line.contains(&format!("id=\"{id}\""))).unwrap();
    Some(format!("{file}:{}:{}", line + 1, content.find('<').unwrap() + 1))
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local, Node.js e sockets loopback"]
async fn chrome_gives_the_line_of_an_element_in_its_file_before_and_after_an_edit() {
    const FILE: &str = "src/Página inicial.tsx";
    // The types and the comments are not in the code that the page runs.
    let source = r#"import { useState } from "react";

/** What a panel needs. */
interface PanelProps {
  title: string;
}

export function Panel({ title }: PanelProps) {
  return <h2 id="near-top">{title}</h2>;
}

const items: { id: number }[] = [{ id: 1 }, { id: 2 }];

export default function Home() {
  const [count] = useState<number>(0);
  return (
    <main>
      <Panel title="Painel" />
      <ul>
        {items.map((item) => (
          <li key={item.id}>Item {item.id}</li>
        ))}
        <li>Item {count}</li>
        <li id="repeated">Item {count}</li>
      </ul>
      <footer>
        <small id="near-end">Fim</small>
      </footer>
    </main>
  );
}
"#;
    let mut page = ReactPage::open("", &[
        ("src/main.tsx", "import { createRoot } from 'react-dom/client';\nimport Home from './Página inicial';\ncreateRoot(document.getElementById('root')!).render(<Home />);"),
        (FILE, source),
    ]).await;
    page.wait_for("document.getElementById('near-end')").await;
    for id in ["near-top", "repeated", "near-end"] {
        assert_eq!(page.location(id).await, line_of(FILE, source, id));
    }
    // Passing over the page does not ask Chrome for the code, and says nothing about the line.
    let (x, y) = page.point("near-end").await;
    let project = inspect::Project { root: &page.repo, server: None };
    let hovered = page.chrome.inspect_element(x, y, 0, Some(project)).await.unwrap().unwrap();
    assert_eq!(hovered.source_location.as_deref(), Some(FILE));

    page.value("window.samePage = true").await;
    let edited = source
        .replace("/** What a panel needs. */", "/**\n * What a panel needs.\n */")
        .replace("        <li>Item {count}</li>\n", "        <li>Item {count}</li>\n        <li>Item {count}</li>\n")
        .replace("    </main>", "      <p id=\"added\">Novo</p>\n    </main>");
    std::fs::write(page.repo.join(FILE), &edited).unwrap();
    page.wait_for("document.getElementById('added')").await;
    assert_eq!(page.value("window.samePage").await, true);
    for id in ["repeated", "near-end", "added"] {
        assert_eq!(page.location(id).await, line_of(FILE, &edited, id));
    }
    // Fast Refresh renders the panel again, and nothing in the page has the element that it returned.
    assert_eq!(page.location("near-top").await.as_deref(), Some(FILE));

    // From here the page does not follow the file.
    page.vite.kill().await.unwrap();
    std::fs::write(page.repo.join(FILE), edited.replace("import {", "// A line more.\nimport {").replace(">Fim<", ">Fim da página<")).unwrap();
    assert_eq!(page.location("near-end").await.as_deref(), Some(FILE));
    let shifted = std::fs::read_to_string(page.repo.join(FILE)).unwrap();
    assert_eq!(page.location("added").await, line_of(FILE, &shifted, "added"));

    // The code was read without leaving the page exposed to its own `debugger`.
    let running = timeout(Duration::from_secs(2), page.value("(() => { debugger; return 1 })()")).await;
    assert_eq!(running.unwrap(), 1);
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local, Node.js e sockets loopback"]
async fn chrome_never_gives_the_place_of_another_element_that_react_replaced() {
    const HOME: &str = "apps/web/src/Home.tsx";
    const CARD: &str = "apps/web/src/(app)/Card.tsx";
    // In each pair, React keeps the same node and only changes what it shows.
    let home = r#"import { useState } from "react";
import { Trigger } from "some-library";
import { Card } from "./(app)/Card";
import { Box, Gate, Slot } from "./Box";

function Status({ ready }: { ready: boolean }) {
  if (!ready) return <p id="loading">Carregando</p>;
  return <p id="content">Pronto</p>;
}

export default function Home() {
  const [ready, setReady] = useState(false);
  const [many, setMany] = useState(false);
  const rows = [
    <li id="first">Um</li>,
    <li id="second">Dois</li>,
  ];
  return (
    <main onClick={() => setReady((now) => !now)} onKeyDown={() => setMany(true)}>
      <Status ready={ready} />
      {ready ? (
        <p id="child-after">Depois</p>
      ) : (
        <p id="child-before">Antes</p>
      )}
      <ul>{ready ? [...rows].reverse() : rows}</ul>
      <Box>
        {ready ? (
          <p id="boxed-after">Depois</p>
        ) : (
          <p id="boxed-before">Antes</p>
        )}
      </Box>
      <Gate>
        {ready ? (
          <p id="passed-after">Depois</p>
        ) : (
          <p id="passed-before">Antes</p>
        )}
      </Gate>
      <Slot>
        {ready ? null : (
          <p id="given">Dado</p>
        )}
      </Slot>
      {ready ? (
        <Trigger id="library-after">Depois</Trigger>
      ) : (
        <Trigger id="library-before">Antes</Trigger>
      )}
      <Card />
      {many && Array.from({ length: 10001 }, (_, index) => <i key={index} hidden />)}
      {many && <p id="late">Tarde</p>}
    </main>
  );
}
"#;
    let card = "export function Card() {\n  return (\n    <p id=\"card\">Cartão</p>\n  );\n}\n";
    let mut page = ReactPage::open("apps/web", &[
        // Another file, at the address that the page has for its own.
        ("../../src/Home.tsx", home),
        ("node_modules/some-library/package.json", r#"{"name":"some-library","version":"1.0.0","type":"module","main":"index.js"}"#),
        ("node_modules/some-library/index.js", "import { createElement } from 'react';\nexport const Trigger = (props) => createElement('p', props);"),
        ("src/main.tsx", "import { createRoot } from 'react-dom/client';\nimport Home from './Home';\ncreateRoot(document.getElementById('root')!).render(<Home />);"),
        ("src/Box.tsx", "import type { ReactNode } from 'react';\ntype Props = { children: ReactNode };\nexport function Box({ children }: Props) {\n  return <section>{children}</section>;\n}\nexport function Gate({ children }: Props) {\n  return children;\n}\nexport function Slot({ children }: Props) {\n  return children ?? <p id=\"own\">Próprio</p>;\n}\n"),
        ("src/Home.tsx", home),
        ("src/(app)/Card.tsx", card),
    ]).await;
    let place = |id: &str| line_of(HOME, home, id);

    page.wait_for("document.getElementById('card')").await;
    let mut expected: Vec<_> = ["loading", "child-before", "first", "second", "boxed-before", "passed-before", "given", "library-before"]
        .map(|id| (id, place(id))).into();
    expected.push(("card", line_of(CARD, card, "card")));
    places(&mut page, expected).await;

    page.value("window.nodes = document.querySelectorAll('p, li'); nodes[0].click()").await;
    page.wait_for("document.getElementById('content')").await;
    assert_eq!(page.value("nodes.length === 9 && [...nodes].every((node) => node.isConnected)").await, true);
    let mut expected: Vec<_> = ["child-after", "first", "second", "boxed-after", "passed-after", "library-after"]
        .map(|id| (id, place(id))).into();
    expected.extend([
        // What a component returned is not in the page, and the file is of the same component.
        ("content", Some(HOME.into())),
        ("card", Some(CARD.into())),
        // The first one came from `Home` and this one from `Slot`, in another file.
        ("own", None),
    ]);
    places(&mut page, expected).await;

    // Back to the first ones, which are now in the other version that React keeps of each fiber.
    page.value("nodes[0].click()").await;
    page.wait_for("document.getElementById('loading')").await;
    let mut expected: Vec<_> = ["child-before", "first", "second", "boxed-before", "passed-before", "given", "library-before"]
        .map(|id| (id, place(id))).into();
    expected.push(("loading", Some(HOME.into())));
    places(&mut page, expected).await;

    // React does not record where it creates more than ten thousand elements in a second.
    page.value("document.querySelector('main').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }))").await;
    page.wait_for("document.getElementById('late')").await;
    places(&mut page, vec![("late", None)]).await;
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local, Node.js e sockets loopback"]
async fn chrome_keeps_the_place_of_an_element_that_a_component_cloned() {
    const HOME: &str = "src/Home.tsx";
    // `Slot` clones as the one of Radix does: the props of the child win, the classes and the
    // handlers of both are joined, and there is always a `ref`, even when it is `null`.
    let library = r#"import { cloneElement, createElement, forwardRef, memo } from "react";
export const Slot = forwardRef(({ children, ...props }, forwarded) => {
  const merged = { ...props, ...children.props };
  for (const name of Object.keys(props)) {
    const own = children.props[name];
    if (/^on[A-Z]/.test(name) && own) merged[name] = (...args) => { own(...args); props[name](...args); };
    if (name === "className") merged[name] = [props[name], own].filter(Boolean).join(" ");
  }
  merged.ref = forwarded || children.props.ref || null;
  return cloneElement(children, merged);
});
export const Trigger = forwardRef(({ asChild, ...props }, ref) =>
  createElement(asChild ? Slot : "button", { type: "button", onFocus() {}, ...props, ref }));
export const Link = memo(({ to, ...props }) => createElement("a", { href: to, ...props }));
// As in Base UI, where the element comes in `render` and the text in `children`.
export const Rendered = ({ render, ...props }) =>
  cloneElement(render, { ...props, ...render.props, className: `base ${render.props.className ?? ""}`, ref: null });
export const Choice = ({ ready, first, second, ...props }) => cloneElement(ready ? second : first, { ...props, ref: null });
export const Slottable = ({ children }) => children;
export const Marked = ({ children: [mark, { props: { children } }] }) =>
  cloneElement(children, { ref: null }, mark, children.props.children);
export const Titled = ({ children }) => cloneElement(children, { title: "Dica" });
export const Renamed = ({ id, children }) => cloneElement(children, { id, ref: null });
export const Unwrapped = ({ children, ...props }) => createElement("p", { ...props, ref: null }, children.props.children);
export const Framed = ({ title, children, id }) =>
  createElement("div", { className: "panel flex", children: [title, children], id, ref: null });
export const Labelled = ({ children, id }) => createElement("p", { className: "label flex", children, id, ref: null });
export const Text = (props) => createElement("p", props);
export const As = ({ as, ...props }) => createElement(as, props);
export const Ignoring = ({ own, children, ...props }) =>
  own ? createElement("p", { ...props, children: "Da biblioteca", ref: null }) : cloneElement(children, { ref: null });
// As a menu of Radix, which has 38 of them, inside more components than the list of names has.
export const Deep = Array.from({ length: 60 }, (_, index) => `Level${index + 1}`)
  .reduce((Inner, displayName) => Object.assign((props) => createElement(Inner, props), { displayName }), "p");
const Presence = ({ children }) => children({ present: true });
export const Panel = (props) => createElement(Presence, null, () => createElement("section", props));
"#;
    let home = r#"import { useState } from "react";
import {
  As, Choice, Deep, Framed, Ignoring, Labelled, Link, Marked, Panel, Renamed, Rendered, Slottable, Text, Titled, Trigger,
  Unwrapped,
} from "some-library";
import { Field } from "./Field";
import { Group } from "./Group";
import { AppLink, Button, Frame, Loaded, LoadedText, LoadedWithRef, Noted, Own, Twin } from "./ui";

// It refuses to be read, as the window of another origin.
const closed = Proxy.revocable({}, {});
closed.revoke();

export default function Home() {
  const [ready, setReady] = useState(false);
  return (
    <main onClick={() => setReady((now) => !now)}>
      <Trigger asChild className="trigger">
        <button id="same" className="mine" onFocus={() => {}}>Abrir</button>
      </Trigger>
      <Trigger asChild>
        {ready ? (
          <button id="other-after">Depois</button>
        ) : (
          <button id="other-before">Antes</button>
        )}
      </Trigger>
      <Trigger asChild>
        <Button asChild>
          <Link id="nested" to="/nested">Aninhado</Link>
        </Button>
      </Trigger>
      <Trigger asChild>
        <Button asChild>
          {ready ? (
            <a id="nested-after" href="/after">Depois</a>
          ) : (
            <a id="nested-before" href="/before">Antes</a>
          )}
        </Button>
      </Trigger>
      <Trigger asChild>
        <AppLink id="link-of-the-app" />
      </Trigger>
      <Rendered
        render={
          ready ? (
            <a id="rendered-after" className="link" />
          ) : (
            <a id="rendered-before" className="link" />
          )
        }
      >
        Com render
      </Rendered>
      <Rendered id="bare" render={<a />}>Sem nada para comparar</Rendered>
      <Choice
        id="choice"
        ready={ready}
        first={<a className="option" title="Igual" />}
        second={<a className="option" title="Igual" />}
      >
        Uma de duas iguais
      </Choice>
      <Marked>
        {"• "}
        <Slottable>
          <a id="slottable" href="/slottable">Com marca</a>
        </Slottable>
      </Marked>
      <Titled closed={closed.proxy}>
        <p id="without-ref">Sem ref</p>
      </Titled>
      <Own ready={ready} id="own">
        <p id="child-of-own">Do pai</p>
      </Own>
      <Ignoring own={ready} id="ignoring">
        <p id="child-of-ignoring">Do pai</p>
      </Ignoring>
      <Renamed id="renamed">
        <p id="original">Com outro id</p>
      </Renamed>
      <Unwrapped id="unwrapped">
        <p>Só o texto</p>
      </Unwrapped>
      <As id="as" as={Text}>Texto</As>
      <Twin id="twin">
        <p className="twin" title="Igual" />
      </Twin>
      <Twin id="no-twin">
        <p className="win" />
      </Twin>
      <Framed id="framed" title="Resumo">
        <div className="flex">Resumo</div>
      </Framed>
      <Frame id="frame">
        Do app
        {false}
        <div className="flex">{false}</div>
      </Frame>
      <Labelled id="labelled" icon={<p className="flex" />}>Com ícone</Labelled>
      <Loaded id="loaded" ready={ready} fallback={<div />}>Pronto</Loaded>
      <Loaded id="loaded-class" ready={ready} fallback={<div className="flex" />}>Pronto</Loaded>
      <Loaded id="loaded-role" ready={ready} fallback={<div className="flex" role="status" />}>Pronto</Loaded>
      <LoadedWithRef id="loaded-ref" ready={ready} fallback={<div className="flex" role="status" />}>
        Pronto
      </LoadedWithRef>
      <section id="loaded-text-box">
        <LoadedText ready={ready} fallback={<p>Pronto</p>} />
      </section>
      <Noted />
      <Deep id="deep">Fundo</Deep>
      <Panel id="panel">Painel</Panel>
      <Group>
        Grupo
        <Field />
      </Group>
    </main>
  );
}
"#;
    // An element with a `ref` can't be told from a clone by its owner.
    let ui = r#"import { cloneElement } from "react";
import { Slot } from "some-library";
import { note } from "./Field";

export function Button({ asChild, ...props }) {
  const Component = asChild ? Slot : "button";
  return <Component data-slot="button" className="button" {...props} />;
}

export function AppLink(props) {
  return (
    <a id="link-of-the-app" {...props}>Do app</a>
  );
}

export function Own({ ready, id, children }) {
  return ready ? <p id={id} children="Próprio" ref={null} /> : cloneElement(children, { ref: null });
}

export function Twin({ id }) {
  return (
    <p className="twin" title="Igual" id={id} style={{ height: 20 }} ref={null} />
  );
}

export function Frame({ children, id }) {
  return (
    <div className="frame flex" children={children} id={id} ref={null} />
  );
}

export function Loaded({ ready, id, fallback, children }) {
  return ready ? <div className="flex gap-2" role="status" id={id}>{children}</div> : fallback;
}

export function LoadedWithRef({ ready, id, fallback, children }) {
  return ready ? <div className="flex gap-2" role="status" ref={null} id={id}>{children}</div> : fallback;
}

export function LoadedText({ ready, fallback }) {
  return ready ? <p>Pronto</p> : fallback;
}

export function Noted() {
  return note();
}
"#;
    // Fast Refresh gives the same name to the only function of each file.
    let group = "import { forwardRef } from \"react\";\n\nexport const Group = forwardRef((props, ref) => <section id=\"group\" ref={ref} {...props} />);\n";
    let field = "import { forwardRef } from \"react\";\n\nexport const Field = forwardRef((props, ref) => <p id=\"field\" ref={ref} {...props}>Campo</p>);\nexport const note = () => <p id=\"noted\">Nota</p>;\n";
    let mut page = ReactPage::open("", &[
        ("node_modules/some-library/package.json", r#"{"name":"some-library","version":"1.0.0","type":"module","main":"index.js"}"#),
        ("node_modules/some-library/index.js", library),
        ("src/main.tsx", "import { createRoot } from 'react-dom/client';\nimport Home from './Home';\ncreateRoot(document.getElementById('root')!).render(<Home />);"),
        ("src/ui.tsx", ui),
        ("src/Group.tsx", group),
        ("src/Field.tsx", field),
        (HOME, home),
    ]).await;
    let place = |id: &str| line_of(HOME, home, id);
    let file = |name: &str| Some(format!("src/{name}.tsx"));

    page.wait_for("document.getElementById('field')").await;
    let before = [
        "same", "other-before", "nested", "nested-before", "rendered-before", "without-ref",
        "slottable", "child-of-own", "child-of-ignoring", "unwrapped", "as",
        "framed", "labelled", "deep", "panel",
    ];
    let mut expected: Vec<_> = before.map(|id| (id, place(id))).into();
    expected.push(("link-of-the-app", line_of("src/ui.tsx", ui, "link-of-the-app")));
    places(&mut page, expected).await;
    let (x, y) = page.point("deep").await;
    let names = page.chrome.inspect_element(x, y, 0, None).await.unwrap().unwrap().component_stack;
    assert_eq!(names, ["Level1", "Level2", "Level3", "Level4", "Level5", "Level6"]);

    page.value("window.nodes = document.querySelectorAll('main [id]'); nodes[0].click()").await;
    page.wait_for("document.getElementById('other-after')").await;
    // React kept every node, or this would say nothing about the elements that take a place.
    assert_eq!(page.value("nodes.length === 26 && [...nodes].every((node) => node.isConnected)").await, true);
    // This one has only a text, as the placeholder that it replaced.
    page.value("document.querySelector('#loaded-text-box > p').id = 'loaded-text'").await;
    let mut expected: Vec<_> = ["same", "other-after", "nested", "nested-after", "rendered-after", "without-ref", "slottable", "unwrapped", "as", "framed", "deep", "panel"]
        .map(|id| (id, place(id))).into();
    expected.extend([
        ("link-of-the-app", file("ui")),
        // Without props, with the same ones as another, or with one replaced, only the file is known.
        ("bare", file("Home")),
        ("choice", file("Home")),
        ("renamed", file("Home")),
        // Each one has the child of `Home` in its props, but shows another of the same type.
        ("own", None),
        ("ignoring", None),
        // Each one took the place of an empty or equal placeholder of `Home`, which is still in the props.
        ("loaded", None),
        ("loaded-class", None),
        ("loaded-role", None),
        ("loaded-ref", None),
        ("loaded-text", None),
        ("twin", None),
        ("no-twin", file("ui")),
        ("frame", file("ui")),
        // The class of the icon is also in the element, which does not make it the icon.
        ("labelled", None),
        // The component is in one file, and the function that it calls in another.
        ("noted", None),
        ("group", file("Group")),
        ("field", file("Field")),
    ]);
    places(&mut page, expected).await;

    page.value("nodes[0].click()").await;
    page.wait_for("document.getElementById('other-before')").await;
    let mut expected: Vec<_> = before.map(|id| (id, place(id).filter(|_| id != "labelled"))).into();
    expected.push(("link-of-the-app", file("ui")));
    places(&mut page, expected).await;
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local, Node.js e sockets loopback"]
async fn chrome_does_not_take_the_place_of_a_component_for_the_one_of_what_it_shows() {
    const HOME: &str = "src/Home.tsx";
    // Each one shows an element of its own first, so React keeps a stack without files of the app.
    let library = r#"import { cloneElement, createContext, createElement, useContext } from "react";
const own = (id) => createElement("p", { id }, "Da biblioteca");
export const ByFunction = ({ ready, id, render }) => (ready ? render() : own(id));
export const ByElement = ({ ready, id, shown }) => (ready ? shown : own(id));
export const ByClone = ({ ready, id, shown }) => (ready ? cloneElement(shown, { ref: null }) : own(id));
export const ByRenamed = ({ ready, id, shown }) => (ready ? cloneElement(shown, { id: "from-renamed", ref: null }) : own(id));
export const Shown = createContext(null);
export const ByContext = ({ ready, id }) => {
  const shown = useContext(Shown);
  return ready ? shown : own(id);
};
"#;
    let home = r#"import { useState } from "react";
import { ByClone, ByContext, ByElement, ByFunction, ByRenamed, Shown } from "some-library";
import { Item } from "./a/Item";

// No component created it.
const outside = <p title="Igual" id="from-context">Do app</p>;

export default function Home() {
  const [ready, setReady] = useState(false);
  return (
    <main onClick={() => setReady((now) => !now)}>
      <ByFunction id="function-own" ready={ready} render={() => (
        <p id="from-function">Do app</p>
      )} />
      <ByElement id="element-own" ready={ready} shown={
        <p id="from-element">Do app</p>
      } />
      <ByClone id="clone-own" ready={ready} shown={
        <p id="from-clone">Do app</p>
      } />
      <ByRenamed id="renamed-own" ready={ready} shown={<p id="original">Do app</p>} />
      <Shown.Provider value={outside}>
        <ByContext id="context-own" ready={ready} shown={<p title="Igual" />}>Do app</ByContext>
      </Shown.Provider>
      <Item ready={ready} />
    </main>
  );
}
"#;
    let first = r#"import { Item as Other } from "../b/Item";

export function Item({ ready }) {
  return (
    <Other ready={ready}>
      <p id="item-a">Primeiro</p>
    </Other>
  );
}
"#;
    let second = "export function Item({ ready, children }) {\n  return ready ? <p id=\"item-b\">Segundo</p> : children;\n}\n";
    let mut page = ReactPage::open("", &[
        ("node_modules/some-library/package.json", r#"{"name":"some-library","version":"1.0.0","type":"module","main":"index.js"}"#),
        ("node_modules/some-library/index.js", library),
        ("src/main.tsx", "import { createRoot } from 'react-dom/client';\nimport Home from './Home';\ncreateRoot(document.getElementById('root')!).render(<Home />);"),
        ("src/a/Item.tsx", first),
        ("src/b/Item.tsx", second),
        (HOME, home),
    ]).await;
    let place = |id: &str| line_of(HOME, home, id);

    page.wait_for("document.getElementById('item-a')").await;
    let mut expected: Vec<_> = ["function-own", "element-own", "clone-own", "renamed-own", "context-own"]
        .map(|id| (id, place(id))).into();
    expected.push(("item-a", line_of("src/a/Item.tsx", first, "item-a")));
    places(&mut page, expected.clone()).await;

    page.value("window.nodes = document.querySelectorAll('p'); nodes[0].click()").await;
    page.wait_for("document.getElementById('item-b')").await;
    assert_eq!(page.value("nodes.length === 6 && [...nodes].every((node) => node.isConnected)").await, true);
    places(&mut page, vec![
        // Nothing in the page tells what the function returned.
        ("from-function", None),
        ("from-element", place("from-element")),
        ("from-clone", place("from-clone")),
        // The page has these, but not the proof that they are what the component shows.
        ("from-renamed", None),
        ("from-context", None),
        // The first one came from the other `Item`.
        ("item-b", None),
    ]).await;

    page.value("nodes[0].click()").await;
    page.wait_for("document.getElementById('item-a')").await;
    expected[0].1 = None;
    places(&mut page, expected).await;
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local, Node.js e sockets loopback"]
async fn chrome_does_not_give_a_memo_component_the_line_of_an_equal_element() {
    const HOME: &str = "src/Home.tsx";
    // When the next element has equal props, `memo` keeps the ones of the previous element. The
    // state is below `Home`, so the elements that it created stay the same.
    let library = r#"import { createElement, memo, useEffect, useState } from "react";
export const useFlip = () => {
  const [on, set] = useState(false);
  useEffect(() => {
    const flip = () => set((now) => !now);
    addEventListener("flip", flip);
    return () => removeEventListener("flip", flip);
  }, []);
  return on;
};
const show = ({ id }) => createElement("p", { id }, "Ícone");
export const Icon = memo(function Icon(props) { return show(props); });
export const Compared = memo(function Compared(props) { return show(props); }, (one, other) => one.id === other.id);
export const Switch = ({ before, after }) => (useFlip() ? after : before);
export const Placeholder = ({ children }) => (useFlip() ? createElement(Icon, { id: "library-own" }) : children);
"#;
    let ui = r#"import { Icon, useFlip } from "some-library";

export function State() {
  return <output>{useFlip() ? "on" : "off"}</output>;
}

export function Direct({ before, after }) {
  return useFlip() ? after : before;
}

export function Own({ fallback }) {
  return useFlip() ? <Icon id="own" /> : fallback;
}

export function OwnChild({ children }) {
  return useFlip() ? <Icon id="own-child" /> : children;
}

export function Renamed() {
  return <Icon id="renamed" className={useFlip() ? "on" : "off"} />;
}
"#;
    let home = r#"import { lazy } from "react";
import { Compared, Icon, Placeholder, Switch } from "some-library";
import { Direct, Own, OwnChild, Renamed, State } from "./ui";

const Late = lazy(async () => ({ default: Icon }));

export default function Home() {
  return (
    <main>
      <State />
      <Icon id="alone" />
      <Direct
        before={<Icon id="direct" />}
        after={<Icon id="direct" />}
      />
      <Switch
        before={<Icon id="switch" />}
        after={<Icon id="switch" />}
      />
      <Direct
        before={<Compared id="compared" />}
        after={<Compared id="compared" />}
      />
      <Direct
        before={<Late id="late" />}
        after={<Late id="late" />}
      />
      <Own fallback={<Icon id="own" />} />
      <OwnChild>
        <Icon id="own-child" />
      </OwnChild>
      <Placeholder>
        <Icon id="library-own" />
      </Placeholder>
      <Renamed />
    </main>
  );
}
"#;
    let mut page = ReactPage::open("", &[
        ("node_modules/some-library/package.json", r#"{"name":"some-library","version":"1.0.0","type":"module","main":"index.js"}"#),
        ("node_modules/some-library/index.js", library),
        ("src/main.tsx", "import { createRoot } from 'react-dom/client';\nimport Home from './Home';\ncreateRoot(document.getElementById('root')!).render(<Home />);"),
        ("src/ui.tsx", ui),
        (HOME, home),
    ]).await;
    let place = |text: &str| {
        let (line, content) = home.lines().enumerate().find(|(_, line)| line.contains(text)).unwrap();
        Some(format!("{HOME}:{}:{}", line + 1, content.rfind('<').unwrap() + 1))
    };

    page.wait_for("document.querySelector('output') && document.querySelector('#late')").await;
    places(&mut page, vec![
        ("alone", place("id=\"alone\"")),
        ("direct", place("before={<Icon id=\"direct\"")),
        ("switch", place("before={<Icon id=\"switch\"")),
        ("compared", place("before={<Compared")),
        ("late", place("before={<Late")),
        ("own", place("<Own fallback")),
        ("own-child", place("id=\"own-child\"")),
        ("library-own", place("id=\"library-own\"")),
        ("renamed", line_of("src/ui.tsx", ui, "renamed")),
    ]).await;

    page.value("window.nodes = document.querySelectorAll('p'); 0").await;
    for state in ["on", "off", "on"] {
        page.value("dispatchEvent(new Event('flip'))").await;
        page.wait_for(&format!("document.querySelector('output').textContent === '{state}'")).await;
        assert_eq!(page.value("nodes.length === 9 && [...nodes].every((node) => node.isConnected)").await, true);
        let on = state == "on";
        places(&mut page, vec![
            ("alone", place("id=\"alone\"")),
            // The two elements are equal, and both are from this file.
            ("direct", Some(HOME.into())),
            ("switch", Some(HOME.into())),
            // With a function to compare, React keeps the props of the current element.
            ("compared", place(if on { "after={<Compared" } else { "before={<Compared" })),
            ("late", Some(HOME.into())),
            // Another component created the first one, and equal props do not tell them apart.
            ("own", None),
            ("own-child", None),
            ("library-own", None),
            ("renamed", Some("src/ui.tsx".into())),
        ]).await;
    }
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local, Node.js e sockets loopback"]
async fn chrome_keeps_the_place_of_a_replaced_element_when_only_its_content_changes() {
    const HOME: &str = "src/Home.tsx";
    // React goes back to the older version of the element, with the owner that it had before.
    let library = r#"import { cloneElement, createElement } from "react";
export const Shown = ({ ready, shown }) => (ready ? shown : createElement("div"));
export const Cloned = ({ ready, children }) =>
  ready ? cloneElement(children, { title: "Dica" }) : createElement("div");
"#;
    let ui = r#"import { cloneElement, useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  return <button className="counter" onClick={() => setCount(count + 1)}>{count}</button>;
}

export function Loaded({ ready, id, fallback, children }) {
  return ready ? <div className="flex gap-2" role="status" id={id}>{children}</div> : fallback;
}

export function Content({ ready, content }) {
  return ready ? content : <div />;
}

export function Titled({ ready, children }) {
  return ready ? cloneElement(children, { title: "Dica" }) : <div />;
}
"#;
    let home = r#"import { useState } from "react";
import { Cloned, Shown } from "some-library";
import { Content, Counter, Loaded, Titled } from "./ui";

export default function Home() {
  const [ready, setReady] = useState(false);
  return (
    <main>
      <h1 onClick={() => setReady(true)}>Abrir</h1>
      <Loaded id="loaded" ready={ready} fallback={<div />}>Pronto <Counter /></Loaded>
      <Loaded id="loaded-class" ready={ready} fallback={<div className="flex" />}>Pronto <Counter /></Loaded>
      <Loaded id="loaded-role" ready={ready} fallback={<div className="flex" role="status" />}>
        Pronto <Counter />
      </Loaded>
      <Content ready={ready} content={
        <div id="content">Pronto <Counter /></div>
      } />
      <Shown ready={ready} shown={
        <div id="shown">Pronto <Counter /></div>
      } />
      <Titled ready={ready}>
        <div id="titled">Pronto <Counter /></div>
      </Titled>
      <Cloned ready={ready}>
        <div id="cloned">Pronto <Counter /></div>
      </Cloned>
    </main>
  );
}
"#;
    let mut page = ReactPage::open("", &[
        ("node_modules/some-library/package.json", r#"{"name":"some-library","version":"1.0.0","type":"module","main":"index.js"}"#),
        ("node_modules/some-library/index.js", library),
        ("src/main.tsx", "import { StrictMode } from 'react';\nimport { createRoot } from 'react-dom/client';\nimport Home from './Home';\ncreateRoot(document.getElementById('root')!).render(<StrictMode><Home /></StrictMode>);"),
        ("src/ui.tsx", ui),
        (HOME, home),
    ]).await;
    let place = |id: &str| line_of(HOME, home, id);

    page.wait_for("document.querySelector('h1')").await;
    page.value("window.nodes = document.querySelectorAll('main > div'); document.querySelector('h1').click()").await;
    page.wait_for("document.getElementById('cloned')").await;
    assert_eq!(page.value("nodes.length === 7 && [...nodes].every((node) => node.isConnected)").await, true);
    let mut expected = vec![
        ("loaded", None),
        ("loaded-class", None),
        ("loaded-role", None),
        ("content", place("content")),
        ("shown", place("shown")),
        ("titled", place("titled")),
        ("cloned", place("cloned")),
    ];
    places(&mut page, expected.clone()).await;

    // Nothing tells which of the two owners is the current one, and these depend on it.
    expected[5].1 = None;
    expected[6].1 = None;
    for count in 1..=3 {
        page.value("document.querySelectorAll('.counter').forEach((counter) => counter.click())").await;
        page.wait_for(&format!("[...document.querySelectorAll('.counter')].every((counter) => counter.textContent === '{count}')")).await;
        places(&mut page, expected.clone()).await;
    }
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_capture_keeps_visible_flex_items_at_their_scrolled_positions() {
    let mut chrome = Browser::open(&preview_server().await, 640, 500).await.unwrap();
    chrome.call("Runtime.evaluate", json!({"expression": r#"
        document.head.innerHTML = '<style>body{margin:0;display:flex;flex-direction:column}section{height:100px;flex:none}</style>';
        document.body.innerHTML = Array.from({length:10}, (_, i) => '<section>Item ' + (i+1) + '</section>').join('');
        window.scrollTo(0, 500);
    "#})).await.unwrap();
    let mut ws = crate::workspace::WorkspaceState::empty();
    chrome.measure_dom().await.unwrap().import(&mut ws).unwrap();
    let body = &ws.documents[0].pages[0].children[0].children[0];
    assert_eq!(body.children.len(), 5);
    for (index, item) in body.children.iter().enumerate() {
        assert_eq!(item.children[0].text.as_ref().unwrap().characters, format!("Item {}", index + 6));
        assert_eq!(body.y + item.y, index as f64 * 100.);
    }
    assert_eq!(chrome.call("Runtime.evaluate", json!({"expression":"scrollY"})).await.unwrap()["result"]["value"], 500);
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_captures_editable_local_layers_and_modes_in_one_reversible_transaction() {
    use crate::editor::library::{undo_in_workspace,redo_in_workspace};
    let mut chrome = Browser::open(&preview_server().await, 640, 400).await.unwrap();
    chrome.call("Runtime.evaluate", json!({"expression":r#"
        document.documentElement.className='keep dark';
        document.head.innerHTML='<style>:root{--action:#112233}.dark{--action:#abcdef}</style>';
        document.body.innerHTML='<section style="display:flex;gap:12px;background:var(--action);border-radius:9px;border:2px solid red;padding:10px"><span>Comprar</span><input type=password value=private><svg width=20 height=20><path d="M1 1L19 1L10 19Z" /></svg></section>';
    "#})).await.unwrap();
    let capture = chrome.measure_dom().await.unwrap();
    assert_eq!(chrome.call("Runtime.evaluate",json!({"expression":"document.documentElement.className"})).await.unwrap()["result"]["value"],"keep dark");
    let mut ws = crate::workspace::WorkspaceState::empty();
    capture.import(&mut ws).unwrap();
    let doc = &ws.documents[0];
    let id = doc.id.clone();
    let section = &doc.pages[0].children[0].children[0].children[0];
    assert_eq!(section.auto_layout.as_ref().unwrap().spacing,12.);
    assert_eq!(section.corner_radius,9.);
    assert_eq!(section.stroke_weight,2.);
    assert_eq!(section.fills[0].color.as_ref().unwrap().to_hex(),"#ABCDEF");
    assert_eq!(section.children[0].children[0].text.as_ref().unwrap().characters,"Comprar");
    assert!(!section.children[2].children[0].vector_paths.is_empty());
    assert!(!serde_json::to_string(&doc).unwrap().contains("private"));
    assert_eq!(doc.variables[0].mode_values["light"],"#112233ff");
    let bytes = crate::figma::roundtrip::serialize_document_to_fig_bytes(doc,None,&Default::default(),&Default::default()).unwrap();
    let saved = crate::figma::parser::parse_fig_bytes_with_archive(&bytes,None,"Capture.fig".into(),crate::figma::parser::DocumentRole::Screen).unwrap().0;
    assert!(serde_json::to_string(&saved).unwrap().contains("Comprar"));
    undo_in_workspace(&mut ws.documents,&mut ws.history,&id).unwrap();
    assert!(ws.documents[0].variables.is_empty());
    assert!(ws.documents[0].pages[0].children[0].children.is_empty());
    redo_in_workspace(&mut ws.documents,&mut ws.history,&id).unwrap();
    assert_eq!(ws.documents[0].variables.len(),1);
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_live_grid_is_independent_of_the_shared_page_and_comparison_viewport() {
    use super::viewports::{Grid,Size};
    let url=preview_server().await;
    let mut chrome=Browser::open(&url,600,400).await.unwrap();
    chrome.call("Runtime.evaluate",json!({"expression":"document.title='preserved'"})).await.unwrap();
    let mut grid=Grid::default();
    let sizes=vec![Size{width:390,height:844},Size{width:768,height:900},Size{width:1440,height:900}];
    assert!(grid.refresh(&mut chrome,vec![sizes[0];4]).await.is_err());
    for _ in 0..2 {
        let frames=grid.refresh(&mut chrome,sizes.clone()).await.unwrap();
        assert_eq!(frames.iter().map(|f|f.width).collect::<Vec<_>>(),vec![390,768,1440]);
        assert!(frames.iter().all(|f|f.url==url && f.image.starts_with("data:image/")));
    }
    grid.refresh(&mut chrome,vec![]).await.unwrap();
    assert_eq!(chrome.call("Runtime.evaluate",json!({"expression":"document.title"})).await.unwrap()["result"]["value"],"preserved");
    let frame=chrome.comparison_capture().await.unwrap();
    assert_eq!((frame.width,frame.height),(600,400));
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_registry_examples_capture_only_inert_preview_markup() {
    let mut renderer = registry_example::ExampleRenderer::open().await.unwrap();
    let html = r#"<link rel="stylesheet" href="/demo.css"><h1>Documentation</h1>
        <div class="preview"><button>Example</button></div>"#;
    let links = renderer.prepare(html).await.unwrap();
    assert_eq!(links, ["/demo.css"]);
    let css = "button { background: blue } .dark button { background: orange }";
    let light = renderer.capture(Some(css), false).await.unwrap();
    let dark = renderer.capture(None, true).await.unwrap();
    assert_ne!(light, dark);
    use base64::{engine::general_purpose::STANDARD, Engine};
    let size = imagesize::blob_size(&STANDARD.decode(&light).unwrap()).unwrap();
    assert_eq!((size.width, size.height), (1040, 360));
    let extra = html.replace("Example", r#"Example<script>document.body.remove()</script><iframe></iframe>"#);
    renderer.prepare(&extra).await.unwrap();
    assert_eq!(renderer.capture(Some(css), false).await.unwrap(), light);
    assert!(renderer.prepare("<h1>Button</h1>").await.is_err());
    assert!(renderer.prepare(r#"<div class="preview"><script>demo()</script></div>"#).await.is_err());
    assert!(renderer.prepare(r#"<div class="preview"><span class="tabular-nums">0</span></div>"#).await.is_err());
    let tabs = r#"<button role="tab" aria-controls="demo">Preview</button>
        <div id="demo" role="tabpanel"><button>Example</button></div>"#;
    renderer.prepare(tabs).await.unwrap();
    assert_eq!(renderer.capture(Some(css), false).await.unwrap(), light);
    let usage = r#"<h2 id="usage">Usage</h2><pre>&lt;Provider&gt;Hello&lt;/Provider&gt;</pre>"#;
    let (light, dark) = renderer.usage(usage).await.unwrap();
    assert_ne!(light, dark);
    assert!(renderer.usage("<h2 id=usage>Usage</h2><h2>Install</h2><pre>&lt;Button/&gt;</pre>").await.is_none());
    let gallery = r#"<a href="/examples/card"><video poster="/card.webp"></video></a>"#;
    assert_eq!(renderer.gallery(gallery).await.unwrap(), [("/examples/card".into(), vec!["/card.webp".into()])]);
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_registry_scripts_render_only_from_an_approved_offline_copy() {
    let html = r#"<div class="preview"></div><script type="module" src="/app.js"></script>"#;
    let mut renderer = registry_example::ExampleRenderer::open().await.unwrap();
    assert!(renderer.prepare(html).await.is_err());
    assert_eq!(renderer.assets(html).await, Some((false, vec!["/app.js".into()])));
    let script = r#"
      let isolated = self.origin === 'null' && !window.__TAURI_INTERNALS__ && !window.RTCPeerConnection;
      try { localStorage.setItem('test', 'test'); isolated = false } catch {}
      if (isolated) setTimeout(() => {
        document.querySelector('.preview').innerHTML = '<button>Example</button>';
      }, 50);
    "#;
    let copy = registry_example::Replay {
        path: "/docs/demo".into(),
        html: html.into(),
        assets: [("/app.js".into(), Arc::from(script))].into(),
    };
    let (light, dark) = copy.render().await.expect("authorized replay should mount the delayed demo");
    assert_ne!(light, dark);
}

#[cfg(feature = "integration-inputs")]
#[tokio::test]
#[ignore = "Requer Google Chrome local e sockets loopback"]
async fn chrome_registry_rejects_unpainted_canvases_and_waits_for_content() {
    let replay = |script: &str| registry_example::Replay {
        path: "/docs/demo".into(),
        html: format!(r#"<div class="preview"><h1>Demo</h1><canvas></canvas></div><script>{script}</script>"#),
        assets: Default::default(),
    };
    assert!(replay("").render().await.is_err());
    let script = r#"
        if (document.cookie === "") setTimeout(() => {
          const ctx = document.querySelector("canvas").getContext("2d");
          ctx.fillRect(10,10,80,80);
        }, 1450);
    "#;
    assert!(replay(script).render().await.is_ok());
}
