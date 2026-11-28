import { safeFilename } from "./tauri_desktop_contract";

export const EXPORT_WIDTH = 3840;
export const EXPORT_HEIGHT = 2160;
export const EXPORT_FPS = 60;
export const EXPORT_FRAME_COUNT = 60;
export const EXPORT_PNG_FRAME = 57;
export const EXPORT_RAW_FRAME_BYTES = EXPORT_WIDTH * EXPORT_HEIGHT * 4;
export const EXPORT_EVENT_NAME = "export://event";

export const EXPORT_HEADER_TASK_ID = "x-export-task-id";
export const EXPORT_HEADER_FRAME_INDEX = "x-export-frame-index";
export const EXPORT_HEADER_WIDTH = "x-export-width";
export const EXPORT_HEADER_HEIGHT = "x-export-height";

const EXPORT_FORMATS = ["mp4", "png"] as const;
const EXPORT_STAGES = ["preparing", "rendering", "finalizing"] as const;
const PREPARATION_STAGES = [
  "savingFields",
  "buildingSnapshot",
  "awaitingDestination",
  "cancelling",
] as const;
const CANCEL_REASONS = ["cancelled", "destinationReturned"] as const;
const CLEANUP_STATUSES = ["clean", "blocked"] as const;
const TASK_STATUSES = [
  "idle",
  "preparing",
  "running",
  "cancelling",
  "completed",
  "cancelled",
  "failed",
  "cleanupBlocked",
] as const;

export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export type ExportStage = (typeof EXPORT_STAGES)[number];
export type ExportPreparationStage = (typeof PREPARATION_STAGES)[number];
export type ExportCancelReason = (typeof CANCEL_REASONS)[number];
export type ExportCleanupStatus = (typeof CLEANUP_STATUSES)[number];
export type ExportTaskStatus = (typeof TASK_STATUSES)[number];
export type ExportSnapshotStage = ExportPreparationStage | ExportStage;

export type ExportPreparationRequest = {
  sessionId: string;
  formats: ExportFormat[];
  baseName: string;
};
export type ExportPreparationAccepted = { reservationId: string };
export type ExportDestinationRequest = { reservationId: string };
export type ExportDestinationSelection =
  | { status: "returned" }
  | { status: "overwriteRequired"; files: string[] }
  | { status: "started"; taskId: string };
export type ExportOverwriteConfirmRequest = { reservationId: string };
export type ExportOverwriteConfirmation = { status: "started"; taskId: string };
export type ExportFrameAck = {
  taskId: string;
  frameIndex: number;
  accepted: boolean;
};
export type PushExportVideoFrameRequest = {
  taskId: string;
  frameIndex: number;
  byteLength: number;
};
export type ExportFinishRequest = { taskId: string };
export type ExportFailRequest = { taskId: string; message: string };
export type ExportCancelRequest =
  | { reservationId: string; reason: ExportCancelReason; taskId?: never }
  | { taskId: string; reservationId?: never; reason?: never };
export type ExportTaskRequest = { taskId: string };

export type ExportArtifact = { format: ExportFormat; fileName: string };
export type ExportTerminalDetails = {
  taskId: string;
  saved: ExportArtifact[];
  failed: ExportFormat[];
  cleanupStatus: ExportCleanupStatus;
  residualFiles: string[];
  cleanupMessage?: string;
};
export type ExportTaskProgress = {
  completed?: number;
  total?: number;
  pngWritten?: boolean;
  format?: ExportFormat;
  committed?: number;
  artifactTotal?: number;
};

export type DesktopExportEvent =
  | {
      type: "preparationStatus";
      reservationId: string;
      stage: ExportPreparationStage;
    }
  | { type: "preparationReady"; reservationId: string }
  | {
      type: "preparationCancelled";
      reservationId: string;
      reason: ExportCancelReason;
    }
  | { type: "preparationFailed"; reservationId: string; message: string }
  | {
      type: "started";
      reservationId: string;
      taskId: string;
      formats: ExportFormat[];
      baseName: string;
    }
  | ({
      type: "progress";
      taskId: string;
      stage: ExportStage;
    } & ExportTaskProgress)
  | { type: "cancelling"; taskId: string }
  | ({ type: "completed" } & ExportTerminalDetails)
  | ({ type: "cancelled" } & ExportTerminalDetails)
  | ({ type: "failed"; message: string } & ExportTerminalDetails)
  | { type: "cleanupRetrying"; taskId: string }
  | {
      type: "cleanupFailed";
      taskId: string;
      message: string;
      residualFiles: string[];
    }
  | { type: "cleanupCompleted"; taskId: string };

