use std::{
    ffi::OsString,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstanceActivation {
    pub gsr_path: Option<String>,
}

/// Extracts the first `.gsr` file path from process command-line arguments
/// (excluding argv[0] and option flags).
pub(crate) fn extract_gsr_arg<I>(args: I) -> Option<PathBuf>
where
    I: IntoIterator<Item = OsString>,
{
    for raw in args.into_iter().skip(1) {
        let text = raw.to_string_lossy();
        if text.is_empty() || text.starts_with('-') {
            continue;
        }
        let candidate = PathBuf::from(&raw);
        if is_gsr_extension(&candidate) {
            return resolve_existing_gsr_path(&candidate);
        }
    }
    None
}

pub(crate) fn is_gsr_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("gsr"))
}

pub(crate) fn resolve_existing_gsr_path(path: &Path) -> Option<PathBuf> {
    if !is_gsr_extension(path) {
        return None;
    }
    std::path::absolute(path).ok()
}

pub(crate) fn instance_scope_hash(data_root: &Path) -> String {
    let normalized = std::path::absolute(data_root)
        .unwrap_or_else(|_| data_root.to_path_buf())
        .to_string_lossy()
        .to_ascii_lowercase();
    let digest = Sha256::digest(normalized.as_bytes());
    let mut hex = String::with_capacity(32);
    for byte in &digest[..16] {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

#[cfg(windows)]
mod platform {
    use std::{
        io,
        path::Path,
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
        thread::{self, JoinHandle},
        time::{Duration, Instant},
    };

    use windows_sys::Win32::{
        Foundation::{
            CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED,
            HANDLE, INVALID_HANDLE_VALUE,
        },
        Storage::FileSystem::{
            CreateFileW, FlushFileBuffers, ReadFile, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE,
            FILE_GENERIC_WRITE, OPEN_EXISTING, PIPE_ACCESS_INBOUND,
        },
        System::{
            Pipes::{
                ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, WaitNamedPipeW,
                PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_WAIT,
            },
            Threading::CreateMutexW,
        },
    };

    use super::{instance_scope_hash, InstanceActivation};
    use crate::logging;

    const MAX_MESSAGE_BYTES: usize = 32 * 1024;
    const CLIENT_CONNECT_TIMEOUT: Duration = Duration::from_millis(1500);

    struct OwnedHandle(HANDLE);

    // SAFETY: Windows kernel HANDLEs for mutexes and named pipes are safe to
    // transfer across threads when ownership is exclusive.
    unsafe impl Send for OwnedHandle {}

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                // SAFETY: handle is owned exclusively and closed once.
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    pub(crate) enum AcquireOutcome {
        Primary(SingleInstanceGuard),
        Delegated,
    }

    pub(crate) struct SingleInstanceGuard {
        _mutex: OwnedHandle,
        pipe_name: Vec<u16>,
        shutdown: Arc<AtomicBool>,
        listener: Option<JoinHandle<()>>,
    }

    impl SingleInstanceGuard {
        pub(crate) fn start_listener(
            &mut self,
            on_activate: impl Fn(InstanceActivation) + Send + 'static,
        ) {
            let pipe_name = self.pipe_name.clone();
            let shutdown = self.shutdown.clone();
            let handle = thread::spawn(move || {
                run_pipe_server(pipe_name, shutdown, on_activate);
            });
            self.listener = Some(handle);
        }

        pub(crate) fn shutdown(&mut self) {
            if self.shutdown.swap(true, Ordering::AcqRel) {
                return;
            }
            // Wake ConnectNamedPipe by making a brief no-op connection.
            let _ = send_raw_payload(&self.pipe_name, b"", Duration::from_millis(250));
            if let Some(handle) = self.listener.take() {
                let _ = handle.join();
            }
        }
    }

    impl Drop for SingleInstanceGuard {
        fn drop(&mut self) {
            self.shutdown();
        }
    }

    pub(crate) fn acquire_or_delegate(
        data_root: &Path,
        initial_gsr: Option<&Path>,
    ) -> AcquireOutcome {
        let scope = instance_scope_hash(data_root);
        let mutex_name = to_wide_null(&format!("Local\\GachaSimulate-Instance-{scope}"));
        let pipe_name = to_wide_null(&format!("\\\\.\\pipe\\GachaSimulate-Instance-{scope}"));

        // SAFETY: mutex_name is a valid NUL-terminated UTF-16 string.
        let mutex = unsafe { CreateMutexW(std::ptr::null(), 0, mutex_name.as_ptr()) };
        if mutex.is_null() {
            logging::log_warn(
                "single-instance",
                format!(
                    "CreateMutexW failed with os error {}; continuing without single-instance guard",
                    io::Error::last_os_error()
                ),
            );
            return AcquireOutcome::Primary(SingleInstanceGuard {
                _mutex: OwnedHandle(std::ptr::null_mut()),
                pipe_name,
                shutdown: Arc::new(AtomicBool::new(false)),
                listener: None,
            });
        }
        // SAFETY: GetLastError is called immediately after CreateMutexW.
        let already_exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        let owned = OwnedHandle(mutex);

        if already_exists {
            let payload = serde_json::to_vec(&InstanceActivation {
                gsr_path: initial_gsr.map(|path| path.to_string_lossy().into_owned()),
            })
            .unwrap_or_default();
            match send_raw_payload(&pipe_name, &payload, CLIENT_CONNECT_TIMEOUT) {
                Ok(()) => {
                    logging::log_info(
                        "single-instance",
                        "Delegated activation to existing GachaSimulate instance.",
                    );
                    return AcquireOutcome::Delegated;
                }
                Err(error) => {
                    logging::log_warn(
                        "single-instance",
                        format!(
                            "Existing instance mutex detected, but pipe handoff failed: {error}"
                        ),
                    );
                    // Even if handoff timed out, do not spawn a duplicate instance over the same store lock.
                    return AcquireOutcome::Delegated;
                }
            }
        }

        AcquireOutcome::Primary(SingleInstanceGuard {
            _mutex: owned,
            pipe_name,
            shutdown: Arc::new(AtomicBool::new(false)),
            listener: None,
        })
    }

    fn run_pipe_server(
        pipe_name: Vec<u16>,
        shutdown: Arc<AtomicBool>,
        on_activate: impl Fn(InstanceActivation) + Send + 'static,
    ) {
        // SAFETY: pipe_name is a valid NUL-terminated UTF-16 string.
        let raw_pipe = unsafe {
            CreateNamedPipeW(
                pipe_name.as_ptr(),
                PIPE_ACCESS_INBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                1,
                0,
                MAX_MESSAGE_BYTES as u32,
                0,
                std::ptr::null(),
            )
        };
        if raw_pipe == INVALID_HANDLE_VALUE || raw_pipe.is_null() {
            logging::log_warn(
                "single-instance",
                format!(
                    "CreateNamedPipeW failed: {}; secondary activations will not wake this window",
                    io::Error::last_os_error()
                ),
            );
            return;
        }
        let pipe = OwnedHandle(raw_pipe);

        while !shutdown.load(Ordering::Acquire) {
            // SAFETY: pipe.0 is a valid named pipe server handle.
            let connected = unsafe { ConnectNamedPipe(pipe.0, std::ptr::null_mut()) };
            let is_connected = connected != 0 || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
            if !is_connected {
                if shutdown.load(Ordering::Acquire) {
                    break;
                }
                thread::sleep(Duration::from_millis(50));
                continue;
            }

            if shutdown.load(Ordering::Acquire) {
                unsafe {
                    DisconnectNamedPipe(pipe.0);
                }
                break;
            }

            let mut message = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let mut bytes_read = 0u32;
                // SAFETY: pipe.0 is connected and chunk is valid writable memory.
                let ok = unsafe {
                    ReadFile(
                        pipe.0,
                        chunk.as_mut_ptr(),
                        chunk.len() as u32,
                        &mut bytes_read,
                        std::ptr::null_mut(),
                    )
                };
                if ok == 0 || bytes_read == 0 {
                    break;
                }
                let remaining = MAX_MESSAGE_BYTES.saturating_sub(message.len());
                let take = (bytes_read as usize).min(remaining);
                message.extend_from_slice(&chunk[..take]);
                if message.len() >= MAX_MESSAGE_BYTES {
                    break;
                }
            }

            unsafe {
                DisconnectNamedPipe(pipe.0);
            }

            if message.is_empty() {
                continue;
            }
            match serde_json::from_slice::<InstanceActivation>(&message) {
                Ok(activation) => on_activate(activation),
                Err(error) => {
                    logging::log_warn(
                        "single-instance",
                        format!("Ignored malformed secondary instance payload: {error}"),
                    );
                }
            }
        }
    }

    fn send_raw_payload(pipe_name: &[u16], payload: &[u8], timeout: Duration) -> io::Result<()> {
        let deadline = Instant::now() + timeout;
        loop {
            // SAFETY: pipe_name is a valid NUL-terminated UTF-16 string.
            let handle = unsafe {
                CreateFileW(
                    pipe_name.as_ptr(),
                    FILE_GENERIC_WRITE,
                    0,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    0,
                    std::ptr::null_mut(),
                )
            };
            if handle != INVALID_HANDLE_VALUE && !handle.is_null() {
                let owned = OwnedHandle(handle);
                if !payload.is_empty() {
                    let mut written = 0u32;
                    // SAFETY: owned.0 is a writable pipe handle and payload is a valid slice.
                    let ok = unsafe {
                        WriteFile(
                            owned.0,
                            payload.as_ptr(),
                            payload.len() as u32,
                            &mut written,
                            std::ptr::null_mut(),
                        )
                    };
                    if ok == 0 {
                        return Err(io::Error::last_os_error());
                    }
                    unsafe {
                        FlushFileBuffers(owned.0);
                    }
                }
                return Ok(());
            }

            let err = unsafe { GetLastError() };
            let now = Instant::now();
            if now >= deadline {
                return Err(io::Error::from_raw_os_error(err as i32));
            }
            if err == ERROR_PIPE_BUSY {
                let remaining_ms = (deadline - now).as_millis().min(200) as u32;
                unsafe {
                    WaitNamedPipeW(pipe_name.as_ptr(), remaining_ms.max(10));
                }
            } else {
                thread::sleep(Duration::from_millis(40));
            }
        }
    }

    fn to_wide_null(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }
}

#[cfg(not(windows))]
mod platform {
    use std::path::Path;

    use super::InstanceActivation;

    pub(crate) enum AcquireOutcome {
        Primary(SingleInstanceGuard),
        Delegated,
    }

    pub(crate) struct SingleInstanceGuard;

    impl SingleInstanceGuard {
        pub(crate) fn start_listener(
            &mut self,
            _on_activate: impl Fn(InstanceActivation) + Send + 'static,
        ) {
        }

        pub(crate) fn shutdown(&mut self) {}
    }

    pub(crate) fn acquire_or_delegate(
        _data_root: &Path,
        _initial_gsr: Option<&Path>,
    ) -> AcquireOutcome {
        AcquireOutcome::Primary(SingleInstanceGuard)
    }
}

pub(crate) use platform::{acquire_or_delegate, AcquireOutcome, SingleInstanceGuard};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_first_gsr_cli_argument_and_skips_flags() {
        let args = [
            OsString::from("gachasimulate.exe"),
            OsString::from("--some-flag"),
            OsString::from("notes.txt"),
            OsString::from("sample-result.GSR"),
            OsString::from("second.gsr"),
        ];
        let found = extract_gsr_arg(args).expect("expected gsr path");
        assert!(found.is_absolute());
        assert_eq!(
            found.file_name().and_then(|name| name.to_str()),
            Some("sample-result.GSR")
        );
    }

    #[test]
    fn ignores_non_gsr_arguments() {
        let args = [
            OsString::from("gachasimulate.exe"),
            OsString::from("--devtools"),
            OsString::from("README.md"),
        ];
        assert!(extract_gsr_arg(args).is_none());
    }

    #[test]
    fn scope_hash_is_deterministic_and_case_insensitive() {
        let a = instance_scope_hash(Path::new(r"C:\Users\Demo\AppData\Local\GachaSimulate"));
        let b = instance_scope_hash(Path::new(r"c:\users\demo\appdata\local\gachasimulate"));
        assert_eq!(a, b);
        assert_eq!(a.len(), 32);
    }
}
