import {
  validateExportBaseName,
  validateExportFormats,
  type DesktopExportEvent,
  type ExportCancelRequest,
  type ExportFormat,
  type ExportStage,
  type ExportTerminalDetails,
} from "../shared/tauri_export_contract";
import type { CurveViewModel } from "../visualize/data/curve_model";
import type { TauriDesktopClient, TauriUnlisten } from "./desktop_client";
import {
  TauriExportRunner,
  type TauriExportRunnerOptions,
} from "./tauri_export_runner";

export type TauriExportContext = Readonly<{
  session_id: string;
  default_base_name: string;
}> | null;

export type ExportContext = TauriExportContext;

export type ExportNotice = Readonly<{
  kind: "success" | "cancelled" | "error";
  message: string;
  task_id?: string;
  saved?: readonly ExportFormat[];
  failed?: readonly ExportFormat[];
}>;

export type ExportDialogTerminal =
  | Readonly<{
      type: "completed" | "cancelled";
      task_id: string;
      saved: ReadonlyArray<{ format: ExportFormat; file_name: string }>;
      failed: readonly ExportFormat[];
      cleanup_status: "clean" | "blocked";
      residual_files: readonly string[];
      cleanup_message?: string;
    }>
  | Readonly<{
      type: "failed";
      message: string;
      task_id: string;
      saved: ReadonlyArray<{ format: ExportFormat; file_name: string }>;
      failed: readonly ExportFormat[];
      cleanup_status: "clean" | "blocked";
      residual_files: readonly string[];
      cleanup_message?: string;
    }>;

export type ExportDialogProgress = Readonly<{
  stage: ExportStage;
  completed?: number;
  total?: number;
  png_written?: boolean;
  format?: ExportFormat;
  committed?: number;
  artifact_total?: number;
}>;

export type ExportFlow =
  | Readonly<{ phase: "closed" }>
  | Readonly<{ phase: "editing"; editing_focus: "name" | "directory" }>
  | Readonly<{ phase: "preparing"; reservation_id: string | null }>
  | Readonly<{
      phase: "choosing_destination" | "handing_off";
      reservation_id: string;
    }>
  | Readonly<{
      phase: "confirming_overwrite";
      reservation_id: string;
      overwrite_files: readonly string[];
    }>
  | Readonly<{
      phase: "started" | "cancel_confirm";
      task_id: string;
      progress: ExportDialogProgress;
      png_written: boolean;
    }>
  | Readonly<{
      phase: "cancelling";
      target:
        | {
            reservation_id: string | null;
            reason: "cancelled" | "destination-returned";
          }
        | { task_id: string };
    }>
  | Readonly<{
      phase: "cleanup_blocked" | "cleanup_retrying";
      task_id: string;
      terminal: ExportDialogTerminal;
      cleanup_error: string;
      residual_files: readonly string[];
    }>;

export type ExportWorkflowState = Readonly<{
  flow: ExportFlow;
  formats: readonly ExportFormat[];
  base_name: string;
  validation_error: string | null;
  notice: ExportNotice | null;
  live_message: string;
}>;

type TauriExportClientApi = Pick<
  TauriDesktopClient,
  | "prepareExport"
  | "selectExportDestination"
  | "confirmExportOverwrite"
  | "pushExportVideoFrame"
  | "pushExportPng"
  | "finishExportFrames"
  | "failExportTask"
  | "cancelExport"
  | "retryExportCleanup"
  | "openExportDirectory"
  | "getExportState"
  | "exitAfterExportCleanup"
  | "onExportEvent"
>;

