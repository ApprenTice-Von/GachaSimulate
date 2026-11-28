use serde::{Deserialize, Deserializer, Serialize};

use crate::{
    simulation::{deserialize_object_only, safe_filename},
    DesktopError,
};

pub const EXPORT_WIDTH: u32 = 3840;
pub const EXPORT_HEIGHT: u32 = 2160;
pub const EXPORT_FPS: u32 = 60;
pub const EXPORT_FRAME_COUNT: u32 = 60;
pub const EXPORT_PNG_FRAME: u32 = 57;
pub const EXPORT_RAW_FRAME_BYTES: usize = EXPORT_WIDTH as usize * EXPORT_HEIGHT as usize * 4;
pub const EXPORT_EVENT_NAME: &str = "export://event";

pub const EXPORT_HEADER_TASK_ID: &str = "x-export-task-id";
pub const EXPORT_HEADER_FRAME_INDEX: &str = "x-export-frame-index";
pub const EXPORT_HEADER_WIDTH: &str = "x-export-width";
pub const EXPORT_HEADER_HEIGHT: &str = "x-export-height";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportFormat {
    Mp4,
    Png,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportStage {
    Preparing,
    Rendering,
    Finalizing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportPreparationStage {
    SavingFields,
    BuildingSnapshot,
    AwaitingDestination,
    Cancelling,
}

// Keep the same object-only deserialization as the simulation commands.
macro_rules! export_object {
    ($(#[$meta:meta])* $name:ident { $($(#[$attr:meta])* $field:ident : $ty:ty),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq, Eq, Serialize)]
        #[serde(rename_all = "camelCase")]
        pub struct $name {
            $($(#[$attr])* pub $field: $ty),+
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase", deny_unknown_fields)]
                struct Fields {
                    $($(#[$attr])* $field: $ty),+
                }

                let fields: Fields = deserialize_object_only(deserializer)?;
                Ok(Self { $($field: fields.$field),+ })
            }
        }
    };
}

export_object!(ExportPreparationRequest {
    session_id: String,
    formats: Vec<ExportFormat>,
    base_name: String,
});

impl ExportPreparationRequest {
    pub fn validate(&self) -> Result<(), DesktopError> {
        if self.session_id.is_empty() {
            return Err(DesktopError::invalid_request("invalid result session id"));
        }
        validate_export_formats(&self.formats)?;
        validate_export_base_name(&self.base_name)
    }
}

export_object!(ExportPreparationAccepted {
    reservation_id: String,
});

export_object!(ExportDestinationRequest {
    reservation_id: String,
});

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ExportDestinationSelection {
    Returned {},
    OverwriteRequired { files: Vec<String> },
    Started { task_id: String },
}

export_object!(ExportOverwriteConfirmRequest {
    reservation_id: String,
});

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ExportOverwriteConfirmation {
    Started { task_id: String },
}

export_object!(ExportFrameAck {
    task_id: String,
    frame_index: u32,
    accepted: bool,
});

export_object!(PushExportVideoFrameRequest {
    task_id: String,
    frame_index: u32,
    byte_length: u32,
});

export_object!(ExportFinishRequest { task_id: String });
export_object!(ExportFailRequest {
    task_id: String,
    message: String,
});

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportCancelReason {
    Cancelled,
    DestinationReturned,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum ExportCancelRequest {
    Reservation {
        reservation_id: String,
        reason: ExportCancelReason,
    },
    Task {
        task_id: String,
    },
}

export_object!(ExportTaskRequest { task_id: String });

export_object!(ExportArtifact {
    format: ExportFormat,
    file_name: String,
});

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportCleanupStatus {
    Clean,
    Blocked,
}

// Optional event fields are omitted on the wire. A present field has its declared type.
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportTerminalDetails {
    pub task_id: String,
    pub saved: Vec<ExportArtifact>,
    pub failed: Vec<ExportFormat>,
    pub cleanup_status: ExportCleanupStatus,
    pub residual_files: Vec<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub cleanup_message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum DesktopExportEvent {
    PreparationStatus {
        reservation_id: String,
        stage: ExportPreparationStage,
    },
    PreparationReady {
        reservation_id: String,
    },
    PreparationCancelled {
        reservation_id: String,
        reason: ExportCancelReason,
    },
    PreparationFailed {
        reservation_id: String,
        message: String,
    },
    Started {
        reservation_id: String,
        task_id: String,
        formats: Vec<ExportFormat>,
        base_name: String,
    },
    Progress {
        task_id: String,
        stage: ExportStage,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        completed: Option<u32>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        total: Option<u32>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        png_written: Option<bool>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        format: Option<ExportFormat>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        committed: Option<u32>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        artifact_total: Option<u32>,
    },
    Cancelling {
        task_id: String,
    },
    Completed(ExportTerminalDetails),
    Cancelled(ExportTerminalDetails),
    Failed {
        message: String,
        #[serde(flatten)]
        details: ExportTerminalDetails,
    },
    CleanupRetrying {
        task_id: String,
    },
    CleanupFailed {
        task_id: String,
        message: String,
        residual_files: Vec<String>,
    },
    CleanupCompleted {
        task_id: String,
    },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportTaskStatus {
    #[default]
    Idle,
    Preparing,
    Running,
    Cancelling,
    Completed,
    Cancelled,
    Failed,
    CleanupBlocked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ExportSnapshotStage {
    Preparation(ExportPreparationStage),
    Task(ExportStage),
}

export_object!(#[derive(Default)] ExportTaskProgress {
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    completed: Option<u32>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    total: Option<u32>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    png_written: Option<bool>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    format: Option<ExportFormat>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    committed: Option<u32>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    artifact_total: Option<u32>,
});

export_object!(
  #[derive(Default)]
  ExportTaskSnapshot {
    #[serde(deserialize_with = "Option::deserialize")]
    active_reservation_id: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    active_task_id: Option<String>,
    status: ExportTaskStatus,
    #[serde(deserialize_with = "Option::deserialize")]
    stage: Option<ExportSnapshotStage>,
    #[serde(deserialize_with = "Option::deserialize")]
    progress: Option<ExportTaskProgress>,
    cleanup_blocked: bool,
    residual_files: Vec<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    recent_openable_task_id: Option<String>,
  }
);

pub fn validate_export_formats(formats: &[ExportFormat]) -> Result<(), DesktopError> {
    match formats {
        [_] => Ok(()),
        [first, second] if first != second => Ok(()),
        [_, _] => Err(DesktopError::invalid_request("duplicate export format")),
        _ => Err(DesktopError::invalid_request(
            "expected one or two export formats",
        )),
    }
}

pub fn validate_export_base_name(base_name: &str) -> Result<(), DesktopError> {
    // Leave four UTF-16 code units for the extension in a Windows path component.
    if !safe_filename(base_name) || base_name.encode_utf16().count() > 251 {
        return Err(DesktopError::invalid_request("invalid export base name"));
    }
    Ok(())
}

pub fn validate_raw_rgba_frame(width: u32, height: u32, bytes: &[u8]) -> Result<(), DesktopError> {
    if (width, height) != (EXPORT_WIDTH, EXPORT_HEIGHT) {
        return Err(DesktopError::invalid_request(
            "expected a 3840x2160 RGBA frame",
        ));
    }
    if bytes.len() != EXPORT_RAW_FRAME_BYTES {
        return Err(DesktopError::invalid_request(format!(
            "expected {EXPORT_RAW_FRAME_BYTES} RGBA bytes, got {}",
            bytes.len()
        )));
    }
    Ok(())
}

pub fn validate_png_dimensions(
    png: &[u8],
    expected_width: u32,
    expected_height: u32,
) -> Result<(), DesktopError> {
    // Signature, first chunk length/type, 13-byte IHDR payload, and the chunk CRC field.
    if png.len() < 33 || !png.starts_with(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR") {
        return Err(DesktopError::invalid_request(
            "invalid PNG signature or IHDR",
        ));
    }
    let width = u32::from_be_bytes(png[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(png[20..24].try_into().unwrap());
    if width == 0 || height == 0 || (width, height) != (expected_width, expected_height) {
        return Err(DesktopError::invalid_request(format!(
            "expected a {expected_width}x{expected_height} PNG, got {width}x{height}"
        )));
    }
    Ok(())
}
