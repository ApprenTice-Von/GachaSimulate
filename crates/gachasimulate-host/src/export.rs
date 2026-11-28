//! Desktop export lifecycle. The state lock serializes admission and commits,
//! while pipe writes borrow stdin without holding the lock.

mod encoder;
mod files;

use std::{
    fs,
    io::{self, Write},
    path::PathBuf,
    sync::{mpsc, Arc, Condvar, Mutex, MutexGuard},
    thread,
};

use gachasimulate_desktop_contract::{
    validate_png_dimensions, DesktopError, DesktopErrorCode, DesktopExportEvent, ExportArtifact,
    ExportCancelReason, ExportCancelRequest, ExportCleanupStatus, ExportDestinationSelection,
    ExportFormat, ExportFrameAck, ExportOverwriteConfirmation, ExportPreparationAccepted,
    ExportPreparationRequest, ExportPreparationStage, ExportSnapshotStage, ExportStage,
    ExportTaskProgress, ExportTaskSnapshot, ExportTaskStatus, ExportTerminalDetails,
    EXPORT_FRAME_COUNT, EXPORT_HEIGHT, EXPORT_PNG_FRAME, EXPORT_WIDTH,
};

use crate::{
    files::unique_id,
    transport::{PROCESS_POLL, STDERR_LIMIT},
    HostOpenTarget, HostOpener, ResultSessionHost,
};

use encoder::Encoder;
use files::{file_name, remove_owned_file, verify_png_chunks, Destination, Output, TargetIdentity};

pub use files::{ExportFileOps, RealExportFileOps};

pub type ExportEventSink = Arc<dyn Fn(DesktopExportEvent) + Send + Sync>;

pub struct ExportHostOptions {
    pub ffmpeg_binary_path: Option<PathBuf>,
    pub event_sink: Option<ExportEventSink>,
    pub opener: Option<HostOpener>,
    pub file_ops: Arc<dyn ExportFileOps>,
    pub width: u32,
    pub height: u32,
}

impl Default for ExportHostOptions {
    fn default() -> Self {
        Self {
            ffmpeg_binary_path: None,
            event_sink: None,
            opener: None,
            file_ops: Arc::new(RealExportFileOps),
            width: EXPORT_WIDTH,
            height: EXPORT_HEIGHT,
        }
    }
}

pub struct ExportHost {
    results: Arc<ResultSessionHost>,
    options: ExportHostOptions,
    frame_bytes: usize,
    state: Mutex<State>,
    changed: Condvar,
    events: Option<mpsc::Sender<DesktopExportEvent>>,
}

#[derive(Default)]
struct State {
    reservation: Option<Reservation>,
    task: Option<Task>,
    snapshot: ExportTaskSnapshot,
    recent_directory: Option<PathBuf>,
    cancelled_task_id: Option<String>,
    shutting_down: bool,
}

struct Reservation {
    id: String,
    request: ExportPreparationRequest,
    overwrite: Option<Destination>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Receiving,
    Finishing,
    Stopping,
    Blocked,
}

enum Outcome {
    Completed,
    Cancelled,
    Failed(DesktopError),
}

struct Task {
    id: String,
    directory: PathBuf,
    formats: Vec<ExportFormat>,
    outputs: Vec<Output>,
    encoder: Option<Encoder>,
    phase: Phase,
    writing: bool,
    frames_written: u32,
    png_written: bool,
    terminal_status: Option<ExportTaskStatus>,
}