function message_of(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function to_legacy_terminal(
  type: "completed" | "cancelled" | "failed",
  details: ExportTerminalDetails,
  message?: string,
) {
  const base = {
    task_id: details.taskId,
    saved: details.saved.map((item) => ({
      format: item.format,
      file_name: item.fileName,
    })),
    failed: [...details.failed],
    cleanup_status: details.cleanupStatus,
    residual_files: [...details.residualFiles],
    ...(details.cleanupMessage !== undefined
      ? { cleanup_message: details.cleanupMessage }
      : {}),
  };
  if (type === "failed") {
    return { type, message: message ?? "导出失败", ...base } as const;
  }
  return { type, ...base } as const;
}

function notice_for_terminal(
  type: "completed" | "cancelled" | "failed",
  details: ExportTerminalDetails,
  message?: string,
): ExportNotice {
  return {
    kind:
      type === "completed"
        ? "success"
        : type === "cancelled"
          ? "cancelled"
          : "error",
    message:
      type === "completed"
        ? "导出完成"
        : type === "cancelled"
          ? "已取消导出"
          : (message ?? "导出失败"),
    task_id: details.taskId,
    saved: details.saved.map((item) => item.format),
    failed: [...details.failed],
  };
}

function reservation_of(flow: ExportFlow): string | null {
  if ("reservation_id" in flow) return flow.reservation_id;
  if (flow.phase === "cancelling" && "reservation_id" in flow.target) {
    return flow.target.reservation_id ?? null;
  }
  return null;
}

function task_of(flow: ExportFlow): string | null {
  if ("task_id" in flow) return flow.task_id;
  if (flow.phase === "cancelling" && "task_id" in flow.target) {
    return flow.target.task_id ?? null;
  }
  return null;
}

/**
 * Tauri-side export workflow controller.
 *
 * Waits for pending DisplayConfig saves before reserving an export, freezes the
 * saved `CurveViewModel` snapshot, drives the Rust host handshake, and hands
 * accepted tasks to the detached `TauriExportRunner` frame pump.
 */
export class TauriExportWorkflowController {
  private state: ExportWorkflowState = {
    flow: { phase: "closed" },
    formats: ["mp4", "png"],
    base_name: "",
    validation_error: null,
    notice: null,
    live_message: "",
  };
  private readonly listeners = new Set<() => void>();
  private generation = 0;
  private cleanup_attempt = 0;
  private readonly early_events = new Map<string, DesktopExportEvent>();
  private frozen_snapshot: CurveViewModel | null = null;
  private active_formats: readonly ExportFormat[] = ["mp4", "png"];
  private readonly runner: TauriExportRunner;

  constructor(
    private readonly client: TauriExportClientApi,
    private readonly options: {
      readonly before_prepare?: (session_id: string) => Promise<void>;
      readonly get_saved_model: () => CurveViewModel | null;
      readonly runner_options?: TauriExportRunnerOptions;
    },
  ) {
    this.runner = new TauriExportRunner(
      {
        pushExportVideoFrame: (req) => this.client.pushExportVideoFrame!(req),
        pushExportPng: (taskId, frameIndex, bytes) =>
          this.client.pushExportPng!(taskId, frameIndex, bytes),
        finishExportFrames: (req) => this.client.finishExportFrames!(req),
        failExportTask: (req) => this.client.failExportTask!(req),
      },
      options.runner_options,
    );
  }

  get_snapshot = (): ExportWorkflowState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  connect = (): (() => void) => {
    let active = true;
    let unlisten: TauriUnlisten | null = null;
    this.runner.attach();
    if (this.client.onExportEvent) {
      void this.client
        .onExportEvent((event) => {
          if (active) this.on_event(event);
        })
        .then((fn) => {
          if (active) {
            unlisten = fn;
          } else {
            fn();
          }
        })
        .catch(() => undefined);
    }
    if (this.client.getExportState) {
      void this.client
        .getExportState()
        .then((snapshot) => {
          if (
            active &&
            snapshot.cleanupBlocked &&
            snapshot.activeTaskId &&
            this.state.flow.phase === "closed"
          ) {
            this.enter_cleanup_blocked_from_snapshot(snapshot);
          }
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
      unlisten?.();
      this.runner.detach();
      this.generation += 1;
      this.early_events.clear();
    };
  };

  private enter_cleanup_blocked_from_snapshot(
    snapshot: {
      readonly activeTaskId: string | null;
      readonly residualFiles: readonly string[];
    },
    message = "导出已结束，但残留资源清理失败",
  ): boolean {
    if (!snapshot.activeTaskId) return false;
    this.runner.abort(snapshot.activeTaskId);
    this.transition(
      {
        phase: "cleanup_blocked",
        task_id: snapshot.activeTaskId,
        terminal: {
          type: "failed",
          task_id: snapshot.activeTaskId,
          saved: [],
          failed: [...this.active_formats],
          cleanup_status: "blocked",
          residual_files: [...snapshot.residualFiles],
          message,
        },
        cleanup_error: "导出资源清理失败，请重试清理或退出应用",
        residual_files: [...snapshot.residualFiles],
      },
      { live_message: "导出已结束，但资源清理失败" },
    );
    return true;
  }

  private async reconcile_startup_failure(
    run: number,
    fallback_message: string,
  ): Promise<void> {
    if (this.client.getExportState) {
      try {
        const snapshot = await this.client.getExportState();
        if (run !== this.generation) return;
        if (snapshot.cleanupBlocked && snapshot.activeTaskId) {
          this.enter_cleanup_blocked_from_snapshot(snapshot, fallback_message);
          return;
        }
      } catch {
        // Fall through to error notice when status query also fails.
      }
    }
    if (
      run === this.generation &&
      this.state.flow.phase !== "cleanup_blocked"
    ) {
      this.finish({ kind: "error", message: fallback_message });
    }
  }

  private update(patch: Partial<ExportWorkflowState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private transition(
    flow: ExportFlow,
    patch: Partial<Omit<ExportWorkflowState, "flow">> = {},
  ): void {
    this.update({ ...patch, flow });
  }

  private finish(notice: ExportNotice | null): void {
    this.generation += 1;
    this.early_events.clear();
    this.frozen_snapshot = null;
    this.transition({ phase: "closed" }, { notice, live_message: "" });
  }

  open = (context: ExportContext): boolean => {
    if (!context || this.state.flow.phase !== "closed") return false;
    this.generation += 1;
    this.early_events.clear();
    this.frozen_snapshot = null;
    this.transition(
      { phase: "editing", editing_focus: "name" },
      {
        formats: ["mp4", "png"],
        base_name: context.default_base_name,
        validation_error: null,
        notice: null,
        live_message: "",
      },
    );
    return true;
  };

  private validation_error(
    base_name: string,
    formats: readonly ExportFormat[],
  ): string | null {
    try {
      validateExportBaseName(base_name);
      validateExportFormats(formats);
      return null;
    } catch (reason) {
      return message_of(reason);
    }
  }

  set_base_name = (base_name: string): void => {
    if (this.state.flow.phase !== "editing") return;
    this.update({
      base_name,
      validation_error: this.validation_error(base_name, this.state.formats),
    });
  };

  toggle_format = (format: ExportFormat): void => {
    if (this.state.flow.phase !== "editing") return;
    const formats = this.state.formats.includes(format)
      ? this.state.formats.filter((value) => value !== format)
      : [...this.state.formats, format];
    this.update({
      formats,
      validation_error: this.validation_error(this.state.base_name, formats),
    });
  };

  start_preparation = async (context: ExportContext): Promise<void> => {
    if (!context || this.state.flow.phase !== "editing") return;
    const { base_name, formats } = this.state;
    const validation_error = this.validation_error(base_name, formats);
    if (validation_error) {
      this.update({ validation_error });
      return;
    }
    const run = ++this.generation;
    this.active_formats = [...formats];
    this.transition(
      { phase: "preparing", reservation_id: null },
      { validation_error: null, live_message: "正在保存展示字段" },
    );
    try {
      if (this.options.before_prepare) {
        await this.options.before_prepare(context.session_id);
        if (run !== this.generation) return;
        if (this.get_snapshot().flow.phase === "cancelling") {
          this.finish({ kind: "cancelled", message: "已取消导出" });
          return;
        }
      }
      // Freeze the saved CurveViewModel snapshot AFTER all pending saves finish.
      const saved_model = this.options.get_saved_model();
      if (!saved_model) {
        throw new Error("当前结果会话不可导出，请重新选择结果。");
      }
      this.frozen_snapshot = saved_model;

      const { reservationId } = await this.client.prepareExport!({
        sessionId: context.session_id,
        baseName: base_name,
        formats: [...formats],
      });
      if (run !== this.generation) return;
      const flow = this.get_snapshot().flow;
      if (flow.phase === "preparing") {
        this.transition({ ...flow, reservation_id: reservationId });
      } else if (flow.phase === "cancelling") {
        this.transition({
          ...flow,
          target: { reservation_id: reservationId, reason: "cancelled" },
        });
      } else {
        return;
      }

      const early = this.early_events.get(reservationId);
      this.early_events.clear();
      if (early) {
        this.on_event(early);
      }

      const current = this.get_snapshot().flow;
      if (
        run === this.generation &&
        current.phase === "cancelling" &&
        "reservation_id" in current.target &&
        current.target.reservation_id
      ) {
        await this.send_cancel(current.target, {
          phase: "preparing",
          reservation_id: reservationId,
        });
      } else if (
        run === this.generation &&
        current.phase === "preparing" &&
        current.reservation_id === reservationId &&
        !early
      ) {
        // Proceed immediately if host already finished preparation synchronously.
        void this.choose_destination(reservationId);
      }
    } catch (reason) {
      if (run === this.generation) {
        this.finish({ kind: "error", message: message_of(reason) });
      }
    }
  };

  private async choose_destination(reservation_id: string): Promise<void> {
    if (this.state.flow.phase === "choosing_destination") return;
    const run = this.generation;
    this.transition({ phase: "choosing_destination", reservation_id });
    try {
      const result = await this.client.selectExportDestination!({
        reservationId: reservation_id,
      });
      if (run !== this.generation) return;
      const current_flow = this.get_snapshot().flow;
      if (result.status === "started") {
        this.started(reservation_id, result.taskId);
      } else if (
        result.status === "overwriteRequired" &&
        current_flow.phase === "choosing_destination" &&
        reservation_of(current_flow) === reservation_id
      ) {
        this.transition({
          phase: "confirming_overwrite",
          reservation_id,
          overwrite_files: result.files,
        });
      } else if (
        result.status === "returned" &&
        current_flow.phase === "choosing_destination" &&
        reservation_of(current_flow) === reservation_id
      ) {
        this.generation += 1;
        this.early_events.clear();
        this.transition(
          { phase: "editing", editing_focus: "directory" },
          { live_message: "" },
        );
      }
    } catch (reason) {
      if (
        run === this.generation &&
        reservation_of(this.state.flow) === reservation_id
      ) {
        await this.reconcile_startup_failure(run, message_of(reason));
      }
    }
  }

  confirm_overwrite = async (): Promise<void> => {
    const flow = this.state.flow;
    if (flow.phase !== "confirming_overwrite") return;
    const { reservation_id } = flow;
    const run = this.generation;
    this.transition({ phase: "handing_off", reservation_id });
    try {
      const result = await this.client.confirmExportOverwrite!({
        reservationId: reservation_id,
      });
      if (run === this.generation) {
        this.started(reservation_id, result.taskId);
      }
    } catch (reason) {
      if (
        run === this.generation &&
        reservation_of(this.state.flow) === reservation_id
      ) {
        await this.reconcile_startup_failure(run, message_of(reason));
      }
    }
  };

  private launch_runner(task_id: string): void {
    if (this.runner.is_active(task_id)) return;
    const snapshot = this.frozen_snapshot;
    if (!snapshot) {
      void this.client.failExportTask!({
        taskId: task_id,
        message: "导出快照不可用",
      }).catch(() => undefined);
      return;
    }
    void this.runner.start({
      taskId: task_id,
      formats: this.active_formats,
      snapshot,
    });
  }

  private started(reservation_id: string, task_id: string): void {
    const flow = this.state.flow;
    if (flow.phase === "started" && flow.task_id === task_id) return;
    if (reservation_of(flow) !== reservation_id) return;
    const running = {
      phase: "started" as const,
      task_id,
      progress: { stage: "preparing" as const },
      png_written: false,
    };
    if (flow.phase === "cancelling") {
      const target = { task_id };
      this.transition({ phase: "cancelling", target });
      void this.send_cancel(target, running);
      return;
    }
    this.transition(running, { live_message: "正在准备导出" });
    this.launch_runner(task_id);
  }

  cancel_or_return = (): void => {
    const flow = this.state.flow;
    if (flow.phase === "editing") {
      this.finish(null);
    } else if (flow.phase === "started") {
      this.transition({ ...flow, phase: "cancel_confirm" });
    } else if (flow.phase === "cancel_confirm") {
      this.transition({ ...flow, phase: "started" });
    } else if (flow.phase === "preparing" && !flow.reservation_id) {
      this.transition(
        {
          phase: "cancelling",
          target: { reservation_id: null, reason: "cancelled" },
        },
        { live_message: "正在取消导出" },
      );
    } else {
      const reservation_id = reservation_of(flow);
      if (
        !reservation_id ||
        flow.phase === "cancelling" ||
        flow.phase === "handing_off"
      ) {
        return;
      }
      const target = {
        reservation_id,
        reason:
          flow.phase === "confirming_overwrite"
            ? ("destination-returned" as const)
            : ("cancelled" as const),
      };
      this.transition(
        { phase: "cancelling", target },
        { live_message: "正在取消导出" },
      );
      void this.send_cancel(target, flow);
    }
  };

  confirm_cancel = (): void => {
    const flow = this.state.flow;
    if (flow.phase !== "cancel_confirm") return;
    const target = { task_id: flow.task_id };
    this.transition(
      { phase: "cancelling", target },
      { live_message: "正在取消导出" },
    );
    void this.send_cancel(target, { ...flow, phase: "started" });
  };

  private async send_cancel(
    target: Extract<ExportFlow, { phase: "cancelling" }>["target"],
    fallback: ExportFlow,
  ): Promise<void> {
    const run = this.generation;
    try {
      let request: ExportCancelRequest;
      if ("reason" in target) {
        if (!target.reservation_id) return;
        request = {
          reservationId: target.reservation_id,
          reason:
            target.reason === "destination-returned"
              ? "destinationReturned"
              : "cancelled",
        };
      } else {
        request = { taskId: target.task_id };
      }
      await this.client.cancelExport!(request);
      if ("task_id" in target) {
        this.runner.abort(target.task_id);
      }
    } catch (reason) {
      const error_message = message_of(reason);
      if ("task_id" in target && this.client.getExportState) {
        try {
          const snapshot = await this.client.getExportState();
          if (run !== this.generation) return;
          if (snapshot.cleanupBlocked && snapshot.activeTaskId) {
            this.enter_cleanup_blocked_from_snapshot(snapshot, error_message);
            return;
          }
          if (
            snapshot.activeTaskId === target.task_id &&
            snapshot.status === "cancelling"
          ) {
            this.runner.abort(target.task_id);
            return;
          }
          if (snapshot.activeTaskId !== target.task_id) {
            this.runner.abort(target.task_id);
            if (this.state.flow.phase === "cancelling") {
              this.finish({ kind: "error", message: error_message });
            }
            return;
          }
        } catch {
          // If status query also fails, restore fallback so active runner is not orphaned.
        }
      }
      const flow = this.state.flow;
      if (
        run === this.generation &&
        flow.phase === "cancelling" &&
        flow.target === target
      ) {
        this.transition(fallback, {
          notice: { kind: "error", message: error_message },
          live_message: error_message,
        });
        if (fallback.phase === "started") {
          this.launch_runner(fallback.task_id);
        } else if (fallback.phase === "preparing" && fallback.reservation_id) {
          void this.choose_destination(fallback.reservation_id);
        }
      }
    }
  }

  retry_cleanup = async (): Promise<void> => {
    const flow = this.state.flow;
    if (flow.phase !== "cleanup_blocked") return;
    const attempt = ++this.cleanup_attempt;
    const run = this.generation;
    this.transition(
      { ...flow, phase: "cleanup_retrying" },
      { live_message: "正在重试清理导出资源" },
    );
    try {
      await this.client.retryExportCleanup!({ taskId: flow.task_id });
    } catch (reason) {
      const current = this.state.flow;
      if (
        run === this.generation &&
        attempt === this.cleanup_attempt &&
        current.phase === "cleanup_retrying" &&
        current.task_id === flow.task_id
      ) {
        this.transition(
          {
            ...current,
            phase: "cleanup_blocked",
            cleanup_error: message_of(reason),
          },
          { live_message: "导出资源清理仍然失败" },
        );
      }
    }
  };

  exit_after_cleanup = async (): Promise<void> => {
    const flow = this.state.flow;
    if (flow.phase !== "cleanup_blocked") return;
    const run = this.generation;
    try {
      await this.client.exitAfterExportCleanup!({ taskId: flow.task_id });
    } catch (reason) {
      const current = this.state.flow;
      if (
        run === this.generation &&
        current.phase === "cleanup_blocked" &&
        current.task_id === flow.task_id
      ) {
        this.transition({ ...current, cleanup_error: message_of(reason) });
      }
    }
  };

  dismiss_notice = (expected = this.state.notice): void => {
    if (this.state.notice === expected) this.update({ notice: null });
  };

  open_directory = async (): Promise<void> => {
    const notice = this.state.notice;
    if (!notice?.task_id || !notice.saved?.length) return;
    try {
      await this.client.openExportDirectory!({ taskId: notice.task_id });
    } catch (reason) {
      if (this.state.notice === notice) {
        this.update({
          notice: { ...notice, kind: "error", message: message_of(reason) },
        });
      }
    }
  };

  private on_event = (event: DesktopExportEvent): void => {
    const flow = this.state.flow;
    if ("reservationId" in event) {
      if (event.reservationId !== reservation_of(flow)) {
        if (
          ((flow.phase === "preparing" && !flow.reservation_id) ||
            (flow.phase === "cancelling" &&
              "reservation_id" in flow.target &&
              !flow.target.reservation_id)) &&
          (event.type === "preparationReady" ||
            event.type === "preparationCancelled" ||
            event.type === "preparationFailed")
        ) {
          this.early_events.set(event.reservationId, event);
        }
        return;
      }
      if (event.type === "preparationReady") {
        if (flow.phase === "preparing") {
          void this.choose_destination(event.reservationId);
        }
      } else if (event.type === "preparationStatus") {
        this.update({
          live_message:
            flow.phase === "cancelling" || event.stage === "cancelling"
              ? "正在取消导出准备"
              : event.stage === "savingFields"
                ? "正在保存展示字段"
                : event.stage === "buildingSnapshot"
                  ? "正在生成导出快照"
                  : "导出快照已准备完成",
        });
      } else if (event.type === "preparationCancelled") {
        if (event.reason === "destinationReturned") {
          this.generation += 1;
          this.early_events.clear();
          this.transition(
            { phase: "editing", editing_focus: "directory" },
            { live_message: "" },
          );
        } else {
          this.finish({ kind: "cancelled", message: "已取消导出" });
        }
      } else if (event.type === "preparationFailed") {
        this.finish({ kind: "error", message: event.message });
      } else if (event.type === "started") {
        this.active_formats = [...event.formats];
        this.started(event.reservationId, event.taskId);
      }
      return;
    }

    if (
      (event.type === "completed" ||
        event.type === "cancelled" ||
        event.type === "failed") &&
      event.cleanupStatus === "blocked" &&
      event.taskId !== task_of(flow)
    ) {
      // Handle startup failures where partial cleanup is blocked before `started` was emitted.
      this.runner.abort(event.taskId);
      const message = event.type === "failed" ? event.message : undefined;
      this.transition(
        {
          phase: "cleanup_blocked",
          task_id: event.taskId,
          terminal: to_legacy_terminal(event.type, event, message),
          cleanup_error: event.cleanupMessage ?? "导出资源清理失败",
          residual_files: event.residualFiles,
        },
        { live_message: "导出已结束，但资源清理失败" },
      );
      return;
    }

    if (event.taskId !== task_of(flow)) return;

    if (
      event.type === "progress" &&
      (flow.phase === "started" || flow.phase === "cancel_confirm")
    ) {
      this.transition(
        {
          ...flow,
          progress: {
            stage: event.stage,
            completed: event.completed,
            total: event.total,
            png_written: event.pngWritten,
            format: event.format,
            committed: event.committed,
            artifact_total: event.artifactTotal,
          },
          png_written: flow.png_written || Boolean(event.pngWritten),
        },
        {
          live_message:
            event.stage === "preparing"
              ? "正在准备导出"
              : event.stage === "rendering"
                ? event.completed !== undefined && event.total
                  ? `正在渲染第 ${event.completed} / ${event.total} 帧`
                  : "正在渲染素材"
                : event.format
                  ? `正在提交 ${event.format.toUpperCase()} 产物`
                  : "正在提交导出产物",
        },
      );
    } else if (
      event.type === "cancelling" &&
      (flow.phase === "started" || flow.phase === "cancel_confirm")
    ) {
      this.runner.abort(event.taskId);
      this.transition(
        { phase: "cancelling", target: { task_id: event.taskId } },
        { live_message: "正在取消导出" },
      );
    } else if (
      (event.type === "completed" ||
        event.type === "cancelled" ||
        event.type === "failed") &&
      (flow.phase === "started" ||
        flow.phase === "cancel_confirm" ||
        flow.phase === "cancelling")
    ) {
      this.runner.abort(event.taskId);
      const message = event.type === "failed" ? event.message : undefined;
      if (event.cleanupStatus === "blocked") {
        this.transition(
          {
            phase: "cleanup_blocked",
            task_id: event.taskId,
            terminal: to_legacy_terminal(event.type, event, message),
            cleanup_error: event.cleanupMessage ?? "导出资源清理失败",
            residual_files: event.residualFiles,
          },
          { live_message: "导出已结束，但资源清理失败" },
        );
      } else {
        this.finish(notice_for_terminal(event.type, event, message));
      }
    } else if (
      flow.phase === "cleanup_blocked" ||
      flow.phase === "cleanup_retrying"
    ) {
      if (event.type === "cleanupRetrying") {
        this.transition(
          { ...flow, phase: "cleanup_retrying" },
          { live_message: "正在重试清理导出资源" },
        );
      } else if (event.type === "cleanupFailed") {
        this.transition(
          {
            ...flow,
            phase: "cleanup_blocked",
            cleanup_error: event.message,
            residual_files: event.residualFiles,
          },
          { live_message: "导出资源清理仍然失败" },
        );
      } else if (event.type === "cleanupCompleted") {
        this.finish({
          kind:
            flow.terminal.type === "completed"
              ? "success"
              : flow.terminal.type === "cancelled"
                ? "cancelled"
                : "error",
          task_id: flow.terminal.task_id,
          saved: flow.terminal.saved.map((item) => item.format),
          failed: [...flow.terminal.failed],
          message:
            flow.terminal.saved.length > 0
              ? "文件已保存，导出资源现已清理"
              : "导出失败，导出资源现已清理",
        });
      }
    }
  };
}
