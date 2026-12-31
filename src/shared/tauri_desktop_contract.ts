import { validate_display_config } from "../visualize/data/validate_display_config";
import type { Analysis } from "../visualize/types/analysis";
import {
  DEFAULT_DISPLAY_THEME,
  DISPLAY_CONFIG_MAX_BIN_WIDTH,
  DISPLAY_CONFIG_VERSION,
  type CdfChartDisplayConfig,
  type CdfMarkerMode,
  type ChartDisplayConfigs,
  type ChartType,
  type ChartXRange,
  type DisplayConfig,
  type DisplayTheme,
  type HazardChartDisplayConfig,
  type PmfChartDisplayConfig,
  type SummaryChartDisplayConfig,
} from "../visualize/types/display_config";
import type { AppLink } from "./app_info";
import type {
  ConfigItem,
  ConfigSource,
  InstalledConfig,
} from "./installed_config";
import type { DisplayFields } from "./result_editor";
import type {
  DesktopExportEvent,
  ExportCancelRequest,
  ExportDestinationRequest,
  ExportDestinationSelection,
  ExportFailRequest,
  ExportFinishRequest,
  ExportFrameAck,
  ExportOverwriteConfirmation,
  ExportTaskRequest,
  ExportTaskSnapshot,
  PushExportVideoFrameRequest,
} from "./tauri_export_contract";
import { EXPORT_EVENT_NAME } from "./tauri_export_contract";

export {
  DEFAULT_DISPLAY_THEME,
  DISPLAY_CONFIG_MAX_BIN_WIDTH,
  DISPLAY_CONFIG_VERSION,
};
export type {
  Analysis,
  AppLink,
  CdfChartDisplayConfig,
  CdfMarkerMode,
  ChartDisplayConfigs,
  ChartType,
  ChartXRange,
  ConfigItem,
  ConfigSource,
  DisplayConfig,
  DisplayFields,
  DisplayTheme,
  HazardChartDisplayConfig,
  InstalledConfig,
  PmfChartDisplayConfig,
  SummaryChartDisplayConfig,
};
export type { InstalledTermination } from "./installed_config";

export const MAX_RUNS = 1_000_000_007;
export const MAX_DESKTOP_THREADS = 256;
export const DISPLAY_CONFIG_JSON_BYTE_LIMIT = 16 * 1024 * 1024;
export const SIMULATION_EVENT_NAME = "simulation://event";
export const DESKTOP_OPEN_GSR_EVENT_NAME = "desktop://open-gsr-requested";
export const DESKTOP_GSR_DRAG_EVENT_NAME = "desktop://gsr-drag-state";

export type DesktopGsrDragState = {
  active: boolean;
  valid: boolean;
};

export type DesktopErrorCode =
  | "invalidRequest"
  | "notFound"
  | "conflict"
  | "cancelled"
  | "io"
  | "compile"
  | "repository"
  | "simulation"
  | "analysis"
  | "sidecar"
  | "internal"
  | "notImplemented";
export type DesktopError = { code: DesktopErrorCode; message: string };

export type RepositoryConfigStatus =
  | "available"
  | "installed"
  | "updateAvailable"
  | "removed";
export type RepositoryConfig = {
  id: string;
  name: string;
  description: string;
  status: RepositoryConfigStatus;
};
export type ConfigRepositoryState = {
  official: RepositoryConfig[];
  localDirectory: string | null;
  localConfigs: InstalledConfig[];
  sourceError: string | null;
  localError: string | null;
};

export type SimulationCommandRequest = {
  configSource: ConfigSource;
  configId: string;
  termination: string;
  resultItem: string;
  totalRuns: number;
  seed: number;
  threads: number;
};

export type SimulationStatus =
  | "idle"
  | "starting"
  | "running"
  | "saving"
  | "completed"
  | "failed"
  | "cancelling"
  | "cancelled";
export type SimulationStage = "loadingConfig" | "simulating" | "saving";
/** Canonical unsigned 64-bit decimal string. Use BigInt for arithmetic. */
export type U64Decimal = string;
export type SimulationTaskSnapshot = {
  taskId: number | null;
  seq: number;
  status: SimulationStatus;
  stage: SimulationStage | null;
  completedRuns: number;
  totalRuns: number;
  totalResult: U64Decimal | null;
  resultFilename: string | null;
  message: string | null;
};
export type SimulationTaskEvent = {
  taskId: number;
  seq: number;
  snapshot: SimulationTaskSnapshot;
};
export type CancelSimulationRequest = { taskId: number };

export type ResultCandidateSession = {
  sessionId: string;
  filename: string;
  fields: DisplayFields;
  analysis: Analysis;
  display: DisplayConfig;
};
export type ConfirmResultSessionRequest = { sessionId: string };
export type ConfirmResultSessionResponse = {
  confirmed: boolean;
  activeSessionId: string | null;
};
export type SaveResultFieldsRequest = {
  sessionId: string;
  fields: DisplayFields;
};
export type SavedResultFields = { sessionId: string; display: DisplayConfig };

