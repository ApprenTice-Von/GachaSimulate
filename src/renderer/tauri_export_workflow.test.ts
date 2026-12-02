import assert from "node:assert/strict";
import test from "node:test";
import example_analysis from "../visualize/fixtures/example_analysis.json";
import example_display from "../visualize/fixtures/example_display.json";
import {
  EXPORT_FRAME_COUNT,
  EXPORT_PNG_FRAME,
  EXPORT_RAW_FRAME_BYTES,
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
import type { DisplayConfig } from "../visualize/types/display_config";
import type { Canvas2DContext } from "../visualize/canvas";
import {
  type DetachedExportCanvas,
  type SharedBufferLease,
  type SharedBufferRegistry,
} from "./tauri_export_runner";
import { TauriExportWorkflowController } from "./tauri_export_workflow_controller";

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
  const rendered_frames: Array<{ frame: number; title: string }> = [];
  const pushed_video_frames: number[] = [];
  const pushed_png_frames: number[] = [];
  const finished_tasks: string[] = [];
  const failed_tasks: Array<{ taskId: string; message: string }> = [];
  const cancelled_requests: ExportCancelRequest[] = [];
  const opened_dirs: string[] = [];
  let retry_cleanup_calls = 0;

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
    dispose() {},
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
    },
  });

  const client = {
    async prepareExport() {
      return { reservationId: "res-1" };
    },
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
    async retryExportCleanup() {
      retry_cleanup_calls += 1;
    },
    async openExportDirectory(req: { taskId: string }) {
      opened_dirs.push(req.taskId);
    },
    async getExportState(): Promise<ExportTaskSnapshot> {
      return {
        activeReservationId: null,
        activeTaskId: null,
        status: "idle",
        stage: null,
        progress: null,
        cleanupBlocked: false,
        residualFiles: [],
        recentOpenableTaskId: null,
      };
    },
    async exitAfterExportCleanup() {},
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
    get released_buffers() {
      return released_buffers;
    },
    get retry_cleanup_calls() {
      return retry_cleanup_calls;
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

async function flush_microtasks(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((r) => setTimeout(r, 0));
  }
}

test("3D dual-format export draws frame 57 once, enforces 1-frame backpressure, and isolates snapshot across later edits", async () => {
  const h = create_fake_harness();
  let current_model = make_model("初始保存标题");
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
      renderFrame: (_ctx, snapshot, _elapsed, frame) => {
        h.rendered_frames.push({ frame, title: snapshot.title });
      },
    },
  });
  const disconnect = controller.connect();

  try {
    assert.equal(
      controller.open({ session_id: "sess-1", default_base_name: "result" }),
      true,
    );
    await controller.start_preparation({
      session_id: "sess-1",
      default_base_name: "result",
    });
    assert.equal(save_waited, true);

    await frame_0_started;
    // Frame 1 MUST NOT have been rendered while frame 0 ack is pending!
    assert.equal(h.rendered_frames.length, 1);
    assert.equal(h.rendered_frames[0].frame, 0);

    // Mutate live session model mid-export (simulating edits or page switch)
    current_model = make_model("导出开始后修改的新标题");
    release_frame_0();

    await flush_microtasks(40);
    assert.equal(max_in_flight, 1);
    assert.equal(h.rendered_frames.length, EXPORT_FRAME_COUNT);
    assert.equal(h.pushed_video_frames.length, EXPORT_FRAME_COUNT);
    assert.deepEqual(h.pushed_png_frames, [EXPORT_PNG_FRAME]);
    // Every single rendered frame used the frozen original snapshot title!
    assert.ok(h.rendered_frames.every((r) => r.title === "初始保存标题"));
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
        { format: "mp4", fileName: "result.mp4" },
        { format: "png", fileName: "result.png" },
      ],
      failed: [],
      cleanupStatus: "clean",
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

