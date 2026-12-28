//! Static examples and authorized offline copies. Chrome never visits the documentation.
use super::{disconnected, json, AppResult, Browser, Value};

use base64::{engine::general_purpose::STANDARD, Engine};
use std::{collections::BTreeMap, sync::Arc};

pub(crate) struct ExampleRenderer {
    browser: Browser,
    frame: String,
    context: i64,
}

impl ExampleRenderer {
    pub async fn open() -> AppResult<Self> {
        let mut browser = Browser::launch(None, 520, 500).await?;
        let tree = browser.call("Page.getFrameTree", json!({})).await?;
        let frame = tree["frameTree"]["frame"]["id"]
            .as_str()
            .ok_or_else(disconnected)?
            .to_owned();
        Ok(Self {
            browser,
            frame,
            context: 0,
        })
    }

    async fn run(&mut self, html: Option<&str>, css: Option<&str>, dark: bool) -> AppResult<Value> {
        let response = self
            .browser
            .call(
                "Runtime.callFunctionOn",
                json!({
                    "functionDeclaration": include_str!("registry_example.js"),
                    "executionContextId": self.context,
                    "arguments": [{"value":html}, {"value":css}, {"value":dark}],
                    "returnByValue": true,
                }),
            )
            .await?;
        Ok(response["result"]["value"].clone())
    }

    async fn reset(&mut self) -> AppResult<()> {
        const SHELL: &str = r#"<!doctype html><meta http-equiv="Content-Security-Policy"
            content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
            <style></style><body></body>"#;
        self.browser
            .call(
                "Page.setDocumentContent",
                json!({"frameId": self.frame, "html": SHELL}),
            )
            .await?;
        let world = self
            .browser
            .call(
                "Page.createIsolatedWorld",
                json!({
                    "frameId":self.frame, "worldName":"braid-static-example"
                }),
            )
            .await?;
        self.context = world["executionContextId"]
            .as_i64()
            .ok_or_else(disconnected)?;
        Ok(())
    }

    pub async fn prepare(&mut self, html: &str) -> AppResult<Vec<String>> {
        self.reset().await?;
        let links = self.run(Some(html), None, false).await?;
        serde_json::from_value(links).map_err(|_| disconnected())
    }

