import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import example_analysis from "../visualize/fixtures/example_analysis.json";
import example_display from "../visualize/fixtures/example_display.json";
import {
  EXPORT_FRAME_COUNT,
  EXPORT_PNG_FRAME,
  EXPORT_RAW_FRAME_BYTES,
  validateExportBaseName,
  type DesktopExportEvent,
  type ExportCancelRequest,
  type ExportDestinationSelection,
  type ExportFrameAck,
  type ExportTaskSnapshot,
} from "../shared/tauri_export_contract";
import {
  build_curve_view_model,
  type CurveViewModel,
} from "../visualize/data/curve_model";
import type { Analysis } from "../visualize/types/analysis";
import type {
  ChartType,
  DisplayConfig,
  DisplayTheme,
} from "../visualize/types/display_config";
import { resolve_export_frame_state } from "../visualize/animation/export_frame";
import {
  render_visualize_scene,
  type Canvas2DContext,
} from "../visualize/canvas";
import { extract_display_fields } from "../shared/result_editor";
import type { ResultCandidateSession } from "../shared/tauri_desktop_contract";
import { ExportDialogContent } from "./ExportDialogs";
import { TauriResultSessionController } from "./tauri_result_session_controller";
import {
  TauriExportRunner,
  type DetachedExportCanvas,
  type SharedBufferLease,
  type SharedBufferRegistry,
} from "./tauri_export_runner";
import {
  build_default_export_base_name,
  TauriExportWorkflowController,
  type ExportWorkflowState,
} from "./tauri_export_workflow_controller";

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function create_deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function wait_for_state(
  controller: TauriExportWorkflowController,
  predicate: (state: ExportWorkflowState) => boolean,
): Promise<ExportWorkflowState> {
  const current = controller.get_snapshot();
  if (predicate(current)) {
    return Promise.resolve(current);
  }
  return new Promise<ExportWorkflowState>((resolve) => {
    const unsubscribe = controller.subscribe(() => {
      const next = controller.get_snapshot();
      if (predicate(next)) {
        unsubscribe();
        resolve(next);
      }
    });
  });
}

function make_model(title: string): CurveViewModel {
  return build_curve_view_model(example_analysis as Analysis, {
    ...(example_display as DisplayConfig),
    title,
  });
}

function make_fake_png_bytes(): ArrayBuffer {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return bytes.buffer;
}

function create_fake_harness() {
  let event_listener: ((event: DesktopExportEvent) => void) | null = null;
  const emit = (event: DesktopExportEvent) => event_listener?.(event);

  let disposed_canvases = 0;
  let released_buffers = 0;
  const canvas_disposed = create_deferred();
  const rendered_frames: Array<{
    frame: number;
    title: string;
    chart_type: ChartType;
  }> = [];
  const pushed_video_frames: number[] = [];
  const pushed_png_frames: number[] = [];
  const finished_tasks: string[] = [];
  const failed_tasks: Array<{ taskId: string; message: string }> = [];
  const cancelled_requests: ExportCancelRequest[] = [];
  const opened_dirs: string[] = [];

  let video_frame_gate: ((frame: number) => Promise<void>) | null = null;
  let fail_encode_png = false;
  let destination_response: ExportDestinationSelection = {
    status: "started",
    taskId: "task-1",
  };

  // Reuse one 33 MiB RGBA backing store in tests to keep test memory low.
  const shared_backing = new ArrayBuffer(EXPORT_RAW_FRAME_BYTES);
  const frame_backing = new Uint8ClampedArray(EXPORT_RAW_FRAME_BYTES);

  const sharedBuffers: SharedBufferRegistry = {
    async acquire() {
      const lease: SharedBufferLease = {
        buffer: shared_backing,
        release() {
          released_buffers += 1;
        },
      };
      return lease;
    },
    discard() {},
  };

  const createCanvas = (): DetachedExportCanvas => ({
    width: 3840,
    height: 2160,
    getContext: () => ({}) as Canvas2DContext,
    readRgba: () => frame_backing,
    encodePng: async () => {
      if (fail_encode_png) throw new Error("canvas PNG encoding failed");
      return make_fake_png_bytes();
    },
    dispose() {
      disposed_canvases += 1;
      canvas_disposed.resolve();
    },
  });

  const client = {
    async selectExportDestination() {
      return destination_response;
    },
    async confirmExportOverwrite() {
      return { status: "started" as const, taskId: "task-overwrite" };
    },
    async pushExportVideoFrame(req: {
      taskId: string;
      frameIndex: number;
      byteLength: number;
    }): Promise<ExportFrameAck> {
      assert.equal(req.byteLength, EXPORT_RAW_FRAME_BYTES);
      if (video_frame_gate) await video_frame_gate(req.frameIndex);
      pushed_video_frames.push(req.frameIndex);
      emit({
        type: "progress",
        taskId: req.taskId,
        stage: "rendering",
        completed: req.frameIndex + 1,
        total: EXPORT_FRAME_COUNT,
      });
      return { taskId: req.taskId, frameIndex: req.frameIndex, accepted: true };
    },
    async pushExportPng(
      taskId: string,
      frameIndex: number,
    ): Promise<ExportFrameAck> {
      pushed_png_frames.push(frameIndex);
      emit({
        type: "progress",
        taskId,
        stage: "rendering",
        pngWritten: true,
      });
      return { taskId, frameIndex, accepted: true };
    },
    async finishExportFrames(req: { taskId: string }) {
      finished_tasks.push(req.taskId);
    },
    async failExportTask(req: { taskId: string; message: string }) {
      failed_tasks.push(req);
    },
    async cancelExport(req: ExportCancelRequest) {
      cancelled_requests.push(req);
    },
    async openExportDirectory(req: { taskId: string }) {
      opened_dirs.push(req.taskId);
    },
    async getExportState(): Promise<ExportTaskSnapshot> {
      return {
        activeTaskId: null,
        status: "idle",
        stage: null,
        progress: null,
        recentOpenableTaskId: null,
      };
    },
    async onExportEvent(listener: (event: DesktopExportEvent) => void) {
      event_listener = listener;
      return () => {
        if (event_listener === listener) event_listener = null;
      };
    },
  };

  return {
    client,
    emit,
    sharedBuffers,
    createCanvas,
    rendered_frames,
    pushed_video_frames,
    pushed_png_frames,
    finished_tasks,
    failed_tasks,
    cancelled_requests,
    opened_dirs,
    get disposed_canvases() {
      return disposed_canvases;
    },
    get canvas_disposed() {
      return canvas_disposed.promise;
    },
    get released_buffers() {
      return released_buffers;
    },
    set_video_frame_gate(fn: ((frame: number) => Promise<void>) | null) {
      video_frame_gate = fn;
    },
    set_fail_encode_png(flag: boolean) {
      fail_encode_png = flag;
    },
    set_destination_response(resp: ExportDestinationSelection) {
      destination_response = resp;
    },
  };
}