impl ExportHost {
    pub fn new(
        results: Arc<ResultSessionHost>,
        mut options: ExportHostOptions,
    ) -> Result<Self, DesktopError> {
        let frame_bytes = (options.width as usize)
            .checked_mul(options.height as usize)
            .and_then(|pixels| pixels.checked_mul(4))
            .filter(|bytes| *bytes != 0)
            .ok_or_else(|| invalid("invalid export frame dimensions"))?;
        if !options.width.is_multiple_of(2) || !options.height.is_multiple_of(2) {
            return Err(invalid("yuv420p requires even export dimensions"));
        }
        let events = if let Some(sink) = options.event_sink.take() {
            let (sender, receiver) = mpsc::channel();
            thread::Builder::new()
                .name("export-events".into())
                .spawn(move || {
                    for event in receiver {
                        let _ =
                            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sink(event)));
                    }
                })
                .map_err(|error| io_error("start export event delivery", error))?;
            Some(sender)
        } else {
            None
        };
        Ok(Self {
            results,
            options,
            frame_bytes,
            state: Mutex::default(),
            changed: Condvar::new(),
            events,
        })
    }

    fn emit(&self, event: DesktopExportEvent) {
        if let Some(events) = &self.events {
            let _ = events.send(event);
        }
    }

    pub fn get_export_state(&self) -> ExportTaskSnapshot {
        self.state.lock().unwrap().snapshot.clone()
    }

    pub fn prepare_export(
        &self,
        request: ExportPreparationRequest,
    ) -> Result<ExportPreparationAccepted, DesktopError> {
        request.validate()?;
        let mut state = self.state.lock().unwrap();
        if state.shutting_down || state.reservation.is_some() || state.task.is_some() {
            return Err(conflict(
                "another export is active or export is shutting down",
            ));
        }
        if self.results.active_session_id().as_deref() != Some(&request.session_id) {
            return Err(conflict("result session is no longer active"));
        }
        let reservation_id = unique_id().map_err(|error| io_error("reserve export", error))?;
        state.reservation = Some(Reservation {
            id: reservation_id.clone(),
            request,
            overwrite: None,
        });
        state.snapshot.active_reservation_id = Some(reservation_id.clone());
        state.snapshot.status = ExportTaskStatus::Preparing;
        for stage in [
            ExportPreparationStage::BuildingSnapshot,
            ExportPreparationStage::AwaitingDestination,
        ] {
            state.snapshot.stage = Some(ExportSnapshotStage::Preparation(stage));
            self.emit(DesktopExportEvent::PreparationStatus {
                reservation_id: reservation_id.clone(),
                stage,
            });
        }
        self.emit(DesktopExportEvent::PreparationReady {
            reservation_id: reservation_id.clone(),
        });
        Ok(ExportPreparationAccepted { reservation_id })
    }

    pub fn check_destination_selection(&self, reservation_id: &str) -> Result<(), DesktopError> {
        let state = self.state.lock().unwrap();
        if state.reservation(reservation_id)?.overwrite.is_some() {
            return Err(conflict("export is awaiting overwrite confirmation"));
        }
        Ok(())
    }

    pub fn select_export_destination(
        &self,
        reservation_id: &str,
        directory: Option<PathBuf>,
    ) -> Result<ExportDestinationSelection, DesktopError> {
        let mut state = self.state.lock().unwrap();
        let reservation = state.reservation(reservation_id)?;
        if reservation.overwrite.is_some() {
            return Err(conflict("export is awaiting overwrite confirmation"));
        }
        let Some(directory) = directory else {
            self.cancel_reservation(&mut state, ExportCancelReason::DestinationReturned);
            return Ok(ExportDestinationSelection::Returned {});
        };
        let destination = match Destination::inspect(&reservation.request, &directory) {
            Ok(destination) => destination,
            Err(error) => return Err(self.fail_reservation(&mut state, error)),
        };
        let files = destination
            .targets
            .iter()
            .filter(|target| target.identity != TargetIdentity::Missing)
            .map(|target| file_name(&target.path))
            .collect::<Vec<_>>();
        if files.is_empty() {
            let task_id = self.start_task(state, destination)?;
            Ok(ExportDestinationSelection::Started { task_id })
        } else {
            state.reservation.as_mut().unwrap().overwrite = Some(destination);
            Ok(ExportDestinationSelection::OverwriteRequired { files })
        }
    }

    pub fn confirm_export_overwrite(
        &self,
        reservation_id: &str,
    ) -> Result<ExportOverwriteConfirmation, DesktopError> {
        let mut state = self.state.lock().unwrap();
        state.reservation(reservation_id)?;
        let destination = state
            .reservation
            .as_mut()
            .unwrap()
            .overwrite
            .take()
            .ok_or_else(|| conflict("export overwrite is not awaiting confirmation"))?;
        for target in &destination.targets {
            if let Err(error) = target.verify("overwrite confirmation") {
                return Err(self.fail_reservation(&mut state, error));
            }
        }
        let task_id = self.start_task(state, destination)?;
        Ok(ExportOverwriteConfirmation::Started { task_id })
    }

    fn start_task(
        &self,
        mut state: MutexGuard<'_, State>,
        destination: Destination,
    ) -> Result<String, DesktopError> {
        let task_id = unique_id()
            .map_err(|error| self.fail_reservation(&mut state, io_error("start export", error)))?;
        let reservation = state.reservation.as_ref().unwrap();
        let task = Task::new(task_id.clone(), &reservation.request, destination);
        // Install the task before opening any resources so startup failures use the
        // same cleanup and retry path as failures during rendering.
        state.task = Some(task);
        let task = state.task.as_mut().unwrap();
        let encoder =
            self.options.ffmpeg_binary_path.as_deref().ok_or_else(|| {
                DesktopError::new(DesktopErrorCode::NotFound, "FFmpeg is unavailable")
            });
        if task.formats.contains(&ExportFormat::Mp4) {
            let opened = encoder.and_then(|binary| {
                task.start_encoder(binary, self.options.width, self.options.height)
            });
            if let Err(error) = opened {
                let reservation = state.reservation.take().unwrap();
                state.snapshot.active_reservation_id = None;
                let mut outcome = Outcome::Failed(error);
                let cleanup = self.settle(state, &mut outcome, false);
                let Outcome::Failed(error) = outcome else {
                    unreachable!()
                };
                if cleanup.is_ok() {
                    self.emit(DesktopExportEvent::PreparationFailed {
                        reservation_id: reservation.id,
                        message: error.message.clone(),
                    });
                }
                return Err(error);
            }
        }
        let reservation = state.reservation.take().unwrap();
        state.snapshot.active_reservation_id = None;
        state.snapshot.active_task_id = Some(task_id.clone());
        state.snapshot.status = ExportTaskStatus::Running;
        self.emit(DesktopExportEvent::Started {
            reservation_id: reservation.id,
            task_id: task_id.clone(),
            formats: reservation.request.formats,
            base_name: reservation.request.base_name,
        });
        self.progress(
            &mut state,
            ExportStage::Preparing,
            ExportTaskProgress::default(),
        );
        Ok(task_id)
    }

    fn fail_reservation(&self, state: &mut State, error: DesktopError) -> DesktopError {
        let reservation = state.reservation.take().unwrap();
        state.clear_active(ExportTaskStatus::Failed);
        self.emit(DesktopExportEvent::PreparationFailed {
            reservation_id: reservation.id,
            message: error.message.clone(),
        });
        error
    }

    fn cancel_reservation(&self, state: &mut State, reason: ExportCancelReason) {
        let reservation = state.reservation.take().unwrap();
        state.clear_active(ExportTaskStatus::Cancelled);
        self.emit(DesktopExportEvent::PreparationCancelled {
            reservation_id: reservation.id,
            reason,
        });
    }

    pub fn video_frame_buffer_needed(&self, task_id: &str) -> Result<bool, DesktopError> {
        let mut state = self.state.lock().unwrap();
        Ok(state.task(task_id)?.formats.contains(&ExportFormat::Mp4))
    }

    pub fn can_release_video_buffer(&self, task_id: &str) -> bool {
        !self
            .state
            .lock()
            .unwrap()
            .task
            .as_ref()
            .is_some_and(|task| {
                task.id == task_id
                    && (task.writing || matches!(task.phase, Phase::Receiving | Phase::Finishing))
            })
    }

    pub fn push_video_frame(
        &self,
        task_id: &str,
        frame_index: u32,
        rgba: &[u8],
    ) -> Result<ExportFrameAck, DesktopError> {
        let mut stdin = {
            let mut state = self.state.lock().unwrap();
            let task = state.receiving(task_id)?;
            if !task.formats.contains(&ExportFormat::Mp4) {
                return Err(invalid("export does not request MP4"));
            }
            if frame_index != task.frames_written || frame_index >= EXPORT_FRAME_COUNT {
                return Err(invalid(format!(
                    "invalid video frame {frame_index}, expected {} of {EXPORT_FRAME_COUNT}",
                    task.frames_written
                )));
            }
            if rgba.len() != self.frame_bytes {
                return Err(invalid(format!(
                    "expected {} RGBA bytes, got {}",
                    self.frame_bytes,
                    rgba.len()
                )));
            }
            task.writing = true;
            task.encoder.as_mut().unwrap().stdin.take().unwrap()
        };

        // Keep the child handle in the task so cancel can kill FFmpeg while this
        // thread is blocked in write_all.
        let written = stdin.write_all(rgba);
        let mut state = self.state.lock().unwrap();
        let shutting_down = state.shutting_down;
        let task = state.task.as_mut().unwrap();
        task.writing = false;
        if shutting_down || task.phase != Phase::Receiving {
            drop(stdin);
            self.changed.notify_all();
            return Err(cancelled());
        }
        let encoder = task.encoder.as_mut().unwrap();
        encoder.stdin = Some(stdin);
        let written = written.and_then(|()| match encoder.child.try_wait()? {
            Some(status) if !status.success() || frame_index + 1 < EXPORT_FRAME_COUNT => {
                Err(io::Error::other(format!("FFmpeg exited with {status}")))
            }
            _ => Ok(()),
        });
        if let Err(error) = written {
            return Err(self.fail(
                state,
                io_error(&format!("write RGBA frame {frame_index}"), error),
            ));
        }
        task.frames_written += 1;
        let progress = task.render_progress();
        self.progress(&mut state, ExportStage::Rendering, progress);
        Ok(ack(task_id, frame_index))
    }

    pub fn push_png(
        &self,
        task_id: &str,
        frame_index: u32,
        png_bytes: &[u8],
    ) -> Result<ExportFrameAck, DesktopError> {
        let mut state = self.state.lock().unwrap();
        let task = state.receiving(task_id)?;
        if !task.formats.contains(&ExportFormat::Png) {
            return Err(invalid("export does not request PNG"));
        }
        if frame_index != EXPORT_PNG_FRAME || task.png_written {
            return Err(invalid("expected one PNG for export frame 57"));
        }
        validate_png_dimensions(png_bytes, self.options.width, self.options.height)?;
        verify_png_chunks(png_bytes)?;
        let output = task.output_mut(ExportFormat::Png);
        let written = output.create_partial().and_then(|mut file| {
            file.write_all(png_bytes)?;
            file.sync_all()
        });
        if let Err(error) = written {
            return Err(self.fail(state, io_error("write partial PNG", error)));
        }
        task.png_written = true;
        let progress = task.render_progress();
        self.progress(&mut state, ExportStage::Rendering, progress);
        Ok(ack(task_id, frame_index))
    }

    pub fn finish_frames(&self, task_id: &str) -> Result<(), DesktopError> {
        let mut state = self.state.lock().unwrap();
        let task = state.receiving(task_id)?;
        if (task.formats.contains(&ExportFormat::Mp4) && task.frames_written != EXPORT_FRAME_COUNT)
            || (task.formats.contains(&ExportFormat::Png) && !task.png_written)
        {
            return Err(invalid("export is still missing required frames"));
        }
        task.phase = Phase::Finishing;
        let formats: Vec<_> = task
            .outputs
            .iter()
            .map(|output| output.target.format)
            .collect();
        if let Some(encoder) = &mut task.encoder {
            encoder.stdin.take();
            loop {
                let task = state.finishing(task_id)?;
                match task.encoder.as_mut().unwrap().child.try_wait() {
                    Ok(Some(status)) if status.success() => break,
                    Ok(Some(status)) => {
                        let error = DesktopError::new(
                            DesktopErrorCode::Io,
                            format!("FFmpeg exited with {status}"),
                        );
                        return Err(self.fail(state, error));
                    }
                    Ok(None) => state = self.changed.wait_timeout(state, PROCESS_POLL).unwrap().0,
                    Err(error) => return Err(self.fail(state, io_error("wait for FFmpeg", error))),
                }
            }
            let partial = &state
                .finishing(task_id)?
                .output_mut(ExportFormat::Mp4)
                .partial;
            match fs::symlink_metadata(partial) {
                Ok(metadata) if metadata.is_file() && metadata.len() > 0 => {}
                Ok(_) => {
                    return Err(self.fail(
                        state,
                        DesktopError::new(
                            DesktopErrorCode::Io,
                            "FFmpeg produced an empty or invalid partial MP4",
                        ),
                    ))
                }
                Err(error) => return Err(self.fail(state, io_error("inspect partial MP4", error))),
            }
        }

        let artifact_total = formats.len();
        let mut progress = ExportTaskProgress {
            committed: Some(0),
            artifact_total: Some(artifact_total as u32),
            ..ExportTaskProgress::default()
        };
        self.progress(&mut state, ExportStage::Finalizing, progress.clone());
        let mut failures = Vec::new();
        for (index, format) in formats.into_iter().enumerate() {
            let task = state.finishing(task_id)?;
            if let Err(error) = task
                .output_mut(format)
                .commit(self.options.file_ops.as_ref())
            {
                failures.push(error);
            }
            progress.format = Some(format);
            progress.committed = Some(
                task.outputs
                    .iter()
                    .filter(|output| output.committed)
                    .count() as u32,
            );
            self.progress(&mut state, ExportStage::Finalizing, progress.clone());
            // Let cancellation run between artifacts. Settle the terminal event
            // under the same lock as the last commit.
            if index + 1 < artifact_total {
                drop(state);
                state = self.state.lock().unwrap();
            }
        }

        if failures.is_empty() {
            // The artifacts are already saved even if removing a backup fails.
            let _ = self.settle(state, &mut Outcome::Completed, true);
            Ok(())
        } else {
            let message = failures
                .iter()
                .map(|error| error.message.as_str())
                .collect::<Vec<_>>()
                .join("\n");
            Err(self.fail(state, DesktopError::new(failures[0].code, message)))
        }
    }

    pub fn fail_task(&self, task_id: &str, message: &str) -> Result<(), DesktopError> {
        self.terminate(
            task_id,
            Outcome::Failed(DesktopError::new(
                DesktopErrorCode::Io,
                bounded_tail(message),
            )),
        )
    }

    pub fn cancel_export(&self, request: ExportCancelRequest) -> Result<(), DesktopError> {
        match request {
            ExportCancelRequest::Reservation {
                reservation_id,
                reason,
            } => {
                let mut state = self.state.lock().unwrap();
                if state
                    .reservation
                    .as_ref()
                    .is_some_and(|reservation| reservation.id == reservation_id)
                {
                    self.cancel_reservation(&mut state, reason);
                }
                Ok(())
            }
            ExportCancelRequest::Task { task_id } => self.terminate(&task_id, Outcome::Cancelled),
        }
    }

    fn terminate(&self, task_id: &str, mut outcome: Outcome) -> Result<(), DesktopError> {
        let mut state = self.state.lock().unwrap();
        while let Some(task) = state.task.as_ref().filter(|task| task.id == task_id) {
            match task.phase {
                Phase::Receiving | Phase::Finishing => {
                    return self.settle(state, &mut outcome, true);
                }
                Phase::Stopping => state = self.changed.wait(state).unwrap(),
                Phase::Blocked => return Err(cleanup_error("export cleanup is blocked")),
            }
        }
        Ok(())
    }

    fn fail(&self, state: MutexGuard<'_, State>, error: DesktopError) -> DesktopError {
        let mut outcome = Outcome::Failed(error);
        let _ = self.settle(state, &mut outcome, true);
        let Outcome::Failed(error) = outcome else {
            unreachable!()
        };
        error
    }

    fn settle(
        &self,
        mut state: MutexGuard<'_, State>,
        outcome: &mut Outcome,
        started: bool,
    ) -> Result<(), DesktopError> {
        let task = state.task.as_mut().unwrap();
        let task_id = task.id.clone();
        task.phase = Phase::Stopping;
        if matches!(outcome, Outcome::Cancelled) {
            state.snapshot.status = ExportTaskStatus::Cancelling;
            self.emit(DesktopExportEvent::Cancelling {
                task_id: task_id.clone(),
            });
        }
        let (mut state, stderr, cleanup) = self.cleanup(state);
        let task = state.task.as_ref().unwrap();
        let saved = task.saved();
        let failed = task
            .formats
            .iter()
            .copied()
            .filter(|format| !saved.iter().any(|artifact| artifact.format == *format))
            .collect();
        let residual_files = task.residual_files();
        if let Outcome::Failed(error) = outcome {
            if !stderr.is_empty() {
                error.message.push('\n');
                error.message.push_str(&stderr);
            }
            error.message = task.redact_paths(&error.message);
        }
        let cleanup_message = cleanup.as_ref().err().map(|error| error.message.clone());
        let details = ExportTerminalDetails {
            task_id: task_id.clone(),
            saved,
            failed,
            cleanup_status: if cleanup.is_ok() {
                ExportCleanupStatus::Clean
            } else {
                ExportCleanupStatus::Blocked
            },
            residual_files: residual_files.clone(),
            cleanup_message,
        };
        let directory = task.directory.clone();
        if !details.saved.is_empty() {
            state.snapshot.recent_openable_task_id = Some(task_id.clone());
            state.recent_directory = Some(directory);
        }
        let (status, event) = match outcome {
            Outcome::Completed => (
                ExportTaskStatus::Completed,
                DesktopExportEvent::Completed(details),
            ),
            Outcome::Cancelled => {
                state.cancelled_task_id = Some(task_id.clone());
                (
                    ExportTaskStatus::Cancelled,
                    DesktopExportEvent::Cancelled(details),
                )
            }
            Outcome::Failed(error) => (
                ExportTaskStatus::Failed,
                DesktopExportEvent::Failed {
                    message: error.message.clone(),
                    details,
                },
            ),
        };
        if cleanup.is_ok() {
            state.task = None;
            state.clear_active(status);
        } else {
            let task = state.task.as_mut().unwrap();
            task.phase = Phase::Blocked;
            task.terminal_status = Some(status);
            state.snapshot.active_task_id = Some(task_id);
            state.snapshot.status = ExportTaskStatus::CleanupBlocked;
            state.snapshot.cleanup_blocked = true;
            state.snapshot.residual_files = residual_files;
        }
        if started || cleanup.is_err() {
            self.emit(event);
        }
        self.changed.notify_all();
        cleanup
    }

    fn cleanup<'a>(
        &self,
        mut state: MutexGuard<'a, State>,
    ) -> (MutexGuard<'a, State>, String, Result<(), DesktopError>) {
        let task = state.task.as_mut().unwrap();
        if let Some(encoder) = &mut task.encoder {
            if let Err(error) = encoder.reap() {
                return (
                    state,
                    String::new(),
                    Err(cleanup_error(format!("stop FFmpeg: {error}"))),
                );
            }
        }
        while state.task.as_ref().unwrap().writing {
            state = self.changed.wait(state).unwrap();
        }
        let task = state.task.as_mut().unwrap();
        let stderr = task
            .encoder
            .take()
            .map_or_else(String::new, Encoder::take_stderr);
        let cleanup = task.cleanup_files(self.options.file_ops.as_ref());
        (state, stderr, cleanup)
    }

    pub fn retry_cleanup(&self, task_id: &str) -> Result<(), DesktopError> {
        let mut state = self.state.lock().unwrap();
        let task = state
            .task
            .as_mut()
            .filter(|task| task.id == task_id && task.phase == Phase::Blocked)
            .ok_or_else(|| conflict("export cleanup task is unavailable"))?;
        task.phase = Phase::Stopping;
        self.emit(DesktopExportEvent::CleanupRetrying {
            task_id: task_id.into(),
        });
        let (mut state, _, cleanup) = self.cleanup(state);
        let task = state.task.as_mut().unwrap();
        match &cleanup {
            Ok(()) => {
                let status = task.terminal_status.unwrap();
                state.task = None;
                state.clear_active(status);
                self.emit(DesktopExportEvent::CleanupCompleted {
                    task_id: task_id.into(),
                });
            }
            Err(error) => {
                task.phase = Phase::Blocked;
                let residual_files = task.residual_files();
                state.snapshot.residual_files = residual_files.clone();
                self.emit(DesktopExportEvent::CleanupFailed {
                    task_id: task_id.into(),
                    message: error.message.clone(),
                    residual_files,
                });
            }
        }
        self.changed.notify_all();
        cleanup
    }

    pub fn open_export_directory(&self, task_id: &str) -> Result<(), DesktopError> {
        let directory = {
            let state = self.state.lock().unwrap();
            if state.snapshot.recent_openable_task_id.as_deref() != Some(task_id) {
                return Err(conflict("export directory authorization is unavailable"));
            }
            state.recent_directory.clone().unwrap()
        };
        let opener = self
            .options
            .opener
            .as_ref()
            .ok_or_else(DesktopError::not_implemented)?;
        opener(HostOpenTarget::Directory(directory))
    }

    pub(crate) fn begin_shutdown(&self) {
        self.state.lock().unwrap().shutting_down = true;
        self.changed.notify_all();
    }

    pub(crate) fn authorize_blocked_exit(&self, task_id: &str) -> Result<(), DesktopError> {
        let mut state = self.state.lock().unwrap();
        if !state.snapshot.cleanup_blocked
            || state.snapshot.active_task_id.as_deref() != Some(task_id)
        {
            return Err(conflict("export cleanup task is unavailable"));
        }
        state.shutting_down = true;
        Ok(())
    }

    pub(crate) fn finish_shutdown(&self, allow_blocked: Option<&str>) -> Result<(), DesktopError> {
        let (task_id, blocked) = {
            let mut state = self.state.lock().unwrap();
            if state.reservation.is_some() {
                self.cancel_reservation(&mut state, ExportCancelReason::Cancelled);
            }
            (
                state.snapshot.active_task_id.clone(),
                state.snapshot.cleanup_blocked,
            )
        };
        if let Some(task_id) = task_id {
            if blocked {
                if allow_blocked != Some(task_id.as_str()) {
                    match self.retry_cleanup(&task_id) {
                        Err(error) if error.code == DesktopErrorCode::Conflict => {
                            self.terminate(&task_id, Outcome::Cancelled)?;
                        }
                        result => result?,
                    }
                }
            } else {
                self.terminate(&task_id, Outcome::Cancelled)?;
            }
        }
        let mut state = self.state.lock().unwrap();
        state.recent_directory = None;
        state.snapshot.recent_openable_task_id = None;
        Ok(())
    }

    pub(crate) fn resume_after_shutdown_error(&self) {
        self.state.lock().unwrap().shutting_down = false;
    }

    fn progress(&self, state: &mut State, stage: ExportStage, progress: ExportTaskProgress) {
        state.snapshot.stage = Some(ExportSnapshotStage::Task(stage));
        state.snapshot.progress = Some(progress.clone());
        self.emit(DesktopExportEvent::Progress {
            task_id: state.task.as_ref().unwrap().id.clone(),
            stage,
            completed: progress.completed,
            total: progress.total,
            png_written: progress.png_written,
            format: progress.format,
            committed: progress.committed,
            artifact_total: progress.artifact_total,
        });
    }
}

