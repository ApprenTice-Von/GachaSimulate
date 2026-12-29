import {
  validateExportBaseName,
  validateExportFormats,
  type DesktopExportEvent,
  type ExportFormat,
  type ExportStage,
  type ExportTaskProgress,
  type ExportTerminalDetails,
} from "../shared/tauri_export_contract";
import { is_static_chart } from "../visualize/canvas";
import type { CurveViewModel } from "../visualize/data/curve_model";
import type { ChartType } from "../visualize/types/display_config";
import type { TauriDesktopClient, TauriUnlisten } from "./desktop_client";
import {
  TauriExportRunner,
  type TauriExportRunnerOptions,
} from "./tauri_export_runner";

export const EXPORT_BASE_NAME_MAX_LENGTH = 251;

/**
 * Builds `<stem>_<chart_type>` while cleanly truncating `<stem>` if the
 * combined base name would exceed `validateExportBaseName`'s 251-char limit.
 */
export function build_default_export_base_name(
  filename: string,
  chart_type: ChartType,
): string {
  const stem = filename.replace(/\.gsr$/i, "");
  const suffix = `_${chart_type}`;
  const max_stem_len = Math.max(0, EXPORT_BASE_NAME_MAX_LENGTH - suffix.length);
  let truncated = stem;
  if (truncated.length > max_stem_len) {
    truncated = truncated.slice(0, max_stem_len);
    if (
      truncated.length > 0 &&
      truncated.charCodeAt(truncated.length - 1) >= 0xd800 &&
      truncated.charCodeAt(truncated.length - 1) <= 0xdbff
    ) {
      truncated = truncated.slice(0, -1);
    }
  }
  return `${truncated}${suffix}`;
}

export type TauriExportContext = Readonly<{
  session_id: string;
  default_base_name: string;
  chart_type: ChartType;
}> | null;

export type ExportNotice = Readonly<{
  kind: "success" | "cancelled" | "error";
  message: string;
  task_id?: string;
  saved?: readonly ExportFormat[];
  failed?: readonly ExportFormat[];
  residual_files?: readonly string[];
}>;

type ExportRunningFields = Readonly<{
  task_id: string;
  stage: ExportStage;
  progress: ExportTaskProgress;
  png_written: boolean;
}>;

export type ExportStartedFlow = Readonly<{ phase: "started" }> &
  ExportRunningFields;

export type ExportFlow =
  | Readonly<{ phase: "closed" }>
  | Readonly<{ phase: "editing"; editing_focus: "name" | "directory" }>
  | Readonly<{ phase: "choosing_destination" }>
  | Readonly<{
      phase: "confirming_overwrite";
      overwrite_files: readonly string[];
    }>
  | Readonly<{ phase: "handing_off" }>
  | ExportStartedFlow
  | (Readonly<{ phase: "cancel_confirm" }> & ExportRunningFields)
  | Readonly<{ phase: "cancelling"; task_id: string | null }>;

export type ExportWorkflowState = Readonly<{
  flow: ExportFlow;
  chart_type: ChartType;
  formats: readonly ExportFormat[];
  base_name: string;
  validation_error: string | null;
  notice: ExportNotice | null;
  live_message: string;
}>;

type TerminalExportEvent = Extract<
  DesktopExportEvent,
  { type: "completed" | "cancelled" | "failed" }
>;

type TauriExportClientApi = Pick<
  TauriDesktopClient,
  | "selectExportDestination"
  | "confirmExportOverwrite"
  | "pushExportVideoFrame"
  | "pushExportPng"
  | "finishExportFrames"
  | "failExportTask"
  | "cancelExport"
  | "openExportDirectory"
  | "getExportState"
  | "onExportEvent"
>;

function message_of(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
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
    ...(details.residualFiles.length > 0
      ? { residual_files: [...details.residualFiles] }
      : {}),
  };
}

function task_of(flow: ExportFlow): string | null {
  if ("task_id" in flow) return flow.task_id;
  return null;
}

/**
 * Tauri-side export workflow controller.
 *
 * Handshake (`selectExportDestination` / `confirmExportOverwrite`) is driven by
 * RPC return values so frame pumping starts only after the host has posted any
 * WebView2 shared frame buffer. Runtime progress and terminal state are driven
 * by the `export://event` stream.
 */