test("dual-format export draws frame 57 once, enforces 1-frame backpressure, and isolates snapshot & chart_type across later edits", async () => {
  const h = create_fake_harness();
  let current_model = make_model("初始保存标题");
  let current_chart: ChartType = "cdf";
  let save_waited = false;
  let in_flight = 0;
  let max_in_flight = 0;
  let release_frame_0!: () => void;
  const frame_0_started = new Promise<void>((r) => {
    h.set_video_frame_gate(async (frame) => {
      in_flight += 1;
      max_in_flight = Math.max(max_in_flight, in_flight);
      if (frame === 0) {
        r();
        await new Promise<void>((resolve) => {
          release_frame_0 = resolve;
        });
      }
      in_flight -= 1;
    });
  });

  const controller = new TauriExportWorkflowController(h.client, {
    before_prepare: async () => {
      save_waited = true;
    },
    get_saved_model: () => current_model,
    runner_options: {
      createCanvas: h.createCanvas,
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: (_ctx, snapshot, _elapsed, frame, chartType) => {
        h.rendered_frames.push({
          frame,
          title: snapshot.title,
          chart_type: chartType,
        });
      },
    },
  });
  const disconnect = controller.connect();

  try {
    assert.equal(
      controller.open({
        session_id: "sess-1",
        default_base_name: "result_cdf",
        chart_type: current_chart,
      }),
      true,
    );
    await controller.start_export({
      session_id: "sess-1",
      default_base_name: "result_cdf",
      chart_type: current_chart,
    });
    assert.equal(save_waited, true);

    await frame_0_started;
    // Frame 1 MUST NOT have been rendered while frame 0 ack is pending!
    assert.equal(h.rendered_frames.length, 1);
    assert.equal(h.rendered_frames[0].frame, 0);
    assert.equal(h.rendered_frames[0].chart_type, "cdf");

    // Mutate live session model & active chart mid-export (simulating edits or chart/page switch)
    current_model = make_model("导出开始后修改的新标题");
    current_chart = "hazard";
    release_frame_0();

    await h.canvas_disposed;
    assert.equal(max_in_flight, 1);
    assert.equal(h.rendered_frames.length, EXPORT_FRAME_COUNT);
    assert.equal(h.pushed_video_frames.length, EXPORT_FRAME_COUNT);
    assert.deepEqual(h.pushed_png_frames, [EXPORT_PNG_FRAME]);
    // Every single rendered frame used the frozen original snapshot title AND frozen chart_type!
    assert.ok(h.rendered_frames.every((r) => r.title === "初始保存标题"));
    assert.ok(h.rendered_frames.every((r) => r.chart_type === "cdf"));
    // Frame 57 was drawn exactly ONCE for dual-format export!
    assert.equal(
      h.rendered_frames.filter((r) => r.frame === EXPORT_PNG_FRAME).length,
      1,
    );
    assert.deepEqual(h.finished_tasks, ["task-1"]);
    assert.equal(h.disposed_canvases, 1);
    assert.equal(h.released_buffers, 1);

    h.emit({
      type: "completed",
      taskId: "task-1",
      saved: [
        { format: "mp4", fileName: "result_cdf.mp4" },
        { format: "png", fileName: "result_cdf.png" },
      ],
      failed: [],
      residualFiles: [],
    });
    const snap = controller.get_snapshot();
    assert.equal(snap.flow.phase, "closed");
    assert.equal(snap.notice?.kind, "success");
    assert.deepEqual(snap.notice?.saved, ["mp4", "png"]);
  } finally {
    disconnect();
  }
});