impl State {
    fn clear_active(&mut self, status: ExportTaskStatus) {
        self.snapshot.active_reservation_id = None;
        self.snapshot.active_task_id = None;
        self.snapshot.status = status;
        self.snapshot.stage = None;
        self.snapshot.progress = None;
        self.snapshot.cleanup_blocked = false;
        self.snapshot.residual_files.clear();
    }

    fn reservation(&self, id: &str) -> Result<&Reservation, DesktopError> {
        if self.shutting_down {
            return Err(conflict("export is shutting down"));
        }
        self.reservation
            .as_ref()
            .filter(|reservation| reservation.id == id)
            .ok_or_else(|| conflict("export reservation is not ready for a destination"))
    }

    fn task(&mut self, id: &str) -> Result<&mut Task, DesktopError> {
        if self.shutting_down {
            return Err(cancelled());
        }
        match self.task.as_mut().filter(|task| task.id == id) {
            Some(task) if task.phase == Phase::Stopping || task.phase == Phase::Blocked => {
                Err(cancelled())
            }
            Some(task) => Ok(task),
            None if self.cancelled_task_id.as_deref() == Some(id) => Err(cancelled()),
            None => Err(DesktopError::new(
                DesktopErrorCode::NotFound,
                "export task is unavailable",
            )),
        }
    }

