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
  is_static_chart,
  render_visualize_scene,
  type EditableFieldRectMap,
} from "../../visualize/canvas";
import type {
  ChartType,
  DisplayField,
} from "../../visualize/types/display_config";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "../../visualize/constants";
import type { CurveViewModel } from "../../visualize/data/curve_model";
import { useFittedCanvasScale } from "../hooks/useFittedCanvasScale";

const EDITABLE_FIELD_KEYS: readonly DisplayField[] = [
  "title",
  "subtitle",
  "target",
  "result_item_name",
  "result_item_unit",
  "note",
];

const ALL_EDITABLE_FIELDS: ReadonlySet<DisplayField> = new Set<DisplayField>(
  EDITABLE_FIELD_KEYS,
);

function editable_field_rects_equal(
  prev: EditableFieldRectMap | null,
  next: EditableFieldRectMap,
): boolean {
  if (prev === next) return true;
  if (!prev) return false;
  for (const key of EDITABLE_FIELD_KEYS) {
    const a = prev[key];
    const b = next[key];
    if (a === b) continue;
    if (!a || !b) return false;
    if (
      a.field !== b.field ||
      a.x !== b.x ||
      a.y !== b.y ||
      a.width !== b.width ||
      a.height !== b.height ||
      a.font_size !== b.font_size ||
      a.font_weight !== b.font_weight ||
      a.font_family !== b.font_family ||
      a.line_height !== b.line_height ||
      a.color !== b.color ||
      a.text_align !== b.text_align
    ) {
      return false;
    }
  }
  return true;
}

