import {
  EXPORT_FRAME_COUNT,
  EXPORT_HEIGHT,
  EXPORT_PNG_FRAME,
  EXPORT_RAW_FRAME_BYTES,
  EXPORT_WIDTH,
  type ExportFormat,
  type ExportFrameAck,
} from "../shared/tauri_export_contract";
import { resolve_export_frame_state } from "../visualize/animation/export_frame";
import {
  render_visualize_scene,
  wait_for_canvas_fonts,
  type Canvas2DContext,
} from "../visualize/canvas";
import type { CurveViewModel } from "../visualize/data/curve_model";
import type { ChartType } from "../visualize/types/display_config";
import { DesktopCommandError } from "./desktop_client";

export interface ExportRunnerApi {
  pushExportVideoFrame(request: {
    taskId: string;
    frameIndex: number;
    byteLength: number;
  }): Promise<ExportFrameAck>;
  pushExportPng(
    taskId: string,
    frameIndex: number,
    pngBytes: ArrayBuffer,
  ): Promise<ExportFrameAck>;
  finishExportFrames(request: { taskId: string }): Promise<void>;
  failExportTask(request: { taskId: string; message: string }): Promise<void>;
}

export interface DetachedExportCanvas {
  readonly width: number;
  readonly height: number;
  getContext(): Canvas2DContext;
  readRgba(): Uint8ClampedArray;
  encodePng(): Promise<ArrayBuffer>;
  dispose(): void;
}

export interface SharedBufferLease {
  readonly buffer: ArrayBuffer;
  release(): void;
}

export interface SharedBufferRegistry {
  attach?(): void;
  detach?(): void;
  acquire(taskId: string, timeoutMs?: number): Promise<SharedBufferLease>;
  discard(taskId: string): void;
}

interface WebView2SharedBufferEvent extends Event {
  readonly additionalData?: unknown;
  getBuffer(): ArrayBuffer;
}

interface WebView2Bridge {
  addEventListener(
    type: "sharedbufferreceived",
    listener: (event: WebView2SharedBufferEvent) => void,
  ): void;
  removeEventListener(
    type: "sharedbufferreceived",
    listener: (event: WebView2SharedBufferEvent) => void,
  ): void;
  releaseBuffer(buffer: ArrayBuffer): void;
}

function get_webview2_bridge(): WebView2Bridge | null {
  if (typeof window === "undefined") return null;
  const chrome_obj = (window as unknown as { chrome?: { webview?: unknown } })
    .chrome;
  const webview = chrome_obj?.webview as Partial<WebView2Bridge> | undefined;
  if (
    webview &&
    typeof webview.addEventListener === "function" &&
    typeof webview.removeEventListener === "function" &&
    typeof webview.releaseBuffer === "function"
  ) {
    return webview as WebView2Bridge;
  }
  return null;
}

function parse_shared_buffer_task_id(additionalData: unknown): string | null {
  if (!additionalData) return null;
  if (typeof additionalData === "string") {
    try {
      const parsed = JSON.parse(additionalData) as { taskId?: unknown };
      return typeof parsed.taskId === "string" && parsed.taskId
        ? parsed.taskId
        : null;
    } catch {
      return null;
    }
  }
  if (typeof additionalData === "object") {
    const parsed = additionalData as { taskId?: unknown };
    return typeof parsed.taskId === "string" && parsed.taskId
      ? parsed.taskId
      : null;
  }
  return null;
}

/**
 * Listens for WebView2 `sharedbufferreceived` events posted by the Rust export
 * host when a video export starts and hands each buffer to its matching task.
 *
 * Registration happens in repeatable `attach()` / `detach()` hooks rather than
 * at construction time so React Strict Mode mount/unmount/remount cycles never
 * leak orphaned listeners or lose video frame delivery after reconnect.
 */
