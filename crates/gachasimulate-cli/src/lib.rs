use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

pub use gachasimulate_config::MAX_PACKAGE_ARCHIVE_BYTES;
use gachasimulate_config::{
    read_config_manifest, ConfigManifest, ConfigSnapshot, TerminationSource, CONFIG_FILE,
    CONFIG_PACKAGE_FILE_SIZE_LIMIT, MANIFEST_FILE,
};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Reads a compressed package archive with a strict 8 MiB ceiling before
/// buffering into memory.
pub fn read_bounded_archive(path: &Path) -> Result<Vec<u8>, String> {
    let file =
        File::open(path).map_err(|error| format!("failed to open {}: {error}", path.display()))?;
    let mut bytes = Vec::new();
    file.take((MAX_PACKAGE_ARCHIVE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("failed to read {}: {error}", path.display()))?;
    if bytes.len() > MAX_PACKAGE_ARCHIVE_BYTES {
        return Err(format!(
            "{} exceeds compressed archive limit of {} bytes",
            path.display(),
            MAX_PACKAGE_ARCHIVE_BYTES
        ));
    }
    Ok(bytes)
}

/// Loads a config package ZIP archive into a single in-memory snapshot and
/// validates it with `gachasimulate_config::load_package_zip_snapshot`.
pub fn load_package_zip_snapshot(
    directory_id: &str,
    zip_bytes: &[u8],
) -> Result<(ConfigManifest, ConfigSnapshot), String> {
    gachasimulate_config::load_package_zip_snapshot(directory_id, zip_bytes)
        .map_err(|error| error.to_string())
}

/// Loads `manifest.yaml`, `config.yaml`, and only the termination filenames
/// declared by `manifest.yaml` into a single `ConfigSnapshot`. Unrelated files
/// in the directory (such as previous `.gsr` outputs) are ignored.
pub fn load_directory_snapshot(dir: &Path) -> Result<ConfigSnapshot, String> {
    let manifest_yaml = read_bounded_utf8(&dir.join(MANIFEST_FILE))?;
    let manifest = read_config_manifest(&manifest_yaml)
        .map_err(|error| format!("invalid manifest: {error}"))?;
    let config_yaml = read_bounded_utf8(&dir.join(CONFIG_FILE))?;
    let mut terminations = Vec::with_capacity(manifest.terminations.len());
    for entry in &manifest.terminations {
        let content = read_bounded_utf8(&dir.join(&entry.file))?;
        terminations.push(TerminationSource {
            file: entry.file.clone(),
            content,
        });
    }
    Ok(ConfigSnapshot {
        manifest_yaml,
        config_yaml,
        terminations,
    })
}

fn read_bounded_utf8(path: &Path) -> Result<String, String> {
    let file =
        File::open(path).map_err(|error| format!("failed to open {}: {error}", path.display()))?;
    let mut bytes = Vec::new();
    file.take(CONFIG_PACKAGE_FILE_SIZE_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("failed to read {}: {error}", path.display()))?;
    if bytes.len() as u64 > CONFIG_PACKAGE_FILE_SIZE_LIMIT {
        return Err(format!("{} exceeds 1 MiB", path.display()));
    }
    String::from_utf8(bytes)
        .map_err(|error| format!("{} is not valid UTF-8: {error}", path.display()))
}

/// Allocates a unique sibling temporary file path in the same directory as `target`.
pub fn allocate_sibling_temp_path(target: &Path, suffix: &str) -> Result<PathBuf, String> {
    let parent = target
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let stem = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("output");
    for _ in 0..10_000 {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".{stem}.{suffix}-{}-{seq}.tmp", std::process::id()));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(format!(
        "failed to allocate temporary sibling file for {}",
        target.display()
    ))
}

/// Atomically replaces `target` with `temp_path`, cleaning up `temp_path` on error.
pub fn commit_temp_file(temp_path: &Path, target: &Path) -> Result<(), String> {
    if let Err(first_error) = fs::rename(temp_path, target) {
        if target.exists() {
            let backup = allocate_sibling_temp_path(target, "backup")?;
            fs::rename(target, &backup).map_err(|error| {
                let _ = fs::remove_file(temp_path);
                format!("failed to back up existing {}: {error}", target.display())
            })?;
            if let Err(replace_error) = fs::rename(temp_path, target) {
                let _ = fs::rename(&backup, target);
                let _ = fs::remove_file(temp_path);
                return Err(format!(
                    "failed to replace {}: {replace_error}",
                    target.display()
                ));
            }
            let _ = fs::remove_file(&backup);
            return Ok(());
        }
        let _ = fs::remove_file(temp_path);
        return Err(format!(
            "failed to commit {}: {first_error}",
            target.display()
        ));
    }
    Ok(())
}

/// Returns true if two paths refer to the same file on disk.
pub fn paths_refer_to_same_file(a: &Path, b: &Path) -> Result<bool, String> {
    let canon_a = fs::canonicalize(a)
        .map_err(|error| format!("failed to resolve {}: {error}", a.display()))?;
    if !b.exists() {
        let parent_b = b
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let Ok(canon_parent) = fs::canonicalize(parent_b) else {
            return Ok(false);
        };
        let Some(name) = b.file_name() else {
            return Ok(false);
        };
        return Ok(canon_a == canon_parent.join(name));
    }
    let canon_b = fs::canonicalize(b)
        .map_err(|error| format!("failed to resolve {}: {error}", b.display()))?;
    Ok(canon_a == canon_b)
}
