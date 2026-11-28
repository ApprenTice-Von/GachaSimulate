import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  EXPORT_EVENT_NAME,
  EXPORT_FPS,
  EXPORT_FRAME_COUNT,
  EXPORT_HEADER_FRAME_INDEX,
  EXPORT_HEADER_HEIGHT,
  EXPORT_HEADER_TASK_ID,
  EXPORT_HEADER_WIDTH,
  EXPORT_HEIGHT,
  EXPORT_PNG_FRAME,
  EXPORT_RAW_FRAME_BYTES,
  EXPORT_WIDTH,
  validateDesktopExportEvent,
  validateExportBaseName,
  validateExportCancelRequest,
  validateExportDestinationSelection,
  validateExportFormats,
  validateExportFrameAck,
  validateExportPreparationRequest,
  validateExportTaskSnapshot,
  validatePngDimensions,
  validateRawRgbaFrame,
} from "./tauri_export_contract";

const fixtures = resolve(
  __dirname,
  "../../crates/gachasimulate-desktop-contract/fixtures",
);

function fixture<T = unknown>(filename: string): T {
  return JSON.parse(readFileSync(resolve(fixtures, filename), "utf8")) as T;
}

test("preparation request and frame ack round-trip the Rust fixtures", () => {
  const sample = fixture("export-preparation-request.json");
  const request = validateExportPreparationRequest(sample);
  assert.deepEqual(JSON.parse(JSON.stringify(request)), sample);
  for (const invalid of [
    { sessionId: "" },
    { outputPath: "C:\\Exports" },
    { formats: ["png", "png"] },
    { baseName: "conin$.png" },
  ]) {
    assert.throws(() =>
      validateExportPreparationRequest({ ...request, ...invalid }),
    );
  }

  const ackSample = fixture("export-frame-ack.json");
  const ack = validateExportFrameAck(ackSample);
  assert.deepEqual(JSON.parse(JSON.stringify(ack)), ackSample);
  assert.equal(ack.frameIndex, EXPORT_PNG_FRAME);
  assert.equal(ack.accepted, true);
  for (const frameIndex of [-1, 0.5, 2 ** 32, "57"]) {
    assert.throws(() => validateExportFrameAck({ ...ack, frameIndex }));
  }
  assert.throws(() => validateExportFrameAck({ ...ack, bytes: [] }));
});

test("export events round-trip the Rust fixture and enforce variant fields", () => {
  const sample = fixture<Record<string, unknown>[]>("export-events.json");
  const events = sample.map(validateDesktopExportEvent);
  assert.deepEqual(JSON.parse(JSON.stringify(events)), sample);
  for (const event of events) {
    assert.throws(() =>
      validateDesktopExportEvent({ ...event, unexpected: null }),
    );
  }
  const failure = events.find((event) => event.type === "failed");
  assert.ok(failure);
  assert.equal(failure.cleanupStatus, "blocked");
  assert.deepEqual(failure.failed, ["png"]);
  assert.deepEqual(failure.saved, [
    { format: "mp4", fileName: "抽卡模拟.mp4" },
  ]);
  assert.throws(() =>
    validateDesktopExportEvent({
      ...failure,
      saved: [{ ...failure.saved[0], path: "C:\\Exports" }],
    }),
  );
  assert.throws(() =>
    validateDesktopExportEvent({
      type: "progress",
      taskId: "export-42",
      stage: "rendering",
      completed: null,
    }),
  );
});

