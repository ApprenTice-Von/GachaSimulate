use std::{
    fs, io,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver},
        Arc, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};

use gachasimulate_desktop_contract::{
    ConfigSnapshotProvider, ConfigSource, ConfirmResultSessionRequest, DesktopError,
    DesktopErrorCode, DesktopExportEvent, ExportArtifact, ExportCancelReason, ExportCancelRequest,
    ExportCleanupStatus, ExportDestinationSelection, ExportFormat, ExportOverwriteConfirmation,
    ExportPreparationRequest, ExportPreparationStage, ExportTaskStatus, ExportTerminalDetails,
    ResolvedConfigSnapshot, EXPORT_FPS, EXPORT_FRAME_COUNT, EXPORT_HEIGHT, EXPORT_PNG_FRAME,
    EXPORT_RAW_FRAME_BYTES, EXPORT_WIDTH,
};
use gachasimulate_host::{
    export::{ExportFileOps, ExportHost, ExportHostOptions, RealExportFileOps},
    DesktopHost, HostConfig, HostOpenTarget,
};
use tempfile::{tempdir, TempDir};

const TIMEOUT: Duration = Duration::from_secs(10);
const PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 64, 0, 0, 0, 64, 1, 0,
    0, 0, 0, 130, 18, 76, 115, 0, 0, 0, 15, 73, 68, 65, 84, 120, 156, 99, 96, 24, 5, 163, 128, 124,
    0, 0, 2, 64, 0, 1, 89, 54, 161, 3, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

struct UnusedConfigs;

impl ConfigSnapshotProvider for UnusedConfigs {
    fn resolve_snapshot(
        &self,
        _: ConfigSource,
        _: &str,
    ) -> Result<ResolvedConfigSnapshot, DesktopError> {
        unreachable!("export uses the confirmed result session")
    }
}

struct TestHost {
    desktop: DesktopHost,
    root: TempDir,
    directory: PathBuf,
    session_id: String,
    events: Receiver<DesktopExportEvent>,
    opened: Receiver<HostOpenTarget>,
    opener: gachasimulate_host::HostOpener,
}

impl TestHost {
    fn new(encoder: Option<&Path>, confirm: bool) -> Self {
        let root = tempdir().unwrap();
        let directory = root.path().join("exports");
        fs::create_dir(&directory).unwrap();
        let mut config = HostConfig::new(
            root.path().join("results"),
            env!("CARGO_BIN_EXE_gachasimulate-worker"),
            Arc::new(|_| {}),
        );
        config.ffmpeg_binary_path = encoder.map(Path::to_owned);
        let (sender, events) = mpsc::channel();
        config.export_event_sink = Some(Arc::new(move |event| {
            let _ = sender.send(event);
        }));
        let (sender, opened) = mpsc::channel();
        let opener: gachasimulate_host::HostOpener = Arc::new(move |target| {
            sender.send(target).unwrap();
            Ok(())
        });
        config.opener = Some(opener.clone());
        let desktop = DesktopHost::new(config, Arc::new(UnusedConfigs)).unwrap();
        let gsr = root.path().join("sample.gsr");
        fs::write(
            &gsr,
            include_bytes!("../../gachasimulate-gsr/fixtures/known-results.gsr"),
        )
        .unwrap();
        let candidate = desktop
            .results
            .select_gsr_result(Some(&gsr))
            .unwrap()
            .unwrap();
        let host = Self {
            desktop,
            root,
            directory,
            session_id: candidate.session_id,
            events,
            opened,
            opener,
        };
        if confirm {
            host.confirm();
        }
        host
    }

    fn confirm(&self) {
        let confirmed = self
            .desktop
            .results
            .confirm_result_session(ConfirmResultSessionRequest {
                session_id: self.session_id.clone(),
            })
            .unwrap();
        assert!(confirmed.confirmed);
    }

    fn small_export(
        &self,
        encoder: Option<&Path>,
        file_ops: Arc<dyn ExportFileOps>,
    ) -> (ExportHost, Receiver<DesktopExportEvent>) {
        let (send, receive) = mpsc::channel();
        let export = ExportHost::new(
            self.desktop.results.clone(),
            ExportHostOptions {
                width: 64,
                height: 64,
                ffmpeg_binary_path: encoder.map(Path::to_owned),
                event_sink: Some(Arc::new(move |event| {
                    let _ = send.send(event);
                })),
                file_ops,
                opener: Some(self.opener.clone()),
            },
        )
        .unwrap();
        (export, receive)
    }

    fn reserve(&self, export: &ExportHost, formats: Vec<ExportFormat>) -> String {
        export
            .prepare_export(ExportPreparationRequest {
                session_id: self.session_id.clone(),
                formats,
                base_name: "result".into(),
            })
            .unwrap()
            .reservation_id
    }

    fn select(&self, export: &ExportHost, reservation_id: &str) -> ExportDestinationSelection {
        export
            .select_export_destination(reservation_id, Some(self.directory.clone()))
            .unwrap()
    }

    fn start(&self, export: &ExportHost, formats: Vec<ExportFormat>) -> String {
        let reservation_id = self.reserve(export, formats);
        let ExportDestinationSelection::Started { task_id } = self.select(export, &reservation_id)
        else {
            panic!("expected a new task");
        };
        task_id
    }

    fn overwrite(&self, export: &ExportHost, formats: Vec<ExportFormat>, files: &[&str]) -> String {
        let reservation_id = self.reserve(export, formats);
        assert_eq!(
            self.select(export, &reservation_id),
            ExportDestinationSelection::OverwriteRequired {
                files: files.iter().map(|name| (*name).into()).collect(),
            }
        );
        let ExportOverwriteConfirmation::Started { task_id } =
            export.confirm_export_overwrite(&reservation_id).unwrap();
        task_id
    }

    fn read(&self, name: &str) -> Vec<u8> {
        fs::read(self.directory.join(name)).unwrap()
    }

    fn write(&self, name: &str, bytes: &[u8]) {
        fs::write(self.directory.join(name), bytes).unwrap();
    }

    fn mode(&self, mode: &str) {
        self.write("mode", mode.as_bytes());
    }

    fn temps(&self) -> Vec<PathBuf> {
        fs::read_dir(&self.directory)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.file_name().unwrap().to_string_lossy().starts_with('.'))
            .collect()
    }
}

