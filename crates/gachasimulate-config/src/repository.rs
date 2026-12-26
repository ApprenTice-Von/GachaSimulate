use std::collections::{HashMap, HashSet};

use crate::{
    read_config_manifest, ConfigManifest, ConfigPackageBytes, ConfigRepositoryIndex,
    ConfigSnapshot, RepositoryError, TerminationSource, CONFIG_FILE, CONFIG_PACKAGE_FILE_LIMIT,
    CONFIG_PACKAGE_FILE_SIZE_LIMIT, CONFIG_REPOSITORY_FORMAT_VERSION, MANIFEST_FILE,
    REPOSITORY_CONFIG_LIMIT, REPOSITORY_DESCRIPTION_BYTE_LIMIT, REPOSITORY_ID_BYTE_LIMIT,
    REPOSITORY_INDEX_TEXT_LIMIT, REPOSITORY_NAME_BYTE_LIMIT,
    REPOSITORY_TERMINATION_FILE_BYTE_LIMIT, REPOSITORY_TERMINATION_LIMIT,
    REPOSITORY_TERMINATION_NAME_BYTE_LIMIT,
};

fn invalid(path: &str, message: impl Into<String>) -> RepositoryError {
    RepositoryError::Invalid {
        path: path.into(),
        message: message.into(),
    }
}

/// Returns true if `value` is a canonical 64-character lowercase hexadecimal
/// SHA-256 digest.
pub fn is_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn check_string(
    text: &str,
    path: &str,
    limit: usize,
    nonempty: bool,
) -> Result<(), RepositoryError> {
    if nonempty && text.trim().is_empty() {
        return Err(invalid(path, "must be a non-empty string"));
    }
    if text.len() > limit {
        return Err(invalid(
            path,
            format!("must not exceed {limit} UTF-8 bytes"),
        ));
    }
    Ok(())
}

fn lowercase_name(text: &str) -> bool {
    let mut bytes = text.bytes();
    matches!(bytes.next(), Some(b'a'..=b'z' | b'0'..=b'9'))
        && bytes.all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
}

fn windows_device(text: &str) -> bool {
    matches!(text, "con" | "prn" | "aux" | "nul")
        || matches!(
            text.as_bytes(),
            [b'c', b'o', b'm', b'1'..=b'9'] | [b'l', b'p', b't', b'1'..=b'9']
        )
}

pub(crate) fn is_safe_yaml_filename(name: &str) -> bool {
    name.len() <= REPOSITORY_TERMINATION_FILE_BYTE_LIMIT
        && name
            .strip_suffix(".yaml")
            .is_some_and(|stem| lowercase_name(stem) && !windows_device(stem))
}

fn check_id(id: &str, path: &str) -> Result<(), RepositoryError> {
    check_string(id, path, REPOSITORY_ID_BYTE_LIMIT, false)?;
    if !lowercase_name(id) || windows_device(id) {
        return Err(invalid(path, "must be a safe lowercase config id"));
    }
    Ok(())
}

fn has_scheme(url: &str) -> bool {
    url.split_once(':').is_some_and(|(scheme, _)| {
        let mut bytes = scheme.bytes();
        bytes.next().is_some_and(|b| b.is_ascii_alphabetic())
            && bytes.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
    })
}

fn check_download_url(url: &str, path: &str) -> Result<(), RepositoryError> {
    // Reject absolute/scheme URLs, percent-encoding, query/fragment, backslashes,
    // control characters, and outer spaces so relative URL resolution stays safe.
    if url.is_empty()
        || url.trim_matches(' ') != url
        || url.bytes().any(|byte| byte.is_ascii_control())
        || url.starts_with('/')
        || url.contains(['\\', '?', '#', '%'])
        || has_scheme(url)
    {
        return Err(invalid(path, "must be a safe relative URL path"));
    }
    for segment in url.split('/') {
        if segment.is_empty() {
            return Err(invalid(path, "must not contain empty path segments"));
        }
        if matches!(segment, "." | "..") {
            return Err(invalid(path, "must not contain unsafe path segments"));
        }
    }
    Ok(())
}

