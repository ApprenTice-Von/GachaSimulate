use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

const LOG_FILENAME: &str = "gachasimulate.log";
const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ROTATED_FILES: usize = 3;

static GLOBAL_LOGGER: OnceLock<Arc<AppLogger>> = OnceLock::new();

#[derive(Debug, Clone, Copy)]
pub(crate) enum LogLevel {
    Info,
    Warn,
    Error,
}

impl LogLevel {
    fn as_str(self) -> &'static str {
        match self {
            Self::Info => "INFO",
            Self::Warn => "WARN",
            Self::Error => "ERROR",
        }
    }
}

pub(crate) struct AppLogger {
    logs_dir: PathBuf,
    file_path: PathBuf,
    max_bytes: u64,
    write_lock: Mutex<()>,
}

impl AppLogger {
    pub(crate) fn new(logs_dir: PathBuf) -> io::Result<Self> {
        Self::with_max_bytes(logs_dir, MAX_LOG_BYTES)
    }

    fn with_max_bytes(logs_dir: PathBuf, max_bytes: u64) -> io::Result<Self> {
        fs::create_dir_all(&logs_dir)?;
        let file_path = logs_dir.join(LOG_FILENAME);
        Ok(Self {
            logs_dir,
            file_path,
            max_bytes,
            write_lock: Mutex::new(()),
        })
    }

    pub(crate) fn logs_dir(&self) -> &Path {
        &self.logs_dir
    }

    pub(crate) fn log(&self, level: LogLevel, target: &str, message: &str) {
        let timestamp = format_utc_timestamp(SystemTime::now());
        let line = format!("[{timestamp}] [{}] [{target}] {message}\n", level.as_str());
        #[cfg(debug_assertions)]
        eprint!("{line}");

        let Ok(_guard) = self.write_lock.lock() else {
            return;
        };
        let _ = self.rotate_if_needed(line.len() as u64);
        if let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.file_path)
        {
            let _ = file.write_all(line.as_bytes());
        }
    }

    fn rotate_if_needed(&self, incoming_bytes: u64) -> io::Result<()> {
        let current_len = match fs::metadata(&self.file_path) {
            Ok(meta) => meta.len(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
        };
        if current_len.saturating_add(incoming_bytes) <= self.max_bytes {
            return Ok(());
        }
        let oldest = rotated_path(&self.logs_dir, MAX_ROTATED_FILES);
        let _ = fs::remove_file(&oldest);
        for index in (1..MAX_ROTATED_FILES).rev() {
            let from = rotated_path(&self.logs_dir, index);
            let to = rotated_path(&self.logs_dir, index + 1);
            if from.exists() {
                let _ = fs::rename(&from, &to);
            }
        }
        let first = rotated_path(&self.logs_dir, 1);
        let _ = fs::rename(&self.file_path, &first);
        Ok(())
    }
}

fn rotated_path(logs_dir: &Path, index: usize) -> PathBuf {
    logs_dir.join(format!("{LOG_FILENAME}.{index}"))
}

pub(crate) fn init_global_logger(logs_dir: PathBuf) -> Option<Arc<AppLogger>> {
    match AppLogger::new(logs_dir) {
        Ok(logger) => {
            let logger = Arc::new(logger);
            let _ = GLOBAL_LOGGER.set(logger.clone());
            install_panic_hook();
            Some(logger)
        }
        Err(error) => {
            eprintln!("[gachasimulate-tauri] Failed to initialize file logger: {error}");
            None
        }
    }
}

pub(crate) fn log_info(target: &str, message: impl AsRef<str>) {
    write_global(LogLevel::Info, target, message.as_ref());
}

pub(crate) fn log_warn(target: &str, message: impl AsRef<str>) {
    write_global(LogLevel::Warn, target, message.as_ref());
}

pub(crate) fn log_error(target: &str, message: impl AsRef<str>) {
    write_global(LogLevel::Error, target, message.as_ref());
}

fn write_global(level: LogLevel, target: &str, message: &str) {
    if let Some(logger) = GLOBAL_LOGGER.get() {
        logger.log(level, target, message);
    } else {
        eprintln!("[{}] [{target}] {message}", level.as_str());
    }
}

fn install_panic_hook() {
    static INSTALLED: OnceLock<()> = OnceLock::new();
    INSTALLED.get_or_init(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let location = info
                .location()
                .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
                .unwrap_or_else(|| "unknown".to_owned());
            let payload = if let Some(msg) = info.payload().downcast_ref::<&str>() {
                (*msg).to_owned()
            } else if let Some(msg) = info.payload().downcast_ref::<String>() {
                msg.clone()
            } else {
                "non-string panic payload".to_owned()
            };
            log_error("panic", format!("Unhandled panic at {location}: {payload}"));
            previous(info);
        }));
    });
}

pub(crate) fn show_fatal_error_dialog(title: &str, message: &str) {
    log_error("startup", format!("{title}: {message}"));
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            MessageBoxW, MB_ICONERROR, MB_OK, MB_SETFOREGROUND, MB_TOPMOST,
        };
        let wide_title = to_wide_null(title);
        let wide_message = to_wide_null(message);
        // SAFETY: both pointers are valid NUL-terminated UTF-16 buffers for the call duration.
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                wide_message.as_ptr(),
                wide_title.as_ptr(),
                MB_OK | MB_ICONERROR | MB_SETFOREGROUND | MB_TOPMOST,
            );
        }
    }
    #[cfg(not(windows))]
    {
        eprintln!("{title}: {message}");
    }
}

#[cfg(windows)]
fn to_wide_null(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

fn format_utc_timestamp(now: SystemTime) -> String {
    let duration = now.duration_since(UNIX_EPOCH).unwrap_or_default();
    let total_secs = duration.as_secs();
    let millis = duration.subsec_millis();
    let days = (total_secs / 86_400) as i64;
    let secs_of_day = total_secs % 86_400;
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

// Howard Hinnant's civil-from-days algorithm (days since 1970-01-01).
fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    (year, m as u32, d as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_known_utc_timestamps() {
        assert_eq!(format_utc_timestamp(UNIX_EPOCH), "1970-01-01T00:00:00.000Z");
        let y2k = UNIX_EPOCH + std::time::Duration::from_secs(946_684_800);
        assert_eq!(format_utc_timestamp(y2k), "2000-01-01T00:00:00.000Z");
    }

    #[test]
    fn rotates_log_files_when_exceeding_limit() {
        let dir = std::env::temp_dir().join(format!(
            "gachasimulate-log-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let logger = AppLogger::with_max_bytes(dir.clone(), 128).unwrap();
        for index in 0..12 {
            logger.log(
                LogLevel::Info,
                "test",
                &format!("entry-{index:02}-padding-message-for-rotation"),
            );
        }
        assert!(dir.join(LOG_FILENAME).is_file());
        assert!(rotated_path(&dir, 1).is_file());
        assert!(!rotated_path(&dir, MAX_ROTATED_FILES + 1).exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