    fn receiving(&mut self, id: &str) -> Result<&mut Task, DesktopError> {
        let task = self.task(id)?;
        if task.phase != Phase::Receiving || task.writing {
            return Err(conflict(
                "another export frame or finalization is in flight",
            ));
        }
        Ok(task)
    }

    fn finishing(&mut self, id: &str) -> Result<&mut Task, DesktopError> {
        let task = self.task(id)?;
        if task.phase != Phase::Finishing {
            return Err(conflict("export is not finalizing"));
        }
        Ok(task)
    }
}

impl Task {
    fn new(id: String, request: &ExportPreparationRequest, mut destination: Destination) -> Self {
        destination
            .targets
            .sort_by_key(|target| target.format == ExportFormat::Mp4);
        let outputs = destination
            .targets
            .into_iter()
            .map(|target| Output::new(target, &request.base_name, &id))
            .collect();
        Self {
            id,
            directory: destination.directory,
            formats: request.formats.clone(),
            outputs,
            encoder: None,
            phase: Phase::Receiving,
            writing: false,
            frames_written: 0,
            png_written: false,
            terminal_status: None,
        }
    }

    fn output_mut(&mut self, format: ExportFormat) -> &mut Output {
        self.outputs
            .iter_mut()
            .find(|output| output.target.format == format)
            .unwrap()
    }

