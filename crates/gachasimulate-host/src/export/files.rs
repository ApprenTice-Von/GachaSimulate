use std::{
    fs::{self, OpenOptions},
    io,
    path::{Path, PathBuf},
};

use gachasimulate_desktop_contract::{
    DesktopError, DesktopErrorCode, ExportFormat, ExportPreparationRequest,
};

use super::{conflict, invalid, io_error};

/// File publication and cleanup operations for export artifacts.
pub trait ExportFileOps: Send + Sync {
    /// Destination moves must fail if the destination already exists.
    fn move_without_replacing(&self, from: &Path, to: &Path) -> io::Result<()>;
    /// Atomically replaces an existing same-volume `target` with `replacement`,
    /// optionally moving the replaced file into `backup` in the same operation.
    fn replace_existing(
        &self,
        target: &Path,
        replacement: &Path,
        backup: Option<&Path>,
    ) -> io::Result<()>;
    fn remove_file(&self, path: &Path) -> io::Result<()>;
}

pub struct RealExportFileOps;

impl ExportFileOps for RealExportFileOps {
    fn move_without_replacing(&self, from: &Path, to: &Path) -> io::Result<()> {
        move_without_replacing(from, to)
    }

    fn replace_existing(
        &self,
        target: &Path,
        replacement: &Path,
        backup: Option<&Path>,
    ) -> io::Result<()> {
        replace_existing(target, replacement, backup)
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        fs::remove_file(path)
    }
}

pub(super) struct Destination {
    pub(super) directory: PathBuf,
    pub(super) targets: Vec<Target>,
}

pub(super) struct Target {
    pub(super) format: ExportFormat,
    pub(super) path: PathBuf,
    pub(super) identity: TargetIdentity,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum TargetIdentity {
    Missing,
    Existing(FileIdentity),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct FileIdentity {
    size: u64,
    #[cfg(windows)]
    volume_serial: u32,
    #[cfg(windows)]
    file_index: u64,
    #[cfg(windows)]
    file_id_128: Option<(u64, [u8; 16])>,
    #[cfg(windows)]
    created: u64,
    #[cfg(windows)]
    modified: u64,
    #[cfg(windows)]
    attributes: u32,
    #[cfg(unix)]
    modified: std::time::SystemTime,
    #[cfg(unix)]
    device: u64,
    #[cfg(unix)]
    inode: u64,
}

#[cfg(unix)]
impl FileIdentity {
    fn read(metadata: &fs::Metadata) -> io::Result<Self> {
        use std::os::unix::fs::MetadataExt;

        Ok(Self {
            size: metadata.len(),
            modified: metadata.modified()?,
            device: metadata.dev(),
            inode: metadata.ino(),
        })
    }
}

pub(super) struct Output {
    pub(super) target: Target,
    pub(super) partial: PathBuf,
    pub(super) backup: PathBuf,
    pub(super) rollback_capture: PathBuf,
    pub(super) partial_created: bool,
    pub(super) rollback_capture_owned: bool,
    pub(super) rollback_capture_retained: bool,
    pub(super) backup_action: Option<BackupAction>,
    pub(super) committed: bool,
}

#[derive(Clone)]
pub(super) enum BackupAction {
    Restore { published_identity: TargetIdentity },
    RestoreDisplacedThirdParty,
    Remove,
}

impl Destination {
    pub(super) fn inspect(
        request: &ExportPreparationRequest,
        directory: &Path,
    ) -> Result<Self, DesktopError> {
        let directory = fs::canonicalize(directory).map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                invalid("export destination must be an existing directory")
            } else {
                io_error("resolve export directory", error)
            }
        })?;
        if !directory.is_dir() {
            return Err(invalid("export destination must be an existing directory"));
        }
        let mut targets = Vec::new();
        for &format in &request.formats {
            let path = directory.join(format!("{}.{}", request.base_name, extension(format)));
            let identity = inspect_target(&path)?;
            targets.push(Target {
                format,
                path,
                identity,
            });
        }
        Ok(Self { directory, targets })
    }
}

