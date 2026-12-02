import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ANIMATION_TOTAL_MS } from "../../visualize/animation/timeline";
import {
  render_visualize_scene,
  wait_for_canvas_fonts,
  type EditableFieldRectMap,
} from "../../visualize/canvas";
import type { DisplayField } from "../../visualize/types/display_config";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "../../visualize/constants";
import type { CurveViewModel } from "../../visualize/data/curve_model";

const ALL_EDITABLE_FIELDS: ReadonlySet<DisplayField> = new Set<DisplayField>([
  "title",
  "subtitle",
  "target",
  "result_item_name",
  "result_item_unit",
  "note",
]);

export interface CanvasSceneControls {
  readonly replay: () => void;
  readonly is_animating: boolean;
}

export interface CanvasSceneViewportProps {
  readonly data: CurveViewModel;
  readonly editing: boolean;
  readonly replay_token?: number;
  readonly on_animating_change?: (animating: boolean) => void;
  readonly render_field_overlay?: (
    rects: EditableFieldRectMap,
    scale: number,
  ) => ReactNode;
  readonly render_controls?: (controls: CanvasSceneControls) => ReactNode;
}

function prefers_reduced_motion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Fits the shared 3840x2160 Canvas 2D scene into the desktop viewport with
 * aspect-ratio preservation, rectilinear stage framing, deterministic animation,
 * and design-coordinate React overlay inputs in edit mode.
 */
