use serde::{Deserialize, Serialize};

use crate::{ConfigItem, ConfigSnapshot, DesktopError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConfigSource {
    Installed,
    Local,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstalledTermination {
    pub file: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstalledConfig {
    pub id: String,
    pub name: String,
    pub description: String,
    pub source: ConfigSource,
    pub terminations: Vec<InstalledTermination>,
    pub items: Vec<ConfigItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RepositoryConfigStatus {
    Available,
    Installed,
    UpdateAvailable,
    Removed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RepositoryConfig {
    pub id: String,
    pub name: String,
    pub description: String,
    pub status: RepositoryConfigStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfigRepositoryState {
    pub official: Vec<RepositoryConfig>,
    pub local_directory: Option<String>,
    pub local_configs: Vec<InstalledConfig>,
    pub source_error: Option<String>,
    pub local_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResolvedConfigSnapshot {
    pub source: ConfigSource,
    pub config_id: String,
    pub snapshot: ConfigSnapshot,
}

/// The config store reads one complete in-memory snapshot for the requested (source, config_id).
/// The host and worker validate the selected termination and result item, compile, and run
/// entirely from that snapshot without reopening YAML files during those operations.
pub trait ConfigSnapshotProvider: Send + Sync {
    fn resolve_snapshot(
        &self,
        source: ConfigSource,
        config_id: &str,
    ) -> Result<ResolvedConfigSnapshot, DesktopError>;
}