test("static summary export defaults to PNG-only, disables MP4 toggle/checkbox, and skips shared buffer allocation", async () => {
  const h = create_fake_harness();
  const controller = new TauriExportWorkflowController(h.client, {
    get_saved_model: () => make_model("静态总览测试"),
    runner_options: {
      createCanvas: h.createCanvas,
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: (_ctx, snapshot, _elapsed, frame, chartType) => {
        h.rendered_frames.push({
          frame,
          title: snapshot.title,
          chart_type: chartType,
        });
      },
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({
      session_id: "sess-1",
      default_base_name: "result_summary",
      chart_type: "summary",
    });
    assert.deepEqual(controller.get_snapshot().formats, ["png"]);
    assert.equal(controller.get_snapshot().chart_type, "summary");

    // Attempting to enable MP4 on static chart is ignored
    controller.toggle_format("mp4");
    assert.deepEqual(controller.get_snapshot().formats, ["png"]);

    // ExportDialogContent disables export-format-mp4 with inline static hint
    const dialogHtml = renderToStaticMarkup(
      createElement(ExportDialogContent, {
        state: controller.get_snapshot(),
        actions: {
          set_base_name: controller.set_base_name,
          toggle_format: controller.toggle_format,
          start_export: () => {},
          cancel_or_return: controller.cancel_or_return,
          confirm_overwrite: controller.confirm_overwrite,
          confirm_cancel: controller.confirm_cancel,
        },
      }),
    );
    assert.match(dialogHtml, /data-testid="export-format-mp4"[^>]*disabled/);
    assert.match(dialogHtml, /静态图表仅支持 PNG 静帧/);

    await controller.start_export({
      session_id: "sess-1",
      default_base_name: "result_summary",
      chart_type: "summary",
    });
    await h.canvas_disposed;

    assert.deepEqual(
      h.rendered_frames.map((r) => ({ frame: r.frame, chart: r.chart_type })),
      [{ frame: EXPORT_PNG_FRAME, chart: "summary" }],
    );
    assert.deepEqual(h.pushed_video_frames, []);
    assert.deepEqual(h.pushed_png_frames, [EXPORT_PNG_FRAME]);
    assert.equal(h.released_buffers, 0);
    assert.equal(h.disposed_canvases, 1);
    assert.deepEqual(h.finished_tasks, ["task-1"]);
  } finally {
    disconnect();
  }
});

test("build_default_export_base_name appends chart suffix and truncates overlong stems within 251-char limit", () => {
  assert.equal(
    build_default_export_base_name("banner-run.gsr", "summary"),
    "banner-run_summary",
  );
  assert.equal(
    build_default_export_base_name("banner-run.GSR", "cdf"),
    "banner-run_cdf",
  );
  assert.equal(
    build_default_export_base_name("banner-run.gsr", "pmf"),
    "banner-run_pmf",
  );
  assert.equal(
    build_default_export_base_name("banner-run.gsr", "hazard"),
    "banner-run_hazard",
  );

  const long_stem = "a".repeat(250);
  const truncated = build_default_export_base_name(
    `${long_stem}.gsr`,
    "summary",
  );
  assert.equal(truncated.length, 251);
  assert.ok(truncated.endsWith("_summary"));
  assert.equal(validateExportBaseName(truncated), truncated);

  // Surrogate pair right at the truncation boundary is not split
  const emoji_stem = "a".repeat(242) + "🎯" + "b".repeat(20);
  const truncated_emoji = build_default_export_base_name(
    `${emoji_stem}.gsr`,
    "summary",
  );
  assert.ok(truncated_emoji.length <= 251);
  assert.ok(truncated_emoji.endsWith("_summary"));
  assert.equal(validateExportBaseName(truncated_emoji), truncated_emoji);
});

test("PNG-only export skips shared buffer allocation and renders only frame 57", async () => {
  const h = create_fake_harness();
  const controller = new TauriExportWorkflowController(h.client, {
    get_saved_model: () => make_model("静帧测试"),
    runner_options: {
      createCanvas: h.createCanvas,
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: (_ctx, snapshot, _elapsed, frame, chartType) => {
        h.rendered_frames.push({
          frame,
          title: snapshot.title,
          chart_type: chartType,
        });
      },
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({
      session_id: "sess-1",
      default_base_name: "frame_cdf",
      chart_type: "cdf",
    });
    controller.toggle_format("mp4"); // leave only png
    assert.deepEqual(controller.get_snapshot().formats, ["png"]);
    await controller.start_export({
      session_id: "sess-1",
      default_base_name: "frame_cdf",
      chart_type: "cdf",
    });
    await h.canvas_disposed;

    assert.deepEqual(
      h.rendered_frames.map((r) => r.frame),
      [EXPORT_PNG_FRAME],
    );
    assert.deepEqual(h.pushed_video_frames, []);
    assert.deepEqual(h.pushed_png_frames, [EXPORT_PNG_FRAME]);
    assert.equal(h.released_buffers, 0);
    assert.equal(h.disposed_canvases, 1);
    assert.deepEqual(h.finished_tasks, ["task-1"]);
  } finally {
    disconnect();
  }
});

test("cancel mid-export stops frame loop immediately, releases resources, and reports residual files in notice without blocking", async () => {
  const h = create_fake_harness();
  let release_frame_2!: () => void;
  const frame_2_reached = new Promise<void>((r) => {
    h.set_video_frame_gate(async (frame) => {
      if (frame === 2) {
        r();
        await new Promise<void>((resolve) => {
          release_frame_2 = resolve;
        });
      }
    });
  });

  const controller = new TauriExportWorkflowController(h.client, {
    get_saved_model: () => make_model("取消测试"),
    runner_options: {
      createCanvas: h.createCanvas,
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: (_ctx, snapshot, _elapsed, frame, chartType) => {
        h.rendered_frames.push({
          frame,
          title: snapshot.title,
          chart_type: chartType,
        });
      },
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({
      session_id: "sess-1",
      default_base_name: "cancel",
      chart_type: "cdf",
    });
    await controller.start_export({
      session_id: "sess-1",
      default_base_name: "cancel",
      chart_type: "cdf",
    });
    await frame_2_reached;

    controller.cancel_or_return();
    assert.equal(controller.get_snapshot().flow.phase, "cancel_confirm");
    controller.confirm_cancel();
    assert.equal(controller.get_snapshot().flow.phase, "cancelling");
    assert.deepEqual(h.cancelled_requests, [{ taskId: "task-1" }]);

    // Unblock frame 2; runner must NOT render frame 3 or call finishExportFrames!
    release_frame_2();
    await h.canvas_disposed;
    assert.equal(h.rendered_frames.length, 3);
    assert.deepEqual(h.finished_tasks, []);
    assert.equal(h.disposed_canvases, 1);
    assert.equal(h.released_buffers, 1);

    // Host reports cancelled with residual partial & partial saved PNG -> closes immediately with notice.
    h.emit({
      type: "cancelled",
      taskId: "task-1",
      saved: [{ format: "png", fileName: "cancel.png" }],
      failed: ["mp4"],
      residualFiles: [".cancel.partial.mp4"],
      cleanupMessage: "文件被占用",
    });
    const final_snap = controller.get_snapshot();
    assert.equal(final_snap.flow.phase, "closed");
    assert.deepEqual(final_snap.notice?.saved, ["png"]);
    assert.deepEqual(final_snap.notice?.residual_files, [
      ".cancel.partial.mp4",
    ]);

    await controller.open_directory();
    assert.deepEqual(h.opened_dirs, ["task-1"]);
  } finally {
    disconnect();
  }
});

test("overwrite confirmation and renderer encoding failure report failExportTask", async () => {
  const h = create_fake_harness();
  h.set_destination_response({
    status: "overwriteRequired",
    files: ["result.png"],
  });
  h.set_fail_encode_png(true);

  const controller = new TauriExportWorkflowController(h.client, {
    get_saved_model: () => make_model("覆盖测试"),
    runner_options: {
      createCanvas: h.createCanvas,
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: () => {},
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({
      session_id: "sess-1",
      default_base_name: "result",
      chart_type: "cdf",
    });
    controller.toggle_format("mp4");
    await controller.start_export({
      session_id: "sess-1",
      default_base_name: "result",
      chart_type: "cdf",
    });
    assert.equal(controller.get_snapshot().flow.phase, "confirming_overwrite");

    await controller.confirm_overwrite();
    await h.canvas_disposed;

    assert.equal(h.failed_tasks.length, 1);
    assert.equal(h.failed_tasks[0].taskId, "task-overwrite");
    assert.match(h.failed_tasks[0].message, /PNG encoding failed/);
    assert.equal(h.disposed_canvases, 1);
  } finally {
    disconnect();
  }
});

test("Started event arriving before selectExportDestination resolves does not launch runner prematurely or twice", async () => {
  const h = create_fake_harness();
  const destination_called = create_deferred();
  const destination_response = create_deferred<ExportDestinationSelection>();
  let canvas_creations = 0;
  const client = {
    ...h.client,
    async selectExportDestination(): Promise<ExportDestinationSelection> {
      destination_called.resolve();
      return await destination_response.promise;
    },
  };

  const controller = new TauriExportWorkflowController(client, {
    get_saved_model: () => make_model("时序护栏测试"),
    runner_options: {
      createCanvas: () => {
        canvas_creations += 1;
        return h.createCanvas();
      },
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: (_ctx, snapshot, _elapsed, frame, chartType) => {
        h.rendered_frames.push({
          frame,
          title: snapshot.title,
          chart_type: chartType,
        });
      },
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({
      session_id: "sess-1",
      default_base_name: "order",
      chart_type: "cdf",
    });
    controller.toggle_format("mp4"); // PNG only
    const start_promise = controller.start_export({
      session_id: "sess-1",
      default_base_name: "order",
      chart_type: "cdf",
    });
    await destination_called.promise;
    assert.equal(controller.get_snapshot().flow.phase, "choosing_destination");

    // Simulate Rust start_task emitting Started + Progress(preparing) before post_video_buffer/RPC finishes.
    h.emit({
      type: "started",
      taskId: "task-ordered",
      formats: ["png"],
      baseName: "order",
    });
    h.emit({
      type: "progress",
      taskId: "task-ordered",
      stage: "preparing",
    });
    assert.equal(controller.get_snapshot().flow.phase, "choosing_destination");
    assert.equal(canvas_creations, 0);

    destination_response.resolve({ status: "started", taskId: "task-ordered" });
    await start_promise;
    await h.canvas_disposed;

    assert.equal(canvas_creations, 1);
    assert.deepEqual(h.pushed_png_frames, [EXPORT_PNG_FRAME]);
    assert.deepEqual(h.finished_tasks, ["task-ordered"]);
  } finally {
    disconnect();
  }
});

test("Strict Mode double-init and reconnect keeps single WebView2 SharedBuffer listener and releases late buffers", async () => {
  type Listener = (event: {
    additionalData?: unknown;
    getBuffer(): ArrayBuffer;
  }) => void;
  const listeners = new Set<Listener>();
  const released: ArrayBuffer[] = [];
  const prev_window = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    chrome: {
      webview: {
        addEventListener(_type: string, fn: Listener) {
          listeners.add(fn);
        },
        removeEventListener(_type: string, fn: Listener) {
          listeners.delete(fn);
        },
        releaseBuffer(buf: ArrayBuffer) {
          released.push(buf);
        },
      },
    },
  };

  try {
    const h = create_fake_harness();
    // Simulate Strict Mode discarding an unmounted initializer: constructor must NOT add a listener.
    const discarded = new TauriExportWorkflowController(h.client, {
      get_saved_model: () => make_model("丢弃实例"),
      runner_options: {
        createCanvas: h.createCanvas,
        waitForFonts: async () => {},
        renderFrame: () => {},
      },
    });
    void discarded;
    assert.equal(listeners.size, 0);

    const surviving = new TauriExportWorkflowController(h.client, {
      get_saved_model: () => make_model("重连实例"),
      runner_options: {
        createCanvas: h.createCanvas,
        waitForFonts: async () => {},
        renderFrame: () => {},
      },
    });
    assert.equal(listeners.size, 0);

    // Mount -> Strict Mode unmount -> remount
    const first_disconnect = surviving.connect();
    assert.equal(listeners.size, 1);
    first_disconnect();
    assert.equal(listeners.size, 0);

    const second_disconnect = surviving.connect();
    assert.equal(listeners.size, 1);

    try {
      surviving.open({
        session_id: "sess-1",
        default_base_name: "strict-mp4",
        chart_type: "pmf",
      });
      surviving.toggle_format("png"); // MP4 only
      const start_promise = surviving.start_export({
        session_id: "sess-1",
        default_base_name: "strict-mp4",
        chart_type: "pmf",
      });
      await start_promise;
      const shared_buf = new ArrayBuffer(EXPORT_RAW_FRAME_BYTES);
      for (const fn of listeners) {
        fn({
          additionalData: JSON.stringify({ taskId: "task-1" }),
          getBuffer: () => shared_buf,
        });
      }
      await h.canvas_disposed;

      assert.equal(h.pushed_video_frames.length, EXPORT_FRAME_COUNT);
      assert.deepEqual(h.finished_tasks, ["task-1"]);
      assert.ok(released.includes(shared_buf));

      // Cancel/retire a taskId and send a late buffer for it -> must release immediately!
      h.emit({
        type: "cancelled",
        taskId: "task-1",
        saved: [],
        failed: ["mp4"],
        residualFiles: [],
      });
      const late_buf = new ArrayBuffer(16);
      const released_before = released.length;
      for (const fn of listeners) {
        fn({
          additionalData: JSON.stringify({ taskId: "task-1" }),
          getBuffer: () => late_buf,
        });
      }
      assert.equal(released.length, released_before + 1);
      assert.equal(released.at(-1), late_buf);
    } finally {
      second_disconnect();
      assert.equal(listeners.size, 0);
    }
  } finally {
    if (prev_window === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prev_window;
    }
  }
});

test("rejected cancelExport restores started flow and keeps active runner producing to finish", async () => {
  const h = create_fake_harness();
  let release_png!: () => void;
  const png_started = new Promise<void>((resolve) => {
    const base_canvas = h.createCanvas;
    h.createCanvas = () => {
      const inner = base_canvas();
      return {
        ...inner,
        encodePng: async () => {
          resolve();
          await new Promise<void>((done) => {
            release_png = done;
          });
          return inner.encodePng();
        },
      };
    };
  });

  const client = {
    ...h.client,
    async cancelExport() {
      throw new Error("IPC transport busy");
    },
    async getExportState(): Promise<ExportTaskSnapshot> {
      return {
        activeTaskId: "task-1",
        status: "running",
        stage: "rendering",
        progress: null,
        recentOpenableTaskId: null,
      };
    },
  };

  const controller = new TauriExportWorkflowController(client, {
    get_saved_model: () => make_model("取消失败恢复"),
    runner_options: {
      createCanvas: () => h.createCanvas(),
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: () => {},
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({
      session_id: "sess-1",
      default_base_name: "keep-going",
      chart_type: "cdf",
    });
    controller.toggle_format("mp4"); // PNG only
    await controller.start_export({
      session_id: "sess-1",
      default_base_name: "keep-going",
      chart_type: "cdf",
    });
    await png_started;

    controller.cancel_or_return();
    assert.equal(controller.get_snapshot().flow.phase, "cancel_confirm");
    controller.confirm_cancel();
    await wait_for_state(controller, (state) => state.flow.phase === "started");

    // Rejecting cancelExport while host is still running must return to `started`
    // and NOT abort the in-flight PNG runner!
    assert.equal(controller.get_snapshot().flow.phase, "started");
    assert.match(
      controller.get_snapshot().notice?.message ?? "",
      /IPC transport busy/,
    );

    release_png();
    await h.canvas_disposed;
    assert.deepEqual(h.pushed_png_frames, [EXPORT_PNG_FRAME]);
    assert.deepEqual(h.finished_tasks, ["task-1"]);
  } finally {
    disconnect();
  }
});

test("cancel crossing task acceptance launches runner if task cancel rejects while host stays running", async () => {
  const h = create_fake_harness();
  const destination_called = create_deferred();
  const destination_response = create_deferred<ExportDestinationSelection>();
  let cancel_calls = 0;
  const client = {
    ...h.client,
    async selectExportDestination(): Promise<ExportDestinationSelection> {
      destination_called.resolve();
      return await destination_response.promise;
    },
    async cancelExport() {
      cancel_calls += 1;
      throw new Error("task cancel IPC failed");
    },
    async getExportState(): Promise<ExportTaskSnapshot> {
      return {
        activeTaskId: "task-handoff",
        status: "running",
        stage: "preparing",
        progress: null,
        recentOpenableTaskId: null,
      };
    },
  };

  const controller = new TauriExportWorkflowController(client, {
    get_saved_model: () => make_model("交接取消恢复"),
    runner_options: {
      createCanvas: h.createCanvas,
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: (_ctx, snapshot, _elapsed, frame, chartType) => {
        h.rendered_frames.push({
          frame,
          title: snapshot.title,
          chart_type: chartType,
        });
      },
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({
      session_id: "sess-1",
      default_base_name: "handoff",
      chart_type: "cdf",
    });
    controller.toggle_format("mp4"); // PNG only
    const start_promise = controller.start_export({
      session_id: "sess-1",
      default_base_name: "handoff",
      chart_type: "cdf",
    });
    await destination_called.promise;
    assert.equal(controller.get_snapshot().flow.phase, "choosing_destination");

    // User cancels while destination selection is still pending, then destination returns Started.
    controller.cancel_or_return();
    assert.equal(controller.get_snapshot().flow.phase, "cancelling");

    h.emit({
      type: "started",
      taskId: "task-handoff",
      formats: ["png"],
      baseName: "handoff",
    });
    destination_response.resolve({ status: "started", taskId: "task-handoff" });
    await start_promise;
    await h.canvas_disposed;

    // Task cancel rejected while host stayed running -> runner MUST launch and finish!
    assert.equal(cancel_calls, 1);
    assert.equal(controller.get_snapshot().flow.phase, "started");
    assert.deepEqual(h.pushed_png_frames, [EXPORT_PNG_FRAME]);
    assert.deepEqual(h.finished_tasks, ["task-handoff"]);
    assert.equal(h.disposed_canvases, 1);
  } finally {
    disconnect();
  }
});

test("destination Returned during active cancellation closes as cancelled without hijacking back to editing", async () => {
  const h = create_fake_harness();
  const destination_called = create_deferred();
  const destination_response = create_deferred<ExportDestinationSelection>();
  const client = {
    ...h.client,
    async selectExportDestination(): Promise<ExportDestinationSelection> {
      destination_called.resolve();
      return await destination_response.promise;
    },
  };

  const controller = new TauriExportWorkflowController(client, {
    get_saved_model: () => make_model("取消目录返回竞争"),
    runner_options: {
      createCanvas: h.createCanvas,
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: () => {},
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({
      session_id: "sess-1",
      default_base_name: "cancel-dir",
      chart_type: "cdf",
    });
    const start_promise = controller.start_export({
      session_id: "sess-1",
      default_base_name: "cancel-dir",
      chart_type: "cdf",
    });
    await destination_called.promise;
    assert.equal(controller.get_snapshot().flow.phase, "choosing_destination");

    controller.cancel_or_return();
    assert.equal(controller.get_snapshot().flow.phase, "cancelling");

    destination_response.resolve({ status: "returned" });
    await start_promise;
    assert.equal(controller.get_snapshot().flow.phase, "closed");
    assert.equal(controller.get_snapshot().notice?.kind, "cancelled");
  } finally {
    disconnect();
  }
});

test("TauriExportRunner default render path skips editable_rects and matches full scene draw output", async () => {
  const create_recording_context = () => {
    const ops: string[] = [];
    const measured: string[] = [];
    const state_stack: Array<{
      font: string;
      globalAlpha: number;
      textAlign: CanvasTextAlign;
      textBaseline: CanvasTextBaseline;
    }> = [];
    const parse_font_size = (font: string): number => {
      const match = /(\d+(?:\.\d+)?)px/.exec(font);
      return match ? Number(match[1]) : 36;
    };
    const ctx: Canvas2DContext = {
      fillStyle: "#000",
      strokeStyle: "#000",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      miterLimit: 10,
      globalAlpha: 1,
      font: '400 36px "IBM Plex Sans SC"',
      textAlign: "left",
      textBaseline: "alphabetic",
      save() {
        state_stack.push({
          font: this.font,
          globalAlpha: this.globalAlpha,
          textAlign: this.textAlign,
          textBaseline: this.textBaseline,
        });
      },
      restore() {
        const prev = state_stack.pop();
        if (prev) {
          this.font = prev.font;
          this.globalAlpha = prev.globalAlpha;
          this.textAlign = prev.textAlign;
          this.textBaseline = prev.textBaseline;
        }
      },
      scale() {},
      translate() {},
      rotate() {},
      beginPath() {},
      closePath() {},
      moveTo(x, y) {
        ops.push(`moveTo:${x.toFixed(2)},${y.toFixed(2)}`);
      },
      lineTo(x, y) {
        ops.push(`lineTo:${x.toFixed(2)},${y.toFixed(2)}`);
      },
      arc(x, y, r) {
        ops.push(`arc:${x.toFixed(2)},${y.toFixed(2)},${r}`);
      },
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillRect(x, y, w, h) {
        ops.push(`fillRect:${x},${y},${w},${h}:${String(this.fillStyle)}`);
      },
      strokeRect(x, y, w, h) {
        ops.push(`strokeRect:${x},${y},${w},${h}:${String(this.strokeStyle)}`);
      },
      clearRect() {},
      setLineDash() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
      fillText(text, x, y) {
        ops.push(
          `fillText:${text}@${x.toFixed(2)},${y.toFixed(2)}:${this.font}:${this.globalAlpha.toFixed(3)}`,
        );
      },
      strokeText() {},
      measureText(text) {
        measured.push(text);
        const size = parse_font_size(this.font);
        let width = 0;
        for (const ch of text) {
          width += ch.charCodeAt(0) > 0x7f ? size * 0.95 : size * 0.58;
        }
        return {
          width,
          actualBoundingBoxAscent: size * 0.78,
          actualBoundingBoxDescent: size * 0.22,
        };
      },
    };
    return { ctx, ops, measured };
  };

  const model = make_model("导出路径一致性验证");
  const export_rec = create_recording_context();
  const h = create_fake_harness();
  const runner = new TauriExportRunner(h.client, {
    waitForFonts: async () => {},
    sharedBuffers: h.sharedBuffers,
    createCanvas: () => ({
      width: 3840,
      height: 2160,
      getContext: () => export_rec.ctx,
      readRgba: () => new Uint8ClampedArray(0),
      encodePng: async () => make_fake_png_bytes(),
      dispose() {},
    }),
  });

  await runner.start({
    taskId: "task-default-render",
    formats: ["png"],
    snapshot: model,
    chart_type: "cdf",
  });

  const reference_rec = create_recording_context();
  const frame_state = resolve_export_frame_state(EXPORT_PNG_FRAME);
  const reference_result = render_visualize_scene(reference_rec.ctx, model, {
    chart_type: "cdf",
    elapsed_ms: frame_state.elapsed_ms,
    include_editable_rects: true,
  });

  assert.ok(reference_result.editable_rects);
  assert.deepEqual(export_rec.ops, reference_rec.ops);
  assert.equal(export_rec.measured.filter((t) => t === "模拟目标：").length, 1);
  assert.deepEqual(h.pushed_png_frames, [EXPORT_PNG_FRAME]);
  assert.deepEqual(h.finished_tasks, ["task-default-render"]);
});

test("start_export awaits wait_for_saves to persist preview param drafts before freezing snapshot and chart_type", async () => {
  const h = create_fake_harness();
  const initial_display = example_display as DisplayConfig;
  const candidate: ResultCandidateSession = {
    sessionId: "sess-param-export",
    filename: "param-export.gsr",
    fields: extract_display_fields(initial_display),
    analysis: example_analysis as Analysis,
    display: initial_display,
  };

  const saved_bin_widths: Array<number | null> = [];
  const session_controller = new TauriResultSessionController({
    selectGsrResult: async () => candidate,
    openSimulationResult: async () => candidate,
    confirmResultSession: async () => ({
      confirmed: true,
      activeSessionId: candidate.sessionId,
    }),
    saveResultFields: async (req) => {
      saved_bin_widths.push(req.fields.charts.pmf.bin_width);
      return {
        sessionId: req.sessionId,
        display: {
          display_version: 3,
          ...req.fields,
        },
      };
    },
  });
  assert.equal(await session_controller.select_result(), true);
  session_controller.set_active_chart("pmf");
  session_controller.change_chart_config("pmf", {
    bin_width: 10,
    x_range: "p99",
  });
  // Before export, committed model still has default null bin_width
  assert.equal(
    session_controller.get_snapshot().model?.charts.pmf.bin_width,
    null,
  );

  const rendered_bin_widths: Array<{
    bin_width: number | null;
    chart: ChartType;
  }> = [];
  const export_controller = new TauriExportWorkflowController(h.client, {
    before_prepare: session_controller.wait_for_saves,
    get_saved_model: () => session_controller.get_snapshot().model,
    runner_options: {
      createCanvas: h.createCanvas,
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: (_ctx, snapshot, _elapsed, _frame, chartType) => {
        rendered_bin_widths.push({
          bin_width: snapshot.charts.pmf.bin_width,
          chart: chartType,
        });
      },
    },
  });
  const disconnect = export_controller.connect();

  try {
    const context = {
      session_id: candidate.sessionId,
      default_base_name: build_default_export_base_name(
        candidate.filename,
        session_controller.get_snapshot().active_chart,
      ),
      chart_type: session_controller.get_snapshot().active_chart,
    };
    export_controller.open(context);
    export_controller.toggle_format("mp4"); // PNG only
    await export_controller.start_export(context);
    await h.canvas_disposed;

    assert.deepEqual(saved_bin_widths, [10]);
    assert.deepEqual(rendered_bin_widths, [{ bin_width: 10, chart: "pmf" }]);
    assert.equal(
      session_controller.get_snapshot().model?.charts.pmf.bin_width,
      10,
    );
  } finally {
    disconnect();
  }
});

test("toggling canvas theme mid-export does not mutate frozen snapshot.theme across frames", async () => {
  const h = create_fake_harness();
  const initial_display = {
    ...(example_display as DisplayConfig),
    theme: "dark" as DisplayTheme,
  };
  const candidate: ResultCandidateSession = {
    sessionId: "sess-theme-export",
    filename: "theme-export.gsr",
    fields: extract_display_fields(initial_display),
    analysis: example_analysis as Analysis,
    display: initial_display,
  };

  const saved_themes: DisplayTheme[] = [];
  const session_controller = new TauriResultSessionController({
    selectGsrResult: async () => candidate,
    openSimulationResult: async () => candidate,
    confirmResultSession: async () => ({
      confirmed: true,
      activeSessionId: candidate.sessionId,
    }),
    saveResultFields: async (req) => {
      saved_themes.push(req.fields.theme);
      return {
        sessionId: req.sessionId,
        display: {
          display_version: 3,
          ...req.fields,
        },
      };
    },
  });
  assert.equal(await session_controller.select_result(), true);
  session_controller.set_active_chart("cdf");
  // Unsaved theme switch dark -> light should be flushed before export freezes snapshot
  session_controller.change_theme("light");

  let release_frame_0!: () => void;
  const frame_0_started = new Promise<void>((resolve) => {
    h.set_video_frame_gate(async (frame) => {
      if (frame === 0) {
        resolve();
        await new Promise<void>((done) => {
          release_frame_0 = done;
        });
      }
    });
  });

  const rendered_themes: Array<{ frame: number; theme: DisplayTheme }> = [];
  const export_controller = new TauriExportWorkflowController(h.client, {
    before_prepare: session_controller.wait_for_saves,
    get_saved_model: () => session_controller.get_snapshot().model,
    runner_options: {
      createCanvas: h.createCanvas,
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: (_ctx, snapshot, _elapsed, frame) => {
        rendered_themes.push({ frame, theme: snapshot.theme });
      },
    },
  });
  const disconnect = export_controller.connect();

  try {
    const context = {
      session_id: candidate.sessionId,
      default_base_name: build_default_export_base_name(
        candidate.filename,
        "cdf",
      ),
      chart_type: "cdf" as ChartType,
    };
    export_controller.open(context);
    await export_controller.start_export(context);
    await frame_0_started;

    // Pending theme switch was flushed before export started
    assert.deepEqual(saved_themes, ["light"]);
    assert.deepEqual(rendered_themes, [{ frame: 0, theme: "light" }]);

    // Toggle theme back to dark AND save mid-export -> frozen snapshot MUST remain "light"
    session_controller.change_theme("dark");
    await session_controller.save();
    assert.equal(session_controller.get_snapshot().preview?.theme, "dark");
    assert.equal(session_controller.get_snapshot().model?.theme, "dark");

    release_frame_0();
    await h.canvas_disposed;

    assert.equal(rendered_themes.length, EXPORT_FRAME_COUNT);
    assert.ok(rendered_themes.every((entry) => entry.theme === "light"));
    assert.deepEqual(h.pushed_png_frames, [EXPORT_PNG_FRAME]);
    assert.deepEqual(h.finished_tasks, ["task-1"]);
  } finally {
    disconnect();
  }
});
