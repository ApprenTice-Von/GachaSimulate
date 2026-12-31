import {
  DESKTOP_GSR_DRAG_EVENT_NAME,
  DESKTOP_OPEN_GSR_EVENT_NAME,
  SIMULATION_EVENT_NAME,
  type AppLink,
  type CancelSimulationRequest,
  type ConfigRepositoryState,
  type ConfirmResultSessionRequest,
  type ConfirmResultSessionResponse,
  type DesktopCommand,
  type DesktopError,
  type DesktopErrorCode,
  type DesktopGsrDragState,
  type DisplayTheme,
  type InstalledConfig,
  type ResultCandidateSession,
  type SaveResultFieldsRequest,
  type SavedResultFields,
  type SimulationCommandRequest,
  type SimulationTaskEvent,
  type SimulationTaskSnapshot,
} from "../shared/tauri_desktop_contract";
import {
  EXPORT_EVENT_NAME,
  EXPORT_HEADER_FRAME_INDEX,
  EXPORT_HEADER_TASK_ID,
  type DesktopExportEvent,
  type ExportCancelRequest,
  type ExportDestinationRequest,
  type ExportDestinationSelection,
  type ExportFailRequest,
  type ExportFinishRequest,
  type ExportFrameAck,
  type ExportOverwriteConfirmation,
  type ExportTaskRequest,
  type ExportTaskSnapshot,
  type PushExportVideoFrameRequest,
} from "../shared/tauri_export_contract";

export type TauriUnlisten = () => void;

export interface TauriTransport {
  invoke<T>(
    command: DesktopCommand,
    args?: Record<string, unknown>,
  ): Promise<T>;
  invokeRaw?<T>(
    command: DesktopCommand,
    body: ArrayBuffer,
    headers: Record<string, string>,
  ): Promise<T>;
  listen<T>(
    event: string,
    handler: (payload: T) => void,
  ): Promise<TauriUnlisten>;
}

export class DesktopCommandError extends Error {
  readonly code: DesktopErrorCode | "unknown";

  constructor(code: DesktopErrorCode | "unknown", message: string) {
    super(message);
    this.name = "DesktopCommandError";
    this.code = code;
  }
}

const KNOWN_ERROR_CODES = new Set<DesktopErrorCode>([
  "invalidRequest",
  "notFound",
  "conflict",
  "cancelled",
  "io",
  "compile",
  "repository",
  "simulation",
  "analysis",
  "sidecar",
  "internal",
  "notImplemented",
]);

export function toDesktopError(reason: unknown): DesktopCommandError {
  if (reason instanceof DesktopCommandError) return reason;
  if (reason && typeof reason === "object") {
    const record = reason as Partial<DesktopError> & { message?: unknown };
    if (
      typeof record.code === "string" &&
      KNOWN_ERROR_CODES.has(record.code as DesktopErrorCode) &&
      typeof record.message === "string"
    ) {
      return new DesktopCommandError(
        record.code as DesktopErrorCode,
        record.message,
      );
    }
    if (typeof record.message === "string") {
      return new DesktopCommandError("unknown", record.message);
    }
  }
  return new DesktopCommandError("unknown", String(reason));
}

export interface TauriDesktopClient {
  openAppLink(link: AppLink): Promise<void>;
  openDataDirectory(): Promise<void>;
  openLogsDirectory(): Promise<void>;
  listConfigs(): Promise<InstalledConfig[]>;
  getConfigRepositoryState(): Promise<ConfigRepositoryState>;
  refreshConfigRepository(force?: boolean): Promise<ConfigRepositoryState>;
  installConfig(id: string): Promise<ConfigRepositoryState>;
  updateConfig(id: string): Promise<ConfigRepositoryState>;
  uninstallConfig(id: string): Promise<ConfigRepositoryState>;
  selectLocalConfigDirectory(): Promise<ConfigRepositoryState>;
  getLogicalCpuCount(): Promise<number>;
  getSimulationState(): Promise<SimulationTaskSnapshot>;
  startSimulation(
    request: SimulationCommandRequest,
  ): Promise<SimulationTaskSnapshot>;
  cancelSimulation(
    request: CancelSimulationRequest,
  ): Promise<SimulationTaskSnapshot>;
  openResultsDirectory(): Promise<void>;
  selectGsrResult(
    defaultTheme?: DisplayTheme,
  ): Promise<ResultCandidateSession | null>;
  takePendingGsrResult(
    defaultTheme?: DisplayTheme,
  ): Promise<ResultCandidateSession | null>;
  openSimulationResult(
    defaultTheme?: DisplayTheme,
  ): Promise<ResultCandidateSession>;
  confirmResultSession(
    request: ConfirmResultSessionRequest,
  ): Promise<ConfirmResultSessionResponse>;
  saveResultFields(
    request: SaveResultFieldsRequest,
  ): Promise<SavedResultFields>;
  selectExportDestination(
    request: ExportDestinationRequest,
  ): Promise<ExportDestinationSelection>;
  confirmExportOverwrite(): Promise<ExportOverwriteConfirmation>;
  pushExportVideoFrame(
    request: PushExportVideoFrameRequest,
  ): Promise<ExportFrameAck>;
  pushExportPng(
    taskId: string,
    frameIndex: number,
    pngBytes: ArrayBuffer,
  ): Promise<ExportFrameAck>;
  finishExportFrames(request: ExportFinishRequest): Promise<void>;
  failExportTask(request: ExportFailRequest): Promise<void>;
  cancelExport(request: ExportCancelRequest): Promise<void>;
  openExportDirectory(request: ExportTaskRequest): Promise<void>;
  getExportState(): Promise<ExportTaskSnapshot>;
  onExportEvent(
    listener: (event: DesktopExportEvent) => void,
  ): Promise<TauriUnlisten>;
  onSimulationEvent(
    listener: (event: SimulationTaskEvent) => void,
  ): Promise<TauriUnlisten>;
  onOpenGsrRequested(listener: () => void): Promise<TauriUnlisten>;
  onGsrDragState(
    listener: (state: DesktopGsrDragState) => void,
  ): Promise<TauriUnlisten>;
}

