use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub(crate) fn unique_id() -> io::Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = u128::from_be_bytes(bytes);
    Ok(format!(
        "{:08x}-{:04x}-{:04x}-{:04x}-{:012x}",
        hex >> 96,
        (hex >> 80) & 0xffff,
        (hex >> 64) & 0xffff,
        (hex >> 48) & 0xffff,
        hex & 0xffff_ffff_ffff,
    ))
}

pub(crate) fn sidecar_path(gsr: &Path) -> PathBuf {
    gsr.with_extension("visualize.json")
}

pub(crate) fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

/// Replaces the target GSR file atomically and removes any stale sidecar.
pub(crate) fn replace_gsr(temp: &Path, final_path: &Path) -> io::Result<()> {
    fs::rename(temp, final_path)?;
    if let Err(error) = remove_if_present(&sidecar_path(final_path)) {
        eprintln!(
            "[gachasimulate-host] Could not remove old sidecar for {}: {error}",
            final_path.display()
        );
    }
    Ok(())
}

/// Best-effort startup sweep for stale temporary `.tmp-*.gsr` files under `results/`.
pub(crate) fn cleanup_stale_temp_gsr(results_dir: &Path) {
    let Ok(entries) = fs::read_dir(results_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name.starts_with(".tmp-") && name.ends_with(".gsr") {
            let path = entry.path();
            if path.is_file() {
                if let Err(error) = remove_if_present(&path) {
                    eprintln!(
                        "[gachasimulate-host] Could not remove stale temporary GSR {}: {error}",
                        path.display()
                    );
                }
            }
        }
    }
}

pub(crate) fn save_temp_path(sidecar: &Path) -> io::Result<PathBuf> {
    let suffix = format!(".{}.tmp", unique_id()?);
    let filename = sidecar
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| io::Error::other("Invalid sidecar filename"))?;
    // The final sidecar may already use the full filename component budget.
    let budget = 255 - suffix.len();
    let prefix = &filename[..filename.floor_char_boundary(budget.min(filename.len()))];
    Ok(sidecar.with_file_name(format!("{prefix}{suffix}")))
}