impl Target {
    pub(super) fn verify(&self, stage: &str) -> Result<(), DesktopError> {
        match inspect_target(&self.path) {
            Ok(identity) if self.identity == identity => Ok(()),
            Ok(_)
            | Err(DesktopError {
                code: DesktopErrorCode::InvalidRequest,
                ..
            }) => Err(self.changed(stage)),
            Err(error) => Err(error),
        }
    }

    fn changed(&self, stage: &str) -> DesktopError {
        conflict(format!(
            "{} export target changed before {stage}",
            extension(self.format).to_uppercase()
        ))
    }
}

#[cfg(windows)]
fn inspect_target(path: &Path) -> Result<TargetIdentity, DesktopError> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    const FILE_SHARE_READ: u32 = 0x0000_0001;
    const FILE_SHARE_WRITE: u32 = 0x0000_0002;
    const FILE_SHARE_DELETE: u32 = 0x0000_0004;
    const OPEN_EXISTING: u32 = 3;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0000_0010;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
    const FILE_ID_INFO_CLASS: u32 = 18;
    const INVALID_HANDLE_VALUE: *mut c_void = -1isize as *mut c_void;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct FileTime {
        low_date_time: u32,
        high_date_time: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ByHandleFileInformation {
        file_attributes: u32,
        creation_time: FileTime,
        last_access_time: FileTime,
        last_write_time: FileTime,
        volume_serial_number: u32,
        file_size_high: u32,
        file_size_low: u32,
        number_of_links: u32,
        file_index_high: u32,
        file_index_low: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct FileIdInfo {
        volume_serial_number: u64,
        file_id: [u8; 16],
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateFileW(
            file_name: *const u16,
            desired_access: u32,
            share_mode: u32,
            security_attributes: *const c_void,
            creation_disposition: u32,
            flags_and_attributes: u32,
            template_file: *mut c_void,
        ) -> *mut c_void;
        fn GetFileInformationByHandle(file: *mut c_void, info: *mut ByHandleFileInformation)
            -> i32;
        fn GetFileInformationByHandleEx(
            file: *mut c_void,
            info_class: u32,
            info: *mut c_void,
            buffer_size: u32,
        ) -> i32;
        fn CloseHandle(object: *mut c_void) -> i32;
    }

    struct HandleGuard(*mut c_void);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            // SAFETY: guard owns a valid non-null Win32 handle opened by CreateFileW.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // Open with 0 desired access so metadata/ID queries work even on read-only or locked files,
    // and with FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS to inspect links/dirs
    // directly without following symlinks or junctions.
    // SAFETY: wide is null-terminated and lives across the FFI call.
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        let error = io::Error::last_os_error();
        if error.kind() == io::ErrorKind::NotFound {
            return Ok(TargetIdentity::Missing);
        }
        return Err(io_error("inspect export target", error));
    }
    let _guard = HandleGuard(handle);

    let mut info = ByHandleFileInformation::default();
    // SAFETY: handle is valid and info is properly aligned and sized.
    if unsafe { GetFileInformationByHandle(handle, &mut info) } == 0 {
        return Err(io_error(
            "read export target metadata",
            io::Error::last_os_error(),
        ));
    }
    if info.file_attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        return Err(invalid("export target must be a regular file"));
    }

    let mut id_info = FileIdInfo::default();
    // SAFETY: handle is valid and id_info matches FILE_ID_INFO for FileIdInfo (18).
    let file_id_128 = if unsafe {
        GetFileInformationByHandleEx(
            handle,
            FILE_ID_INFO_CLASS,
            (&mut id_info as *mut FileIdInfo).cast::<c_void>(),
            std::mem::size_of::<FileIdInfo>() as u32,
        )
    } != 0
    {
        Some((id_info.volume_serial_number, id_info.file_id))
    } else {
        None
    };

    let to_u64 = |hi: u32, lo: u32| (u64::from(hi) << 32) | u64::from(lo);
    Ok(TargetIdentity::Existing(FileIdentity {
        size: to_u64(info.file_size_high, info.file_size_low),
        volume_serial: info.volume_serial_number,
        file_index: to_u64(info.file_index_high, info.file_index_low),
        file_id_128,
        created: to_u64(
            info.creation_time.high_date_time,
            info.creation_time.low_date_time,
        ),
        modified: to_u64(
            info.last_write_time.high_date_time,
            info.last_write_time.low_date_time,
        ),
        attributes: info.file_attributes,
    }))
}

