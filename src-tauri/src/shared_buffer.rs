//! One WebView2 shared RGBA frame slot. The renderer fills it before invoking
//! push and waits for the acknowledgement before writing it again.

use std::{
    cell::RefCell,
    collections::HashMap,
    ptr::NonNull,
    sync::{Arc, Mutex, RwLock},
};

use gachasimulate_desktop_contract::{DesktopError, DesktopErrorCode};
use tauri::{
    async_runtime::channel, webview::PlatformWebview, AppHandle, Manager, Url, WebviewWindow,
};
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment12, ICoreWebView2SharedBuffer, ICoreWebView2_17,
        COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
    },
};
use windows_core::{Interface, HSTRING, PWSTR};

thread_local! {
    // The COM object never crosses the WebView STA, including on release.
    static STA_BUFFERS: RefCell<HashMap<String, StaBuffer>> = RefCell::default();
}

#[derive(Clone, Default)]
pub(crate) struct SharedFrameBuffers(Arc<Mutex<HashMap<String, Arc<SharedFrameBuffer>>>>);

struct Mapping(NonNull<u8>);

// SAFETY: the mapped virtual memory is accessible from any host thread. The
// RwLock protects its lifetime, and the trusted renderer obeys the frame handoff.
unsafe impl Send for Mapping {}
unsafe impl Sync for Mapping {}

pub(crate) struct SharedFrameBuffer {
    byte_len: usize,
    mapping: RwLock<Option<Mapping>>,
}

impl SharedFrameBuffer {
    pub(crate) fn read_slice<R>(
        &self,
        len: usize,
        f: impl FnOnce(&[u8]) -> R,
    ) -> Result<R, DesktopError> {
        let guard = self.mapping.read().unwrap();
        let mapping = guard.as_ref().ok_or_else(buffer_closed)?;
        if len != self.byte_len {
            return Err(DesktopError::new(
                DesktopErrorCode::InvalidRequest,
                format!("expected {} shared RGBA bytes, got {len}", self.byte_len),
            ));
        }
        // SAFETY: the WebView2 mapping covers len initialized bytes. Close
        // waits for this guard, and the renderer waits for the invoke to settle
        // before reusing its view, so it cannot mutate this slice during f.
        Ok(f(unsafe {
            std::slice::from_raw_parts(mapping.0.as_ptr(), len)
        }))
    }
}

struct StaBuffer {
    com: ICoreWebView2SharedBuffer,
    frame: Arc<SharedFrameBuffer>,
}

impl StaBuffer {
    fn close(&self) -> Result<(), DesktopError> {
        let mut guard = self.frame.mapping.write().unwrap();
        if guard.take().is_some() {
            // SAFETY: this runs on the creating STA with all readers drained.
            unsafe { self.com.Close() }.map_err(webview_error)?;
        }
        Ok(())
    }
}

impl Drop for StaBuffer {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

impl SharedFrameBuffers {
    /// # Safety
    ///
    /// The caller must trust the receiving script to finish writing before
    /// invoking push and to wait for the response before writing again.
    pub(crate) async unsafe fn post(
        &self,
        window: &WebviewWindow,
        task_id: String,
        byte_len: usize,
        allowed: impl FnOnce(&str) -> bool + Send + 'static,
    ) -> Result<(), DesktopError> {
        if window.label() != "main" || byte_len == 0 || byte_len > isize::MAX as usize {
            return Err(DesktopError::new(
                DesktopErrorCode::InvalidRequest,
                "invalid shared export window or buffer size",
            ));
        }
        let dev_url = window
            .config()
            .build
            .dev_url
            .clone()
            .filter(|_| tauri::is_dev());
        let metadata = HSTRING::from(
            serde_json::json!({ "taskId": task_id, "byteLength": byte_len }).to_string(),
        );
        let buffers = self.clone();
        let (send, mut recv) = channel(1);
        window
            .with_webview(move |webview| {
                // Serialize the activity check with lookup by a concurrent close.
                let mut frames = buffers.0.lock().unwrap();
                let result = if allowed(&task_id) {
                    Self::post_on_sta(&webview, dev_url.as_ref(), &task_id, byte_len, &metadata)
                        .map(|frame| {
                            frames.insert(task_id, frame);
                        })
                } else {
                    Err(buffer_closed())
                };
                let _ = send.try_send(result);
            })
            .map_err(webview_error)?;
        recv.recv().await.ok_or_else(buffer_closed)?
    }

