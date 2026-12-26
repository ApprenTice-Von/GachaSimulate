use std::{
    fs::{self, OpenOptions},
    io,
    path::{Path, PathBuf},
};

use gachasimulate_desktop_contract::{DesktopError, ExportDestinationRequest, ExportFormat};

use super::{invalid, io_error};

pub(super) struct Destination {
    pub(super) directory: PathBuf,
    pub(super) targets: Vec<Target>,
}

pub(super) struct Target {
    pub(super) format: ExportFormat,
    pub(super) path: PathBuf,
    pub(super) exists: bool,
}

pub(super) struct Output {
    pub(super) target: Target,
    pub(super) partial: PathBuf,
    pub(super) partial_created: bool,
    pub(super) committed: bool,
}

impl Destination {
    pub(super) fn inspect(
        request: &ExportDestinationRequest,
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
            let exists = inspect_target(&path)?;
            targets.push(Target {
                format,
                path,
                exists,
            });
        }
        Ok(Self { directory, targets })
    }
}

fn inspect_target(path: &Path) -> Result<bool, DesktopError> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(true),
        Ok(_) => Err(invalid("export target must be a regular file")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(io_error("inspect export target", error)),
    }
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
        Self {
            target,
            partial,
            partial_created: false,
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

    pub(super) fn commit(&mut self) -> Result<(), DesktopError> {
        replace_file(&self.partial, &self.target.path)
            .map_err(|error| io_error("publish export artifact", error))?;
        self.committed = true;
        self.partial_created = false;
        Ok(())
    }
}

pub(super) fn remove_partial_file(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

#[cfg(windows)]
fn replace_file(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    const MOVEFILE_REPLACE_EXISTING: u32 = 0x0000_0001;

    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    }

    let from: Vec<u16> = from.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: both paths are null-terminated UTF-16 buffers alive through the FFI call.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_REPLACE_EXISTING) } == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn replace_file(from: &Path, to: &Path) -> io::Result<()> {
    fs::rename(from, to)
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