test("destination, cancellation and reconnect payloads match the wire shapes", () => {
  for (const selection of [
    { status: "returned" },
    { status: "overwriteRequired", files: ["sample.png"] },
    { status: "started", taskId: "export-42" },
  ]) {
    assert.deepEqual(validateExportDestinationSelection(selection), selection);
  }
  assert.throws(() =>
    validateExportDestinationSelection({ status: "returned", files: [] }),
  );

  for (const request of [
    { taskId: "export-42" },
    { reservationId: "reservation-42", reason: "destinationReturned" },
  ]) {
    assert.deepEqual(validateExportCancelRequest(request), request);
  }
  for (const invalid of [
    ["export-42"],
    { reservationId: "reservation-42" },
    { taskId: "export-42", reason: "cancelled" },
    {
      taskId: "export-42",
      reservationId: "reservation-42",
      reason: "cancelled",
    },
    { reservationId: "reservation-42", reason: "destination-returned" },
  ]) {
    assert.throws(() => validateExportCancelRequest(invalid));
  }

  const idle = {
    activeReservationId: null,
    activeTaskId: null,
    status: "idle",
    stage: null,
    progress: null,
    cleanupBlocked: false,
    residualFiles: [],
    recentOpenableTaskId: null,
  };
  const active = {
    ...idle,
    activeTaskId: "export-42",
    status: "running",
    stage: "rendering",
    progress: { completed: 58, total: 60, pngWritten: true },
    recentOpenableTaskId: "export-41",
  };
  assert.deepEqual(validateExportTaskSnapshot(idle), idle);
  assert.deepEqual(validateExportTaskSnapshot(active), active);
  assert.throws(() =>
    validateExportTaskSnapshot({ ...active, activeReservationId: undefined }),
  );
  assert.throws(() =>
    validateExportTaskSnapshot({ ...active, progress: { frameCount: 60 } }),
  );
});

test("validates formats and Windows names using UTF-16 component lengths", () => {
  assert.deepEqual(validateExportFormats(["png"]), ["png"]);
  assert.deepEqual(validateExportFormats(["png", "mp4"]), ["png", "mp4"]);
  for (const formats of [[], ["png", "png"], ["png", "mp4", "png"], ["webm"]]) {
    assert.throws(() => validateExportFormats(formats));
  }
  for (const name of [
    "抽卡模拟",
    "test.v2",
    "COM10",
    "😀".repeat(125),
    "a".repeat(251),
  ]) {
    assert.equal(validateExportBaseName(name), name);
  }
  for (const name of [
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
    'a"b',
    "a|b",
    "a?b",
    "a*b",
    "con",
    "CoNiN$.mp4",
    "conout$ .png",
    "COM¹",
    "LPT².txt",
    "com³ .x",
    "😀".repeat(126),
    "a".repeat(252),
  ]) {
    assert.throws(() => validateExportBaseName(name), name);
  }
});

test("validates frame transport constants and 4K RGBA and PNG dimensions", () => {
  assert.equal(EXPORT_EVENT_NAME, "export://event");
  assert.deepEqual(
    [
      EXPORT_HEADER_TASK_ID,
      EXPORT_HEADER_FRAME_INDEX,
      EXPORT_HEADER_WIDTH,
      EXPORT_HEADER_HEIGHT,
    ],
    [
      "x-export-task-id",
      "x-export-frame-index",
      "x-export-width",
      "x-export-height",
    ],
  );
  assert.deepEqual(
    [
      EXPORT_WIDTH,
      EXPORT_HEIGHT,
      EXPORT_FPS,
      EXPORT_FRAME_COUNT,
      EXPORT_PNG_FRAME,
    ],
    [3840, 2160, 60, 60, 57],
  );
  assert.equal(EXPORT_RAW_FRAME_BYTES, 33_177_600);
  const rgba = new Uint8ClampedArray(EXPORT_RAW_FRAME_BYTES);
  validateRawRgbaFrame(EXPORT_WIDTH, EXPORT_HEIGHT, rgba);
  assert.throws(() => validateRawRgbaFrame(EXPORT_HEIGHT, EXPORT_WIDTH, rgba));
  assert.throws(() =>
    validateRawRgbaFrame(EXPORT_WIDTH, EXPORT_HEIGHT, rgba.subarray(1)),
  );

  const png = Buffer.from(
    "0089504e470d0a1a0a0000000d4948445200000f0000000870080600000000000000",
    "hex",
  ).subarray(1);
  validatePngDimensions(png, EXPORT_WIDTH, EXPORT_HEIGHT);
  assert.throws(() =>
    validatePngDimensions(png.subarray(0, 32), EXPORT_WIDTH, EXPORT_HEIGHT),
  );
  assert.throws(() => validatePngDimensions(png, EXPORT_HEIGHT, EXPORT_WIDTH));
  png[11] = 12;
  assert.throws(() => validatePngDimensions(png, EXPORT_WIDTH, EXPORT_HEIGHT));
  png[11] = 13;
  png[12] = 0x69;
  assert.throws(() => validatePngDimensions(png, EXPORT_WIDTH, EXPORT_HEIGHT));
});
