use std::collections::HashSet;
use std::io::{Cursor, Read};

use zip::ZipArchive;

use crate::repository::is_safe_yaml_filename;
use crate::{
    build_package_snapshot, ConfigManifest, ConfigPackageBytes, ConfigSnapshot, RepositoryError,
    CONFIG_PACKAGE_FILE_LIMIT, CONFIG_PACKAGE_FILE_SIZE_LIMIT,
};

pub const MAX_PACKAGE_ARCHIVE_BYTES: usize = 8 * 1024 * 1024;
const UNIX_FILE_TYPE_MASK: u32 = 0o170000;
const UNIX_REGULAR_FILE: u32 = 0o100000;

fn zip_invalid(message: impl Into<String>) -> RepositoryError {
    RepositoryError::Invalid {
        path: "zip".into(),
        message: message.into(),
    }
}

fn zip_error(error: zip::result::ZipError) -> RepositoryError {
    zip_invalid(format!("invalid configuration ZIP: {error}"))
}

/// Extracts regular `.yaml` files from an in-memory configuration package ZIP
/// with strict archive size, entry count, name safety, and per-file size bounds.
pub fn extract_package_zip(bytes: &[u8]) -> Result<Vec<ConfigPackageBytes>, RepositoryError> {
    if bytes.len() > MAX_PACKAGE_ARCHIVE_BYTES {
        return Err(zip_invalid(format!(
            "configuration ZIP exceeds {MAX_PACKAGE_ARCHIVE_BYTES} bytes"
        )));
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(zip_error)?;
    if archive.has_duplicate_names() {
        return Err(zip_invalid("configuration ZIP contains duplicate names"));
    }
    if archive.len() > CONFIG_PACKAGE_FILE_LIMIT {
        return Err(zip_invalid(format!(
            "configuration ZIP exceeds {CONFIG_PACKAGE_FILE_LIMIT} entries"
        )));
    }

    let mut names = Vec::with_capacity(archive.len());
    let mut folded = HashSet::new();
    for index in 0..archive.len() {
        let entry = archive.by_index_data(index).map_err(zip_error)?;
        let name = std::str::from_utf8(entry.name_raw())
            .map_err(|_| zip_invalid("configuration ZIP name must be valid UTF-8"))?;
        if entry.is_dir()
            || entry.is_symlink()
            || entry.unix_mode().is_some_and(|mode| {
                let kind = mode & UNIX_FILE_TYPE_MASK;
                kind != 0 && kind != UNIX_REGULAR_FILE
            })
        {
            return Err(zip_invalid(format!(
                "configuration ZIP entry is not a regular file: {name:?}"
            )));
        }
        if !folded.insert(name.to_ascii_lowercase()) {
            return Err(zip_invalid(format!(
                "configuration ZIP contains a case-insensitive name collision: {name:?}"
            )));
        }
        names.push(name.to_owned());
    }
    for name in &names {
        if !is_safe_yaml_filename(name) {
            return Err(zip_invalid(format!(
                "unsafe configuration file name: {name:?}"
            )));
        }
    }

    let mut files = Vec::with_capacity(names.len());
    for (index, name) in names.into_iter().enumerate() {
        let entry = archive.by_index(index).map_err(zip_error)?;
        let mut entry_bytes = Vec::new();
        entry
            .take(CONFIG_PACKAGE_FILE_SIZE_LIMIT + 1)
            .read_to_end(&mut entry_bytes)
            .map_err(|error| zip_invalid(format!("could not extract ZIP entry {name}: {error}")))?;
        if entry_bytes.len() as u64 > CONFIG_PACKAGE_FILE_SIZE_LIMIT {
            return Err(zip_invalid(format!("ZIP entry {name} exceeds 1 MiB")));
        }
        files.push(ConfigPackageBytes {
            path: name,
            bytes: entry_bytes,
        });
    }
    Ok(files)
}

/// Extracts an in-memory configuration package ZIP, validates its contract
/// against `directory_id`, and returns its manifest and `ConfigSnapshot`.
pub fn load_package_zip_snapshot(
    directory_id: &str,
    zip_bytes: &[u8],
) -> Result<(ConfigManifest, ConfigSnapshot), RepositoryError> {
    let files = extract_package_zip(zip_bytes)?;
    build_package_snapshot(directory_id, &files)
}