fn event(
    events: &Receiver<DesktopExportEvent>,
    mut matches: impl FnMut(&DesktopExportEvent) -> bool,
) -> DesktopExportEvent {
    let deadline = Instant::now() + TIMEOUT;
    loop {
        let event = events
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap();
        if matches(&event) {
            return event;
        }
    }
}

fn terminal(events: &Receiver<DesktopExportEvent>) -> DesktopExportEvent {
    event(events, |event| {
        matches!(
            event,
            DesktopExportEvent::Completed(_)
                | DesktopExportEvent::Failed { .. }
                | DesktopExportEvent::Cancelled(_)
        )
    })
}

fn details(event: DesktopExportEvent) -> ExportTerminalDetails {
    match event {
        DesktopExportEvent::Completed(details)
        | DesktopExportEvent::Cancelled(details)
        | DesktopExportEvent::Failed { details, .. } => details,
        other => panic!("expected a terminal event, got {other:?}"),
    }
}

fn cancel(export: &ExportHost, task: &str) -> Result<(), DesktopError> {
    export.cancel_export(ExportCancelRequest::Task {
        task_id: task.into(),
    })
}

fn wait_for(path: &Path) {
    let start = Instant::now();
    while !path.is_file() {
        assert!(start.elapsed() < TIMEOUT, "timed out waiting for {path:?}");
        thread::sleep(Duration::from_millis(5));
    }
}

fn encoder_double() -> &'static Path {
    static BINARY: OnceLock<(TempDir, PathBuf)> = OnceLock::new();
    let (_, binary) = BINARY.get_or_init(|| {
        let root = tempdir().unwrap();
        let binary = root
            .path()
            .join(format!("encoder{}", std::env::consts::EXE_SUFFIX));
        let source =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/export_encoder_double.rs");
        let rustc = std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
        let output = Command::new(rustc)
            .arg("--edition=2021")
            .arg(source)
            .arg("-o")
            .arg(&binary)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        (root, binary)
    });
    binary
}

fn bundled_ffmpeg() -> Option<(PathBuf, PathBuf)> {
    let explicit = std::env::var_os("GACHASIMULATE_FFMPEG_PATH");
    let ffmpeg = explicit.as_ref().map(PathBuf::from).unwrap_or_else(|| {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../build/ffmpeg/win32-x64/bin/ffmpeg.exe")
    });
    if explicit.is_none() && !ffmpeg.is_file() {
        eprintln!("bundled FFmpeg is absent; real encoding test requires the FFmpeg build or GACHASIMULATE_FFMPEG_PATH");
        return None;
    }
    assert!(ffmpeg.is_file(), "missing FFmpeg {ffmpeg:?}");
    let ffprobe = std::env::var_os("GACHASIMULATE_FFPROBE_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            ffmpeg.with_file_name(format!("ffprobe{}", std::env::consts::EXE_SUFFIX))
        });
    assert!(ffprobe.is_file(), "missing ffprobe {ffprobe:?}");
    Some((ffmpeg, ffprobe))
}

fn send_video(export: &ExportHost, task: &str, mut bytes: Vec<u8>) {
    for index in 0..EXPORT_FRAME_COUNT {
        // Give each frame a distinct intensity.
        bytes.fill((index * 4) as u8);
        let ack = export.push_video_frame(task, index, &bytes).unwrap();
        assert_eq!(
            (ack.task_id.as_str(), ack.frame_index, ack.accepted),
            (task, index, true)
        );
    }
}

fn assert_video(ffprobe: &Path, file: &Path, width: u32, height: u32) {
    let output = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-count_frames",
            "-show_entries",
            "stream=codec_name,pix_fmt,width,height,avg_frame_rate,nb_read_frames",
            "-of",
            "json",
        ])
        .arg(file)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let metadata: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    let stream = &metadata["streams"][0];
    assert_eq!(stream["codec_name"], "h264");
    assert_eq!(stream["pix_fmt"], "yuv420p");
    assert_eq!(stream["width"], width);
    assert_eq!(stream["height"], height);
    assert_eq!(stream["avg_frame_rate"], format!("{EXPORT_FPS}/1"));
    assert_eq!(stream["nb_read_frames"], EXPORT_FRAME_COUNT.to_string());
}

