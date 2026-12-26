use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        mpsc::{self, Receiver},
        Arc, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};

use gachasimulate_desktop_contract::{
    ConfigSnapshotProvider, ConfigSource, ConfirmResultSessionRequest, DesktopError,
    DesktopErrorCode, DesktopExportEvent, ExportArtifact, ExportCancelRequest,
    ExportDestinationRequest, ExportDestinationSelection, ExportFormat,
    ExportOverwriteConfirmation, ExportTaskStatus, ExportTerminalDetails, ResolvedConfigSnapshot,
    EXPORT_FPS, EXPORT_FRAME_COUNT, EXPORT_HEIGHT, EXPORT_PNG_FRAME, EXPORT_RAW_FRAME_BYTES,
    EXPORT_WIDTH,
};
use gachasimulate_host::{
    export::{ExportHost, ExportHostOptions},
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
            include_bytes!("../../gachasimulate-engine/fixtures/known-results.gsr"),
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

    fn small_export(&self, encoder: Option<&Path>) -> (ExportHost, Receiver<DesktopExportEvent>) {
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
                opener: Some(self.opener.clone()),
            },
        )
        .unwrap();
        (export, receive)
    }

    fn request(&self, formats: Vec<ExportFormat>) -> ExportDestinationRequest {
        ExportDestinationRequest {
            session_id: self.session_id.clone(),
            formats,
            base_name: "result".into(),
        }
    }

    fn select(
        &self,
        export: &ExportHost,
        formats: Vec<ExportFormat>,
    ) -> ExportDestinationSelection {
        export
            .select_export_destination(self.request(formats), Some(self.directory.clone()))
            .unwrap()
    }

    fn start(&self, export: &ExportHost, formats: Vec<ExportFormat>) -> String {
        let ExportDestinationSelection::Started { task_id } = self.select(export, formats) else {
            panic!("expected a new task");
        };
        task_id
    }

    fn overwrite(&self, export: &ExportHost, formats: Vec<ExportFormat>, files: &[&str]) -> String {
        assert_eq!(
            self.select(export, formats),
            ExportDestinationSelection::OverwriteRequired {
                files: files.iter().map(|name| (*name).into()).collect(),
            }
        );
        let ExportOverwriteConfirmation::Started { task_id } =
            export.confirm_export_overwrite().unwrap();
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
    export.cancel_export(ExportCancelRequest {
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
    let (export, events) = host.small_export(None);
    let request = host.request(vec![ExportFormat::Png]);
    assert_eq!(
        export
            .select_export_destination(request.clone(), Some(host.directory.clone()))
            .unwrap_err()
            .code,
        DesktopErrorCode::Conflict
    );
    host.confirm();
    for invalid_request in [
        ExportDestinationRequest {
            base_name: "COM1".into(),
            ..request.clone()
        },
        ExportDestinationRequest {
            formats: vec![ExportFormat::Png, ExportFormat::Png],
            ..request.clone()
        },
        ExportDestinationRequest {
            session_id: String::new(),
            ..request.clone()
        },
    ] {
        assert_eq!(
            export
                .select_export_destination(invalid_request, Some(host.directory.clone()))
                .unwrap_err()
                .code,
            DesktopErrorCode::InvalidRequest
        );
    }
    let ExportDestinationSelection::Started { task_id } =
        host.select(&export, vec![ExportFormat::Png])
    else {
        panic!("expected PNG task");
    };
    assert_eq!(
        events.recv_timeout(TIMEOUT).unwrap(),
        DesktopExportEvent::Started {
            task_id: task_id.clone(),
            formats: vec![ExportFormat::Png],
            base_name: "result".into(),
        }
    );
    assert_eq!(
        export
            .select_export_destination(request, Some(host.directory.clone()))
            .unwrap_err()
            .code,
        DesktopErrorCode::Conflict
    );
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
    assert_eq!(
        export
            .push_png(&task_id, EXPORT_PNG_FRAME, &PNG[..32])
            .unwrap_err()
            .code,
        DesktopErrorCode::InvalidRequest
    );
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
    assert!(details.residual_files.is_empty());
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
fn folder_return_and_invalid_targets_do_not_lock_admission() {
    let host = TestHost::new(None, true);
    let export = &host.desktop.export;
    assert_eq!(
        export
            .select_export_destination(host.request(vec![ExportFormat::Png]), None)
            .unwrap(),
        ExportDestinationSelection::Returned {}
    );
    assert_eq!(
        export.confirm_export_overwrite().unwrap_err().code,
        DesktopErrorCode::Conflict
    );

    let target = host.directory.join("result.png");
    fs::create_dir(&target).unwrap();
    assert_eq!(
        export
            .select_export_destination(
                host.request(vec![ExportFormat::Png]),
                Some(host.directory.clone()),
            )
            .unwrap_err()
            .code,
        DesktopErrorCode::InvalidRequest
    );
    assert!(target.is_dir());
    assert_eq!(
        export
            .select_export_destination(
                host.request(vec![ExportFormat::Png]),
                Some(host.root.path().join("missing")),
            )
            .unwrap_err()
            .code,
        DesktopErrorCode::InvalidRequest
    );
    assert_eq!(export.get_export_state().active_task_id, None);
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
    let (export, events) = host.small_export(Some(&ffmpeg));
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
fn overwrite_prompts_for_existing_files_and_replaces_atomically() {
    let host = TestHost::new(None, true);
    let (export, events) = host.small_export(None);
    host.write("result.png", b"old");

    let task = host.overwrite(&export, vec![ExportFormat::Png], &["result.png"]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    export.finish_frames(&task).unwrap();
    assert!(matches!(
        terminal(&events),
        DesktopExportEvent::Completed(_)
    ));
    assert_eq!(host.read("result.png"), PNG);
    assert!(host.temps().is_empty());
}

#[test]
fn second_target_failure_keeps_first_artifact_and_authorizes_opening_its_directory() {
    let host = TestHost::new(None, true);
    host.mode("success");
    let (export, events) = host.small_export(Some(encoder_double()));
    let task = host.start(&export, vec![ExportFormat::Mp4, ExportFormat::Png]);
    send_video(&export, &task, vec![0; 64 * 64 * 4]);
    export.push_png(&task, EXPORT_PNG_FRAME, PNG).unwrap();
    // Create a directory at the second target so committing result.mp4 fails after result.png commits.
    fs::create_dir(host.directory.join("result.mp4")).unwrap();
    assert_eq!(
        export.finish_frames(&task).unwrap_err().code,
        DesktopErrorCode::Io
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
    assert!(host.directory.join("result.mp4").is_dir());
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
    assert!(details.residual_files.is_empty());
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
        host.desktop.shutdown();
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
            .select_export_destination(
                host.request(vec![ExportFormat::Png]),
                Some(host.directory.clone()),
            )
            .unwrap_err()
            .code,
        DesktopErrorCode::Conflict
    );
}

#[test]
fn cancel_unblocks_encoder_finalization() {
    let host = TestHost::new(None, true);
    let (export, events) = host.small_export(Some(encoder_double()));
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
fn locked_partial_reports_residual_without_blocking_shutdown_or_export_slot() {
    use std::os::windows::fs::OpenOptionsExt;

    let host = TestHost::new(Some(encoder_double()), true);
    let export = &host.desktop.export;
    host.mode("block-write");

    // First verify cancelling with a locked partial reports the residual file and releases the slot.
    let first_task = host.start(export, vec![ExportFormat::Mp4]);
    let first_partial = host.temps().pop().unwrap();
    let first_lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(3)
        .open(&first_partial)
        .unwrap();
    cancel(export, &first_task).unwrap();
    let DesktopExportEvent::Cancelled(first_details) = terminal(&host.events) else {
        panic!("expected cancelled");
    };
    assert_eq!(
        first_details.residual_files,
        [first_partial.file_name().unwrap().to_str().unwrap()]
    );
    assert!(first_details.cleanup_message.is_some());
    assert_eq!(export.get_export_state().active_task_id, None);
    assert_eq!(
        export.get_export_state().status,
        ExportTaskStatus::Cancelled
    );
    drop(first_lock);
    let _ = fs::remove_file(&first_partial);

    // Next verify shutdown with a locked partial succeeds without blocking window close.
    let _second_task = host.start(export, vec![ExportFormat::Mp4]);
    let partial = host.temps().pop().unwrap();
    let lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(3)
        .open(&partial)
        .unwrap();
    host.desktop.shutdown();
    let DesktopExportEvent::Cancelled(details) = terminal(&host.events) else {
        panic!("expected cancelled");
    };
    assert_eq!(
        details.residual_files,
        [partial.file_name().unwrap().to_str().unwrap()]
    );
    assert!(details.cleanup_message.is_some());
    assert!(partial.exists());
    drop(lock);
}

#[test]
fn dual_export_streams_distinct_frame_pixels_in_exact_order() {
    let host = TestHost::new(None, true);
    let (export, events) = host.small_export(Some(encoder_double()));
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
fn startup_spawn_failure_cleans_partial_and_releases_export_slot() {
    let host = TestHost::new(None, true);
    let bad_ffmpeg = host.root.path().join("bad-ffmpeg.exe");
    fs::write(&bad_ffmpeg, b"not a valid executable").unwrap();
    let (export, _events) = host.small_export(Some(&bad_ffmpeg));
    let err = export
        .select_export_destination(
            host.request(vec![ExportFormat::Mp4]),
            Some(host.directory.clone()),
        )
        .unwrap_err();
    assert_eq!(err.code, DesktopErrorCode::Io);
    let snapshot = export.get_export_state();
    assert_eq!(snapshot.status, ExportTaskStatus::Failed);
    assert_eq!(snapshot.active_task_id, None);
    assert!(host.temps().is_empty());
}