test("3D PNG-only export skips shared buffer allocation and renders only frame 57", async () => {
  const h = create_fake_harness();
  const controller = new TauriExportWorkflowController(h.client, {
    get_saved_model: () => make_model("静帧测试"),
    runner_options: {
      createCanvas: h.createCanvas,
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: (_ctx, snapshot, _elapsed, frame) => {
        h.rendered_frames.push({ frame, title: snapshot.title });
      },
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({ session_id: "sess-1", default_base_name: "frame" });
    controller.toggle_format("mp4"); // leave only png
    assert.deepEqual(controller.get_snapshot().formats, ["png"]);
    await controller.start_preparation({
      session_id: "sess-1",
      default_base_name: "frame",
    });
    await flush_microtasks(20);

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

test("3D cancel mid-export stops frame loop immediately, releases resources, and handles cleanupBlocked retry", async () => {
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
      renderFrame: (_ctx, snapshot, _elapsed, frame) => {
        h.rendered_frames.push({ frame, title: snapshot.title });
      },
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({ session_id: "sess-1", default_base_name: "cancel" });
    await controller.start_preparation({
      session_id: "sess-1",
      default_base_name: "cancel",
    });
    await frame_2_reached;

    controller.cancel_or_return();
    assert.equal(controller.get_snapshot().flow.phase, "cancel_confirm");
    controller.confirm_cancel();
    assert.equal(controller.get_snapshot().flow.phase, "cancelling");
    assert.deepEqual(h.cancelled_requests, [{ taskId: "task-1" }]);

    // Unblock frame 2; runner must NOT render frame 3 or call finishExportFrames!
    release_frame_2();
    await flush_microtasks(20);
    assert.equal(h.rendered_frames.length, 3);
    assert.deepEqual(h.finished_tasks, []);
    assert.equal(h.disposed_canvases, 1);
    assert.equal(h.released_buffers, 1);

    // Host reports cancelled with blocked cleanup & partial saved PNG
    h.emit({
      type: "cancelled",
      taskId: "task-1",
      saved: [{ format: "png", fileName: "cancel.png" }],
      failed: ["mp4"],
      cleanupStatus: "blocked",
      residualFiles: [".cancel.partial.mp4"],
      cleanupMessage: "文件被占用",
    });
    assert.equal(controller.get_snapshot().flow.phase, "cleanup_blocked");

    await controller.retry_cleanup();
    assert.equal(h.retry_cleanup_calls, 1);
    h.emit({ type: "cleanupCompleted", taskId: "task-1" });
    const final_snap = controller.get_snapshot();
    assert.equal(final_snap.flow.phase, "closed");
    assert.deepEqual(final_snap.notice?.saved, ["png"]);

    await controller.open_directory();
    assert.deepEqual(h.opened_dirs, ["task-1"]);
  } finally {
    disconnect();
  }
});

test("3D overwrite confirmation and renderer encoding failure report failExportTask", async () => {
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
    controller.open({ session_id: "sess-1", default_base_name: "result" });
    controller.toggle_format("mp4");
    await controller.start_preparation({
      session_id: "sess-1",
      default_base_name: "result",
    });
    assert.equal(controller.get_snapshot().flow.phase, "confirming_overwrite");

    await controller.confirm_overwrite();
    await flush_microtasks(20);

    assert.equal(h.failed_tasks.length, 1);
    assert.equal(h.failed_tasks[0].taskId, "task-overwrite");
    assert.match(h.failed_tasks[0].message, /PNG encoding failed/);
    assert.equal(h.disposed_canvases, 1);
  } finally {
    disconnect();
  }
});

test("3D startup cleanup blocked exposes retry and exit even without prior started event", async () => {
  const h = create_fake_harness();
  let blocked_snapshot: ExportTaskSnapshot = {
    activeReservationId: null,
    activeTaskId: "task-startup-blocked",
    status: "cleanupBlocked",
    stage: null,
    progress: null,
    cleanupBlocked: true,
    residualFiles: [".blocked.task-startup-blocked.partial.mp4"],
    recentOpenableTaskId: null,
  };
  let exit_calls = 0;
  const client = {
    ...h.client,
    async selectExportDestination(): Promise<ExportDestinationSelection> {
      h.emit({
        type: "failed",
        taskId: "task-startup-blocked",
        message: "start FFmpeg: binary missing",
        saved: [],
        failed: ["mp4"],
        cleanupStatus: "blocked",
        residualFiles: [".blocked.task-startup-blocked.partial.mp4"],
        cleanupMessage: "partial cannot be removed",
      });
      throw new Error("start FFmpeg: binary missing");
    },
    async getExportState() {
      return blocked_snapshot;
    },
    async exitAfterExportCleanup(req: { taskId: string }) {
      assert.equal(req.taskId, "task-startup-blocked");
      exit_calls += 1;
    },
  };

  const controller = new TauriExportWorkflowController(client, {
    get_saved_model: () => make_model("启动清理受阻"),
    runner_options: {
      createCanvas: h.createCanvas,
      waitForFonts: async () => {},
      sharedBuffers: h.sharedBuffers,
      renderFrame: () => {},
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({ session_id: "sess-1", default_base_name: "blocked" });
    await controller.start_preparation({
      session_id: "sess-1",
      default_base_name: "blocked",
    });
    await flush_microtasks(15);

    const snap = controller.get_snapshot();
    assert.equal(snap.flow.phase, "cleanup_blocked");
    if (snap.flow.phase === "cleanup_blocked") {
      assert.equal(snap.flow.task_id, "task-startup-blocked");
      assert.deepEqual(snap.flow.residual_files, [
        ".blocked.task-startup-blocked.partial.mp4",
      ]);
    }
    await controller.exit_after_cleanup();
    assert.equal(exit_calls, 1);

    await controller.retry_cleanup();
    assert.equal(h.retry_cleanup_calls, 1);
    blocked_snapshot = {
      ...blocked_snapshot,
      activeTaskId: null,
      status: "failed",
      cleanupBlocked: false,
      residualFiles: [],
    };
    h.emit({ type: "cleanupCompleted", taskId: "task-startup-blocked" });
    assert.equal(controller.get_snapshot().flow.phase, "closed");
  } finally {
    disconnect();
  }
});

test("3D Strict Mode double-init and reconnect keeps single WebView2 SharedBuffer listener and releases late buffers", async () => {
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
      // Simulate a late sharedbufferreceived for an already-cancelled/retired task.
      surviving.open({ session_id: "sess-1", default_base_name: "strict-mp4" });
      surviving.toggle_format("png"); // MP4 only
      const start_promise = surviving.start_preparation({
        session_id: "sess-1",
        default_base_name: "strict-mp4",
      });
      await flush_microtasks(5);
      const shared_buf = new ArrayBuffer(EXPORT_RAW_FRAME_BYTES);
      for (const fn of listeners) {
        fn({
          additionalData: JSON.stringify({ taskId: "task-1" }),
          getBuffer: () => shared_buf,
        });
      }
      await start_promise;
      await flush_microtasks(150);

      assert.equal(h.pushed_video_frames.length, EXPORT_FRAME_COUNT);
      assert.deepEqual(h.finished_tasks, ["task-1"]);
      assert.ok(released.includes(shared_buf));

      // Cancel/retire a taskId and send a late buffer for it -> must release immediately!
      h.emit({
        type: "cancelled",
        taskId: "task-1",
        saved: [],
        failed: ["mp4"],
        cleanupStatus: "clean",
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

test("3D rejected cancelExport restores started flow and keeps active runner producing to finish", async () => {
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
        activeReservationId: null,
        activeTaskId: "task-1",
        status: "running",
        stage: "rendering",
        progress: null,
        cleanupBlocked: false,
        residualFiles: [],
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
    controller.open({ session_id: "sess-1", default_base_name: "keep-going" });
    controller.toggle_format("mp4"); // PNG only
    await controller.start_preparation({
      session_id: "sess-1",
      default_base_name: "keep-going",
    });
    await png_started;

    controller.cancel_or_return();
    assert.equal(controller.get_snapshot().flow.phase, "cancel_confirm");
    controller.confirm_cancel();
    await flush_microtasks(15);

    // Rejecting cancelExport while host is still running must return to `started`
    // and NOT abort the in-flight PNG runner!
    assert.equal(controller.get_snapshot().flow.phase, "started");
    assert.match(
      controller.get_snapshot().notice?.message ?? "",
      /IPC transport busy/,
    );

    release_png();
    await flush_microtasks(20);
    assert.deepEqual(h.pushed_png_frames, [EXPORT_PNG_FRAME]);
    assert.deepEqual(h.finished_tasks, ["task-1"]);
  } finally {
    disconnect();
  }
});

test("3D cancel crossing task acceptance launches runner if task cancel rejects while host stays running", async () => {
  const h = create_fake_harness();
  let resolve_destination!: (res: ExportDestinationSelection) => void;
  let cancel_calls = 0;
  const client = {
    ...h.client,
    async selectExportDestination(): Promise<ExportDestinationSelection> {
      return await new Promise<ExportDestinationSelection>((resolve) => {
        resolve_destination = resolve;
      });
    },
    async cancelExport(req: ExportCancelRequest) {
      cancel_calls += 1;
      if ("taskId" in req) {
        throw new Error("task cancel IPC failed");
      }
      // Reservation cancel rejected because destination already transitioned to task.
      throw new Error("reservation already converted");
    },
    async getExportState(): Promise<ExportTaskSnapshot> {
      return {
        activeReservationId: null,
        activeTaskId: "task-handoff",
        status: "running",
        stage: "preparing",
        progress: null,
        cleanupBlocked: false,
        residualFiles: [],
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
      renderFrame: (_ctx, snapshot, _elapsed, frame) => {
        h.rendered_frames.push({ frame, title: snapshot.title });
      },
    },
  });
  const disconnect = controller.connect();

  try {
    controller.open({ session_id: "sess-1", default_base_name: "handoff" });
    controller.toggle_format("mp4"); // PNG only
    const prep = controller.start_preparation({
      session_id: "sess-1",
      default_base_name: "handoff",
    });
    await flush_microtasks(10);
    assert.equal(controller.get_snapshot().flow.phase, "choosing_destination");

    // User cancels while destination selection is still pending, then `started` arrives!
    controller.cancel_or_return();
    assert.equal(controller.get_snapshot().flow.phase, "cancelling");

    h.emit({
      type: "started",
      reservationId: "res-1",
      taskId: "task-handoff",
      formats: ["png"],
      baseName: "handoff",
    });
    resolve_destination({ status: "started", taskId: "task-handoff" });
    await prep;
    await flush_microtasks(30);

    // Task cancel rejected while host stayed running -> runner MUST launch and finish!
    assert.ok(cancel_calls >= 1);
    assert.equal(controller.get_snapshot().flow.phase, "started");
    assert.deepEqual(h.pushed_png_frames, [EXPORT_PNG_FRAME]);
    assert.deepEqual(h.finished_tasks, ["task-handoff"]);
    assert.equal(h.disposed_canvases, 1);
  } finally {
    disconnect();
  }
});

test("3D destination Returned during active cancellation does not hijack cancelling flow back to editing", async () => {
  const h = create_fake_harness();
  let resolve_destination!: (res: ExportDestinationSelection) => void;
  const client = {
    ...h.client,
    async selectExportDestination(): Promise<ExportDestinationSelection> {
      return await new Promise<ExportDestinationSelection>((resolve) => {
        resolve_destination = resolve;
      });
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
    controller.open({ session_id: "sess-1", default_base_name: "cancel-dir" });
    const prep = controller.start_preparation({
      session_id: "sess-1",
      default_base_name: "cancel-dir",
    });
    await flush_microtasks(10);
    assert.equal(controller.get_snapshot().flow.phase, "choosing_destination");

    controller.cancel_or_return();
    assert.equal(controller.get_snapshot().flow.phase, "cancelling");

    // Folder picker returns `returned` before PreparationCancelled arrives.
    resolve_destination({ status: "returned" });
    await prep;
    await flush_microtasks(10);
    assert.equal(controller.get_snapshot().flow.phase, "cancelling");

    h.emit({
      type: "preparationCancelled",
      reservationId: "res-1",
      reason: "cancelled",
    });
    assert.equal(controller.get_snapshot().flow.phase, "closed");
    assert.equal(controller.get_snapshot().notice?.kind, "cancelled");
  } finally {
    disconnect();
  }
});
