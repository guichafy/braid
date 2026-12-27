use super::{host::unavailable, PreparedPage};
use crate::error::AppResult;

#[derive(Clone, Copy, serde::Deserialize)]
pub(crate) struct PreviewBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[cfg(not(target_os = "macos"))]
pub(crate) struct NativeSurface;

#[cfg(not(target_os = "macos"))]
impl NativeSurface {
    pub(crate) fn supported() -> bool {
        false
    }

    pub(crate) async fn start(_: &tauri::WebviewWindow, _: PreparedPage) -> AppResult<Self> {
        Err(unavailable())
    }

    pub(crate) fn update(&self, _: PreviewBounds, _: &serde_json::Value) -> AppResult<()> {
        Err(unavailable())
    }
}

#[cfg(target_os = "macos")]
pub(crate) use mac::NativeSurface;

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use crate::design_systems::registry_preview::host::native_document;
    use std::{
        ffi::{c_char, c_void, CString},
        time::Duration,
    };

    unsafe extern "C" {
        fn ff_preview_supported() -> bool;
        fn ff_preview_start(
            parent: *mut c_void,
            document: *const c_char,
            revision: *const c_char,
            channel: *const c_char,
        ) -> *mut c_void;
        fn ff_preview_status(handle: *mut c_void) -> i32;
        fn ff_preview_update(
            handle: *mut c_void,
            x: f64,
            y: f64,
            width: f64,
            height: f64,
            data: *const c_char,
        );
        fn ff_preview_close(handle: *mut c_void);
    }

    // Retained Objective-C owner. All WebKit work is dispatched to the main
    // queue; the only synchronous cross-thread read is an atomic status.
    pub(crate) struct NativeSurface(usize);

    impl NativeSurface {
        pub(crate) fn supported() -> bool {
            unsafe { ff_preview_supported() }
        }

        /// After consent, start hidden and wait for the revision-bound port.
        pub(crate) async fn start(
            window: &tauri::WebviewWindow,
            page: PreparedPage,
        ) -> AppResult<Self> {
            let html = native_document(&page, Self::supported())?;
            let html = CString::new(html).map_err(|_| unavailable())?;
            let revision = CString::new(page.revision).map_err(|_| unavailable())?;
            let channel = CString::new(include_str!("channel.js")).unwrap();
            let (tx, rx) = tokio::sync::oneshot::channel();
            window
                .with_webview(move |parent| {
                    if tx.is_closed() {
                        return;
                    }
                    // Tauri lends the NSView on the main thread. start copies all strings.
                    let handle = unsafe {
                        ff_preview_start(
                            parent.inner(),
                            html.as_ptr(),
                            revision.as_ptr(),
                            channel.as_ptr(),
                        )
                    };
                    let _ = tx.send((!handle.is_null()).then(|| Self(handle as usize)));
                })
                .map_err(|_| unavailable())?;
            tokio::time::timeout(Duration::from_secs(12), async {
                let view = rx.await.ok().flatten().ok_or_else(unavailable)?;
                loop {
                    match unsafe { ff_preview_status(view.0 as _) } {
                        1 => return Ok(view),
                        0 => tokio::time::sleep(Duration::from_millis(40)).await,
                        _ => return Err(unavailable()),
                    }
                }
            })
            .await
            .map_err(|_| unavailable())?
        }

        /// Top-left coordinates in logical points. Zero size hides the surface.
        /// Pass only the session's validated example tree, never JavaScript.
        pub(crate) fn update(
            &self,
            bounds: PreviewBounds,
            tree: &serde_json::Value,
        ) -> AppResult<()> {
            let PreviewBounds {
                x,
                y,
                width,
                height,
            } = bounds;
            if ![x, y, width, height]
                .into_iter()
                .all(|v| v.is_finite() && v.abs() < 65536.)
                || width < 0.
                || height < 0.
                || !tree.is_object()
            {
                return Err(unavailable());
            }
            let data = CString::new(serde_json::to_vec(tree)?).map_err(|_| unavailable())?;
            // The main-queue block captures a strong reference and copies the JSON.
            unsafe {
                if ff_preview_status(self.0 as _) != 1 {
                    return Err(unavailable());
                }
                ff_preview_update(self.0 as _, x, y, width, height, data.as_ptr());
            }
            Ok(())
        }
    }

    impl Drop for NativeSurface {
        fn drop(&mut self) {
            // Balances the single retain from start, even on cancellation/timeout.
            unsafe { ff_preview_close(self.0 as _) }
        }
    }
}