#[cfg(not(windows))]
fn inspect_target(path: &Path) -> Result<TargetIdentity, DesktopError> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(TargetIdentity::Missing)
        }
        Err(error) => return Err(io_error("inspect export target", error)),
    };
    if !metadata.is_file() {
        return Err(invalid("export target must be a regular file"));
    }
    let identity = FileIdentity::read(&metadata)
        .map_err(|error| io_error("read export target metadata", error))?;
    Ok(TargetIdentity::Existing(identity))
}

impl Output {
    pub(super) fn new(target: Target, base_name: &str, id: &str) -> Self {
        let extension = extension(target.format);
        let partial_suffix = format!(".{id}.partial.{extension}");
        // Leave room for the UUID and suffix in a Windows filename component.
        let mut budget = 254 - partial_suffix.len();
        let prefix: String = base_name
            .chars()
            .take_while(|c| {
                if c.len_utf16() > budget {
                    return false;
                }
                budget -= c.len_utf16();
                true
            })
            .collect();
        let partial = target
            .path
            .with_file_name(format!(".{prefix}{partial_suffix}"));
        let backup = target
            .path
            .with_file_name(format!(".{prefix}.{id}.backup.{extension}"));
        let rollback_capture = target
            .path
            .with_file_name(format!(".{prefix}.{id}.rollback.{extension}"));
        Self {
            target,
            partial,
            backup,
            rollback_capture,
            partial_created: false,
            rollback_capture_owned: false,
            rollback_capture_retained: false,
            backup_action: None,
            committed: false,
        }
    }