#[test]
fn png_requires_confirmed_session_and_valid_frame_and_commits_atomically() {
    let host = TestHost::new(None, false);
    let (export, events) = host.small_export(None, Arc::new(RealExportFileOps));
    let request = ExportPreparationRequest {
        session_id: host.session_id.clone(),
        formats: vec![ExportFormat::Png],
        base_name: "result".into(),
    };
    assert_eq!(
        export.prepare_export(request.clone()).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    host.confirm();
    for request in [
        ExportPreparationRequest {
            base_name: "COM1".into(),
            ..request.clone()
        },
        ExportPreparationRequest {
            formats: vec![ExportFormat::Png, ExportFormat::Png],
            ..request.clone()
        },
        ExportPreparationRequest {
            session_id: String::new(),
            ..request.clone()
        },
    ] {
        assert_eq!(
            export.prepare_export(request).unwrap_err().code,
            DesktopErrorCode::InvalidRequest
        );
    }
    let reservation = host.reserve(&export, vec![ExportFormat::Png]);
    assert_eq!(
        export.get_export_state().active_reservation_id.as_deref(),
        Some(reservation.as_str())
    );
    assert_eq!(
        export.prepare_export(request).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    for stage in [
        ExportPreparationStage::BuildingSnapshot,
        ExportPreparationStage::AwaitingDestination,
    ] {
        assert_eq!(
            events.recv_timeout(TIMEOUT).unwrap(),
            DesktopExportEvent::PreparationStatus {
                reservation_id: reservation.clone(),
                stage
            }
        );
    }
    assert_eq!(
        events.recv_timeout(TIMEOUT).unwrap(),
        DesktopExportEvent::PreparationReady {
            reservation_id: reservation.clone(),
        }
    );
    let ExportDestinationSelection::Started { task_id } = host.select(&export, &reservation) else {
        panic!("expected PNG task");
    };
    assert!(!export.video_frame_buffer_needed(&task_id).unwrap());
    assert_eq!(
        export.finish_frames(&task_id).unwrap_err().code,
        DesktopErrorCode::InvalidRequest
    );
    assert_eq!(
        export.push_video_frame(&task_id, 0, &[]).unwrap_err().code,
        DesktopErrorCode::InvalidRequest
    );
    assert_eq!(
        export.push_png(&task_id, 56, PNG).unwrap_err().code,
        DesktopErrorCode::InvalidRequest
    );
    let mut wrong_dimensions = PNG.to_vec();
    wrong_dimensions[19] = 32;
    let error = export
        .push_png(&task_id, EXPORT_PNG_FRAME, &wrong_dimensions)
        .unwrap_err();
    assert!(error.message.contains("64x64"));
    let mut corrupt = PNG.to_vec();
    corrupt[45] ^= 1;
    for bytes in [&PNG[..32], &PNG[..PNG.len() - 2], &corrupt] {
        assert_eq!(
            export
                .push_png(&task_id, EXPORT_PNG_FRAME, bytes)
                .unwrap_err()
                .code,
            DesktopErrorCode::InvalidRequest
        );
    }
    assert!(
        export
            .push_png(&task_id, EXPORT_PNG_FRAME, PNG)
            .unwrap()
            .accepted
    );
    assert_eq!(
        export
            .push_png(&task_id, EXPORT_PNG_FRAME, PNG)
            .unwrap_err()
            .code,
        DesktopErrorCode::InvalidRequest
    );
    assert!(!host.directory.join("result.png").exists());
    assert_eq!(host.temps().len(), 1);
    export.finish_frames(&task_id).unwrap();
    assert_eq!(host.read("result.png"), PNG);
    assert!(host.temps().is_empty());
    let DesktopExportEvent::Completed(details) = terminal(&events) else {
        panic!("expected completion");
    };
    assert_eq!(
        details.saved,
        [ExportArtifact {
            format: ExportFormat::Png,
            file_name: "result.png".into()
        }]
    );
    assert_eq!(details.cleanup_status, ExportCleanupStatus::Clean);
    assert!(details.failed.is_empty());
    let snapshot = export.get_export_state();
    assert_eq!(snapshot.status, ExportTaskStatus::Completed);
    assert_eq!(
        snapshot.recent_openable_task_id.as_deref(),
        Some(task_id.as_str())
    );
    assert!(snapshot.active_task_id.is_none());
}

#[test]
fn folder_return_reservation_cancellation_and_invalid_targets_release_admission() {
    let host = TestHost::new(None, true);
    let export = &host.desktop.export;
    let id = host.reserve(export, vec![ExportFormat::Png]);
    assert_eq!(
        export.select_export_destination(&id, None).unwrap(),
        ExportDestinationSelection::Returned {}
    );
    assert_eq!(
        event(&host.events, |event| matches!(
            event,
            DesktopExportEvent::PreparationCancelled { .. }
        )),
        DesktopExportEvent::PreparationCancelled {
            reservation_id: id,
            reason: ExportCancelReason::DestinationReturned
        }
    );
    let id = host.reserve(export, vec![ExportFormat::Png]);
    export
        .cancel_export(ExportCancelRequest::Reservation {
            reservation_id: id.clone(),
            reason: ExportCancelReason::Cancelled,
        })
        .unwrap();
    assert_eq!(
        event(&host.events, |event| matches!(
            event,
            DesktopExportEvent::PreparationCancelled { .. }
        )),
        DesktopExportEvent::PreparationCancelled {
            reservation_id: id,
            reason: ExportCancelReason::Cancelled
        }
    );

    let target = host.directory.join("result.png");
    fs::create_dir(&target).unwrap();
    let id = host.reserve(export, vec![ExportFormat::Png]);
    assert_eq!(
        export
            .select_export_destination(&id, Some(host.directory.clone()))
            .unwrap_err()
            .code,
        DesktopErrorCode::InvalidRequest
    );
    assert!(target.is_dir());
    let id = host.reserve(export, vec![ExportFormat::Png]);
    assert_eq!(
        export
            .select_export_destination(&id, Some(host.root.path().join("missing")))
            .unwrap_err()
            .code,
        DesktopErrorCode::InvalidRequest
    );
    assert_eq!(export.get_export_state().active_reservation_id, None);
}

#[test]
fn bundled_ffmpeg_encodes_4k_h264_at_60_fps_and_exact_frame_count() {
    let Some((ffmpeg, ffprobe)) = bundled_ffmpeg() else {
        return;
    };
    let host = TestHost::new(Some(&ffmpeg), true);
    let export = &host.desktop.export;
    let task = host.start(export, vec![ExportFormat::Mp4]);
    assert!(export.video_frame_buffer_needed(&task).unwrap());
    assert_eq!(
        export.push_video_frame(&task, 0, &[0]).unwrap_err().code,
        DesktopErrorCode::InvalidRequest
    );
    let bytes = vec![0; EXPORT_RAW_FRAME_BYTES];
    assert_eq!(
        export.push_video_frame(&task, 1, &bytes).unwrap_err().code,
        DesktopErrorCode::InvalidRequest
    );
    send_video(export, &task, bytes);
    export.finish_frames(&task).unwrap();
    assert!(matches!(
        terminal(&host.events),
        DesktopExportEvent::Completed(_)
    ));
    assert_video(
        &ffprobe,
        &host.directory.join("result.mp4"),
        EXPORT_WIDTH,
        EXPORT_HEIGHT,
    );
    assert!(host.temps().is_empty());
}

#[test]
fn bundled_ffmpeg_dual_export_preserves_png_and_video_frame_order() {
    let Some((ffmpeg, ffprobe)) = bundled_ffmpeg() else {
        return;
    };
    let host = TestHost::new(None, true);
    let (export, events) = host.small_export(Some(&ffmpeg), Arc::new(RealExportFileOps));
    let task = host.start(&export, vec![ExportFormat::Mp4, ExportFormat::Png]);
    for frame in 0..EXPORT_FRAME_COUNT {
        let mut rgba = vec![0u8; 64 * 64 * 4];
        for px in rgba.as_chunks_mut::<4>().0 {
            px[0] = (frame * 4) as u8;
            px[1] = (255 - frame * 4) as u8;
            px[2] = ((frame * 7) % 256) as u8;
            px[3] = 255;
        }
        let ack = export.push_video_frame(&task, frame, &rgba).unwrap();
        assert_eq!(ack.frame_index, frame);
        assert!(ack.accepted);
    }
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::InvalidRequest
    );
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    let snapshot = export.get_export_state();
    assert_eq!(snapshot.status, ExportTaskStatus::Running);
    let progress = snapshot.progress.unwrap();
    assert_eq!(
        (progress.completed, progress.total, progress.png_written),
        (
            Some(EXPORT_FRAME_COUNT),
            Some(EXPORT_FRAME_COUNT),
            Some(true)
        )
    );
    export.finish_frames(&task).unwrap();
    let saved = details(terminal(&events)).saved;
    assert_eq!(
        saved.iter().map(|item| item.format).collect::<Vec<_>>(),
        [ExportFormat::Png, ExportFormat::Mp4]
    );
    assert_eq!(host.read("result.png"), PNG);
    let video = host.directory.join("result.mp4");
    assert_video(&ffprobe, &video, 64, 64);
    let decoded = Command::new(&ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_frames",
            "-show_entries",
            "frame=best_effort_timestamp",
            "-of",
            "json",
        ])
        .arg(video)
        .output()
        .unwrap();
    assert!(
        decoded.status.success(),
        "{}",
        String::from_utf8_lossy(&decoded.stderr)
    );
    let decoded: serde_json::Value = serde_json::from_slice(&decoded.stdout).unwrap();
    let timestamps: Vec<_> = decoded["frames"]
        .as_array()
        .unwrap()
        .iter()
        .map(|frame| frame["best_effort_timestamp"].as_u64().unwrap())
        .collect();
    assert_eq!(timestamps.len(), EXPORT_FRAME_COUNT as usize);
    assert_eq!(timestamps[0], 0);
    let step = timestamps[1];
    assert!(step > 0);
    assert!(timestamps
        .iter()
        .copied()
        .eq((0..u64::from(EXPORT_FRAME_COUNT)).map(|index| index * step)));
}

