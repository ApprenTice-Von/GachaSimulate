use std::fmt::Debug;

use gachasimulate_desktop_contract::*;
use gachasimulate_types::{fixtures, SimulationOptions};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};

const REQUEST: &str = include_str!("../fixtures/simulation-request.json");
const EVENTS: &str = include_str!("../fixtures/simulation-events.json");
const REPOSITORY: &str = include_str!("../fixtures/config-repository-state.json");
const CANDIDATE: &str = include_str!("../fixtures/result-candidate-large-total.json");
const SAVE_REQUEST: &str = include_str!("../fixtures/save-result-fields-request.json");
const SAVED_FIELDS: &str = include_str!("../fixtures/saved-result-fields.json");
const ERROR: &str = include_str!("../fixtures/desktop-error.json");
const EXPORT_REQUEST: &str = include_str!("../fixtures/export-destination-request.json");
const EXPORT_EVENTS: &str = include_str!("../fixtures/export-events.json");
const EXPORT_ACK: &str = include_str!("../fixtures/export-frame-ack.json");

fn round_trip<T: DeserializeOwned + Serialize>(source: &str) -> T {
    let decoded: T = serde_json::from_str(source).unwrap();
    assert_eq!(
        serde_json::to_value(&decoded).unwrap(),
        serde_json::from_str::<Value>(source).unwrap()
    );
    decoded
}

fn assert_unknown_fields_denied<T: DeserializeOwned + Debug>(value: Value, field: &str) {
    let mut value = value;
    value
        .as_object_mut()
        .unwrap()
        .insert(field.into(), Value::Null);
    let error = serde_json::from_value::<T>(value).unwrap_err();
    assert!(error.to_string().contains("unknown field"), "{error}");
}

#[test]
fn export_fixtures_round_trip_and_deny_unknown_fields() {
    let request: ExportDestinationRequest = round_trip(EXPORT_REQUEST);
    request.validate().unwrap();
    assert_eq!(request.formats, [ExportFormat::Mp4, ExportFormat::Png]);
    assert_unknown_fields_denied::<ExportDestinationRequest>(
        serde_json::from_str(EXPORT_REQUEST).unwrap(),
        "outputPath",
    );
    assert!(serde_json::from_value::<ExportDestinationRequest>(json!([
        "session-42",
        ["png"],
        "result"
    ]))
    .is_err());

    let ack: ExportFrameAck = round_trip(EXPORT_ACK);
    assert_eq!(ack.frame_index, EXPORT_PNG_FRAME);
    assert!(ack.accepted);
    assert_unknown_fields_denied::<ExportFrameAck>(
        serde_json::from_str(EXPORT_ACK).unwrap(),
        "bytes",
    );
    assert!(serde_json::from_value::<ExportFrameAck>(json!(["export-42", 57, true])).is_err());

    let events: Vec<DesktopExportEvent> = round_trip(EXPORT_EVENTS);
    for event in &events {
        assert_unknown_fields_denied::<DesktopExportEvent>(
            serde_json::to_value(event).unwrap(),
            "unexpected",
        );
    }
    let details = events
        .iter()
        .find_map(|event| match event {
            DesktopExportEvent::Failed { details, .. } => Some(details),
            _ => None,
        })
        .unwrap();
    assert_eq!(details.saved[0].format, ExportFormat::Mp4);
    assert_eq!(details.failed, [ExportFormat::Png]);
    assert_eq!(details.residual_files, [".export-42.partial.png"]);

    for malformed in [
        json!({"type":"progress","taskId":"export-42","stage":"rendering","completed":null}),
        json!({"type":"progress","taskId":"export-42","stage":"rendering","total":-1}),
        json!({"type":"failed","taskId":"export-42","saved":[],"failed":[],"residualFiles":[]}),
        json!({"type":"completed","taskId":"export-42","saved":[["mp4","result.mp4"]],"failed":[],"residualFiles":[]}),
    ] {
        assert!(serde_json::from_value::<DesktopExportEvent>(malformed).is_err());
    }
}