/** Named invoke arguments. Command failures reject with DesktopError. */
export type DesktopCommands = {
  open_app_link: { args: { link: AppLink }; result: void };
  open_data_directory: { args: undefined; result: void };
  open_logs_directory: { args: undefined; result: void };
  list_configs: { args: undefined; result: InstalledConfig[] };
  get_config_repository_state: {
    args: undefined;
    result: ConfigRepositoryState;
  };
  refresh_config_repository: {
    args: { force?: boolean } | undefined;
    result: ConfigRepositoryState;
  };
  install_config: { args: { id: string }; result: ConfigRepositoryState };
  update_config: { args: { id: string }; result: ConfigRepositoryState };
  uninstall_config: { args: { id: string }; result: ConfigRepositoryState };
  select_local_config_directory: {
    args: undefined;
    result: ConfigRepositoryState;
  };
  get_logical_cpu_count: { args: undefined; result: number };
  get_simulation_state: { args: undefined; result: SimulationTaskSnapshot };
  start_simulation: {
    args: { request: SimulationCommandRequest };
    result: SimulationTaskSnapshot;
  };
  cancel_simulation: {
    args: { request: CancelSimulationRequest };
    result: SimulationTaskSnapshot;
  };
  open_results_directory: { args: undefined; result: void };
  select_gsr_result: {
    args: { defaultTheme?: DisplayTheme } | undefined;
    result: ResultCandidateSession | null;
  };
  take_pending_gsr_result: {
    args: { defaultTheme?: DisplayTheme } | undefined;
    result: ResultCandidateSession | null;
  };
  open_simulation_result: {
    args: { defaultTheme?: DisplayTheme } | undefined;
    result: ResultCandidateSession;
  };
  confirm_result_session: {
    args: { request: ConfirmResultSessionRequest };
    result: ConfirmResultSessionResponse;
  };
  save_result_fields: {
    args: { request: SaveResultFieldsRequest };
    result: SavedResultFields;
  };
  select_export_destination: {
    args: { request: ExportDestinationRequest };
    result: ExportDestinationSelection;
  };
  confirm_export_overwrite: {
    args: undefined;
    result: ExportOverwriteConfirmation;
  };
  push_export_video_frame: {
    args: { request: PushExportVideoFrameRequest };
    result: ExportFrameAck;
  };
  push_export_png: {
    args: ArrayBuffer;
    result: ExportFrameAck;
  };
  finish_export_frames: {
    args: { request: ExportFinishRequest };
    result: void;
  };
  fail_export_task: {
    args: { request: ExportFailRequest };
    result: void;
  };
  cancel_export: {
    args: { request: ExportCancelRequest };
    result: void;
  };
  open_export_directory: {
    args: { request: ExportTaskRequest };
    result: void;
  };
  get_export_state: {
    args: undefined;
    result: ExportTaskSnapshot;
  };
};
export type DesktopCommand = keyof DesktopCommands;
export type DesktopArgs<C extends DesktopCommand> = DesktopCommands[C]["args"];
export type DesktopResponse<C extends DesktopCommand> =
  DesktopCommands[C]["result"];
export type DesktopEvents = {
  [SIMULATION_EVENT_NAME]: SimulationTaskEvent;
  [EXPORT_EVENT_NAME]: DesktopExportEvent;
  [DESKTOP_OPEN_GSR_EVENT_NAME]: void;
  [DESKTOP_GSR_DRAG_EVENT_NAME]: DesktopGsrDragState;
};

function exactObject(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  const actual = Object.keys(value);
  if (
    actual.length !== keys.length ||
    actual.some((key) => !keys.includes(key))
  ) {
    throw new Error(`${label} has unexpected or missing fields`);
  }
  return value as Record<string, unknown>;
}

function safeInteger(
  value: unknown,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max
  );
}

function windowsDevice(stem: string): boolean {
  return /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])$/i.test(
    stem.replace(/ +$/, ""),
  );
}

export function safeFilename(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !/[. ]$|[<>:"/\\|?*]/.test(value) &&
    !Array.from(value).some((character) => character.charCodeAt(0) <= 31) &&
    !windowsDevice(value.split(".", 1)[0])
  );
}

export function validateSimulationCommandRequest(
  value: unknown,
  maxThreads: number,
): SimulationCommandRequest {
  const request = exactObject(
    value,
    [
      "configSource",
      "configId",
      "termination",
      "resultItem",
      "totalRuns",
      "seed",
      "threads",
    ],
    "simulation request",
  );
  if (request.configSource !== "installed" && request.configSource !== "local")
    throw new Error("invalid configSource");
  if (
    typeof request.configId !== "string" ||
    !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(request.configId) ||
    windowsDevice(request.configId)
  )
    throw new Error("invalid configId");
  if (!safeFilename(request.termination))
    throw new Error("termination must be a safe filename");
  if (
    typeof request.resultItem !== "string" ||
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(request.resultItem)
  )
    throw new Error("resultItem must be an item identifier");
  if (!safeInteger(request.totalRuns, 1, MAX_RUNS))
    throw new Error(`totalRuns must be in 1..=${MAX_RUNS}`);
  if (!safeInteger(request.seed, Number.MIN_SAFE_INTEGER))
    throw new Error("seed must be a JavaScript safe integer");
  const limit = Math.min(maxThreads, MAX_DESKTOP_THREADS);
  if (
    !Number.isSafeInteger(maxThreads) ||
    !safeInteger(request.threads, 1, limit)
  )
    throw new Error(`threads must be in 1..=${limit}`);
  return value as SimulationCommandRequest;
}

export function validateDisplayConfig(value: unknown): DisplayConfig {
  const display = validate_display_config(value);
  if (
    new TextEncoder().encode(JSON.stringify(display)).byteLength >
    DISPLAY_CONFIG_JSON_BYTE_LIMIT
  )
    throw new Error("DisplayConfig sidecar exceeds 16 MiB");
  return display;
}