    pub(super) fn create_partial(&mut self) -> io::Result<fs::File> {
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&self.partial)?;
        self.partial_created = true;
        Ok(file)
    }

    pub(super) fn commit(&mut self, files: &dyn ExportFileOps) -> Result<(), DesktopError> {
        self.target.verify("commit")?;
        let partial_identity = inspect_target(&self.partial)?;
        if partial_identity == TargetIdentity::Missing {
            return Err(DesktopError::new(
                DesktopErrorCode::Io,
                "partial export file is missing",
            ));
        }
        if self.target.identity == TargetIdentity::Missing {
            if let Err(error) = files.move_without_replacing(&self.partial, &self.target.path) {
                let target_appeared = matches!(
                    inspect_target(&self.target.path),
                    Ok(TargetIdentity::Existing(_))
                        | Err(DesktopError {
                            code: DesktopErrorCode::InvalidRequest,
                            ..
                        })
                );
                return Err(
                    if target_appeared || error.kind() == io::ErrorKind::AlreadyExists {
                        self.target.changed("commit")
                    } else {
                        io_error("publish export artifact", error)
                    },
                );
            }
            self.committed = true;
            self.partial_created = false;
            return Ok(());
        }

        if let Err(error) =
            files.replace_existing(&self.target.path, &self.partial, Some(&self.backup))
        {
            // Documented Win32 ReplaceFileW failures (e.g. ERROR_UNABLE_TO_MOVE_REPLACEMENT_2 / 1177)
            // can leave the original file moved under `self.backup` with `self.target.path` absent.
            // Always re-probe actual filesystem state so recoverable files remain tracked.
            self.partial_created =
                !matches!(inspect_target(&self.partial), Ok(TargetIdentity::Missing));
            let backup_exists =
                !matches!(inspect_target(&self.backup), Ok(TargetIdentity::Missing));
            if backup_exists {
                self.backup_action = Some(BackupAction::Restore {
                    published_identity: partial_identity,
                });
                let _ = self.clean_backup(files);
                return Err(io_error("publish export artifact", error));
            }
            self.target.verify("commit")?;
            return Err(io_error("publish export artifact", error));
        }
        self.partial_created = false;
        // Verify the exact file displaced into backup matches the confirmed target;
        // another process could have swapped the target between verify() and replace_existing().
        if inspect_target(&self.backup).as_ref() != Ok(&self.target.identity) {
            self.backup_action = Some(BackupAction::Restore {
                published_identity: partial_identity,
            });
            // If restoring fails (e.g. a third file replaced target), retain backup for cleanup retry.
            let _ = self.clean_backup(files);
            return Err(self.target.changed("commit"));
        }
        self.committed = true;
        self.backup_action = Some(BackupAction::Remove);
        Ok(())
    }

    pub(super) fn clean_backup(&mut self, files: &dyn ExportFileOps) -> io::Result<()> {
        if self.rollback_capture_owned {
            remove_owned_file(files, &self.rollback_capture)?;
            self.rollback_capture_owned = false;
        }
        match self.backup_action.clone() {
            Some(BackupAction::Restore { published_identity }) => {
                match inspect_target(&self.target.path) {
                    Ok(TargetIdentity::Missing) => {
                        files.move_without_replacing(&self.backup, &self.target.path)?;
                        self.backup_action = None;
                    }
                    Ok(TargetIdentity::Existing(current))
                        if matches!(
                            &published_identity,
                            TargetIdentity::Existing(expected)
                                if current.same_file_object(expected)
                        ) =>
                    {
                        // Capture whatever `replace_existing` displaces into `self.rollback_capture`
                        // (dedicated path never auto-deleted as an owned partial) so a third party's
                        // file arriving between the identity check and `ReplaceFileW` is never discarded.
                        if let Err(error) = files.replace_existing(
                            &self.target.path,
                            &self.backup,
                            Some(&self.rollback_capture),
                        ) {
                            let captured = inspect_target(&self.rollback_capture);
                            if let Ok(TargetIdentity::Existing(displaced)) = captured {
                                let ours = matches!(
                                    &published_identity,
                                    TargetIdentity::Existing(expected)
                                        if displaced.same_file_object(expected)
                                );
                                if ours {
                                    self.rollback_capture_owned = true;
                                    let _ = remove_owned_file(files, &self.rollback_capture)
                                        .map(|()| self.rollback_capture_owned = false);
                                } else {
                                    // Error 1177 displaced a third-party file into rollback_capture;
                                    // try moving it back to target if target is now missing, else retain.
                                    if matches!(
                                        inspect_target(&self.target.path),
                                        Ok(TargetIdentity::Missing)
                                    ) && files
                                        .move_without_replacing(
                                            &self.rollback_capture,
                                            &self.target.path,
                                        )
                                        .is_ok()
                                    {
                                        return Err(io::Error::new(
                                            io::ErrorKind::AlreadyExists,
                                            "cannot restore displaced target over another file",
                                        ));
                                    }
                                    self.rollback_capture_retained = true;
                                    self.backup_action =
                                        Some(BackupAction::RestoreDisplacedThirdParty);
                                }
                            }
                            return Err(error);
                        }

                        let displaced_is_ours = matches!(
                            (inspect_target(&self.rollback_capture), &published_identity),
                            (
                                Ok(TargetIdentity::Existing(displaced)),
                                TargetIdentity::Existing(expected)
                            ) if displaced.same_file_object(expected)
                        );
                        if displaced_is_ours {
                            // `self.backup` is already restored onto `self.target.path`; clear
                            // `backup_action` BEFORE deleting the owned capture so a transient
                            // remove error never traps retry in `Restore`.
                            self.backup_action = None;
                            self.rollback_capture_owned = true;
                            remove_owned_file(files, &self.rollback_capture)?;
                            self.rollback_capture_owned = false;
                        } else {
                            // A third party replaced `target` in the race window before rollback.
                            // Swap the third party's file back onto `target` while keeping our
                            // displaced backup intact. If the undo-swap fails, retain
                            // `rollback_capture` under `RestoreDisplacedThirdParty` (NEVER delete it).
                            self.rollback_capture_retained = !matches!(
                                inspect_target(&self.rollback_capture),
                                Ok(TargetIdentity::Missing)
                            );
                            if self.rollback_capture_retained {
                                if files
                                    .replace_existing(
                                        &self.target.path,
                                        &self.rollback_capture,
                                        Some(&self.backup),
                                    )
                                    .is_ok()
                                {
                                    self.rollback_capture_retained = false;
                                } else {
                                    self.backup_action =
                                        Some(BackupAction::RestoreDisplacedThirdParty);
                                }
                            }
                            return Err(io::Error::new(
                                io::ErrorKind::AlreadyExists,
                                "cannot restore displaced target over another file",
                            ));
                        }
                    }
                    Ok(TargetIdentity::Existing(_))
                    | Err(DesktopError {
                        code: DesktopErrorCode::InvalidRequest,
                        ..
                    }) => {
                        return Err(io::Error::new(
                            io::ErrorKind::AlreadyExists,
                            "cannot restore displaced target over another file",
                        ));
                    }
                    Err(error) => return Err(io::Error::other(error.message)),
                }
            }
            Some(BackupAction::RestoreDisplacedThirdParty) => {
                // Retry putting the displaced third-party file back onto `target` without ever
                // deleting it. Once restored, keep `self.backup` intact until the user clears target.
                if !matches!(
                    inspect_target(&self.rollback_capture),
                    Ok(TargetIdentity::Missing)
                ) {
                    if matches!(
                        inspect_target(&self.target.path),
                        Ok(TargetIdentity::Missing)
                    ) {
                        files.move_without_replacing(&self.rollback_capture, &self.target.path)?;
                    } else {
                        files.replace_existing(
                            &self.target.path,
                            &self.rollback_capture,
                            Some(&self.backup),
                        )?;
                    }
                    self.rollback_capture_retained = false;
                }
                if !matches!(inspect_target(&self.backup), Ok(TargetIdentity::Missing)) {
                    self.backup_action = Some(BackupAction::Restore {
                        published_identity: TargetIdentity::Missing,
                    });
                    return Err(io::Error::new(
                        io::ErrorKind::AlreadyExists,
                        "cannot restore displaced target over another file",
                    ));
                }
                self.backup_action = None;
            }
            Some(BackupAction::Remove) => {
                remove_owned_file(files, &self.backup)?;
                self.backup_action = None;
            }
            None => {}
        }
        Ok(())
    }
}