    fn render_progress(&self) -> ExportTaskProgress {
        let video = self.formats.contains(&ExportFormat::Mp4);
        ExportTaskProgress {
            completed: video.then_some(self.frames_written),
            total: video.then_some(EXPORT_FRAME_COUNT),
            png_written: self.png_written.then_some(true),
            ..ExportTaskProgress::default()
        }
    }

    fn saved(&self) -> Vec<ExportArtifact> {
        self.outputs
            .iter()
            .filter(|output| output.committed)
            .map(|output| ExportArtifact {
                format: output.target.format,
                file_name: file_name(&output.target.path),
            })
            .collect()
    }

    fn residual_files(&self) -> Vec<String> {
        self.outputs
            .iter()
            .flat_map(|output| {
                [
                    output.partial_created.then_some(&output.partial),
                    (output.rollback_capture_owned || output.rollback_capture_retained)
                        .then_some(&output.rollback_capture),
                    output
                        .backup_action
                        .as_ref()
                        .and_then(|action| match action {
                            files::BackupAction::RestoreDisplacedThirdParty => {
                                output.backup.exists().then_some(&output.backup)
                            }
                            _ => Some(&output.backup),
                        }),
                ]
                .into_iter()
                .flatten()
                .map(|path| file_name(path))
            })
            .collect()
    }