    // Only inspect the inert document. Script bodies never enter a CDP expression.
    pub async fn assets(&mut self, html: &str) -> Option<(bool, Vec<String>)> {
        let result = self.browser.call("Runtime.callFunctionOn", json!({
            "executionContextId": self.context, "arguments":[{"value":html}], "returnByValue":true,
            "functionDeclaration": r#"function(html) {
                const doc = new DOMParser().parseFromString(html, "text/html");
                const scripts = [...doc.scripts].filter(s => !s.type || /^(module|(application|text)\/javascript)$/i.test(s.type));
                const inline = scripts.some(s => !s.hasAttribute("src") && s.textContent.trim());
                const refs = scripts.map(s => s.getAttribute("src"));
                for (const link of doc.querySelectorAll('link[rel="stylesheet"],link[rel="modulepreload"],link[as="script"]'))
                    refs.push(link.getAttribute("href"));
                return [inline, refs.filter(ref => ref && ref.length < 2048).slice(0, 96)];
            }"#
        })).await.ok()?;
        serde_json::from_value(result["result"]["value"].clone()).ok()
    }

    pub async fn capture(&mut self, css: Option<&str>, dark: bool) -> AppResult<String> {
        let height = self
            .run(None, css, dark)
            .await?
            .as_u64()
            .filter(|n| (1..=500).contains(n))
            .ok_or_else(disconnected)?;
        screenshot(&mut self.browser, self.context, height, &Value::Null).await
    }

    // Only take a short JSX usage block from the inert document. Never run it.
    pub async fn usage(&mut self, html: &str) -> Option<(String, String)> {
        self.reset().await.ok()?;
        let result=self.browser.call("Runtime.callFunctionOn",json!({
            "executionContextId":self.context,"arguments":[{"value":html}],"returnByValue":true,
            "functionDeclaration":r#"function(html) {
                const doc = new DOMParser().parseFromString(html, "text/html");
                const heading = doc.querySelector('h2[id="usage"],h3[id="usage"],h2[id="basic-usage"],h3[id="basic-usage"]');
                if (!heading) return null;
                const next = [...doc.querySelectorAll('h2,h3,pre')].find(n => heading.compareDocumentPosition(n) & 4);
                if (next?.localName !== 'pre') return null;
                const code = next.textContent.trim();
                const snippet = code.match(/return\s*\(\s*([\s\S]*?)\n\s*\)/)?.[1] || code;
                if (snippet.length > 800 || snippet.split("\n").length > 16 || !/<[A-Z]/.test(snippet)) return null;
                return snippet;
            }"#
        })).await.ok()?;
        let code = result["result"]["value"]
            .as_str()?
            .replace('&', "&amp;")
            .replace('<', "&lt;");
        let page = format!(
            r#"<div class="preview"><div><strong>Exemplo de uso</strong><pre>{code}</pre></div></div>"#
        );
        self.prepare(&page).await.ok()?;
        let css="pre{white-space:pre-wrap;overflow-wrap:anywhere;max-width:460px;font:15px/1.4 monospace}strong{font-size:15px;opacity:.7}";
        Some((
            self.capture(Some(css), false).await.ok()?,
            self.capture(None, true).await.ok()?,
        ))
    }

    pub async fn gallery(&mut self, html: &str) -> Option<Vec<(String, Vec<String>)>> {
        self.reset().await.ok()?;
        let result = self.browser.call("Runtime.callFunctionOn", json!({
            "executionContextId": self.context, "arguments":[{"value":html}], "returnByValue":true,
            "functionDeclaration": r#"function(html) {
                const doc = new DOMParser().parseFromString(html, "text/html");
                return [...doc.querySelectorAll('a[href]:has(img[src],video[poster])')].slice(0,1000).map(a =>
                    [a.getAttribute("href"), [...a.querySelectorAll("img[src],video[poster]")].slice(0,2).map(img => img.getAttribute(img.localName === "video" ? "poster" : "src"))]);
            }"#
        })).await.ok()?;
        serde_json::from_value(result["result"]["value"].clone()).ok()
    }

    pub async fn poster(&mut self, bytes: &[u8]) -> Option<String> {
        if !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
            && !(bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))
        {
            return None;
        }
        let size = imagesize::blob_size(bytes).ok()?;
        if !(100..=4096).contains(&size.width) || !(60..=4096).contains(&size.height) {
            return None;
        }
        self.reset().await.ok()?;
        let data = pixels(
            &mut self.browser,
            self.context,
            &STANDARD.encode(bytes),
            &Value::Null,
            true,
        )
        .await
        .ok()?;
        data.as_str().map(str::to_owned)
    }
}

async fn pixels(
    browser: &mut Browser,
    context: i64,
    data: &str,
    region: &Value,
    poster: bool,
) -> AppResult<Value> {
    let result = browser.call("Runtime.callFunctionOn", json!({
        "executionContextId": context, "functionDeclaration":include_str!("registry_pixels.js"),
        "arguments":[{"value":data},{"value":region},{"value":poster}],
        "awaitPromise":true, "returnByValue":true
    })).await?;
    Ok(result["result"]["value"].clone())
}

async fn screenshot(
    browser: &mut Browser,
    context: i64,
    height: u64,
    region: &Value,
) -> AppResult<String> {
    let image = browser
        .call(
            "Page.captureScreenshot",
            json!({
                "format":"webp", "quality":87, "captureBeyondViewport":true,
                "clip":{"x":0,"y":0,"width":520,"height":height,"scale":2}
            }),
        )
        .await?;
    let data = image["data"].as_str().ok_or_else(disconnected)?;
    if pixels(browser, context, data, region, false).await? != true {
        return Err(disconnected());
    }
    Ok(data.to_owned())
}

// A synthetic origin preserves relative module URLs. Nothing is served on a socket.
const ORIGIN: &str = "https://registry.invalid";
const POLICY: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' https://registry.invalid; style-src 'unsafe-inline' https://registry.invalid; img-src data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

pub(crate) struct Replay {
    pub path: String,
    pub html: String,
    pub assets: BTreeMap<String, Arc<str>>,
}

