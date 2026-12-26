use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use gachasimulate_desktop_contract::{DesktopError, DesktopErrorCode};
use serde::{Deserialize, Serialize};

use crate::io_error;
use crate::package::{read_file, require_directory};

const SETTINGS_LIMIT: u64 = 1024 * 1024;
static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

pub(crate) struct Storage {
    pub installed: PathBuf,
    metadata: PathBuf,
    staging: PathBuf,
    settings: PathBuf,
    _root_lock: File,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    local_directory: PathBuf,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct InstallMetadata {
    id: String,
    sha256: String,
}

impl Storage {
    pub(crate) fn new(configs_dir: &Path) -> Result<Self, DesktopError> {
        fs::create_dir_all(configs_dir)
            .and_then(|()| require_directory(configs_dir))
            .map_err(|error| io_error(configs_dir, error))?;
        let lock_path = configs_dir.join(".store.lock");
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // Keep the lock file in place for the lifetime of the open handle.
            options.share_mode(0x3);
        }
        let root_lock = options
            .open(&lock_path)
            .map_err(|error| io_error(&lock_path, error))?;
        let lock_metadata = root_lock
            .metadata()
            .map_err(|error| io_error(&lock_path, error))?;
        if !lock_metadata.is_file() {
            return Err(crate::repository_error(
                "configuration store lock must be a regular file",
            ));
        }
        root_lock.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => DesktopError::new(
                DesktopErrorCode::Conflict,
                format!(
                    "configuration store is already open at {}",
                    configs_dir.display()
                ),
            ),
            TryLockError::Error(error) => io_error(&lock_path, error),
        })?;

        let storage = Self {
            installed: configs_dir.join("installed"),
            metadata: configs_dir.join("installed-meta"),
            staging: configs_dir.join(".staging"),
            settings: configs_dir.join("local-config.json"),
            _root_lock: root_lock,
        };
        for path in [&storage.installed, &storage.metadata] {
            fs::create_dir_all(path)
                .and_then(|()| require_directory(path))
                .map_err(|error| io_error(path, error))?;
        }
        storage.clean_staging()?;
        Ok(storage)
    }

    pub(crate) fn local_directory(&self) -> Option<PathBuf> {
        let bytes = read_file(&self.settings, SETTINGS_LIMIT).ok()?;
        let settings: Settings = serde_json::from_slice(&bytes).ok()?;
        (!settings.local_directory.as_os_str().is_empty()).then_some(settings.local_directory)
    }

    pub(crate) fn set_local_directory(&self, directory: &Path) -> Result<(), DesktopError> {
        write_json_atomic(
            &self.settings,
            &Settings {
                local_directory: directory.to_path_buf(),
            },
        )
    }

    pub(crate) fn sha256(&self, id: &str) -> Option<String> {
        let bytes = read_file(&self.metadata_path(id), SETTINGS_LIMIT).ok()?;
        let metadata: InstallMetadata = serde_json::from_slice(&bytes).ok()?;
        (metadata.id == id && is_sha256(&metadata.sha256)).then_some(metadata.sha256)
    }

    fn metadata_path(&self, id: &str) -> PathBuf {
        self.metadata.join(format!("{id}.json"))
    }

    pub(crate) fn stage(&self) -> Result<PathBuf, DesktopError> {
        fs::create_dir_all(&self.staging)
            .and_then(|()| require_directory(&self.staging))
            .map_err(|error| io_error(&self.staging, error))?;
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        loop {
            let sequence = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
            let path = self
                .staging
                .join(format!("{}-{time}-{sequence}", std::process::id()));
            match fs::create_dir(&path) {
                Ok(()) => return Ok(path),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(io_error(&path, error)),
            }
        }
    }

    pub(crate) fn commit_install(
        &self,
        stage: &Path,
        id: &str,
        sha256: String,
    ) -> Result<(), DesktopError> {
        let staged = stage.join(id);
        require_directory(&staged).map_err(|error| io_error(&staged, error))?;
        let live = self.installed.join(id);
        if exists(&live)? {
            move_path(&live, &stage.join("replaced"))?;
        }
        move_path(&staged, &live)?;
        write_json_atomic(
            &self.metadata_path(id),
            &InstallMetadata {
                id: id.into(),
                sha256,
            },
        )
    }

    pub(crate) fn uninstall(&self, id: &str) -> Result<(), DesktopError> {
        let live = self.installed.join(id);
        match fs::remove_dir_all(&live) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(io_error(&live, error)),
        }
        let receipt = self.metadata_path(id);
        match fs::remove_file(&receipt) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(io_error(&receipt, error)),
        }
    }

    pub(crate) fn finish(
        stage: &Path,
        result: Result<(), DesktopError>,
    ) -> Result<(), DesktopError> {
        let _ = fs::remove_dir_all(stage);
        result
    }

    fn clean_staging(&self) -> Result<(), DesktopError> {
        match require_directory(&self.staging) {
            Ok(()) => {
                let _ = fs::remove_dir_all(&self.staging);
                Ok(())
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(io_error(&self.staging, error)),
        }
    }
}

fn is_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn write_json_atomic(path: &Path, value: &impl Serialize) -> Result<(), DesktopError> {
    let bytes = serde_json::to_vec(value).map_err(|error| {
        DesktopError::new(DesktopErrorCode::Io, format!("{}: {error}", path.display()))
    })?;
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("temp");
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temp = loop {
        let sequence = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(
            ".{file_name}.tmp-{}-{time}-{sequence}",
            std::process::id()
        ));
        match File::create_new(&candidate) {
            Ok(mut file) => {
                if let Err(error) = file.write_all(&bytes) {
                    drop(file);
                    let _ = fs::remove_file(&candidate);
                    return Err(io_error(&candidate, error));
                }
                break candidate;
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(io_error(&candidate, error)),
        }
    };
    if let Err(error) = move_path(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    Ok(())
}

fn exists(path: &Path) -> Result<bool, DesktopError> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(io_error(path, error)),
    }
}

fn move_path(from: &Path, to: &Path) -> Result<(), DesktopError> {
    fs::rename(from, to).map_err(|error| {
        DesktopError::new(
            DesktopErrorCode::Io,
            format!(
                "could not rename {} to {}: {error}",
                from.display(),
                to.display()
            ),
        )
    })
}