export function CanvasSceneViewport({
  data,
  editing,
  replay_token = 0,
  on_animating_change,
  render_field_overlay,
  render_controls,
}: CanvasSceneViewportProps) {
  const viewport_ref = useRef<HTMLDivElement>(null);
  const canvas_ref = useRef<HTMLCanvasElement>(null);
  const last_replay_token_ref = useRef(replay_token);
  const [scale, set_scale] = useState(0.25);
  const [fonts_ready, set_fonts_ready] = useState(false);
  const [editable_rects, set_editable_rects] =
    useState<EditableFieldRectMap | null>(null);
  const [replay_nonce, set_replay_nonce] = useState(0);
  const [is_animating, set_is_animating] = useState(
    () => !editing && !prefers_reduced_motion(),
  );
  const elapsed_ref = useRef<number>(
    editing || prefers_reduced_motion() ? ANIMATION_TOTAL_MS : 0,
  );

  // Track viewport size to fit 3840x2160 proportionally without ever enlarging >1.
  useLayoutEffect(() => {
    const node = viewport_ref.current;
    if (!node) return;
    const measure = () => {
      const style = getComputedStyle(node);
      const pad_x =
        (parseFloat(style.paddingLeft) || 0) +
        (parseFloat(style.paddingRight) || 0);
      const pad_y =
        (parseFloat(style.paddingTop) || 0) +
        (parseFloat(style.paddingBottom) || 0);
      const avail_w = Math.max(1, node.clientWidth - pad_x);
      const avail_h = Math.max(1, node.clientHeight - pad_y);
      const next = Math.min(avail_w / CANVAS_WIDTH, avail_h / CANVAS_HEIGHT, 1);
      if (Number.isFinite(next) && next > 0) {
        set_scale(next);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Wait for bundled SourceHanSansSC & JetBrains Mono fonts before final measurement.
  useEffect(() => {
    let active = true;
    void wait_for_canvas_fonts().then(() => {
      if (active) set_fonts_ready(true);
    });
    return () => {
      active = false;
    };
  }, []);

  const draw_frame = useCallback(
    (elapsed_ms: number) => {
      const canvas = canvas_ref.current;
      if (!canvas) return;
      const dpr =
        typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      const render_scale = Math.min(1, Math.max(0.1, scale * dpr));
      const target_w = Math.max(1, Math.round(CANVAS_WIDTH * render_scale));
      const target_h = Math.max(1, Math.round(CANVAS_HEIGHT * render_scale));
      if (canvas.width !== target_w || canvas.height !== target_h) {
        canvas.width = target_w;
        canvas.height = target_h;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const result = render_visualize_scene(ctx, data, {
        elapsed_ms,
        hidden_fields: editing ? ALL_EDITABLE_FIELDS : undefined,
        scale: target_w / CANVAS_WIDTH,
      });
      set_editable_rects((prev) =>
        JSON.stringify(prev) === JSON.stringify(result.editable_rects)
          ? prev
          : result.editable_rects,
      );
    },
    [data, editing, scale],
  );

  // Drive interactive animation or snap to terminal state when editing / reduced-motion.
  useEffect(() => {
    if (editing || prefers_reduced_motion()) {
      elapsed_ref.current = ANIMATION_TOTAL_MS;
      set_is_animating(false);
      draw_frame(ANIMATION_TOTAL_MS);
      return;
    }

    if (replay_nonce === 0 && elapsed_ref.current >= ANIMATION_TOTAL_MS) {
      draw_frame(ANIMATION_TOTAL_MS);
      return;
    }

    let raf_id = 0;
    let start_ts: number | null = null;
    set_is_animating(true);
    elapsed_ref.current = 0;
    draw_frame(0);

    const step = (ts: number) => {
      if (start_ts === null) start_ts = ts;
      const elapsed = Math.min(ANIMATION_TOTAL_MS, ts - start_ts);
      elapsed_ref.current = elapsed;
      draw_frame(elapsed);
      if (elapsed < ANIMATION_TOTAL_MS) {
        raf_id = window.requestAnimationFrame(step);
      } else {
        set_is_animating(false);
      }
    };
    raf_id = window.requestAnimationFrame(step);
    return () => {
      if (raf_id) window.cancelAnimationFrame(raf_id);
    };
  }, [editing, replay_nonce, draw_frame, fonts_ready]);

  // Redraw at current timestamp when data, scale, or fonts change without restarting replay.
  useEffect(() => {
    if (!is_animating) {
      draw_frame(elapsed_ref.current);
    }
  }, [data, scale, fonts_ready, is_animating, draw_frame]);

  const replay = useCallback(() => {
    if (editing || prefers_reduced_motion()) return;
    elapsed_ref.current = 0;
    set_replay_nonce((n) => n + 1);
  }, [editing]);

  useEffect(() => {
    if (replay_token !== last_replay_token_ref.current) {
      last_replay_token_ref.current = replay_token;
      replay();
    }
  }, [replay_token, replay]);

  useEffect(() => {
    on_animating_change?.(is_animating);
  }, [is_animating, on_animating_change]);

  const display_w = CANVAS_WIDTH * scale;
  const display_h = CANVAS_HEIGHT * scale;

  return (
    <div
      className="visualize-scope visualize-viewport"
      ref={viewport_ref}
      data-testid="visualize-root"
      data-load-state="ready"
      data-render-mode="interactive"
      data-animation-state={is_animating ? "playing" : "idle"}
    >
      <div
        className="canvas-scene-stage"
        style={{
          width: display_w,
          height: display_h,
          margin: "auto",
          position: "relative",
          flexShrink: 0,
        }}
      >
        <canvas
          ref={canvas_ref}
          data-testid="visualize-canvas"
          aria-label={data.title || "模拟结果分布画布"}
          style={{
            width: display_w,
            height: display_h,
            display: "block",
          }}
        />
        <div
          data-testid="visualize-a11y-summary"
          aria-label="模拟结果统计摘要"
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            padding: 0,
            margin: -1,
            overflow: "hidden",
            clip: "rect(0, 0, 0, 0)",
            whiteSpace: "nowrap",
            border: 0,
          }}
        >
          <p>{data.title}</p>
          {data.subtitle && <p>{data.subtitle}</p>}
          <p>
            模拟目标：{data.target}；累计模拟次数：{data.runs_text}；累计
            {data.result_item.name}：{data.total_result_display}
          </p>
          <ul>
            {data.metrics.map((metric) => (
              <li key={metric.key}>
                {metric.key}（{metric.label}）：{metric.display_value}
              </li>
            ))}
          </ul>
          {data.termination_reason.length > 0 && (
            <ul>
              {data.termination_reason.map((item) => (
                <li key={item.reason}>
                  {item.reason}：{item.proportion.toFixed(2)}%
                </li>
              ))}
            </ul>
          )}
          {data.note && <p>{data.note}</p>}
        </div>
        {editing && editable_rects && render_field_overlay && (
          <div
            className="canvas-edit-overlay"
            style={{
              position: "absolute",
              inset: 0,
              pointerEvents: "none",
            }}
          >
            {render_field_overlay(editable_rects, scale)}
          </div>
        )}
      </div>
      <div className="viz-stage-readout" aria-hidden="true">
        3840 × 2160 · {Math.round(scale * 100)}%
      </div>
      {render_controls?.({ replay, is_animating })}
    </div>
  );
}