export class TauriExportWorkflowController {
  private state: ExportWorkflowState = {
    flow: { phase: "closed" },
    chart_type: "summary",
    formats: ["png"],
    base_name: "",
    validation_error: null,
    notice: null,
    live_message: "",
  };
  private readonly listeners = new Set<() => void>();
  private generation = 0;
  private readonly early_terminals = new Map<string, TerminalExportEvent>();
  private frozen_snapshot: CurveViewModel | null = null;
  private frozen_chart_type: ChartType | null = null;
  private active_formats: readonly ExportFormat[] = ["png"];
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
        pushExportVideoFrame: (req) => this.client.pushExportVideoFrame(req),
        pushExportPng: (taskId, frameIndex, bytes) =>
          this.client.pushExportPng(taskId, frameIndex, bytes),
        finishExportFrames: (req) => this.client.finishExportFrames(req),
        failExportTask: (req) => this.client.failExportTask(req),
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
    return () => {
      active = false;
      unlisten?.();
      this.runner.detach();
      this.generation += 1;
      this.early_terminals.clear();
    };
  };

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
    this.early_terminals.clear();
    this.frozen_snapshot = null;
    this.frozen_chart_type = null;
    this.transition({ phase: "closed" }, { notice, live_message: "" });
  }

  open = (context: TauriExportContext): boolean => {
    if (!context || this.state.flow.phase !== "closed") return false;
    this.generation += 1;
    this.early_terminals.clear();
    this.frozen_snapshot = null;
    this.frozen_chart_type = null;
    const initial_formats: readonly ExportFormat[] = is_static_chart(
      context.chart_type,
    )
      ? ["png"]
      : ["mp4", "png"];
    this.transition(
      { phase: "editing", editing_focus: "name" },
      {
        chart_type: context.chart_type,
        formats: initial_formats,
        base_name: context.default_base_name,
        validation_error: this.validation_error(
          context.default_base_name,
          initial_formats,
        ),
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
    if (format === "mp4" && is_static_chart(this.state.chart_type)) return;
    const formats = this.state.formats.includes(format)
      ? this.state.formats.filter((value) => value !== format)
      : [...this.state.formats, format];
    this.update({
      formats,
      validation_error: this.validation_error(this.state.base_name, formats),
    });
  };

  start_export = async (context: TauriExportContext): Promise<void> => {
    if (!context || this.state.flow.phase !== "editing") return;
    const { base_name, formats, chart_type } = this.state;
    const effective_formats: readonly ExportFormat[] = is_static_chart(
      chart_type,
    )
      ? formats.filter((format) => format !== "mp4")
      : formats;
    const validation_error = this.validation_error(
      base_name,
      effective_formats,
    );
    if (validation_error) {
      this.update({ validation_error });
      return;
    }
    const run = ++this.generation;
    this.active_formats = [...effective_formats];
    this.early_terminals.clear();
    this.transition(
      { phase: "choosing_destination" },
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
      // Freeze BOTH the saved CurveViewModel snapshot and chart_type AFTER all pending saves finish.
      const saved_model = this.options.get_saved_model();
      if (!saved_model) {
        throw new Error("当前结果会话不可导出，请重新选择结果。");
      }
      this.frozen_snapshot = saved_model;
      this.frozen_chart_type = chart_type;
      this.update({ live_message: "请在系统窗口中选择导出目录" });

      const result = await this.client.selectExportDestination({
        sessionId: context.session_id,
        baseName: base_name,
        formats: [...effective_formats],
      });
      if (run !== this.generation) return;

      if (this.get_snapshot().flow.phase === "cancelling") {
        if (result.status === "started") {
          this.handle_cancelled_startup(result.taskId);
        } else {
          this.finish({ kind: "cancelled", message: "已取消导出" });
        }
        return;
      }

      if (result.status === "started") {
        this.enter_started(result.taskId);
      } else if (result.status === "overwriteRequired") {
        this.early_terminals.clear();
        this.transition(
          { phase: "confirming_overwrite", overwrite_files: result.files },
          { live_message: "" },
        );
      } else {
        this.generation += 1;
        this.early_terminals.clear();
        this.transition(
          { phase: "editing", editing_focus: "directory" },
          { live_message: "" },
        );
      }
    } catch (reason) {
      if (run !== this.generation) return;
      if (this.get_snapshot().flow.phase === "cancelling") {
        this.finish({ kind: "cancelled", message: "已取消导出" });
      } else {
        this.finish({ kind: "error", message: message_of(reason) });
      }
    }
  };

  confirm_overwrite = async (): Promise<void> => {
    if (this.state.flow.phase !== "confirming_overwrite") return;
    const run = ++this.generation;
    this.early_terminals.clear();
    this.transition({ phase: "handing_off" }, { live_message: "正在准备导出" });
    try {
      const result = await this.client.confirmExportOverwrite();
      if (run !== this.generation) return;
      this.enter_started(result.taskId);
    } catch (reason) {
      if (run === this.generation) {
        this.finish({ kind: "error", message: message_of(reason) });
      }
    }
  };

  private make_started_flow(task_id: string): ExportStartedFlow {
    return {
      phase: "started",
      task_id,
      stage: "preparing",
      progress: {},
      png_written: false,
    };
  }

  private handle_cancelled_startup(task_id: string): void {
    const early = this.early_terminals.get(task_id);
    this.early_terminals.clear();
    if (early) {
      this.runner.abort(task_id);
      this.apply_terminal_event(early);
      return;
    }
    this.transition(
      { phase: "cancelling", task_id },
      { live_message: "正在取消导出" },
    );
    void this.send_cancel(task_id, this.make_started_flow(task_id));
  }

  private enter_started(task_id: string): void {
    const early = this.early_terminals.get(task_id);
    this.early_terminals.clear();
    if (early) {
      this.runner.abort(task_id);
      this.apply_terminal_event(early);
      return;
    }
    this.transition(this.make_started_flow(task_id), {
      live_message: "正在准备导出",
    });
    this.launch_runner(task_id);
  }

  private launch_runner(task_id: string): void {
    if (this.runner.is_active(task_id)) return;
    const snapshot = this.frozen_snapshot;
    const chart_type = this.frozen_chart_type;
    if (!snapshot || !chart_type) {
      void this.client
        .failExportTask({
          taskId: task_id,
          message: "导出快照不可用",
        })
        .catch(() => undefined);
      return;
    }
    void this.runner.start({
      taskId: task_id,
      formats: this.active_formats,
      snapshot,
      chart_type,
    });
  }

  cancel_or_return = (): void => {
    const flow = this.state.flow;
    if (flow.phase === "editing") {
      this.finish(null);
    } else if (flow.phase === "confirming_overwrite") {
      this.transition(
        { phase: "editing", editing_focus: "directory" },
        { live_message: "" },
      );
    } else if (flow.phase === "choosing_destination") {
      this.transition(
        { phase: "cancelling", task_id: null },
        { live_message: "正在取消导出" },
      );
    } else if (flow.phase === "started") {
      this.transition({ ...flow, phase: "cancel_confirm" });
    } else if (flow.phase === "cancel_confirm") {
      this.transition({ ...flow, phase: "started" });
    }
  };

  confirm_cancel = (): void => {
    const flow = this.state.flow;
    if (flow.phase !== "cancel_confirm") return;
    const task_id = flow.task_id;
    const fallback: ExportStartedFlow = {
      ...flow,
      phase: "started",
    };
    this.transition(
      { phase: "cancelling", task_id },
      { live_message: "正在取消导出" },
    );
    void this.send_cancel(task_id, fallback);
  };

  private async send_cancel(
    task_id: string,
    fallback: ExportStartedFlow,
  ): Promise<void> {
    const run = this.generation;
    try {
      await this.client.cancelExport({ taskId: task_id });
      this.runner.abort(task_id);
    } catch (reason) {
      const error_message = message_of(reason);
      try {
        const snapshot = await this.client.getExportState();
        if (run !== this.generation) return;
        if (
          snapshot.activeTaskId === task_id &&
          snapshot.status === "cancelling"
        ) {
          this.runner.abort(task_id);
          return;
        }
        if (snapshot.activeTaskId !== task_id) {
          this.runner.abort(task_id);
          if (this.state.flow.phase === "cancelling") {
            this.finish({ kind: "error", message: error_message });
          }
          return;
        }
      } catch {
        // If status query also fails, restore fallback so active runner is not orphaned.
      }
      const flow = this.state.flow;
      if (
        run === this.generation &&
        flow.phase === "cancelling" &&
        flow.task_id === task_id
      ) {
        this.transition(fallback, {
          notice: { kind: "error", message: error_message },
          live_message: error_message,
        });
        this.launch_runner(task_id);
      }
    }
  }

  dismiss_notice = (expected = this.state.notice): void => {
    if (this.state.notice === expected) this.update({ notice: null });
  };

  open_directory = async (): Promise<void> => {
    const notice = this.state.notice;
    if (!notice?.task_id || !notice.saved?.length) return;
    try {
      await this.client.openExportDirectory({ taskId: notice.task_id });
    } catch (reason) {
      if (this.state.notice === notice) {
        this.update({
          notice: { ...notice, kind: "error", message: message_of(reason) },
        });
      }
    }
  };

  private apply_terminal_event(event: TerminalExportEvent): void {
    const message = event.type === "failed" ? event.message : undefined;
    this.finish(notice_for_terminal(event.type, event, message));
  }

  private on_event = (event: DesktopExportEvent): void => {
    const flow = this.state.flow;
    if (event.type === "started") {
      // Handshake RPC return values own starting the runner after shared buffer readiness.
      return;
    }

    if (
      event.type === "completed" ||
      event.type === "cancelled" ||
      event.type === "failed"
    ) {
      if (
        flow.phase === "choosing_destination" ||
        flow.phase === "handing_off" ||
        (flow.phase === "cancelling" && flow.task_id === null)
      ) {
        this.early_terminals.set(event.taskId, event);
        return;
      }
      if (
        event.taskId === task_of(flow) &&
        (flow.phase === "started" ||
          flow.phase === "cancel_confirm" ||
          flow.phase === "cancelling")
      ) {
        this.runner.abort(event.taskId);
        this.apply_terminal_event(event);
      }
      return;
    }

    if (event.taskId !== task_of(flow)) return;

    if (
      event.type === "progress" &&
      (flow.phase === "started" || flow.phase === "cancel_confirm")
    ) {
      const progress: ExportTaskProgress = {
        completed: event.completed,
        total: event.total,
        pngWritten: event.pngWritten,
        format: event.format,
        committed: event.committed,
        artifactTotal: event.artifactTotal,
      };
      this.transition(
        {
          ...flow,
          stage: event.stage,
          progress,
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
        { phase: "cancelling", task_id: event.taskId },
        { live_message: "正在取消导出" },
      );
    }
  };
}
