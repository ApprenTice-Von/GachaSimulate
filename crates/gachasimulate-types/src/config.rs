use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const YAML_TEXT_LIMIT: usize = 1024 * 1024;
pub const MANIFEST_FILE: &str = "manifest.yaml";
pub const CONFIG_FILE: &str = "config.yaml";

pub const CONFIG_REPOSITORY_FORMAT_VERSION: u32 = 1;
pub const REPOSITORY_INDEX_TEXT_LIMIT: usize = 1024 * 1024;
pub const REPOSITORY_CONFIG_LIMIT: usize = 1024;
pub const REPOSITORY_ID_BYTE_LIMIT: usize = 64;
pub const REPOSITORY_NAME_BYTE_LIMIT: usize = 256;
pub const REPOSITORY_DESCRIPTION_BYTE_LIMIT: usize = 8 * 1024;
pub const REPOSITORY_TERMINATION_LIMIT: usize = 62;
pub const REPOSITORY_TERMINATION_FILE_BYTE_LIMIT: usize = 255;
pub const REPOSITORY_TERMINATION_NAME_BYTE_LIMIT: usize = 128;
pub const CONFIG_PACKAGE_FILE_LIMIT: usize = 64;
pub const CONFIG_PACKAGE_FILE_SIZE_LIMIT: u64 = YAML_TEXT_LIMIT as u64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfigSnapshot {
    pub manifest_yaml: String,
    pub config_yaml: String,
    pub terminations: Vec<TerminationSource>,
}

impl ConfigSnapshot {
    /// Looks up the exact name supplied by the manifest.
    pub fn termination(&self, file: &str) -> Option<&TerminationSource> {
        self.terminations.iter().find(|source| source.file == file)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TerminationSource {
    pub file: String,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigPackageBytes {
    pub path: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigManifest {
    pub id: String,
    pub name: String,
    pub description: String,
    pub terminations: Vec<ConfigTermination>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigTermination {
    pub file: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfigItem {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("{path}: {message}")]
pub struct CompileDiagnostic {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum CompileError {
    #[error(transparent)]
    Diagnostic(#[from] CompileDiagnostic),
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("configuration validation failed for {failed_files:?}")]
pub struct BatchValidationError {
    pub failed_files: Vec<String>,
    pub diagnostics: Vec<CompileDiagnostic>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfigRepositoryIndex {
    pub format_version: u32,
    pub configs: Vec<ConfigRepositoryEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfigRepositoryEntry {
    pub id: String,
    pub name: String,
    pub description: String,
    pub download_url: String,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum RepositoryError {
    #[error("{path}: {message}")]
    Invalid { path: String, message: String },
    #[error(transparent)]
    Compile(#[from] CompileError),
}