impl FileIdentity {
    fn same_file_object(&self, other: &Self) -> bool {
        #[cfg(windows)]
        {
            self.volume_serial == other.volume_serial
                && self.file_index == other.file_index
                && self.file_id_128 == other.file_id_128
        }
        #[cfg(unix)]
        {
            self.device == other.device && self.inode == other.inode
        }
    }
}

pub(super) fn remove_owned_file(files: &dyn ExportFileOps, path: &Path) -> io::Result<()> {
    match files.remove_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

#[cfg(windows)]
fn move_without_replacing(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    }
    // Destination paths are canonical absolute paths with a verbatim prefix,
    // and all moves stay within their selected directory.
    let from: Vec<u16> = from.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: both paths are null-terminated and the buffers live through the call.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(windows)]
fn replace_existing(target: &Path, replacement: &Path, backup: Option<&Path>) -> io::Result<()> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    const REPLACEFILE_IGNORE_MERGE_ERRORS: u32 = 0x0000_0002;
    const REPLACEFILE_IGNORE_ACL_ERRORS: u32 = 0x0000_0004;

    #[link(name = "kernel32")]
    extern "system" {
        fn ReplaceFileW(
            replaced_file_name: *const u16,
            replacement_file_name: *const u16,
            backup_file_name: *const u16,
            replace_flags: u32,
            exclude: *mut c_void,
            reserved: *mut c_void,
        ) -> i32;
    }

    let target_wide: Vec<u16> = target.as_os_str().encode_wide().chain([0]).collect();
    let replacement_wide: Vec<u16> = replacement.as_os_str().encode_wide().chain([0]).collect();
    let backup_wide: Option<Vec<u16>> =
        backup.map(|path| path.as_os_str().encode_wide().chain([0]).collect());
    let backup_ptr = backup_wide
        .as_ref()
        .map_or(std::ptr::null(), |buf| buf.as_ptr());

    // SAFETY: all non-null pointers refer to null-terminated UTF-16 buffers alive through the call.
    if unsafe {
        ReplaceFileW(
            target_wide.as_ptr(),
            replacement_wide.as_ptr(),
            backup_ptr,
            REPLACEFILE_IGNORE_MERGE_ERRORS | REPLACEFILE_IGNORE_ACL_ERRORS,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    } == 0
    {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn move_without_replacing(from: &Path, to: &Path) -> io::Result<()> {
    fs::hard_link(from, to)?;
    if let Err(error) = fs::remove_file(from) {
        let _ = fs::remove_file(to);
        return Err(error);
    }
    Ok(())
}

#[cfg(not(windows))]
fn replace_existing(target: &Path, replacement: &Path, backup: Option<&Path>) -> io::Result<()> {
    if let Some(backup) = backup {
        fs::hard_link(target, backup)?;
    }
    if let Err(error) = fs::rename(replacement, target) {
        if let Some(backup) = backup {
            let _ = fs::remove_file(backup);
        }
        return Err(error);
    }
    Ok(())
}

fn extension(format: ExportFormat) -> &'static str {
    match format {
        ExportFormat::Mp4 => "mp4",
        ExportFormat::Png => "png",
    }
}

pub(super) fn file_name(path: &Path) -> String {
    path.file_name().unwrap().to_string_lossy().into_owned()
}

pub(super) fn verify_png_chunks(mut png: &[u8]) -> Result<(), DesktopError> {
    const CRC_TABLE: [u32; 256] = {
        let mut table = [0; 256];
        let mut index = 0;
        while index < table.len() {
            let mut crc = index as u32;
            let mut bit = 0;
            while bit < 8 {
                crc = if crc & 1 == 0 {
                    crc >> 1
                } else {
                    (crc >> 1) ^ 0xedb88320
                };
                bit += 1;
            }
            table[index] = crc;
            index += 1;
        }
        table
    };

    // The contract validator already checked the signature and initial IHDR.
    png = &png[8..];
    let mut has_image_data = false;
    while png.len() >= 12 {
        let len = u32::from_be_bytes(png[..4].try_into().unwrap()) as usize;
        if len > png.len() - 12 {
            break;
        }
        let chunk_end = 8 + len;
        let (chunk, rest) = png.split_at(chunk_end + 4);
        let expected_crc = u32::from_be_bytes(chunk[chunk_end..].try_into().unwrap());
        let crc = chunk[4..chunk_end].iter().fold(!0u32, |crc, byte| {
            (crc >> 8) ^ CRC_TABLE[((crc as u8) ^ byte) as usize]
        });
        if !crc != expected_crc {
            return Err(invalid("invalid PNG chunk checksum"));
        }
        match &chunk[4..8] {
            b"IDAT" => has_image_data |= len != 0,
            b"IEND" if len == 0 && rest.is_empty() && has_image_data => return Ok(()),
            b"IEND" => break,
            _ => {}
        }
        png = rest;
    }
    Err(invalid(
        "PNG is missing image data or has invalid chunk boundaries",
    ))
}