#[test]
fn overwrite_verifies_existing_and_missing_targets_before_confirmation_and_commit() {
    let host = TestHost::new(None, true);
    let (export, events) = host.small_export(None, Arc::new(RealExportFileOps));
    host.write("result.png", b"old");
    let reservation = host.reserve(&export, vec![ExportFormat::Png, ExportFormat::Mp4]);
    assert_eq!(
        host.select(&export, &reservation),
        ExportDestinationSelection::OverwriteRequired {
            files: vec!["result.png".into()]
        }
    );
    host.write("result.mp4", b"appeared during confirmation");
    assert_eq!(
        export
            .confirm_export_overwrite(&reservation)
            .unwrap_err()
            .code,
        DesktopErrorCode::Conflict
    );
    assert_eq!(host.read("result.png"), b"old");
    fs::remove_file(host.directory.join("result.mp4")).unwrap();

    let reservation = host.reserve(&export, vec![ExportFormat::Png]);
    assert!(matches!(
        host.select(&export, &reservation),
        ExportDestinationSelection::OverwriteRequired { .. }
    ));
    host.write("result.png", b"edited before confirmation");
    assert_eq!(
        export
            .confirm_export_overwrite(&reservation)
            .unwrap_err()
            .code,
        DesktopErrorCode::Conflict
    );

    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    host.write("result.png", b"edited externally after confirmation");
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    let DesktopExportEvent::Failed { details, .. } = terminal(&events) else {
        panic!("expected conflict event");
    };
    assert_eq!(details.failed, [ExportFormat::Png]);
    assert!(details.saved.is_empty());
    assert_eq!(
        host.read("result.png"),
        b"edited externally after confirmation"
    );
    assert!(host.temps().is_empty());

    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    export.finish_frames(&task).unwrap();
    assert_eq!(host.read("result.png"), PNG);
    assert!(host.temps().is_empty());
}