    fn post_on_sta(
        webview: &PlatformWebview,
        dev_url: Option<&Url>,
        task_id: &str,
        byte_len: usize,
        metadata: &HSTRING,
    ) -> Result<Arc<SharedFrameBuffer>, DesktopError> {
        // SAFETY: with_webview invokes this callback on the WebView2 STA.
        // COM owns the source string and mapping, with ownership returned via
        // the documented out parameters.
        unsafe {
            let core = webview.controller().CoreWebView2().map_err(webview_error)?;
            let mut source = PWSTR::null();
            core.Source(&mut source).map_err(webview_error)?;
            let source = take_pwstr(source);
            let source = Url::parse(&source).map_err(webview_error)?;
            let trusted = if let Some(dev_url) = dev_url {
                source.origin() == dev_url.origin()
            } else {
                matches!(source.scheme(), "http" | "https")
                    && source.host_str() == Some("tauri.localhost")
                    && source.port().is_none()
            };
            if !trusted {
                return Err(DesktopError::new(
                    DesktopErrorCode::InvalidRequest,
                    "shared export requires the application's main page",
                ));
            }
            let core = core.cast::<ICoreWebView2_17>().map_err(webview_error)?;
            let environment = webview
                .environment()
                .cast::<ICoreWebView2Environment12>()
                .map_err(webview_error)?;
            let com = environment
                .CreateSharedBuffer(byte_len as u64)
                .map_err(webview_error)?;
            let mut ptr = std::ptr::null_mut();
            com.Buffer(&mut ptr).map_err(webview_error)?;
            let mapping = NonNull::new(ptr).ok_or_else(buffer_closed)?;
            let buffer = StaBuffer {
                com,
                frame: Arc::new(SharedFrameBuffer {
                    byte_len,
                    mapping: RwLock::new(Some(Mapping(mapping))),
                }),
            };
            core.PostSharedBufferToScript(
                &buffer.com,
                COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
                metadata,
            )
            .map_err(webview_error)?;
            let frame = buffer.frame.clone();
            STA_BUFFERS.with_borrow_mut(|buffers| buffers.insert(task_id.to_owned(), buffer));
            Ok(frame)
        }
    }

    pub(crate) fn task_ids(&self) -> Vec<String> {
        self.0.lock().unwrap().keys().cloned().collect()
    }

    pub(crate) fn get(&self, task_id: &str) -> Result<Arc<SharedFrameBuffer>, DesktopError> {
        self.0
            .lock()
            .unwrap()
            .get(task_id)
            .cloned()
            .ok_or_else(buffer_closed)
    }

    pub(crate) async fn close(&self, app: &AppHandle, task_id: String) -> Result<(), DesktopError> {
        if !self.0.lock().unwrap().contains_key(&task_id) {
            return Ok(());
        }
        let frames = self.clone();
        let (send, mut recv) = channel(1);
        app.run_on_main_thread(move || {
            let buffer = STA_BUFFERS.with_borrow_mut(|buffers| buffers.remove(&task_id));
            let result = buffer.as_ref().map_or(Ok(()), StaBuffer::close);
            drop(buffer);
            frames.0.lock().unwrap().remove(&task_id);
            let _ = send.try_send(result);
        })
        .map_err(webview_error)?;
        recv.recv().await.ok_or_else(buffer_closed)?
    }
}

fn buffer_closed() -> DesktopError {
    DesktopError::new(
        DesktopErrorCode::Cancelled,
        "shared export buffer is not active",
    )
}

fn webview_error(error: impl std::fmt::Display) -> DesktopError {
    DesktopError::new(
        DesktopErrorCode::Io,
        format!("WebView2 shared buffer: {error}"),
    )
}
