import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  EXPORT_EVENT_NAME,
  EXPORT_FPS,
  EXPORT_FRAME_COUNT,
  EXPORT_HEADER_FRAME_INDEX,
  EXPORT_HEADER_TASK_ID,
  EXPORT_HEIGHT,
  EXPORT_PNG_FRAME,
  EXPORT_RAW_FRAME_BYTES,
  EXPORT_WIDTH,
  validateExportBaseName,
  validateExportFormats,
  type DesktopExportEvent,
  type ExportDestinationRequest,
  type ExportFrameAck,
} from "./tauri_export_contract";

const fixtures = resolve(
  __dirname,
  "../../crates/gachasimulate-desktop-contract/fixtures",
);

function fixture<T = unknown>(filename: string): T {
  return JSON.parse(readFileSync(resolve(fixtures, filename), "utf8")) as T;
}

test("shared export fixtures round-trip with TS contract types", () => {
  const request = fixture<ExportDestinationRequest>(
    "export-destination-request.json",
  );
  assert.deepEqual(JSON.parse(JSON.stringify(request)), request);
  assert.deepEqual(validateExportFormats(request.formats), request.formats);
  assert.equal(validateExportBaseName(request.baseName), request.baseName);

  const ack = fixture<ExportFrameAck>("export-frame-ack.json");
  assert.deepEqual(JSON.parse(JSON.stringify(ack)), ack);
  assert.equal(ack.frameIndex, EXPORT_PNG_FRAME);
  assert.equal(ack.accepted, true);

  const events = fixture<DesktopExportEvent[]>("export-events.json");
  assert.deepEqual(JSON.parse(JSON.stringify(events)), events);
  const failure = events.find((event) => event.type === "failed");
  assert.ok(failure);
  assert.deepEqual(failure.residualFiles, [".export-42.partial.png"]);
  assert.deepEqual(failure.failed, ["png"]);
  assert.deepEqual(failure.saved, [
    { format: "mp4", fileName: "抽卡模拟.mp4" },
  ]);
});

test("validates user-input export formats and Windows base names", () => {
  assert.deepEqual(validateExportFormats(["png"]), ["png"]);
  assert.deepEqual(validateExportFormats(["png", "mp4"]), ["png", "mp4"]);
  for (const formats of [[], ["png", "png"], ["png", "mp4", "png"], ["webm"]]) {
    assert.throws(() => validateExportFormats(formats));
  }
  for (const name of ["抽卡模拟", "test.v2", "COM10", "a".repeat(251)]) {
    assert.equal(validateExportBaseName(name), name);
  }
  for (const name of [
    "",
    "a.",
    "a/b",
    "con",
    "CoNiN$.mp4",
    "COM¹",
    "a".repeat(252),
  ]) {
    assert.throws(() => validateExportBaseName(name), name);
  }
});

test("canonical export transport constants match visualize defaults", () => {
  assert.equal(EXPORT_EVENT_NAME, "export://event");
  assert.deepEqual(
    [EXPORT_HEADER_TASK_ID, EXPORT_HEADER_FRAME_INDEX],
    ["x-export-task-id", "x-export-frame-index"],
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
});