#[test]
fn second_target_conflict_keeps_first_artifact_and_authorizes_opening_its_directory() {
    let host = TestHost::new(None, true);
    host.mode("success");
    host.write("result.mp4", b"old mp4");
    let (export, events) = host.small_export(Some(encoder_double()), Arc::new(RealExportFileOps));
    let task = host.overwrite(
        &export,
        vec![ExportFormat::Mp4, ExportFormat::Png],
        &["result.mp4"],
    );
    send_video(&export, &task, vec![0; 64 * 64 * 4]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    host.write("result.mp4", b"externally changed video");
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    let DesktopExportEvent::Failed { details, .. } = terminal(&events) else {
        panic!("expected partial success");
    };
    assert_eq!(
        details.saved,
        [ExportArtifact {
            format: ExportFormat::Png,
            file_name: "result.png".into()
        }]
    );
    assert_eq!(details.failed, [ExportFormat::Mp4]);
    assert_eq!(host.read("result.png"), PNG);
    assert_eq!(host.read("result.mp4"), b"externally changed video");
    assert!(host.temps().is_empty());

    assert_eq!(
        export.open_export_directory("other-task").unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    export.open_export_directory(&task).unwrap();
    assert_eq!(
        host.opened.recv_timeout(TIMEOUT).unwrap(),
        HostOpenTarget::Directory(fs::canonicalize(&host.directory).unwrap())
    );
}

#[test]
fn cancel_unblocks_a_4k_write_and_preserves_existing_target() {
    let host = TestHost::new(Some(encoder_double()), true);
    let export = &host.desktop.export;
    host.mode("block-write");
    host.write("result.mp4", b"old mp4");
    let task = host.overwrite(export, vec![ExportFormat::Mp4], &["result.mp4"]);
    thread::scope(|scope| {
        let writer =
            scope.spawn(|| export.push_video_frame(&task, 0, &vec![0; EXPORT_RAW_FRAME_BYTES]));
        wait_for(&host.directory.join("reading"));
        assert!(!writer.is_finished());
        assert_eq!(
            export.push_video_frame(&task, 0, &[]).unwrap_err().code,
            DesktopErrorCode::Conflict
        );
        assert_eq!(
            export.finish_frames(&task).unwrap_err().code,
            DesktopErrorCode::Conflict
        );
        let start = Instant::now();
        cancel(export, &task).unwrap();
        assert!(start.elapsed() < Duration::from_secs(5));
        assert_eq!(
            writer.join().unwrap().unwrap_err().code,
            DesktopErrorCode::Cancelled
        );
    });
    assert_eq!(
        event(&host.events, |event| matches!(
            event,
            DesktopExportEvent::Cancelling { .. }
        )),
        DesktopExportEvent::Cancelling {
            task_id: task.clone()
        }
    );
    let DesktopExportEvent::Cancelled(details) = terminal(&host.events) else {
        panic!("expected cancelled");
    };
    assert_eq!(details.cleanup_status, ExportCleanupStatus::Clean);
    assert!(details.saved.is_empty());
    assert_eq!(host.read("result.mp4"), b"old mp4");
    assert!(host.temps().is_empty());
}

#[test]
fn encoder_crash_reports_a_bounded_stderr_tail_and_cleans_the_partial() {
    let host = TestHost::new(Some(encoder_double()), true);
    let export = &host.desktop.export;
    host.mode("noisy-failure");
    host.write("result.mp4", b"old mp4");
    let task = host.overwrite(export, vec![ExportFormat::Mp4], &["result.mp4"]);
    let frame = vec![0; EXPORT_RAW_FRAME_BYTES];
    export.push_video_frame(&task, 0, &frame).unwrap();
    host.write("crash", b"");
    let error = export.push_video_frame(&task, 1, &frame).unwrap_err();
    assert_eq!(error.code, DesktopErrorCode::Io);
    let DesktopExportEvent::Failed { message, details } = terminal(&host.events) else {
        panic!("expected encoder failure");
    };
    assert_eq!(error.message, message);
    assert_eq!(details.failed, [ExportFormat::Mp4]);
    let (prefix, tail) = message.split_once('\n').unwrap();
    assert!(prefix.contains("write RGBA frame 1"));
    assert!(tail.ends_with("encoder stderr tail"));
    assert_eq!(tail.len(), 64 * 1024 - 1);
    assert!(!message.contains("discarded stderr prefix"));
    assert!(host.temps().is_empty());
    assert_eq!(host.read("result.mp4"), b"old mp4");
}

struct FileFaults {
    publish: PublishFault,
    block_backup_removal: AtomicBool,
    block_partial_removal: AtomicBool,
}

enum PublishFault {
    None,
    Error,
    Error1177LeavesBackup,
    RaceReplacementThenExternalTarget,
    RaceReplacementThenRollbackRace,
    RaceReplacementThenRollbackRaceUndoFailsOnce,
    RaceReplacementWithBlockedRollbackCaptureDelete,
    RaceReplacementOnly,
}

impl ExportFileOps for FileFaults {
    fn move_without_replacing(&self, from: &Path, to: &Path) -> io::Result<()> {
        RealExportFileOps.move_without_replacing(from, to)
    }

    fn replace_existing(
        &self,
        target: &Path,
        replacement: &Path,
        backup: Option<&Path>,
    ) -> io::Result<()> {
        let rep_name = replacement.to_string_lossy();
        if rep_name.ends_with(".partial.png") {
            match self.publish {
                PublishFault::None => {}
                PublishFault::Error => return Err(io::Error::other("injected publish failure")),
                PublishFault::Error1177LeavesBackup => {
                    // Simulate Win32 ERROR_UNABLE_TO_MOVE_REPLACEMENT_2 (1177):
                    // original target was moved to backup, partial was NOT moved, target is absent.
                    if let Some(backup) = backup {
                        RealExportFileOps.move_without_replacing(target, backup)?;
                    }
                    return Err(io::Error::from_raw_os_error(1177));
                }
                PublishFault::RaceReplacementOnly
                | PublishFault::RaceReplacementWithBlockedRollbackCaptureDelete => {
                    // Simulate another process replacing `target` in the narrow window
                    // between verify() and ReplaceFileW.
                    let raced = target.with_file_name("raced-temp.png");
                    fs::write(&raced, b"raced external PNG")?;
                    RealExportFileOps.replace_existing(target, &raced, None)?;
                }
                PublishFault::RaceReplacementThenExternalTarget => {
                    // Simulate a raced file displaced into backup AND a third external file
                    // replacing `target` before rollback's identity check.
                    let raced = target.with_file_name("raced-temp.png");
                    fs::write(&raced, b"raced external PNG")?;
                    RealExportFileOps.replace_existing(target, &raced, None)?;
                    RealExportFileOps.replace_existing(target, replacement, backup)?;
                    let third = target.with_file_name("third-temp.png");
                    fs::write(&third, b"external replacement")?;
                    RealExportFileOps.replace_existing(target, &third, None)?;
                    return Ok(());
                }
                PublishFault::RaceReplacementThenRollbackRace
                | PublishFault::RaceReplacementThenRollbackRaceUndoFailsOnce => {
                    // Only inject the initial race on the first publication pass.
                    if !self.block_backup_removal.swap(true, Ordering::AcqRel) {
                        let raced = target.with_file_name("raced-temp.png");
                        fs::write(&raced, b"raced external PNG")?;
                        RealExportFileOps.replace_existing(target, &raced, None)?;
                    }
                }
            }
        } else if rep_name.ends_with(".backup.png")
            && matches!(
                self.publish,
                PublishFault::RaceReplacementThenRollbackRace
                    | PublishFault::RaceReplacementThenRollbackRaceUndoFailsOnce
            )
        {
            // Simulate a third party replacing `target` AFTER clean_backup()'s identity check
            // and right before rollback's ReplaceFileW executes.
            if !self.block_partial_removal.swap(true, Ordering::AcqRel) {
                let third = target.with_file_name("third-late-temp.png");
                fs::write(&third, b"third party file after id check")?;
                RealExportFileOps.replace_existing(target, &third, None)?;
            }
        } else if rep_name.ends_with(".rollback.png")
            && matches!(
                self.publish,
                PublishFault::RaceReplacementThenRollbackRaceUndoFailsOnce
            )
            && self.block_backup_removal.load(Ordering::Acquire)
        {
            // Block undo-swap while `block_backup_removal` is true; clear it to let retry succeed.
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "undo-swap temporarily blocked",
            ));
        }
        RealExportFileOps.replace_existing(target, replacement, backup)
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        let name = path.to_string_lossy();
        if matches!(
            self.publish,
            PublishFault::RaceReplacementWithBlockedRollbackCaptureDelete
        ) {
            if name.ends_with(".rollback.png") && self.block_partial_removal.load(Ordering::Acquire)
            {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "rollback capture temporarily locked",
                ));
            }
        } else if !matches!(
            self.publish,
            PublishFault::RaceReplacementThenRollbackRace
                | PublishFault::RaceReplacementThenRollbackRaceUndoFailsOnce
        ) {
            if name.ends_with(".backup.png") && self.block_backup_removal.load(Ordering::Acquire) {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "backup cannot be removed",
                ));
            }
            if name.contains(".partial.") && self.block_partial_removal.load(Ordering::Acquire) {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "partial cannot be removed",
                ));
            }
        }
        RealExportFileOps.remove_file(path)
    }
}

