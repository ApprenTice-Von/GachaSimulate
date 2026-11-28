use std::{
    collections::VecDeque,
    io::{self, Read},
    path::Path,
    process::{Child, ChildStdin, Stdio},
    thread::{self, JoinHandle},
};

use gachasimulate_desktop_contract::{
    DesktopError, DesktopErrorCode, ExportFormat, EXPORT_FPS, EXPORT_FRAME_COUNT,
};

use crate::transport::{worker_command, STDERR_LIMIT};

use super::{bounded_tail, io_error, Task};

pub(super) struct Encoder {
    pub(super) child: Child,
    pub(super) stdin: Option<ChildStdin>,
    stderr: Option<JoinHandle<String>>,
}

impl Task {
    pub(super) fn start_encoder(
        &mut self,
        binary: &Path,
        width: u32,
        height: u32,
    ) -> Result<(), DesktopError> {
        let binary =
            std::path::absolute(binary).map_err(|error| io_error("resolve FFmpeg path", error))?;
        if !binary.is_file() {
            return Err(DesktopError::new(
                DesktopErrorCode::NotFound,
                "FFmpeg binary not found",
            ));
        }
        let output = self.output_mut(ExportFormat::Mp4);
        output
            .create_partial()
            .map_err(|error| io_error("reserve partial MP4", error))?;
        let mut child = worker_command(&binary)
            .args([
                "-hide_banner",
                "-loglevel",
                "warning",
                "-y",
                "-f",
                "rawvideo",
                "-pixel_format",
                "rgba",
                "-video_size",
                &format!("{width}x{height}"),
                "-framerate",
                &EXPORT_FPS.to_string(),
                "-i",
                "pipe:0",
                "-an",
                "-c:v",
                "libx264",
                "-crf",
                "18",
                "-pix_fmt",
                "yuv420p",
                "-frames:v",
                &EXPORT_FRAME_COUNT.to_string(),
            ])
            .arg(&output.partial)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| io_error("start FFmpeg", error))?;
        let stdin = child.stdin.take();
        let stderr = child.stderr.take().unwrap();
        let encoder = self.encoder.insert(Encoder {
            child,
            stdin,
            stderr: None,
        });
        encoder.stderr = Some(
            thread::Builder::new()
                .name("ffmpeg-stderr".into())
                .spawn(move || read_stderr_tail(stderr))
                .map_err(|error| io_error("start FFmpeg stderr reader", error))?,
        );
        Ok(())
    }
}

impl Encoder {
    pub(super) fn reap(&mut self) -> io::Result<()> {
        self.stdin.take();
        if self.child.try_wait()?.is_none() {
            if let Err(error) = self.child.kill() {
                if self.child.try_wait()?.is_none() {
                    return Err(error);
                }
            }
            self.child.wait()?;
        }
        Ok(())
    }

    pub(super) fn take_stderr(mut self) -> String {
        self.stderr
            .take()
            .and_then(|reader| reader.join().ok())
            .unwrap_or_default()
    }
}

fn read_stderr_tail(mut stderr: impl Read) -> String {
    let mut tail = VecDeque::with_capacity(STDERR_LIMIT);
    let mut chunk = [0; 8192];
    loop {
        match stderr.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let excess = (tail.len() + n).saturating_sub(STDERR_LIMIT);
                tail.drain(..excess);
                tail.extend(&chunk[..n]);
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    bounded_tail(String::from_utf8_lossy(tail.make_contiguous()).trim())
}