export type DesktopExportEvents = { [EXPORT_EVENT_NAME]: DesktopExportEvent };

export type ExportTaskSnapshot = {
  activeReservationId: string | null;
  activeTaskId: string | null;
  status: ExportTaskStatus;
  stage: ExportSnapshotStage | null;
  progress: ExportTaskProgress | null;
  cleanupBlocked: boolean;
  residualFiles: string[];
  recentOpenableTaskId: string | null;
};

type Validator = (value: unknown) => boolean;
type Fields = Record<string, Validator>;

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("export payload must be an object");
  return value as Record<string, unknown>;
}

function checkFields(
  value: unknown,
  required: Fields,
  optional: Fields = {},
): void {
  const object = record(value);
  for (const [key, field] of Object.entries(object)) {
    const validator = Object.hasOwn(required, key)
      ? required[key]
      : Object.hasOwn(optional, key)
        ? optional[key]
        : undefined;
    if (!validator?.(field)) throw new Error(`invalid export field ${key}`);
  }
  for (const key of Object.keys(required)) {
    if (!Object.hasOwn(object, key))
      throw new Error(`missing export field ${key}`);
  }
}

const string = (value: unknown): value is string => typeof value === "string";
const boolean = (value: unknown) => typeof value === "boolean";
const u32 = (value: unknown) =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 0xffff_ffff;
const oneOf =
  <T extends string>(choices: readonly T[]) =>
  (value: unknown): value is T =>
    choices.some((choice) => value === choice);
const arrayOf =
  (validate: Validator): Validator =>
  (value) =>
    Array.isArray(value) && Array.from(value).every(validate);
const nullable =
  (validate: Validator): Validator =>
  (value) =>
    value === null || validate(value);

const format = oneOf(EXPORT_FORMATS);
const stage = oneOf(EXPORT_STAGES);
const preparationStage = oneOf(PREPARATION_STAGES);
const reason = oneOf(CANCEL_REASONS);
const formats = arrayOf(format);
const strings = arrayOf(string);
const task = { taskId: string };
const reservation = { reservationId: string };
const progress = {
  completed: u32,
  total: u32,
  pngWritten: boolean,
  format,
  committed: u32,
  artifactTotal: u32,
};

export function validateExportFormats(value: unknown): ExportFormat[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2)
    throw new Error("expected one or two export formats");
  if (!formats(value)) throw new Error("invalid export format");
  if (value.length !== new Set(value).size)
    throw new Error("duplicate export format");
  return value as ExportFormat[];
}

export function validateExportBaseName(value: unknown): string {
  if (!safeFilename(value) || value.length > 251)
    throw new Error("invalid export base name");
  return value;
}

export function validateRawRgbaFrame(
  width: number,
  height: number,
  bytes: Uint8Array | Uint8ClampedArray,
): void {
  if (width !== EXPORT_WIDTH || height !== EXPORT_HEIGHT)
    throw new Error("expected a 3840x2160 RGBA frame");
  if (bytes.byteLength !== EXPORT_RAW_FRAME_BYTES)
    throw new Error(
      `expected ${EXPORT_RAW_FRAME_BYTES} RGBA bytes, got ${bytes.byteLength}`,
    );
}

const PNG_IHDR_PREFIX = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44,
  0x52,
];

export function validatePngDimensions(
  png: Uint8Array,
  expectedWidth: number,
  expectedHeight: number,
): void {
  if (
    png.byteLength < 33 ||
    !PNG_IHDR_PREFIX.every((byte, index) => png[index] === byte)
  )
    throw new Error("invalid PNG signature or IHDR");
  const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  if (!width || !height || width !== expectedWidth || height !== expectedHeight)
    throw new Error(
      `expected a ${expectedWidth}x${expectedHeight} PNG, got ${width}x${height}`,
    );
}

export function validateExportPreparationRequest(
  value: unknown,
): ExportPreparationRequest {
  checkFields(value, { sessionId: string, formats, baseName: string });
  const request = value as ExportPreparationRequest;
  if (!request.sessionId) throw new Error("invalid result session id");
  validateExportFormats(request.formats);
  validateExportBaseName(request.baseName);
  return request;
}

export function validateExportPreparationAccepted(
  value: unknown,
): ExportPreparationAccepted {
  checkFields(value, reservation);
  return value as ExportPreparationAccepted;
}

export const validateExportDestinationRequest =
  validateExportPreparationAccepted;
export const validateExportOverwriteConfirmRequest =
  validateExportDestinationRequest;