#[test]
fn failed_publish_rolls_back_original_target_and_removes_the_partial() {
    let host = TestHost::new(None, true);
    let files = Arc::new(FileFaults {
        publish: PublishFault::Error,
        block_backup_removal: AtomicBool::new(false),
        block_partial_removal: AtomicBool::new(false),
    });
    let (export, events) = host.small_export(None, files);
    host.write("result.png", b"previous PNG");
    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::Io
    );
    assert!(matches!(
        terminal(&events),
        DesktopExportEvent::Failed { .. }
    ));
    assert_eq!(host.read("result.png"), b"previous PNG");
    assert!(host.temps().is_empty());
}

#[test]
fn raced_replacement_during_publish_is_atomically_restored_without_missing_target() {
    let host = TestHost::new(None, true);
    let files = Arc::new(FileFaults {
        publish: PublishFault::RaceReplacementOnly,
        block_backup_removal: AtomicBool::new(false),
        block_partial_removal: AtomicBool::new(false),
    });
    let (export, events) = host.small_export(None, files);
    host.write("result.png", b"original PNG");
    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    let DesktopExportEvent::Failed { details, .. } = terminal(&events) else {
        panic!("expected conflict failure");
    };
    assert_eq!(details.cleanup_status, ExportCleanupStatus::Clean);
    assert_eq!(host.read("result.png"), b"raced external PNG");
    assert!(host.temps().is_empty());
}

#[test]
fn rollback_keeps_the_backup_when_a_new_target_prevents_restoring_it() {
    let host = TestHost::new(None, true);
    let files = Arc::new(FileFaults {
        publish: PublishFault::RaceReplacementThenExternalTarget,
        block_backup_removal: AtomicBool::new(false),
        block_partial_removal: AtomicBool::new(false),
    });
    let (export, events) = host.small_export(None, files);
    host.write("result.png", b"original PNG");
    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    let DesktopExportEvent::Failed { details, .. } = terminal(&events) else {
        panic!("expected rollback to be blocked");
    };
    assert_eq!(details.cleanup_status, ExportCleanupStatus::Blocked);
    assert_eq!(details.residual_files.len(), 1);
    assert_eq!(host.read(&details.residual_files[0]), b"raced external PNG");
    assert_eq!(host.read("result.png"), b"external replacement");

    fs::remove_file(host.directory.join("result.png")).unwrap();
    export.retry_cleanup(&task).unwrap();
    assert_eq!(host.read("result.png"), b"raced external PNG");
    assert!(host.temps().is_empty());
}

#[test]
fn backup_cleanup_is_retryable_and_keeps_the_committed_artifact() {
    let host = TestHost::new(None, true);
    let files = Arc::new(FileFaults {
        publish: PublishFault::None,
        block_backup_removal: AtomicBool::new(true),
        block_partial_removal: AtomicBool::new(false),
    });
    let (export, events) = host.small_export(None, files.clone());
    host.write("result.png", b"previous PNG");
    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    export.finish_frames(&task).unwrap();
    let DesktopExportEvent::Completed(details) = terminal(&events) else {
        panic!("expected saved artifact");
    };
    assert_eq!(details.cleanup_status, ExportCleanupStatus::Blocked);
    assert_eq!(details.residual_files.len(), 1);
    assert!(details.residual_files[0].ends_with(".backup.png"));
    let snapshot = export.get_export_state();
    assert_eq!(snapshot.status, ExportTaskStatus::CleanupBlocked);
    assert_eq!(snapshot.active_task_id.as_deref(), Some(task.as_str()));
    assert_eq!(snapshot.residual_files, details.residual_files);
    assert_eq!(
        export
            .prepare_export(ExportPreparationRequest {
                session_id: host.session_id.clone(),
                formats: vec![ExportFormat::Png],
                base_name: "result".into(),
            })
            .unwrap_err()
            .code,
        DesktopErrorCode::Conflict
    );

    assert_eq!(
        export.retry_cleanup(&task).unwrap_err().code,
        DesktopErrorCode::CleanupBlocked
    );
    assert!(matches!(
        events.recv_timeout(TIMEOUT).unwrap(),
        DesktopExportEvent::CleanupRetrying { .. }
    ));
    assert!(matches!(
        events.recv_timeout(TIMEOUT).unwrap(),
        DesktopExportEvent::CleanupFailed { .. }
    ));
    files.block_backup_removal.store(false, Ordering::Release);
    export.retry_cleanup(&task).unwrap();
    assert!(matches!(
        events.recv_timeout(TIMEOUT).unwrap(),
        DesktopExportEvent::CleanupRetrying { .. }
    ));
    assert_eq!(
        events.recv_timeout(TIMEOUT).unwrap(),
        DesktopExportEvent::CleanupCompleted { task_id: task }
    );
    assert_eq!(host.read("result.png"), PNG);
    assert_eq!(
        export.get_export_state().status,
        ExportTaskStatus::Completed
    );
    assert!(host.temps().is_empty());
    host.reserve(&export, vec![ExportFormat::Png]);
}

#[test]
fn shutdown_unblocks_encoder_and_cleans_files() {
    let host = TestHost::new(Some(encoder_double()), true);
    let export = &host.desktop.export;
    host.mode("block-write");
    let task = host.start(export, vec![ExportFormat::Mp4]);
    thread::scope(|scope| {
        let writer =
            scope.spawn(|| export.push_video_frame(&task, 0, &vec![0; EXPORT_RAW_FRAME_BYTES]));
        wait_for(&host.directory.join("reading"));
        host.desktop.shutdown().unwrap();
        assert_eq!(
            writer.join().unwrap().unwrap_err().code,
            DesktopErrorCode::Cancelled
        );
    });
    assert!(matches!(
        terminal(&host.events),
        DesktopExportEvent::Cancelled(_)
    ));
    assert!(host.temps().is_empty());
    assert!(!host.directory.join("result.mp4").exists());
    assert_eq!(
        export
            .prepare_export(ExportPreparationRequest {
                session_id: host.session_id.clone(),
                formats: vec![ExportFormat::Png],
                base_name: "result".into(),
            })
            .unwrap_err()
            .code,
        DesktopErrorCode::Conflict
    );
}