pub fn read_repository_index(index_json: &str) -> Result<ConfigRepositoryIndex, RepositoryError> {
    if index_json.len() > REPOSITORY_INDEX_TEXT_LIMIT {
        return Err(invalid("index", "must not exceed 1 MiB"));
    }
    let index: ConfigRepositoryIndex = serde_json::from_str(index_json).map_err(|error| {
        invalid(
            "index",
            format!("must be valid repository index JSON: {error}"),
        )
    })?;
    if index.format_version != CONFIG_REPOSITORY_FORMAT_VERSION {
        return Err(invalid("index.format_version", "must be 1"));
    }
    if index.configs.len() > REPOSITORY_CONFIG_LIMIT {
        return Err(invalid(
            "index.configs",
            format!("must not contain more than {REPOSITORY_CONFIG_LIMIT} entries"),
        ));
    }
    let mut ids = HashSet::new();
    let mut previous = "";
    for (position, entry) in index.configs.iter().enumerate() {
        let path = format!("index.configs[{position}]");
        let id_path = format!("{path}.id");
        check_id(&entry.id, &id_path)?;
        if !ids.insert(entry.id.as_str()) {
            return Err(invalid(&id_path, "must be unique"));
        }
        if previous > entry.id.as_str() {
            return Err(invalid(
                "index.configs",
                "must be sorted by id in ASCII order",
            ));
        }
        previous = entry.id.as_str();
        let sha_path = format!("{path}.sha256");
        if !is_sha256(&entry.sha256) {
            return Err(invalid(&sha_path, "must be a lowercase SHA-256 digest"));
        }
        let name_path = format!("{path}.name");
        check_string(&entry.name, &name_path, REPOSITORY_NAME_BYTE_LIMIT, true)?;
        let desc_path = format!("{path}.description");
        check_string(
            &entry.description,
            &desc_path,
            REPOSITORY_DESCRIPTION_BYTE_LIMIT,
            false,
        )?;
        let url_path = format!("{path}.download_url");
        check_download_url(&entry.download_url, &url_path)?;
    }
    Ok(index)
}

pub fn read_repository_manifest(manifest_yaml: &str) -> Result<ConfigManifest, RepositoryError> {
    let manifest = read_config_manifest(manifest_yaml)?;
    check_id(&manifest.id, "manifest.id")?;
    check_string(
        &manifest.name,
        "manifest.name",
        REPOSITORY_NAME_BYTE_LIMIT,
        true,
    )?;
    check_string(
        &manifest.description,
        "manifest.description",
        REPOSITORY_DESCRIPTION_BYTE_LIMIT,
        false,
    )?;
    if manifest.terminations.len() > REPOSITORY_TERMINATION_LIMIT {
        return Err(invalid(
            "manifest.terminations",
            format!("must not contain more than {REPOSITORY_TERMINATION_LIMIT} entries"),
        ));
    }
    let mut files = HashSet::new();
    for (index, term) in manifest.terminations.iter().enumerate() {
        let path = format!("manifest.terminations[{index}]");
        let file_path = format!("{path}.file");
        if !is_safe_yaml_filename(&term.file) {
            return Err(invalid(
                &file_path,
                "must be a safe lowercase .yaml file name",
            ));
        }
        if !files.insert(&term.file) {
            return Err(invalid(&file_path, "must be unique"));
        }
        check_string(
            &term.name,
            &format!("{path}.name"),
            REPOSITORY_TERMINATION_NAME_BYTE_LIMIT,
            true,
        )?;
    }
    Ok(manifest)
}