export function createWebView2SharedBufferRegistry(): SharedBufferRegistry {
  const ready = new Map<string, ArrayBuffer>();
  const retired = new Set<string>();
  const waiters = new Map<
    string,
    {
      resolve: (lease: SharedBufferLease) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  let attached_bridge: WebView2Bridge | null = null;

  const mark_retired = (taskId: string): void => {
    retired.add(taskId);
    if (retired.size > 128) {
      const oldest = retired.values().next().value;
      if (oldest !== undefined) retired.delete(oldest);
    }
  };

  const release_safely = (
    bridge: WebView2Bridge | null,
    buffer: ArrayBuffer,
  ): void => {
    try {
      bridge?.releaseBuffer(buffer);
    } catch {
      // Buffer may already be closed by the host during cancel/shutdown.
    }
  };

  const make_lease = (
    bridge: WebView2Bridge | null,
    buffer: ArrayBuffer,
  ): SharedBufferLease => {
    let released = false;
    return {
      buffer,
      release() {
        if (released) return;
        released = true;
        release_safely(bridge ?? get_webview2_bridge(), buffer);
      },
    };
  };

  const listener = (event: WebView2SharedBufferEvent) => {
    const bridge = attached_bridge ?? get_webview2_bridge();
    const taskId = parse_shared_buffer_task_id(event.additionalData);
    const buffer = event.getBuffer();
    if (!taskId || retired.has(taskId)) {
      release_safely(bridge, buffer);
      return;
    }
    const waiter = waiters.get(taskId);
    if (waiter) {
      clearTimeout(waiter.timer);
      waiters.delete(taskId);
      waiter.resolve(make_lease(bridge, buffer));
      return;
    }
    const previous = ready.get(taskId);
    if (previous) {
      release_safely(bridge, previous);
    }
    ready.set(taskId, buffer);
  };

  const attach = (): void => {
    if (attached_bridge) return;
    const bridge = get_webview2_bridge();
    if (!bridge) return;
    bridge.addEventListener("sharedbufferreceived", listener);
    attached_bridge = bridge;
  };

  const detach = (): void => {
    const bridge = attached_bridge ?? get_webview2_bridge();
    if (attached_bridge) {
      attached_bridge.removeEventListener("sharedbufferreceived", listener);
      attached_bridge = null;
    }
    for (const [taskId, buf] of ready) {
      mark_retired(taskId);
      release_safely(bridge, buf);
    }
    ready.clear();
    for (const [taskId, waiter] of waiters) {
      mark_retired(taskId);
      clearTimeout(waiter.timer);
      waiter.reject(new Error("export runner detached"));
    }
    waiters.clear();
  };

  return {
    attach,
    detach,
    acquire(taskId, timeoutMs = 15_000) {
      attach();
      const bridge = attached_bridge ?? get_webview2_bridge();
      const existing = ready.get(taskId);
      if (existing) {
        ready.delete(taskId);
        return Promise.resolve(make_lease(bridge, existing));
      }
      if (!bridge) {
        return Promise.reject(
          new Error("WebView2 shared buffer transport is unavailable"),
        );
      }
      return new Promise<SharedBufferLease>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(taskId);
          reject(
            new Error(
              `Timed out waiting for shared frame buffer for export task ${taskId}`,
            ),
          );
        }, timeoutMs);
        waiters.set(taskId, { resolve, reject, timer });
      });
    },
    discard(taskId) {
      mark_retired(taskId);
      const bridge = attached_bridge ?? get_webview2_bridge();
      const existing = ready.get(taskId);
      if (existing) {
        ready.delete(taskId);
        release_safely(bridge, existing);
      }
      const waiter = waiters.get(taskId);
      if (waiter) {
        clearTimeout(waiter.timer);
        waiters.delete(taskId);
        waiter.reject(new Error("export task cancelled"));
      }
    },
  };
}