    fn cleanup_files(&mut self, files: &dyn ExportFileOps) -> Result<(), DesktopError> {
        let mut errors = Vec::new();
        for output in &mut self.outputs {
            if output.partial_created {
                match remove_owned_file(files, &output.partial) {
                    Ok(()) => output.partial_created = false,
                    Err(error) => errors.push(format!("{}: {error}", file_name(&output.partial))),
                }
            }
            if let Err(error) = output.clean_backup(files) {
                errors.push(format!("{}: {error}", file_name(&output.backup)));
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(cleanup_error(self.redact_paths(&errors.join("\n"))))
        }
    }

    fn redact_paths(&self, message: &str) -> String {
        let directory = self.directory.to_string_lossy();
        let mut redacted = message.to_owned();
        for output in &self.outputs {
            for path in [
                &output.target.path,
                &output.partial,
                &output.backup,
                &output.rollback_capture,
            ] {
                redacted = redacted.replace(path.to_string_lossy().as_ref(), &file_name(path));
            }
        }
        redacted.replace(directory.as_ref(), "selected directory")
    }
}

impl Drop for ExportHost {
    fn drop(&mut self) {
        self.begin_shutdown();
        let _ = self.finish_shutdown(None);
    }
}

fn bounded_tail(value: &str) -> String {
    value[value.ceil_char_boundary(value.len().saturating_sub(STDERR_LIMIT))..].to_owned()
}

fn ack(task_id: &str, frame_index: u32) -> ExportFrameAck {
    ExportFrameAck {
        task_id: task_id.into(),
        frame_index,
        accepted: true,
    }
}

fn invalid(message: impl Into<String>) -> DesktopError {
    DesktopError::new(DesktopErrorCode::InvalidRequest, message)
}

fn conflict(message: impl Into<String>) -> DesktopError {
    DesktopError::new(DesktopErrorCode::Conflict, message)
}

fn cancelled() -> DesktopError {
    DesktopError::new(
        DesktopErrorCode::Cancelled,
        "export task is no longer receiving frames",
    )
}

fn cleanup_error(message: impl Into<String>) -> DesktopError {
    DesktopError::new(DesktopErrorCode::CleanupBlocked, message)
}

fn io_error(operation: &str, error: io::Error) -> DesktopError {
    DesktopError::new(DesktopErrorCode::Io, format!("{operation}: {error}"))
}