#[test]
fn cancel_unblocks_encoder_finalization() {
    let host = TestHost::new(None, true);
    let (export, events) = host.small_export(Some(encoder_double()), Arc::new(RealExportFileOps));
    host.mode("block-finalizing");
    let task = host.start(&export, vec![ExportFormat::Mp4]);
    send_video(&export, &task, vec![0; 64 * 64 * 4]);
    thread::scope(|scope| {
        let finish = scope.spawn(|| export.finish_frames(&task));
        wait_for(&host.directory.join("finalizing"));
        cancel(&export, &task).unwrap();
        assert_eq!(
            finish.join().unwrap().unwrap_err().code,
            DesktopErrorCode::Cancelled
        );
    });
    assert!(matches!(
        terminal(&events),
        DesktopExportEvent::Cancelled(_)
    ));
    assert!(host.temps().is_empty());
}

#[cfg(windows)]
#[test]
fn shutdown_reports_a_locked_partial_and_blocked_exit_requires_the_task_id() {
    use std::os::windows::fs::OpenOptionsExt;

    let host = TestHost::new(Some(encoder_double()), true);
    let export = &host.desktop.export;
    host.mode("block-write");
    let task = host.start(export, vec![ExportFormat::Mp4]);
    let partial = host.temps().pop().unwrap();
    let lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(3)
        .open(&partial)
        .unwrap();
    assert_eq!(
        host.desktop.shutdown().unwrap_err().code,
        DesktopErrorCode::CleanupBlocked
    );
    let DesktopExportEvent::Cancelled(details) = terminal(&host.events) else {
        panic!("expected cancelled");
    };
    assert_eq!(details.cleanup_status, ExportCleanupStatus::Blocked);
    assert_eq!(
        details.residual_files,
        [partial.file_name().unwrap().to_str().unwrap()]
    );
    assert_eq!(
        host.desktop
            .allow_exit_from_cleanup_blocked("other-task")
            .unwrap_err()
            .code,
        DesktopErrorCode::Conflict
    );
    host.desktop.allow_exit_from_cleanup_blocked(&task).unwrap();
    assert!(partial.exists());
    drop(lock);
}

#[test]
fn dual_export_streams_distinct_frame_pixels_in_exact_order() {
    let host = TestHost::new(None, true);
    let (export, events) = host.small_export(Some(encoder_double()), Arc::new(RealExportFileOps));
    host.mode("verify-frame-order");
    let task = host.start(&export, vec![ExportFormat::Mp4, ExportFormat::Png]);
    for frame in 0..EXPORT_FRAME_COUNT {
        let mut rgba = vec![0u8; 64 * 64 * 4];
        for px in rgba.as_chunks_mut::<4>().0 {
            px[0] = frame as u8;
            px[1] = (255 - frame) as u8;
            px[2] = 0x5a;
            px[3] = 255;
        }
        export.push_video_frame(&task, frame, &rgba).unwrap();
        if frame == EXPORT_PNG_FRAME {
            export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
        }
    }
    export.finish_frames(&task).unwrap();
    assert!(matches!(
        terminal(&events),
        DesktopExportEvent::Completed(_)
    ));
    let received = fs::read(host.directory.join("received_frames.bin")).unwrap();
    let expected: Vec<u8> = (0..EXPORT_FRAME_COUNT as u8).collect();
    assert_eq!(received, expected);
}

#[test]
fn startup_spawn_failure_with_blocked_partial_cleanup_exposes_retry_without_preparation_failed() {
    let host = TestHost::new(None, true);
    let files = Arc::new(FileFaults {
        publish: PublishFault::None,
        block_backup_removal: AtomicBool::new(false),
        block_partial_removal: AtomicBool::new(true),
    });
    let bad_ffmpeg = host.root.path().join("bad-ffmpeg.exe");
    fs::write(&bad_ffmpeg, b"not a valid executable").unwrap();
    let (export, events) = host.small_export(Some(&bad_ffmpeg), files.clone());
    let reservation = host.reserve(&export, vec![ExportFormat::Mp4]);
    let err = export
        .select_export_destination(&reservation, Some(host.directory.clone()))
        .unwrap_err();
    assert_eq!(err.code, DesktopErrorCode::Io);

    let mut received = Vec::new();
    let blocked_task_id = loop {
        let ev = events.recv_timeout(TIMEOUT).unwrap();
        assert!(
            !matches!(ev, DesktopExportEvent::PreparationFailed { .. }),
            "blocked startup cleanup must not emit PreparationFailed: {ev:?}"
        );
        if let DesktopExportEvent::Failed { details, .. } = &ev {
            assert_eq!(details.cleanup_status, ExportCleanupStatus::Blocked);
            break details.task_id.clone();
        }
        received.push(ev);
    };
    let _ = received;
    let snapshot = export.get_export_state();
    assert_eq!(snapshot.status, ExportTaskStatus::CleanupBlocked);
    assert_eq!(snapshot.active_reservation_id, None);
    assert_eq!(
        snapshot.active_task_id.as_deref(),
        Some(blocked_task_id.as_str())
    );
    assert_eq!(snapshot.residual_files.len(), 1);

    files.block_partial_removal.store(false, Ordering::Release);
    export.retry_cleanup(&blocked_task_id).unwrap();
    assert_eq!(export.get_export_state().status, ExportTaskStatus::Failed);
    assert!(host.temps().is_empty());
}

