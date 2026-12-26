use std::fs::{self, File};
use std::io::{self, Write};
use std::path::Path;

use gachasimulate_config::{build_package_snapshot, validate_config_files};
use gachasimulate_desktop_contract::{
    ConfigSource, DesktopError, DesktopErrorCode, InstalledConfig, InstalledTermination,
};
use gachasimulate_types::{
    ConfigPackageBytes, ConfigSnapshot, CONFIG_PACKAGE_FILE_LIMIT, CONFIG_PACKAGE_FILE_SIZE_LIMIT,
    REPOSITORY_ID_BYTE_LIMIT, REPOSITORY_TERMINATION_FILE_BYTE_LIMIT,
};

use crate::{download::read_up_to, io_error, repository_error};

fn safe_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    matches!(bytes.next(), Some(b'a'..=b'z' | b'0'..=b'9'))
        && bytes.all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
        && !matches!(
            name.as_bytes(),
            b"con"
                | b"prn"
                | b"aux"
                | b"nul"
                | [b'c', b'o', b'm', b'1'..=b'9']
                | [b'l', b'p', b't', b'1'..=b'9']
        )
}

pub(crate) fn check_id(id: &str) -> Result<(), DesktopError> {
    if id.len() > REPOSITORY_ID_BYTE_LIMIT || !safe_name(id) {
        return Err(DesktopError::new(
            DesktopErrorCode::InvalidRequest,
            "invalid configuration id",
        ));
    }
    Ok(())
}

fn check_yaml_name(name: &str) -> Result<(), DesktopError> {
    if name.len() > REPOSITORY_TERMINATION_FILE_BYTE_LIMIT
        || !name.strip_suffix(".yaml").is_some_and(safe_name)
    {
        return Err(repository_error(format!(
            "unsafe configuration file name: {name:?}"
        )));
    }
    Ok(())
}

pub(crate) fn require_directory(path: &Path) -> io::Result<()> {
    let metadata = fs::metadata(path)?;
    if !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "path must be a directory",
        ));
    }
    Ok(())
}

pub(crate) fn read_file(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let metadata = fs::metadata(path)?;
    if !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "path must be a regular file",
        ));
    }
    let file = File::open(path)?;
    let bytes = read_up_to(&file, limit)?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("file exceeds {limit} bytes"),
        ));
    }
    Ok(bytes)
}

pub(crate) fn read_directory(directory: &Path) -> Result<Vec<ConfigPackageBytes>, DesktopError> {
    require_directory(directory).map_err(|error| io_error(directory, error))?;
    let entries = fs::read_dir(directory).map_err(|error| io_error(directory, error))?;
    let mut files = Vec::new();
    for entry in entries {
        if files.len() == CONFIG_PACKAGE_FILE_LIMIT {
            return Err(repository_error("configuration package exceeds 64 files"));
        }
        let entry = entry.map_err(|error| io_error(directory, error))?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| repository_error("configuration file name must be valid UTF-8"))?;
        check_yaml_name(&name)?;
        let path = entry.path();
        let bytes = read_file(&path, CONFIG_PACKAGE_FILE_SIZE_LIMIT)
            .map_err(|error| io_error(&path, error))?;
        files.push(ConfigPackageBytes { path: name, bytes });
    }
    files.sort_unstable_by(|left, right| left.path.cmp(&right.path));
    Ok(files)
}

pub(crate) fn write_package_files(
    directory: &Path,
    files: &[ConfigPackageBytes],
) -> Result<(), DesktopError> {
    fs::create_dir(directory).map_err(|error| io_error(directory, error))?;
    for file in files {
        let path = directory.join(&file.path);
        File::create_new(&path)
            .and_then(|mut handle| handle.write_all(&file.bytes))
            .map_err(|error| io_error(&path, error))?;
    }
    Ok(())
}

pub(crate) fn validate_snapshot(
    id: &str,
    source: ConfigSource,
    files: &[ConfigPackageBytes],
) -> Result<(InstalledConfig, ConfigSnapshot), DesktopError> {
    let (manifest, snapshot) =
        build_package_snapshot(id, files).map_err(|error| repository_error(error.to_string()))?;
    let items =
        validate_config_files(&snapshot.config_yaml, &snapshot.terminations).map_err(|error| {
            let message = error
                .failed_files
                .first()
                .zip(error.diagnostics.first())
                .map(|(file, diag)| format!("{file}: {diag}"))
                .unwrap_or_else(|| error.to_string());
            DesktopError::new(DesktopErrorCode::Compile, message)
        })?;
    let config = InstalledConfig {
        id: manifest.id,
        name: manifest.name,
        description: manifest.description,
        source,
        terminations: manifest
            .terminations
            .into_iter()
            .map(|term| InstalledTermination {
                file: term.file,
                name: term.name,
            })
            .collect(),
        items,
    };
    Ok((config, snapshot))
}