export function validateExportDestinationSelection(
  value: unknown,
): ExportDestinationSelection {
  switch (record(value).status) {
    case "returned":
      checkFields(value, { status: oneOf(["returned"]) });
      break;
    case "overwriteRequired":
      checkFields(value, {
        status: oneOf(["overwriteRequired"]),
        files: strings,
      });
      break;
    case "started":
      return validateExportOverwriteConfirmation(value);
    default:
      throw new Error("invalid export destination status");
  }
  return value as ExportDestinationSelection;
}

export function validateExportOverwriteConfirmation(
  value: unknown,
): ExportOverwriteConfirmation {
  checkFields(value, { status: oneOf(["started"]), ...task });
  return value as ExportOverwriteConfirmation;
}

export function validateExportFrameAck(value: unknown): ExportFrameAck {
  checkFields(value, { ...task, frameIndex: u32, accepted: boolean });
  return value as ExportFrameAck;
}

export function validatePushExportVideoFrameRequest(
  value: unknown,
): PushExportVideoFrameRequest {
  checkFields(value, { ...task, frameIndex: u32, byteLength: u32 });
  return value as PushExportVideoFrameRequest;
}

export function validateExportTaskRequest(value: unknown): ExportTaskRequest {
  checkFields(value, task);
  return value as ExportTaskRequest;
}

export const validateExportFinishRequest = validateExportTaskRequest;

export function validateExportFailRequest(value: unknown): ExportFailRequest {
  checkFields(value, { ...task, message: string });
  return value as ExportFailRequest;
}

export function validateExportCancelRequest(
  value: unknown,
): ExportCancelRequest {
  const request = record(value);
  checkFields(
    value,
    Object.hasOwn(request, "reservationId") ? { ...reservation, reason } : task,
  );
  return value as ExportCancelRequest;
}

export function validateExportArtifact(value: unknown): ExportArtifact {
  checkFields(value, { format, fileName: string });
  return value as ExportArtifact;
}

const terminal = {
  ...task,
  saved: arrayOf((value) => Boolean(validateExportArtifact(value))),
  failed: formats,
  cleanupStatus: oneOf(CLEANUP_STATUSES),
  residualFiles: strings,
};
const terminalOptional = { cleanupMessage: string };

export function validateExportTerminalDetails(
  value: unknown,
): ExportTerminalDetails {
  checkFields(value, terminal, terminalOptional);
  return value as ExportTerminalDetails;
}

export function validateDesktopExportEvent(value: unknown): DesktopExportEvent {
  const tag = { type: string };
  switch (record(value).type) {
    case "preparationStatus":
      checkFields(value, { ...tag, ...reservation, stage: preparationStage });
      break;
    case "preparationReady":
      checkFields(value, { ...tag, ...reservation });
      break;
    case "preparationCancelled":
      checkFields(value, { ...tag, ...reservation, reason });
      break;
    case "preparationFailed":
      checkFields(value, { ...tag, ...reservation, message: string });
      break;
    case "started":
      checkFields(value, {
        ...tag,
        ...reservation,
        ...task,
        formats,
        baseName: string,
      });
      break;
    case "progress":
      checkFields(value, { ...tag, ...task, stage }, progress);
      break;
    case "cancelling":
    case "cleanupRetrying":
    case "cleanupCompleted":
      checkFields(value, { ...tag, ...task });
      break;
    case "completed":
    case "cancelled":
      checkFields(value, { ...tag, ...terminal }, terminalOptional);
      break;
    case "failed":
      checkFields(
        value,
        { ...tag, ...terminal, message: string },
        terminalOptional,
      );
      break;
    case "cleanupFailed":
      checkFields(value, {
        ...tag,
        ...task,
        message: string,
        residualFiles: strings,
      });
      break;
    default:
      throw new Error("invalid export event type");
  }
  return value as DesktopExportEvent;
}

export function validateExportTaskProgress(value: unknown): ExportTaskProgress {
  checkFields(value, {}, progress);
  return value as ExportTaskProgress;
}

export function validateExportTaskSnapshot(value: unknown): ExportTaskSnapshot {
  checkFields(value, {
    activeReservationId: nullable(string),
    activeTaskId: nullable(string),
    status: oneOf(TASK_STATUSES),
    stage: nullable((value) => stage(value) || preparationStage(value)),
    progress: nullable((value) => Boolean(validateExportTaskProgress(value))),
    cleanupBlocked: boolean,
    residualFiles: strings,
    recentOpenableTaskId: nullable(string),
  });
  return value as ExportTaskSnapshot;
}