#[cfg(windows)]
#[test]
fn overwrite_rejects_same_metadata_file_replacement_via_windows_file_id() {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::io::AsRawHandle;

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn SetFileTime(
            file: *mut c_void,
            creation: *const FileTime,
            access: *const FileTime,
            write: *const FileTime,
        ) -> i32;
        fn SetFileAttributesW(file_name: *const u16, file_attributes: u32) -> i32;
    }

    let host = TestHost::new(None, true);
    let (export, events) = host.small_export(None, Arc::new(RealExportFileOps));
    let target = host.directory.join("result.png");
    fs::write(&target, b"OLD_DATA_16BYTES").unwrap();
    let orig_meta = fs::metadata(&target).unwrap();
    let orig_created = orig_meta.creation_time();
    let orig_modified = orig_meta.last_write_time();
    let orig_attrs = orig_meta.file_attributes();

    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);

    // Replace target with a brand-new file of the EXACT same size and restore
    // creation time, modified time, and Win32 attributes.
    let replacement = host.directory.join("spoofed.png");
    fs::write(&replacement, b"NEW_DATA_16BYTES").unwrap();
    {
        let file = fs::OpenOptions::new()
            .write(true)
            .open(&replacement)
            .unwrap();
        let created_ft = FileTime {
            low: orig_created as u32,
            high: (orig_created >> 32) as u32,
        };
        let modified_ft = FileTime {
            low: orig_modified as u32,
            high: (orig_modified >> 32) as u32,
        };
        unsafe {
            assert_ne!(
                SetFileTime(
                    file.as_raw_handle().cast(),
                    &created_ft,
                    std::ptr::null(),
                    &modified_ft,
                ),
                0
            );
        }
    }
    let wide: Vec<u16> = replacement.as_os_str().encode_wide().chain([0]).collect();
    unsafe {
        assert_ne!(SetFileAttributesW(wide.as_ptr(), orig_attrs), 0);
    }
    fs::remove_file(&target).unwrap();
    fs::rename(&replacement, &target).unwrap();

    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    assert!(matches!(
        terminal(&events),
        DesktopExportEvent::Failed { .. }
    ));
    // Unconfirmed replacement must remain untouched!
    assert_eq!(host.read("result.png"), b"NEW_DATA_16BYTES");
    assert!(host.temps().is_empty());
}

#[test]
fn replace_file_error_1177_tracks_and_restores_original_from_backup() {
    let host = TestHost::new(None, true);
    let files = Arc::new(FileFaults {
        publish: PublishFault::Error1177LeavesBackup,
        block_backup_removal: AtomicBool::new(false),
        block_partial_removal: AtomicBool::new(false),
    });
    let (export, events) = host.small_export(None, files);
    host.write("result.png", b"original before 1177");
    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::Io
    );
    let DesktopExportEvent::Failed { details, .. } = terminal(&events) else {
        panic!("expected failure");
    };
    assert_eq!(details.cleanup_status, ExportCleanupStatus::Clean);
    // Original file MUST be restored from backup rather than left absent!
    assert_eq!(host.read("result.png"), b"original before 1177");
    assert!(host.temps().is_empty());
}

#[test]
fn rollback_race_preserves_third_party_file_arriving_after_id_check() {
    let host = TestHost::new(None, true);
    let files = Arc::new(FileFaults {
        publish: PublishFault::RaceReplacementThenRollbackRace,
        block_backup_removal: AtomicBool::new(false),
        block_partial_removal: AtomicBool::new(false),
    });
    let (export, events) = host.small_export(None, files);
    host.write("result.png", b"original PNG");
    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    let DesktopExportEvent::Failed { details, .. } = terminal(&events) else {
        panic!("expected rollback to be blocked preserving third party file");
    };
    assert_eq!(details.cleanup_status, ExportCleanupStatus::Blocked);
    // Third party file arriving after clean_backup()'s ID check MUST remain intact at target!
    assert_eq!(host.read("result.png"), b"third party file after id check");
    // And the displaced raced file must still be retained in backup for cleanup retry!
    assert_eq!(details.residual_files.len(), 1);
    assert_eq!(host.read(&details.residual_files[0]), b"raced external PNG");

    fs::remove_file(host.directory.join("result.png")).unwrap();
    export.retry_cleanup(&task).unwrap();
    assert_eq!(host.read("result.png"), b"raced external PNG");
    assert!(host.temps().is_empty());
}

#[test]
fn rollback_race_preserves_third_party_file_even_when_undo_swap_fails() {
    let host = TestHost::new(None, true);
    let files = Arc::new(FileFaults {
        publish: PublishFault::RaceReplacementThenRollbackRaceUndoFailsOnce,
        block_backup_removal: AtomicBool::new(false),
        block_partial_removal: AtomicBool::new(false),
    });
    let (export, events) = host.small_export(None, files.clone());
    host.write("result.png", b"original PNG");
    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    let DesktopExportEvent::Failed { details, .. } = terminal(&events) else {
        panic!("expected cleanup_blocked preserving third party file");
    };
    assert_eq!(details.cleanup_status, ExportCleanupStatus::Blocked);
    // CRITICAL: third-party file in `.rollback.png` MUST NOT be deleted by cleanup_files!
    let rollback_name = details
        .residual_files
        .iter()
        .find(|name| name.ends_with(".rollback.png"))
        .expect("expected retained rollback capture containing third party file");
    assert_eq!(host.read(rollback_name), b"third party file after id check");

    // Unblock undo-swap and retry cleanup -> restores third-party file to target while retaining backup!
    files.block_backup_removal.store(false, Ordering::Release);
    assert_eq!(
        export.retry_cleanup(&task).unwrap_err().code,
        DesktopErrorCode::CleanupBlocked
    );
    assert_eq!(host.read("result.png"), b"third party file after id check");
    assert!(!host.directory.join(rollback_name).exists());

    // Once user clears target, second retry restores the displaced raced file cleanly.
    fs::remove_file(host.directory.join("result.png")).unwrap();
    export.retry_cleanup(&task).unwrap();
    assert_eq!(host.read("result.png"), b"raced external PNG");
    assert!(host.temps().is_empty());
}

#[test]
fn transient_failure_removing_owned_rollback_capture_is_retryable() {
    let host = TestHost::new(None, true);
    let files = Arc::new(FileFaults {
        publish: PublishFault::RaceReplacementWithBlockedRollbackCaptureDelete,
        block_backup_removal: AtomicBool::new(false),
        block_partial_removal: AtomicBool::new(true),
    });
    let (export, events) = host.small_export(None, files.clone());
    host.write("result.png", b"original PNG");
    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    let DesktopExportEvent::Failed { details, .. } = terminal(&events) else {
        panic!("expected cleanup_blocked");
    };
    assert_eq!(details.cleanup_status, ExportCleanupStatus::Blocked);
    assert_eq!(host.read("result.png"), b"raced external PNG");
    assert_eq!(details.residual_files.len(), 1);
    assert!(details.residual_files[0].ends_with(".rollback.png"));

    // Unblock delete -> retry_cleanup succeeds cleanly without getting trapped in Restore!
    files.block_partial_removal.store(false, Ordering::Release);
    export.retry_cleanup(&task).unwrap();
    assert_eq!(host.read("result.png"), b"raced external PNG");
    assert!(host.temps().is_empty());
}