impl Replay {
    pub(super) fn respond(&mut self, event: &Value) -> Option<Value> {
        if event["method"] != "Fetch.requestPaused" {
            return None;
        }
        let p = &event["params"];
        let path = p["request"]["url"].as_str()?.strip_prefix(ORIGIN)?;
        if p["request"]["method"] != "GET" || !path.starts_with('/') {
            return None;
        }
        let (kind, body) = match p["resourceType"].as_str()? {
            "Document" if path == self.path && !self.html.is_empty() => {
                ("text/html", STANDARD.encode(std::mem::take(&mut self.html)))
            }
            "Script"
                if path.split('?').next()?.ends_with(".js")
                    || path.split('?').next()?.ends_with(".mjs") =>
            {
                (
                    "text/javascript",
                    STANDARD.encode(self.assets.get(path)?.as_bytes()),
                )
            }
            "Stylesheet" if path.split('?').next()?.ends_with(".css") => (
                "text/css",
                STANDARD.encode(self.assets.get(path)?.as_bytes()),
            ),
            _ => return None,
        };
        Some(json!({"method":"Fetch.fulfillRequest","params":{
            "requestId":p["requestId"], "responseCode":200, "body":body,
            "responseHeaders":[
                {"name":"Content-Type","value":format!("{kind}; charset=utf-8")},
                {"name":"Access-Control-Allow-Origin","value":"*"},
                {"name":"Content-Security-Policy","value":POLICY},
                {"name":"X-Content-Type-Options","value":"nosniff"},
                {"name":"X-DNS-Prefetch-Control","value":"off"}
            ]
        }}))
    }

    pub async fn render(self) -> AppResult<(String, String)> {
        let url = format!("{ORIGIN}{}", self.path);
        let mut browser = Browser::launch_with_copy(None, 520, 720, Some(self)).await?;
        browser.call("Page.addScriptToEvaluateOnNewDocument", json!({"source":r#"
            // Some theme providers read cookies during hydration. Keep the sandbox
            // opaque and expose no storage, even when a page writes to this property.
            Object.defineProperty(document, "cookie", {get: () => "", set: () => {}});
            for (const key of ["RTCPeerConnection","webkitRTCPeerConnection","RTCIceTransport","WebTransport"]) {
                Object.defineProperty(window,key,{value:undefined,writable:false,configurable:false});
            }"#})).await?;
        let mut committed = browser.page.committed.clone();
        committed.borrow_and_update();
        browser.call("Page.navigate", json!({"url":url})).await?;
        committed.changed().await.map_err(|_| disconnected())?;
        let tree = browser.call("Page.getFrameTree", json!({})).await?;
        let frame = &tree["frameTree"]["frame"];
        if frame["url"] != url {
            return Err(disconnected());
        }
        let world = browser
            .call(
                "Page.createIsolatedWorld",
                json!({
                    "frameId":frame["id"], "worldName":"braid-example-clip"
                }),
            )
            .await?;
        let mut images = Vec::new();
        for dark in [false, true] {
            // Canvas renderers listen to matchMedia independently of the CSS theme.
            browser.call("Emulation.setEmulatedMedia", json!({
                "features":[{"name":"prefers-color-scheme","value":if dark {"dark"} else {"light"}}]
            })).await?;
            let rect = browser
                .call(
                    "Runtime.callFunctionOn",
                    json!({
                        "executionContextId": world["executionContextId"],
                        "functionDeclaration":include_str!("registry_clip.js"),
                        "arguments":[{"value":dark}], "awaitPromise":true, "returnByValue":true
                    }),
                )
                .await?;
            let rect = &rect["result"]["value"];
            let height = rect["height"]
                .as_u64()
                .filter(|n| (1..=500).contains(n))
                .ok_or_else(disconnected)?;
            let context = world["executionContextId"]
                .as_i64()
                .ok_or_else(disconnected)?;
            let region = &rect["region"];
            let mut image = screenshot(&mut browser, context, height, region).await;
            // Lazy canvases can mount several frames before their first paint.
            for _ in 0..3 {
                if image.is_ok() || region.is_null() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                image = screenshot(&mut browser, context, height, region).await;
            }
            images.push(image?);
        }
        let [light, dark] = images.try_into().map_err(|_| disconnected())?;
        Ok((light, dark))
    }
}