export function createDomExportCanvas(
  width = EXPORT_WIDTH,
  height = EXPORT_HEIGHT,
): DetachedExportCanvas {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Unable to acquire 2D context for export canvas");
  }
  return {
    width,
    height,
    getContext: () => ctx,
    readRgba: () => ctx.getImageData(0, 0, width, height).data,
    encodePng: () =>
      new Promise<ArrayBuffer>((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (!blob) {
            reject(new Error("Failed to encode PNG from export canvas"));
            return;
          }
          blob.arrayBuffer().then(resolve, reject);
        }, "image/png");
      }),
    dispose() {
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

export interface ExportRunInput {
  readonly taskId: string;
  readonly formats: readonly ExportFormat[];
  readonly snapshot: CurveViewModel;
  readonly chart_type: ChartType;
}

export interface TauriExportRunnerOptions {
  readonly createCanvas?: () => DetachedExportCanvas;
  readonly waitForFonts?: () => Promise<void>;
  readonly sharedBuffers?: SharedBufferRegistry;
  readonly renderFrame?: (
    ctx: Canvas2DContext,
    snapshot: CurveViewModel,
    elapsedMs: number,
    frameIndex: number,
    chartType: ChartType,
  ) => void;
}

function is_cancelled_error(reason: unknown): boolean {
  return reason instanceof DesktopCommandError && reason.code === "cancelled";
}

/**
 * Independent, off-page Canvas 2D export frame pump.
 *
 * Lives at the application level rather than inside any page component, so
 * navigating away or unmounting the visualization page after an export task is
 * accepted does not interrupt rendering or mutate the frozen CurveViewModel
 * snapshot.
 */
export class TauriExportRunner {
  private readonly create_canvas: () => DetachedExportCanvas;
  private readonly wait_for_fonts: () => Promise<void>;
  private readonly shared_buffers: SharedBufferRegistry;
  private readonly owns_shared_buffers: boolean;
  private readonly render_frame: (
    ctx: Canvas2DContext,
    snapshot: CurveViewModel,
    elapsedMs: number,
    frameIndex: number,
    chartType: ChartType,
  ) => void;
  private active: {
    taskId: string;
    aborted: boolean;
  } | null = null;

  constructor(
    private readonly api: ExportRunnerApi,
    options: TauriExportRunnerOptions = {},
  ) {
    this.create_canvas =
      options.createCanvas ?? (() => createDomExportCanvas());
    this.wait_for_fonts = options.waitForFonts ?? wait_for_canvas_fonts;
    this.owns_shared_buffers = !options.sharedBuffers;
    this.shared_buffers =
      options.sharedBuffers ?? createWebView2SharedBufferRegistry();
    this.render_frame =
      options.renderFrame ??
      ((ctx, snapshot, elapsedMs, _frameIndex, chartType) => {
        render_visualize_scene(ctx, snapshot, {
          chart_type: chartType,
          elapsed_ms: elapsedMs,
          include_editable_rects: false,
        });
      });
  }

  is_active(taskId?: string): boolean {
    if (!this.active || this.active.aborted) return false;
    return !taskId || this.active.taskId === taskId;
  }

  start(input: ExportRunInput): Promise<void> {
    if (this.active && !this.active.aborted) {
      throw new Error("an export render loop is already active");
    }
    const run_state = {
      taskId: input.taskId,
      aborted: false,
    };
    this.active = run_state;
    return this.execute(input, run_state).finally(() => {
      if (this.active === run_state) {
        this.active = null;
      }
    });
  }

  abort(taskId?: string): void {
    if (taskId) {
      this.shared_buffers.discard(taskId);
    }
    if (this.active && (!taskId || this.active.taskId === taskId)) {
      this.active.aborted = true;
      this.shared_buffers.discard(this.active.taskId);
    }
  }

  attach(): void {
    if (this.owns_shared_buffers) {
      this.shared_buffers.attach?.();
    }
  }

  detach(): void {
    this.abort();
    if (this.owns_shared_buffers) {
      this.shared_buffers.detach?.();
    }
  }

  private async execute(
    input: ExportRunInput,
    run: { taskId: string; aborted: boolean },
  ): Promise<void> {
    const wants_mp4 = input.formats.includes("mp4");
    const wants_png = input.formats.includes("png");
    let canvas: DetachedExportCanvas | null = null;
    let lease: SharedBufferLease | null = null;

    try {
      await this.wait_for_fonts();
      if (run.aborted) return;

      canvas = this.create_canvas();
      const ctx = canvas.getContext();

      if (wants_mp4) {
        lease = await this.shared_buffers.acquire(input.taskId);
        if (run.aborted) return;
        if (lease.buffer.byteLength < EXPORT_RAW_FRAME_BYTES) {
          throw new Error(
            `Shared frame buffer too small: ${lease.buffer.byteLength} < ${EXPORT_RAW_FRAME_BYTES}`,
          );
        }
        const shared_view = new Uint8Array(
          lease.buffer,
          0,
          EXPORT_RAW_FRAME_BYTES,
        );

        for (let frame = 0; frame < EXPORT_FRAME_COUNT; frame += 1) {
          if (run.aborted) return;
          const frame_state = resolve_export_frame_state(frame);
          this.render_frame(
            ctx,
            input.snapshot,
            frame_state.elapsed_ms,
            frame,
            input.chart_type,
          );

          // Dual-format reuses the exact single draw of frame 57 for PNG and MP4.
          if (wants_png && frame === EXPORT_PNG_FRAME) {
            const png_bytes = await canvas.encodePng();
            if (run.aborted) return;
            const png_ack = await this.api.pushExportPng(
              input.taskId,
              EXPORT_PNG_FRAME,
              png_bytes,
            );
            if (!png_ack.accepted) {
              throw new Error("Host rejected PNG artifact");
            }
            if (run.aborted) return;
          }

          const rgba = canvas.readRgba();
          if (rgba.byteLength !== EXPORT_RAW_FRAME_BYTES) {
            throw new Error(
              `Unexpected RGBA byte length ${rgba.byteLength}, expected ${EXPORT_RAW_FRAME_BYTES}`,
            );
          }
          shared_view.set(rgba);

          // Strict 1-frame-in-flight backpressure: wait for host ack before drawing next frame.
          const ack = await this.api.pushExportVideoFrame({
            taskId: input.taskId,
            frameIndex: frame,
            byteLength: EXPORT_RAW_FRAME_BYTES,
          });
          if (!ack.accepted || ack.frameIndex !== frame) {
            throw new Error(
              `Host rejected frame ${frame}: ${JSON.stringify(ack)}`,
            );
          }
        }
      } else if (wants_png) {
        if (run.aborted) return;
        const frame_state = resolve_export_frame_state(EXPORT_PNG_FRAME);
        this.render_frame(
          ctx,
          input.snapshot,
          frame_state.elapsed_ms,
          EXPORT_PNG_FRAME,
          input.chart_type,
        );
        const png_bytes = await canvas.encodePng();
        if (run.aborted) return;
        const ack = await this.api.pushExportPng(
          input.taskId,
          EXPORT_PNG_FRAME,
          png_bytes,
        );
        if (!ack.accepted) {
          throw new Error("Host rejected PNG artifact");
        }
      }

      if (run.aborted) return;
      await this.api.finishExportFrames({ taskId: input.taskId });
    } catch (reason) {
      if (run.aborted || is_cancelled_error(reason)) {
        return;
      }
      const message = reason instanceof Error ? reason.message : String(reason);
      await this.api
        .failExportTask({ taskId: input.taskId, message })
        .catch(() => undefined);
    } finally {
      lease?.release();
      canvas?.dispose();
    }
  }
}