export interface CanvasSceneViewportProps {
  readonly data: CurveViewModel;
  readonly chart_type?: ChartType;
  readonly editing: boolean;
  readonly replay_token?: number;
  readonly on_animating_change?: (animating: boolean) => void;
  readonly render_field_overlay?: (
    rects: EditableFieldRectMap,
    scale: number,
  ) => ReactNode;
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
  chart_type = "summary",
  editing,
  replay_token = 0,
  on_animating_change,
  render_field_overlay,
}: CanvasSceneViewportProps) {
  const {
    container_ref,
    canvas_ref,
    scale,
    display_width,
    display_height,
    fonts_ready,
    prepare_canvas_context,
  } = useFittedCanvasScale({
    design_width: CANVAS_WIDTH,
    design_height: CANVAS_HEIGHT,
    initial_scale: 0.25,
  });
  const static_chart = is_static_chart(chart_type);
  const last_replay_token_ref = useRef(replay_token);
  const prev_chart_type_ref = useRef<ChartType>(chart_type);
  const [editable_state, set_editable_state] = useState<{
    readonly chart_type: ChartType;
    readonly rects: EditableFieldRectMap;
  } | null>(null);
  const [replay_nonce, set_replay_nonce] = useState(0);
  const [is_animating, set_is_animating] = useState(
    () => !static_chart && !editing && !prefers_reduced_motion(),
  );
  const animating_ref = useRef(
    !static_chart && !editing && !prefers_reduced_motion(),
  );
  const elapsed_ref = useRef<number>(
    static_chart || editing || prefers_reduced_motion()
      ? ANIMATION_TOTAL_MS
      : 0,
  );

  const draw_frame = useCallback(
    (elapsed_ms: number) => {
      const surface = prepare_canvas_context();
      if (!surface) return;

      const result = render_visualize_scene(surface.ctx, data, {
        chart_type,
        elapsed_ms,
        hidden_fields: editing ? ALL_EDITABLE_FIELDS : undefined,
        scale: surface.render_scale,
        include_editable_rects: editing,
        reserve_note_slot: editing,
      });
      if (editing && result.editable_rects) {
        const next_rects = result.editable_rects;
        set_editable_state((prev) =>
          prev &&
          prev.chart_type === chart_type &&
          editable_field_rects_equal(prev.rects, next_rects)
            ? prev
            : { chart_type, rects: next_rects },
        );
      }
    },
    [chart_type, data, editing, prepare_canvas_context],
  );

  const draw_frame_ref = useRef(draw_frame);
  useLayoutEffect(() => {
    draw_frame_ref.current = draw_frame;
  }, [draw_frame]);

  // Drive interactive animation lifecycle; depends ONLY on [chart_type, editing, replay_nonce].
  // Static and edit-mode terminal redraws are owned exclusively by the effect below.
  useEffect(() => {
    const chart_changed = prev_chart_type_ref.current !== chart_type;
    prev_chart_type_ref.current = chart_type;

    if (static_chart || editing || prefers_reduced_motion()) {
      elapsed_ref.current = ANIMATION_TOTAL_MS;
      animating_ref.current = false;
      set_is_animating(false);
      return;
    }

    if (chart_changed) {
      elapsed_ref.current = 0;
    }

    if (elapsed_ref.current >= ANIMATION_TOTAL_MS) {
      animating_ref.current = false;
      set_is_animating(false);
      return;
    }

    let raf_id = 0;
    let start_ts: number | null = null;
    animating_ref.current = true;
    set_is_animating(true);
    elapsed_ref.current = 0;
    draw_frame_ref.current(0);

    const step = (ts: number) => {
      if (start_ts === null) start_ts = ts;
      const elapsed = Math.min(ANIMATION_TOTAL_MS, ts - start_ts);
      elapsed_ref.current = elapsed;
      draw_frame_ref.current(elapsed);
      if (elapsed < ANIMATION_TOTAL_MS) {
        raf_id = window.requestAnimationFrame(step);
      } else {
        animating_ref.current = false;
        set_is_animating(false);
      }
    };
    raf_id = window.requestAnimationFrame(step);
    return () => {
      animating_ref.current = false;
      if (raf_id) window.cancelAnimationFrame(raf_id);
    };
  }, [chart_type, editing, replay_nonce, static_chart]);

  // Exclusively handle non-animating draws (static chart, edit mode, reduced-motion,
  // completed state, resize, data changes, font readiness, and entering/exiting edit mode).
  useEffect(() => {
    if (!is_animating && !animating_ref.current) {
      draw_frame_ref.current(elapsed_ref.current);
    }
  }, [chart_type, data, editing, scale, fonts_ready, is_animating]);

  const replay = useCallback(() => {
    if (static_chart || editing || prefers_reduced_motion()) return;
    elapsed_ref.current = 0;
    set_replay_nonce((n) => n + 1);
  }, [editing, static_chart]);

  useEffect(() => {
    if (replay_token !== last_replay_token_ref.current) {
      last_replay_token_ref.current = replay_token;
      replay();
    }
  }, [replay_token, replay]);

  useEffect(() => {
    on_animating_change?.(is_animating);
  }, [is_animating, on_animating_change]);

  const active_editable_rects =
    editing && editable_state?.chart_type === chart_type
      ? editable_state.rects
      : null;

  return (
    <div
      className="visualize-scope visualize-viewport"
      ref={container_ref}
      data-testid="visualize-root"
      data-animation-state={is_animating ? "playing" : "idle"}
      data-canvas-theme={data.theme}
    >
      <div
        className="canvas-scene-stage"
        style={{
          width: display_width,
          height: display_height,
          margin: "auto",
          position: "relative",
          flexShrink: 0,
        }}
      >
        <canvas
          ref={canvas_ref}
          data-testid="visualize-canvas"
          data-chart-type={chart_type}
          aria-label={data.title || "模拟结果分布画布"}
          style={{
            width: display_width,
            height: display_height,
            display: "block",
          }}
        />
        {active_editable_rects && render_field_overlay && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              pointerEvents: "none",
            }}
          >
            {render_field_overlay(active_editable_rects, scale)}
          </div>
        )}
      </div>
      <div className="viz-stage-readout" aria-hidden="true">
        3840 × 2160 · {Math.round(scale * 100)}%
      </div>
    </div>
  );
}