export function createTauriDesktopClient(
  transport: TauriTransport,
): TauriDesktopClient {
  const call = async <T>(
    command: DesktopCommand,
    args?: Record<string, unknown>,
  ): Promise<T> => {
    try {
      return await transport.invoke<T>(command, args);
    } catch (reason) {
      throw toDesktopError(reason);
    }
  };

  return {
    openAppLink: (link) => call<void>("open_app_link", { link }),
    openDataDirectory: () => call<void>("open_data_directory"),
    openLogsDirectory: () => call<void>("open_logs_directory"),
    listConfigs: () => call<InstalledConfig[]>("list_configs"),
    getConfigRepositoryState: () =>
      call<ConfigRepositoryState>("get_config_repository_state"),
    refreshConfigRepository: (force) =>
      call<ConfigRepositoryState>(
        "refresh_config_repository",
        force === undefined ? undefined : { force },
      ),
    installConfig: (id) =>
      call<ConfigRepositoryState>("install_config", { id }),
    updateConfig: (id) => call<ConfigRepositoryState>("update_config", { id }),
    uninstallConfig: (id) =>
      call<ConfigRepositoryState>("uninstall_config", { id }),
    selectLocalConfigDirectory: () =>
      call<ConfigRepositoryState>("select_local_config_directory"),
    getLogicalCpuCount: () => call<number>("get_logical_cpu_count"),
    getSimulationState: () =>
      call<SimulationTaskSnapshot>("get_simulation_state"),
    startSimulation: (request) =>
      call<SimulationTaskSnapshot>("start_simulation", { request }),
    cancelSimulation: (request) =>
      call<SimulationTaskSnapshot>("cancel_simulation", { request }),
    openResultsDirectory: () => call<void>("open_results_directory"),
    selectGsrResult: (defaultTheme) =>
      call<ResultCandidateSession | null>(
        "select_gsr_result",
        defaultTheme === undefined ? undefined : { defaultTheme },
      ),
    takePendingGsrResult: (defaultTheme) =>
      call<ResultCandidateSession | null>(
        "take_pending_gsr_result",
        defaultTheme === undefined ? undefined : { defaultTheme },
      ),
    openSimulationResult: (defaultTheme) =>
      call<ResultCandidateSession>(
        "open_simulation_result",
        defaultTheme === undefined ? undefined : { defaultTheme },
      ),
    confirmResultSession: (request) =>
      call<ConfirmResultSessionResponse>("confirm_result_session", { request }),
    saveResultFields: (request) =>
      call<SavedResultFields>("save_result_fields", { request }),
    selectExportDestination: (request) =>
      call<ExportDestinationSelection>("select_export_destination", {
        request,
      }),
    confirmExportOverwrite: () =>
      call<ExportOverwriteConfirmation>("confirm_export_overwrite"),
    pushExportVideoFrame: (request) =>
      call<ExportFrameAck>("push_export_video_frame", { request }),
    pushExportPng: async (taskId, frameIndex, pngBytes) => {
      if (!transport.invokeRaw) {
        throw new DesktopCommandError(
          "notImplemented",
          "raw binary IPC transport is unavailable",
        );
      }
      try {
        return await transport.invokeRaw<ExportFrameAck>(
          "push_export_png",
          pngBytes,
          {
            [EXPORT_HEADER_TASK_ID]: taskId,
            [EXPORT_HEADER_FRAME_INDEX]: String(frameIndex),
          },
        );
      } catch (reason) {
        throw toDesktopError(reason);
      }
    },
    finishExportFrames: (request) =>
      call<void>("finish_export_frames", { request }),
    failExportTask: (request) => call<void>("fail_export_task", { request }),
    cancelExport: (request) => call<void>("cancel_export", { request }),
    openExportDirectory: (request) =>
      call<void>("open_export_directory", { request }),
    getExportState: () => call<ExportTaskSnapshot>("get_export_state"),
    onExportEvent: async (listener) => {
      try {
        return await transport.listen<DesktopExportEvent>(
          EXPORT_EVENT_NAME,
          listener,
        );
      } catch (reason) {
        throw toDesktopError(reason);
      }
    },
    onSimulationEvent: async (listener) => {
      try {
        return await transport.listen<SimulationTaskEvent>(
          SIMULATION_EVENT_NAME,
          listener,
        );
      } catch (reason) {
        throw toDesktopError(reason);
      }
    },
    onOpenGsrRequested: async (listener) => {
      try {
        return await transport.listen<void>(DESKTOP_OPEN_GSR_EVENT_NAME, () =>
          listener(),
        );
      } catch (reason) {
        throw toDesktopError(reason);
      }
    },
    onGsrDragState: async (listener) => {
      try {
        return await transport.listen<DesktopGsrDragState>(
          DESKTOP_GSR_DRAG_EVENT_NAME,
          listener,
        );
      } catch (reason) {
        throw toDesktopError(reason);
      }
    },
  };
}