/// Validates the repository limits, manifest identity and exact package file set.
pub fn validate_config_package(
    directory_id: &str,
    files: &[ConfigPackageBytes],
) -> Result<ConfigManifest, RepositoryError> {
    if files.len() > CONFIG_PACKAGE_FILE_LIMIT {
        return Err(invalid(
            "files",
            format!("must not contain more than {CONFIG_PACKAGE_FILE_LIMIT} entries"),
        ));
    }
    let mut exact = HashSet::new();
    let mut folded = HashSet::new();
    let mut manifest_bytes = None;
    for (index, file) in files.iter().enumerate() {
        let path = format!("files[{index}]");
        let name = file.path.as_str();
        if name.is_empty() || name.contains(['/', '\\']) {
            return Err(invalid(
                &format!("{path}.path"),
                "must be a single file name",
            ));
        }
        if !exact.insert(name) {
            return Err(invalid(&format!("{path}.path"), "must not be duplicated"));
        }
        if !folded.insert(name.to_ascii_lowercase()) {
            return Err(invalid(
                &format!("{path}.path"),
                "must not conflict after case folding",
            ));
        }
        if file.bytes.len() as u64 > CONFIG_PACKAGE_FILE_SIZE_LIMIT {
            return Err(invalid(
                &format!("{path}.size"),
                "must be a non-negative size not exceeding 1 MiB",
            ));
        }
        if name == MANIFEST_FILE {
            manifest_bytes = Some(&file.bytes);
        }
    }
    let manifest_bytes =
        manifest_bytes.ok_or_else(|| invalid("files", "missing required file: manifest.yaml"))?;
    let manifest_text = std::str::from_utf8(manifest_bytes)
        .map_err(|_| invalid(MANIFEST_FILE, "must be valid UTF-8"))?;
    let manifest = read_repository_manifest(manifest_text)?;
    if manifest.id != directory_id {
        return Err(invalid("directory_id", "must match manifest.id"));
    }
    let terminations = manifest
        .terminations
        .iter()
        .map(|term| term.file.as_str())
        .filter(|name| !matches!(*name, MANIFEST_FILE | CONFIG_FILE));
    let expected = [MANIFEST_FILE, CONFIG_FILE].into_iter().chain(terminations);
    for name in expected {
        if !exact.remove(name) {
            return Err(invalid("files", format!("missing required file: {name}")));
        }
    }
    for file in files {
        if exact.contains(file.path.as_str()) {
            return Err(invalid("files", format!("unexpected file: {}", file.path)));
        }
    }
    Ok(manifest)
}

/// Validates a package file set and extracts a single in-memory `ConfigSnapshot`.
pub fn build_package_snapshot(
    directory_id: &str,
    files: &[ConfigPackageBytes],
) -> Result<(ConfigManifest, ConfigSnapshot), RepositoryError> {
    let manifest = validate_config_package(directory_id, files)?;
    let mut by_name: HashMap<&str, &[u8]> = files
        .iter()
        .map(|file| (file.path.as_str(), file.bytes.as_slice()))
        .collect();
    let mut take_text = |name: &str| -> Result<String, RepositoryError> {
        let bytes = by_name
            .remove(name)
            .ok_or_else(|| invalid("files", format!("missing required file: {name}")))?;
        std::str::from_utf8(bytes)
            .map(str::to_owned)
            .map_err(|_| invalid(name, "must be valid UTF-8"))
    };
    let manifest_yaml = take_text(MANIFEST_FILE)?;
    let config_yaml = take_text(CONFIG_FILE)?;
    let mut terminations = Vec::with_capacity(manifest.terminations.len());
    for term in &manifest.terminations {
        let content = match term.file.as_str() {
            MANIFEST_FILE => manifest_yaml.clone(),
            CONFIG_FILE => config_yaml.clone(),
            name => take_text(name)?,
        };
        terminations.push(TerminationSource {
            file: term.file.clone(),
            content,
        });
    }
    Ok((
        manifest,
        ConfigSnapshot {
            manifest_yaml,
            config_yaml,
            terminations,
        },
    ))
}
