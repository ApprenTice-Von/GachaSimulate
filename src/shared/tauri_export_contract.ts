import { EXPORT_FRAME_COUNT } from "../visualize/animation/export_frame";
import { ANIMATION_COMPLETION_FRAME } from "../visualize/animation/timeline";
import { CANVAS_HEIGHT, CANVAS_WIDTH, VIDEO_FPS } from "../visualize/constants";
import { safeFilename } from "./tauri_desktop_contract";

export const EXPORT_WIDTH = CANVAS_WIDTH;
export const EXPORT_HEIGHT = CANVAS_HEIGHT;
export const EXPORT_FPS = VIDEO_FPS;
export { EXPORT_FRAME_COUNT };
export const EXPORT_PNG_FRAME = ANIMATION_COMPLETION_FRAME;
export const EXPORT_RAW_FRAME_BYTES = EXPORT_WIDTH * EXPORT_HEIGHT * 4;
export const EXPORT_EVENT_NAME = "export://event";

export const EXPORT_HEADER_TASK_ID = "x-export-task-id";
export const EXPORT_HEADER_FRAME_INDEX = "x-export-frame-index";

const EXPORT_FORMATS = ["mp4", "png"] as const;

export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export type ExportStage = "preparing" | "rendering" | "finalizing";
export type ExportTaskStatus =
  | "idle"
  | "running"
  | "cancelling"
  | "completed"
  | "cancelled"
  | "failed";

export type ExportDestinationRequest = {
  sessionId: string;
  formats: ExportFormat[];
  baseName: string;
};
export type ExportDestinationSelection =
  | { status: "returned" }
  | { status: "overwriteRequired"; files: string[] }
  | { status: "started"; taskId: string };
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
export type ExportCancelRequest = { taskId: string };
export type ExportTaskRequest = { taskId: string };

export type ExportArtifact = { format: ExportFormat; fileName: string };
export type ExportTerminalDetails = {
  taskId: string;
  saved: ExportArtifact[];
  failed: ExportFormat[];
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
      type: "started";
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
  | ({ type: "failed"; message: string } & ExportTerminalDetails);

export type ExportTaskSnapshot = {
  activeTaskId: string | null;
  status: ExportTaskStatus;
  stage: ExportStage | null;
  progress: ExportTaskProgress | null;
  recentOpenableTaskId: string | null;
};

export function validateExportFormats(value: unknown): ExportFormat[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2)
    throw new Error("expected one or two export formats");
  if (
    !value.every((entry) => EXPORT_FORMATS.some((choice) => choice === entry))
  )
    throw new Error("invalid export format");
  if (value.length !== new Set(value).size)
    throw new Error("duplicate export format");
  return value as ExportFormat[];
}

export function validateExportBaseName(value: unknown): string {
  if (!safeFilename(value) || value.length > 251)
    throw new Error("invalid export base name");
  return value;
}
