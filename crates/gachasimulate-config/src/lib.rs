//! In-memory YAML compiler and configuration repository protocol.

mod compiler;
#[cfg(feature = "zip")]
mod package_zip;
mod program_builder;
mod repository;
mod source;
mod yaml;

pub use compiler::{compile_snapshot, compile_yaml, validate_config_files};
pub use gachasimulate_types::{
    is_identifier, Action, ActionRange, BatchValidationError, Comparison, CompileDiagnostic,
    CompileError, CompiledProgram, CompiledProgramParts, ConditionNode, ConfigItem, ConfigManifest,
    ConfigPackageBytes, ConfigRepositoryEntry, ConfigRepositoryIndex, ConfigSnapshot,
    ConfigTermination, ItemResolve, LogicOp, Pool, PoolEntry, ProgramInvariantError,
    RepositoryError, Rule, RuleMode, TerminationSource, CONFIG_FILE, CONFIG_PACKAGE_FILE_LIMIT,
    CONFIG_PACKAGE_FILE_SIZE_LIMIT, CONFIG_REPOSITORY_FORMAT_VERSION, MANIFEST_FILE,
    MAX_CONDITION_DEPTH, REPOSITORY_CONFIG_LIMIT, REPOSITORY_DESCRIPTION_BYTE_LIMIT,
    REPOSITORY_ID_BYTE_LIMIT, REPOSITORY_INDEX_TEXT_LIMIT, REPOSITORY_NAME_BYTE_LIMIT,
    REPOSITORY_TERMINATION_FILE_BYTE_LIMIT, REPOSITORY_TERMINATION_LIMIT,
    REPOSITORY_TERMINATION_NAME_BYTE_LIMIT, YAML_TEXT_LIMIT,
};
#[cfg(feature = "zip")]
pub use package_zip::{extract_package_zip, load_package_zip_snapshot, MAX_PACKAGE_ARCHIVE_BYTES};
pub use repository::{
    build_package_snapshot, is_sha256, read_repository_index, read_repository_manifest,
    validate_config_package,
};
pub use source::{read_config_items, read_config_manifest};