#[test]
fn export_requests_and_reconnect_snapshot_have_exact_wire_shapes() {
    for json in [
        r#"{"status":"returned"}"#,
        r#"{"status":"overwriteRequired","files":["sample.png"]}"#,
        r#"{"status":"started","taskId":"export-42"}"#,
    ] {
        let _: ExportDestinationSelection = round_trip(json);
    }
    assert_unknown_fields_denied::<ExportDestinationSelection>(
        json!({"status":"returned"}),
        "files",
    );
    let _: ExportOverwriteConfirmation = round_trip(r#"{"status":"started","taskId":"export-42"}"#);
    let video: PushExportVideoFrameRequest =
        round_trip(r#"{"taskId":"export-42","frameIndex":0,"byteLength":33177600}"#);
    assert_eq!(video.byte_length as usize, EXPORT_RAW_FRAME_BYTES);
    assert_unknown_fields_denied::<PushExportVideoFrameRequest>(
        serde_json::to_value(video).unwrap(),
        "width",
    );
    assert!(
        serde_json::from_value::<PushExportVideoFrameRequest>(json!([
            "export-42",
            0,
            EXPORT_RAW_FRAME_BYTES
        ]))
        .is_err()
    );
    let _: ExportFinishRequest = round_trip(r#"{"taskId":"export-42"}"#);
    let _: ExportFailRequest = round_trip(r#"{"taskId":"export-42","message":"Readback failed"}"#);
    let _: ExportTaskRequest = round_trip(r#"{"taskId":"export-42"}"#);

    let _: ExportCancelRequest = round_trip(r#"{"taskId":"export-42"}"#);
    for invalid in [
        json!(["export-42"]),
        json!({}),
        json!({"taskId":"export-42","reason":"cancelled"}),
        json!({"reservationId":"reservation-42","reason":"destinationReturned"}),
    ] {
        assert!(serde_json::from_value::<ExportCancelRequest>(invalid).is_err());
    }

    let idle: ExportTaskSnapshot = round_trip(
        r#"{
        "activeTaskId":null,"status":"idle","stage":null,
        "progress":null,"recentOpenableTaskId":null
    }"#,
    );
    assert_eq!(idle, ExportTaskSnapshot::default());
    let active: ExportTaskSnapshot = round_trip(
        r#"{
        "activeTaskId":"export-42","status":"running",
        "stage":"rendering","progress":{"completed":58,"total":60,"pngWritten":true},
        "recentOpenableTaskId":"export-41"
    }"#,
    );
    assert_eq!(active.stage, Some(ExportStage::Rendering));
    let mut missing = serde_json::to_value(active).unwrap();
    let mut positional_progress = missing.clone();
    positional_progress["progress"] = json!([58, 60, true]);
    assert!(serde_json::from_value::<ExportTaskSnapshot>(positional_progress).is_err());
    missing.as_object_mut().unwrap().remove("activeTaskId");
    assert!(serde_json::from_value::<ExportTaskSnapshot>(missing).is_err());
}

#[test]
fn export_validation_checks_formats_windows_names_and_frame_bytes() {
    use ExportFormat::{Mp4, Png};
    for formats in [&[Mp4][..], &[Png, Mp4]] {
        validate_export_formats(formats).unwrap();
    }
    for formats in [&[][..], &[Mp4, Mp4], &[Png, Mp4, Png]] {
        assert_eq!(
            validate_export_formats(formats).unwrap_err().code,
            DesktopErrorCode::InvalidRequest
        );
    }
    for name in [
        "抽卡模拟",
        "test.v2",
        "COM10",
        &"😀".repeat(125),
        &"a".repeat(251),
    ] {
        validate_export_base_name(name).unwrap();
    }
    for name in [
        "",
        "..",
        "a.",
        "a ",
        "a\0b",
        "a\nb",
        "a/b",
        "a\\b",
        "a:b",
        "a<b",
        "a>b",
        "a\"b",
        "a|b",
        "a?b",
        "a*b",
        "con",
        "CoNiN$.mp4",
        "conout$ .png",
        "COM¹",
        "LPT².txt",
        "com³ .x",
        &"😀".repeat(126),
        &"a".repeat(252),
    ] {
        assert_eq!(
            validate_export_base_name(name).unwrap_err().code,
            DesktopErrorCode::InvalidRequest,
            "{name:?}"
        );
    }

    assert_eq!(EXPORT_RAW_FRAME_BYTES, 33_177_600);
    let rgba = vec![0; EXPORT_RAW_FRAME_BYTES];
    validate_raw_rgba_frame(EXPORT_WIDTH, EXPORT_HEIGHT, &rgba).unwrap();
    assert!(validate_raw_rgba_frame(EXPORT_HEIGHT, EXPORT_WIDTH, &rgba).is_err());
    assert!(validate_raw_rgba_frame(EXPORT_WIDTH, EXPORT_HEIGHT, &rgba[1..]).is_err());

    let mut png = *b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x0f\x00\x00\x00\x08\x70\x08\x06\0\0\0\0\0\0\0";
    validate_png_dimensions(&png, EXPORT_WIDTH, EXPORT_HEIGHT).unwrap();
    assert!(validate_png_dimensions(&png[..32], EXPORT_WIDTH, EXPORT_HEIGHT).is_err());
    assert!(validate_png_dimensions(&png, EXPORT_HEIGHT, EXPORT_WIDTH).is_err());
    png[11] = 12;
    assert!(validate_png_dimensions(&png, EXPORT_WIDTH, EXPORT_HEIGHT).is_err());
    png[11] = 13;
    png[12] = b'i';
    assert!(validate_png_dimensions(&png, EXPORT_WIDTH, EXPORT_HEIGHT).is_err());
}

#[test]
fn repository_round_trips_both_sources_of_the_same_config() {
    let state: ConfigRepositoryState = round_trip(REPOSITORY);
    let official = &state.official[0];
    let local = &state.local_configs[0];
    assert_eq!(official.status, RepositoryConfigStatus::Installed);
    assert_eq!(local.source, ConfigSource::Local);
    assert_eq!(official.id, local.id);
    assert_ne!(official.name, local.name);
    assert_eq!(
        state.official[1].status,
        RepositoryConfigStatus::UpdateAvailable
    );

    let mut value = serde_json::to_value(state).unwrap();
    value["localConfigs"][0]["items"][0]["path"] = json!("untrusted");
    assert!(serde_json::from_value::<ConfigRepositoryState>(value).is_err());
}

#[test]
fn simulation_request_round_trips_and_checks_ranges_and_selectors() {
    let request: SimulationCommandRequest = round_trip(REQUEST);
    request.validate(2).unwrap();
    let base = serde_json::to_value(&request).unwrap();
    for (field, invalid) in [
        ("totalRuns", json!(0)),
        ("totalRuns", json!(MAX_RUNS + 1)),
        ("threads", json!(0)),
        ("threads", json!(257)),
        ("configId", json!("../example")),
        ("configId", json!("nul")),
        ("configId", json!("a".repeat(65))),
        ("termination", json!("../termination.yaml")),
        ("termination", json!(r"C:\config\termination.yaml")),
        ("termination", json!("termination.yaml:alternate")),
        ("termination", json!("COM¹.yaml")),
        ("termination", json!("..")),
        ("termination", json!("termination.yaml ")),
        ("termination", json!("termination\0.yaml")),
        ("resultItem", json!("9score")),
        ("resultItem", json!("draw-count")),
        ("seed", json!(i64::MIN)),
    ] {
        let mut value = base.clone();
        value[field] = invalid;
        let request: SimulationCommandRequest = serde_json::from_value(value).unwrap();
        assert_eq!(
            request.validate(512).unwrap_err().code,
            DesktopErrorCode::InvalidRequest,
            "{field}"
        );
    }
    assert_eq!(
        request.validate(1).unwrap_err().code,
        DesktopErrorCode::InvalidRequest
    );
    assert_eq!(
        request.validate(0).unwrap_err().code,
        DesktopErrorCode::InvalidRequest
    );
    SimulationCommandRequest {
        threads: 256,
        total_runs: MAX_RUNS,
        ..request
    }
    .validate(512)
    .unwrap();
    assert_unknown_fields_denied::<SimulationCommandRequest>(base, "path");
    assert!(serde_json::from_value::<SimulationCommandRequest>(json!([
        "local",
        "example",
        "termination.yaml",
        "score",
        2,
        123,
        2
    ]))
    .is_err());
    assert_unknown_fields_denied::<CancelSimulationRequest>(json!({"taskId": 41}), "seq");
    assert!(serde_json::from_value::<CancelSimulationRequest>(json!({})).is_err());
    assert!(serde_json::from_value::<CancelSimulationRequest>(json!({"taskId": null})).is_err());
    assert!(serde_json::from_value::<CancelSimulationRequest>(json!([41])).is_err());
    let cancel: CancelSimulationRequest = serde_json::from_value(json!({"taskId": 41})).unwrap();
    cancel.validate().unwrap();
    assert_eq!(cancel.task_id, 41);
    assert_eq!(
        CancelSimulationRequest { task_id: 0 }
            .validate()
            .unwrap_err()
            .code,
        DesktopErrorCode::InvalidRequest
    );
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EventFixtures {
    cancel_race: CancelRace,
    page_switch: PageSwitch,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CancelRace {
    before_cancel: [SimulationTaskEvent; 3],
    late_events: [SimulationTaskEvent; 2],
    cancellation_events: [SimulationTaskEvent; 2],
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PageSwitch {
    new_task_start: SimulationTaskEvent,
    snapshot: SimulationTaskSnapshot,
    deliveries: Vec<Delivery>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Delivery {
    event: SimulationTaskEvent,
    applied: bool,
}

#[test]
fn cancellation_wins_before_commit_and_releases_slot_when_cancelled() {
    let fixtures: EventFixtures = round_trip(EVENTS);
    let mut host = SimulationTaskStateMachine::new();
    let task = 41;
    let race = fixtures.cancel_race;
    let before = [
        host.start(task, 2).unwrap(),
        host.set_stage(task, SimulationStage::Simulating).unwrap(),
        host.progress(task, 1, 2).unwrap(),
    ];
    assert_eq!(before, race.before_cancel);
    assert!(!host.can_commit(task, 1, "9007199254740993", "fixed-example.gsr"));
    assert!(!host.can_commit(task, 2, "18446744073709551616", "fixed-example.gsr"));
    assert!(!host.can_commit(task, 2, "9007199254740993", "../escape.gsr"));
    assert!(host.can_commit(task, 2, "9007199254740993", "fixed-example.gsr"));
    assert_eq!(
        host.request_cancel(task).unwrap(),
        race.cancellation_events[0]
    );
    assert!(!host.can_commit(task, 2, "9007199254740993", "fixed-example.gsr"));

    let late_progress = &race.late_events[0].snapshot;
    assert_eq!(
        host.progress(task, late_progress.completed_runs, late_progress.total_runs),
        None
    );
    let late_success = &race.late_events[1].snapshot;
    assert_eq!(
        host.complete(
            task,
            late_success.total_runs,
            late_success.total_result.clone().unwrap(),
            late_success.result_filename.clone().unwrap()
        ),
        None,
    );
    assert_eq!(host.set_stage(task, SimulationStage::Saving), None);
    assert_eq!(host.fail(task, "late worker error".into()), None);
    assert_eq!(
        host.start(42, 2).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
    assert_eq!(
        host.request_cancel(task).unwrap_err().code,
        DesktopErrorCode::Conflict
    );

    let error: DesktopError = round_trip(ERROR);
    assert_eq!(error.code, DesktopErrorCode::Simulation);
    assert_eq!(host.cancelled(task).unwrap(), race.cancellation_events[1]);

    let page = fixtures.page_switch;
    assert_eq!(host.start(42, 2).unwrap(), page.new_task_start);
    assert_eq!(
        host.set_stage(42, SimulationStage::Simulating)
            .unwrap()
            .snapshot,
        page.snapshot
    );
    assert_eq!(host.progress(task, 2, 2), None);
    assert_eq!(
        host.request_cancel(task).unwrap_err().code,
        DesktopErrorCode::NotFound
    );
    assert_eq!(host.progress(42, 1, 2).unwrap(), page.deliveries[2].event);
    assert_eq!(host.progress(42, 1, 2), None);
    assert_eq!(
        host.set_stage(42, SimulationStage::Saving).unwrap(),
        page.deliveries[5].event
    );
    let success = &page.deliveries[6].event;
    assert_eq!(
        host.complete(42, 2, "9007199254740993".into(), "fixed-example.gsr".into())
            .unwrap(),
        *success,
    );
    assert_eq!(
        host.request_cancel(42).unwrap_err().code,
        DesktopErrorCode::Conflict
    );
}

#[test]
fn candidate_uses_published_analysis_and_per_session_display_contract() {
    let candidate: ResultCandidateSession = round_trip(CANDIDATE);
    let expected: Analysis =
        serde_json::from_str(fixtures::large_total_results().analysis_json).unwrap();
    candidate.analysis.validate().unwrap();
    assert_eq!(candidate.analysis, expected);
    assert_eq!(candidate.analysis.totals.result, "9007199254740993");
    assert_eq!(
        candidate.display,
        DisplayConfig::for_missing_sidecar(expected.result_item.name)
    );
    assert_eq!(candidate.display.fields(), candidate.fields);
    candidate.validate().unwrap();

    let save: SaveResultFieldsRequest = round_trip(SAVE_REQUEST);
    let saved: SavedResultFields = round_trip(SAVED_FIELDS);
    assert_eq!(save.session_id, candidate.session_id);
    assert_eq!(saved.session_id, candidate.session_id);
    assert_eq!(saved.display, DisplayConfig::from_fields(save.fields));
    saved.display.validate().unwrap();
    let confirmation: ConfirmResultSessionRequest = round_trip(r#"{"sessionId":"session-42"}"#);
    let reply: ConfirmResultSessionResponse =
        round_trip(r#"{"confirmed":true,"activeSessionId":"session-42"}"#);
    assert_eq!(
        reply.active_session_id.as_deref(),
        Some(confirmation.session_id.as_str())
    );
    assert_unknown_fields_denied::<SaveResultFieldsRequest>(
        serde_json::from_str(SAVE_REQUEST).unwrap(),
        "path",
    );
    assert!(serde_json::from_value::<ConfirmResultSessionRequest>(json!(["session-42"])).is_err());
    assert!(serde_json::from_value::<SaveResultFieldsRequest>(json!([
        "session-42",
        ["t", "g", "n", "", "", ""]
    ]))
    .is_err());
    assert!(serde_json::from_value::<SaveResultFieldsRequest>(json!({
        "sessionId": "session-42",
        "fields": ["t", "g", "n", "", "", ""]
    }))
    .is_err());
}

#[test]
fn result_candidate_validation_rejects_invalid_display_and_mismatched_fields() {
    let mut candidate: ResultCandidateSession = round_trip(CANDIDATE);
    candidate.fields.charts.summary.note = "A different note".into();
    let mismatch = candidate.validate().unwrap_err();
    assert_eq!(mismatch.code, DesktopErrorCode::InvalidRequest);
    assert!(mismatch.message.contains("fields differ from display"));

    candidate.fields = candidate.display.fields();
    for version in [1, 2, 4] {
        candidate.display.display_version = version;
        assert_eq!(
            candidate.validate().unwrap_err().code,
            DesktopErrorCode::Sidecar
        );
    }

    candidate.display.display_version = DISPLAY_CONFIG_VERSION;
    candidate.display.charts.pmf.bin_width = Some(0);
    candidate.fields = candidate.display.fields();
    assert_eq!(
        candidate.validate().unwrap_err().code,
        DesktopErrorCode::Sidecar
    );

    candidate.display.charts.pmf.bin_width = Some(DISPLAY_CONFIG_MAX_BIN_WIDTH + 1);
    candidate.fields = candidate.display.fields();
    assert_eq!(
        candidate.validate().unwrap_err().code,
        DesktopErrorCode::Sidecar
    );

    candidate.display.charts.pmf.bin_width = None;
    candidate.display.charts.hazard.bin_width = Some(0);
    candidate.fields = candidate.display.fields();
    assert_eq!(
        candidate.validate().unwrap_err().code,
        DesktopErrorCode::Sidecar
    );

    candidate.display.charts.hazard.bin_width = Some(DISPLAY_CONFIG_MAX_BIN_WIDTH + 1);
    candidate.fields = candidate.display.fields();
    assert_eq!(
        candidate.validate().unwrap_err().code,
        DesktopErrorCode::Sidecar
    );

    candidate.display.charts.hazard.bin_width = Some(DISPLAY_CONFIG_MAX_BIN_WIDTH);
    candidate.fields = candidate.display.fields();
    candidate.validate_session_and_display().unwrap();

    candidate.analysis.totals.result = "not-a-number".into();
    candidate.validate_session_and_display().unwrap();
    assert_eq!(
        candidate.validate().unwrap_err().code,
        DesktopErrorCode::Analysis
    );

    let mut invalid_identity: ResultCandidateSession = round_trip(CANDIDATE);
    invalid_identity.filename = "../escape.gsr".into();
    assert_eq!(
        invalid_identity
            .validate_session_and_display()
            .unwrap_err()
            .code,
        DesktopErrorCode::InvalidRequest
    );
    assert_eq!(
        invalid_identity.validate().unwrap_err().code,
        DesktopErrorCode::InvalidRequest
    );
}

#[test]
fn missing_sidecar_uses_the_v3_defaults() {
    let display = DisplayConfig::for_missing_sidecar("积分");
    assert_eq!(display.display_version, 3);
    assert_eq!(display.theme, DisplayTheme::Dark);
    assert_eq!(display.title, "标题待填写");
    assert_eq!(display.subtitle, "副标题待填写");
    assert_eq!(display.target, "目标待填写");
    assert_eq!(display.result_item_name, "积分");
    assert_eq!(display.result_item_unit, "");
    assert_eq!(display.charts.summary.note, DEFAULT_SUMMARY_NOTE);
    assert_eq!(display.charts.cdf.note, "");
    assert_eq!(display.charts.cdf.x_range, ChartXRange::All);
    assert_eq!(display.charts.cdf.markers, CdfMarkerMode::All);
    assert_eq!(display.charts.pmf.note, "");
    assert_eq!(display.charts.pmf.bin_width, None);
    assert_eq!(display.charts.pmf.x_range, ChartXRange::All);
    assert!(display.charts.pmf.show_reference_lines);
    assert_eq!(display.charts.hazard.note, DEFAULT_HAZARD_NOTE);
    assert_eq!(display.charts.hazard.bin_width, None);
    assert!(display.charts.hazard.show_confidence_band);
    assert!(!display.charts.hazard.show_low_sample_tail);

    let light = DisplayConfig::for_missing_sidecar_with_theme("积分", DisplayTheme::Light);
    assert_eq!(light.theme, DisplayTheme::Light);
    assert_eq!(light.fields().theme, DisplayTheme::Light);
    assert_eq!(DisplayConfig::from_fields(light.fields()), light);
}

#[test]
fn sidecar_validates_v3_schema_ranges_enums_unknown_fields_and_utf8_byte_limits() {
    let mut display = DisplayConfig::for_missing_sidecar("积分");
    display.charts.summary.note.clear();
    let compact = serde_json::to_vec(&display).unwrap();
    display.charts.summary.note = "字".repeat((DISPLAY_CONFIG_JSON_BYTE_LIMIT - compact.len()) / 3);
    display
        .charts
        .summary
        .note
        .push_str(&" ".repeat((DISPLAY_CONFIG_JSON_BYTE_LIMIT - compact.len()) % 3));
    assert_eq!(
        serde_json::to_vec(&display).unwrap().len(),
        DISPLAY_CONFIG_JSON_BYTE_LIMIT
    );
    display.validate().unwrap();
    display.charts.summary.note.push('字');
    assert_eq!(
        display.validate().unwrap_err().code,
        DesktopErrorCode::Sidecar
    );

    let mut padded = compact;
    padded.resize(DISPLAY_CONFIG_JSON_BYTE_LIMIT, b' ');
    DisplayConfig::from_sidecar_json(&padded).unwrap();
    padded.push(b' ');
    assert!(DisplayConfig::from_sidecar_json(&padded).is_err());

    let valid_base = serde_json::to_value(DisplayConfig::for_missing_sidecar("积分")).unwrap();

    // Valid theme values round-trip in both DisplayConfig and DisplayFields.
    for (wire_theme, expected_theme) in
        [("dark", DisplayTheme::Dark), ("light", DisplayTheme::Light)]
    {
        let mut candidate = valid_base.clone();
        candidate["theme"] = json!(wire_theme);
        let bytes = serde_json::to_vec(&candidate).unwrap();
        let decoded = DisplayConfig::from_sidecar_json(&bytes).unwrap();
        assert_eq!(decoded.theme, expected_theme);
        assert_eq!(serde_json::to_value(&decoded).unwrap(), candidate);

        let fields = decoded.fields();
        let fields_value = serde_json::to_value(&fields).unwrap();
        assert_eq!(fields_value["theme"], json!(wire_theme));
        assert_eq!(
            serde_json::from_value::<DisplayFields>(fields_value).unwrap(),
            fields
        );
    }

    // Valid boundary bin_width values and all valid enum variants succeed.
    for (x_range, markers, pmf_bw, hazard_bw) in [
        ("all", "all", json!(null), json!(null)),
        ("p995", "key", json!(1), json!(1)),
        (
            "p99",
            "none",
            json!(DISPLAY_CONFIG_MAX_BIN_WIDTH),
            json!(DISPLAY_CONFIG_MAX_BIN_WIDTH),
        ),
    ] {
        let mut candidate = valid_base.clone();
        candidate["charts"]["cdf"]["x_range"] = json!(x_range);
        candidate["charts"]["cdf"]["markers"] = json!(markers);
        candidate["charts"]["pmf"]["x_range"] = json!(x_range);
        candidate["charts"]["pmf"]["bin_width"] = pmf_bw;
        candidate["charts"]["hazard"]["bin_width"] = hazard_bw;
        DisplayConfig::from_sidecar_json(&serde_json::to_vec(&candidate).unwrap()).unwrap();
    }

    // Reject v1 and v2 sidecars (hard break, no migration).
    let legacy_v1 = json!({
        "display_version": 1,
        "title": "",
        "target": "",
        "result_item_name": "积分",
        "note": "",
        "price": "",
        "unit": ""
    });
    let legacy_v2 = json!({
        "display_version": 2,
        "title": "",
        "target": "",
        "result_item_name": "积分",
        "note": "",
        "subtitle": "",
        "result_item_unit": ""
    });
    let mut wrong_version_1 = valid_base.clone();
    wrong_version_1["display_version"] = json!(1);
    let mut wrong_version_2 = valid_base.clone();
    wrong_version_2["display_version"] = json!(2);
    let mut wrong_version_4 = valid_base.clone();
    wrong_version_4["display_version"] = json!(4);
    let mut empty_name = valid_base.clone();
    empty_name["result_item_name"] = json!("");
    let mut missing_charts = valid_base.clone();
    missing_charts.as_object_mut().unwrap().remove("charts");
    let mut missing_theme = valid_base.clone();
    missing_theme.as_object_mut().unwrap().remove("theme");
    let mut legacy_top_note = valid_base.clone();
    legacy_top_note
        .as_object_mut()
        .unwrap()
        .insert("note".into(), json!(""));
    let mut unknown_top = valid_base.clone();
    unknown_top
        .as_object_mut()
        .unwrap()
        .insert("analysis".into(), json!({}));
    let mut unknown_charts = valid_base.clone();
    unknown_charts["charts"]
        .as_object_mut()
        .unwrap()
        .insert("extra".into(), json!({}));
    let mut unknown_summary = valid_base.clone();
    unknown_summary["charts"]["summary"]
        .as_object_mut()
        .unwrap()
        .insert("extra".into(), json!(true));
    let mut unknown_cdf = valid_base.clone();
    unknown_cdf["charts"]["cdf"]
        .as_object_mut()
        .unwrap()
        .insert("bin_width".into(), json!(null));
    let mut unknown_pmf = valid_base.clone();
    unknown_pmf["charts"]["pmf"]
        .as_object_mut()
        .unwrap()
        .insert("markers".into(), json!("all"));
    let mut unknown_hazard = valid_base.clone();
    unknown_hazard["charts"]["hazard"]
        .as_object_mut()
        .unwrap()
        .insert("x_range".into(), json!("all"));
    let mut missing_pmf_bin_width = valid_base.clone();
    missing_pmf_bin_width["charts"]["pmf"]
        .as_object_mut()
        .unwrap()
        .remove("bin_width");
    let mut missing_hazard_bin_width = valid_base.clone();
    missing_hazard_bin_width["charts"]["hazard"]
        .as_object_mut()
        .unwrap()
        .remove("bin_width");
    let mut missing_hazard_chart = valid_base.clone();
    missing_hazard_chart["charts"]
        .as_object_mut()
        .unwrap()
        .remove("hazard");
    let mut positional_charts = valid_base.clone();
    positional_charts["charts"] = json!([
        [""],
        ["", "all", "all"],
        ["", null, "all", true],
        ["", null, true, false]
    ]);
    let mut positional_summary = valid_base.clone();
    positional_summary["charts"]["summary"] = json!([""]);

    let mut invalid_cases = vec![
        legacy_v1,
        legacy_v2,
        wrong_version_1,
        wrong_version_2,
        wrong_version_4,
        empty_name,
        missing_charts,
        missing_theme,
        legacy_top_note,
        unknown_top,
        unknown_charts,
        unknown_summary,
        unknown_cdf,
        unknown_pmf,
        unknown_hazard,
        missing_pmf_bin_width,
        missing_hazard_bin_width,
        missing_hazard_chart,
        positional_charts,
        positional_summary,
        json!([3, "title", "subtitle", "target", "积分", "", {}]),
        json!([3, "dark", "title", "subtitle", "target", "积分", "", {}]),
    ];

    for bad_theme in [
        json!("system"),
        json!("DARK"),
        json!(""),
        json!(null),
        json!(0),
        json!(1),
    ] {
        let mut candidate = valid_base.clone();
        candidate["theme"] = bad_theme.clone();
        invalid_cases.push(candidate);

        let mut fields_value =
            serde_json::to_value(DisplayConfig::for_missing_sidecar("积分").fields()).unwrap();
        fields_value["theme"] = bad_theme;
        assert!(serde_json::from_value::<DisplayFields>(fields_value).is_err());
    }
    let mut fields_missing_theme =
        serde_json::to_value(DisplayConfig::for_missing_sidecar("积分").fields()).unwrap();
    fields_missing_theme
        .as_object_mut()
        .unwrap()
        .remove("theme");
    assert!(serde_json::from_value::<DisplayFields>(fields_missing_theme).is_err());

    for bad_enum in [
        json!("p95"),
        json!("ALL"),
        json!(""),
        json!(null),
        json!(99),
    ] {
        let mut bad_cdf_range = valid_base.clone();
        bad_cdf_range["charts"]["cdf"]["x_range"] = bad_enum.clone();
        invalid_cases.push(bad_cdf_range);

        let mut bad_pmf_range = valid_base.clone();
        bad_pmf_range["charts"]["pmf"]["x_range"] = bad_enum.clone();
        invalid_cases.push(bad_pmf_range);

        let mut bad_markers = valid_base.clone();
        bad_markers["charts"]["cdf"]["markers"] = bad_enum;
        invalid_cases.push(bad_markers);
    }

    for bad_bin_width in [
        json!(0),
        json!(-1),
        json!(-100),
        json!(1.5),
        json!(0.5),
        json!("10"),
        json!(true),
        json!(DISPLAY_CONFIG_MAX_BIN_WIDTH + 1),
        json!(u64::MAX),
    ] {
        let mut bad_pmf = valid_base.clone();
        bad_pmf["charts"]["pmf"]["bin_width"] = bad_bin_width.clone();
        invalid_cases.push(bad_pmf);

        let mut bad_hazard = valid_base.clone();
        bad_hazard["charts"]["hazard"]["bin_width"] = bad_bin_width;
        invalid_cases.push(bad_hazard);
    }

    for bad_bool in [json!(1), json!(0), json!("true"), json!(null)] {
        let mut bad_ref = valid_base.clone();
        bad_ref["charts"]["pmf"]["show_reference_lines"] = bad_bool.clone();
        invalid_cases.push(bad_ref);

        let mut bad_band = valid_base.clone();
        bad_band["charts"]["hazard"]["show_confidence_band"] = bad_bool.clone();
        invalid_cases.push(bad_band);

        let mut bad_tail = valid_base.clone();
        bad_tail["charts"]["hazard"]["show_low_sample_tail"] = bad_bool;
        invalid_cases.push(bad_tail);
    }

    for invalid in invalid_cases {
        let result = DisplayConfig::from_sidecar_json(&serde_json::to_vec(&invalid).unwrap());
        assert_eq!(
            result.unwrap_err().code,
            DesktopErrorCode::Sidecar,
            "expected rejection for {invalid}"
        );
    }

    let fractional_spelling = br#"{"display_version":3.0,"theme":"dark","title":"","subtitle":"","target":"","result_item_name":"score","result_item_unit":"","charts":{"summary":{"note":""},"cdf":{"note":"","x_range":"all","markers":"all"},"pmf":{"note":"","bin_width":5.0,"x_range":"all","show_reference_lines":true},"hazard":{"note":"","bin_width":null,"show_confidence_band":true,"show_low_sample_tail":false}}}"#;
    let decoded = DisplayConfig::from_sidecar_json(fractional_spelling).unwrap();
    assert_eq!(decoded.display_version, 3);
    assert_eq!(decoded.theme, DisplayTheme::Dark);
    assert_eq!(decoded.charts.pmf.bin_width, Some(5));
}

#[test]
fn worker_job_serializes_the_same_owned_snapshot_and_options() {
    let snapshot = fixtures::config_package().snapshot;
    let resolved = ResolvedConfigSnapshot {
        source: ConfigSource::Local,
        config_id: "example".into(),
        snapshot: snapshot.clone(),
    };
    let _: ResolvedConfigSnapshot = round_trip(&serde_json::to_string(&resolved).unwrap());
    let options = SimulationOptions {
        total_runs: 2,
        seed: -42,
        threads: 2,
    };
    let job = WorkerSimulationJob {
        snapshot,
        termination_file: "termination.yaml".into(),
        result_item: "score".into(),
        options: options.clone().into(),
        temp_output_path: r"C:\Results\.session-42.tmp".into(),
    };
    let value = serde_json::to_value(&job).unwrap();
    assert_eq!(
        value["snapshot"]["manifestYaml"],
        resolved.snapshot.manifest_yaml
    );
    assert_eq!(value["terminationFile"], job.termination_file);
    assert_eq!(
        value["options"],
        json!({"totalRuns": 2, "seed": -42, "threads": 2})
    );
    let decoded: WorkerSimulationJob = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(decoded, job);
    assert_eq!(SimulationOptions::from(decoded.options), options);
    let mut invalid = value;
    invalid["snapshot"]["terminations"][0]["path"] = json!("untrusted");
    assert!(serde_json::from_value::<WorkerSimulationJob>(invalid).is_err());
}

#[test]
fn worker_events_and_desktop_snapshots_preserve_canonical_u64_totals() {
    for wire in [
        r#"{"type":"started"}"#,
        r#"{"type":"stage","stage":"loadingConfig"}"#,
        r#"{"type":"progress","completedRuns":1,"totalRuns":2}"#,
        r#"{"type":"completed","totalRuns":2,"totalResult":"9007199254740993","chunksWritten":2,"fileSize":256}"#,
        r#"{"type":"error","message":"disk full"}"#,
    ] {
        let _: WorkerSimulationEvent = round_trip(wire);
        assert_unknown_fields_denied::<WorkerSimulationEvent>(
            serde_json::from_str(wire).unwrap(),
            "taskId",
        );
    }

    let fixtures: EventFixtures = serde_json::from_str(EVENTS).unwrap();
    let snapshot = &fixtures.cancel_race.late_events[1].snapshot;
    for invalid in [
        json!("01"),
        json!("18446744073709551616"),
        json!(9007199254740993u64),
    ] {
        let mut event = json!({"type":"completed","totalRuns":2,"totalResult":invalid,"chunksWritten":2,"fileSize":256});
        assert!(serde_json::from_value::<WorkerSimulationEvent>(event.clone()).is_err());
        let mut value = serde_json::to_value(snapshot).unwrap();
        value["totalResult"] = event["totalResult"].take();
        assert!(serde_json::from_value::<SimulationTaskSnapshot>(value).is_err());
    }
    let mut invalid = snapshot.clone();
    invalid.total_result = Some("012".into());
    assert!(serde_json::to_value(invalid).is_err());
}
