import {
  build_marker_line_order,
  type AnimationProgress,
} from "../animation/progress";
import type {
  CurveViewModel,
  ExactCDFMarker,
  ExactCDFPoint,
} from "../data/curve_model";
import type { CDFRangeModel } from "../data/distribution";
import type { CdfMarkerMode } from "../types/display_config";
import { CDF_MARKER_VIEW_CONFIG } from "../view/cdf_view_config";
import {
  clamp,
  draw_axes_base,
  draw_chart_header,
  draw_chart_shell,
  format_tail_percent,
  format_x_range_label,
} from "./common";
import { get_cached_cdf_range_model } from "./derivation_cache";
import {
  CDF_CHART_SIZE,
  get_chart_plot_box,
  type ChartPlotBox,
} from "./layout";
import { measure_text_box } from "./text";
import {
  CANVAS_MARKER_VISUALS,
  DARK_VISUALIZE_PALETTE,
  get_visualize_palette,
  make_font,
  type Canvas2DContext,
  type VisualizePalette,
} from "./theme";
import { compute_bigint_x_ticks, thin_x_ticks_for_width } from "./ticks";

const Y_LEFT_AXIS_TICKS = [0, 0.25, 0.5, 0.75, 1] as const;
const Y_REFERENCE_TICKS = [0.05, 0.95] as const;
const KEY_MARKER_KEYS = new Set<ExactCDFMarker["key"]>(["P50", "MEAN", "P95"]);

export interface CanvasMarkerLabelRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface CanvasMarkerView {
  readonly marker: ExactCDFMarker;
  readonly color: string;
  readonly dot_color: string;
  readonly x: number;
  readonly y: number;
  readonly label_x: number;
  readonly label_y: number;
  readonly text_align: "left" | "right" | "center";
  readonly text_baseline: "alphabetic" | "top" | "bottom" | "middle";
  readonly label_text: string;
  readonly label_rect: CanvasMarkerLabelRect;
}

function compute_label_rect(
  label_x: number,
  label_y: number,
  align: CanvasMarkerView["text_align"],
  baseline: CanvasMarkerView["text_baseline"],
  box: ReturnType<typeof measure_text_box>,
  stroke_pad: number,
): CanvasMarkerLabelRect {
  let left: number;
  let right: number;
  if (align === "right") {
    left = label_x - box.width;
    right = label_x;
  } else if (align === "center") {
    left = label_x - box.width / 2;
    right = label_x + box.width / 2;
  } else {
    left = label_x;
    right = label_x + box.width;
  }

  let top: number;
  let bottom: number;
  if (baseline === "top") {
    top = label_y;
    bottom = label_y + box.height;
  } else if (baseline === "bottom") {
    top = label_y - box.height;
    bottom = label_y;
  } else if (baseline === "middle") {
    top = label_y - box.height / 2;
    bottom = label_y + box.height / 2;
  } else {
    top = label_y - box.ascent;
    bottom = label_y + box.descent;
  }

  const padded_left = left - stroke_pad;
  const padded_right = right + stroke_pad;
  const padded_top = top - stroke_pad;
  const padded_bottom = bottom + stroke_pad;
  return {
    left: padded_left,
    top: padded_top,
    right: padded_right,
    bottom: padded_bottom,
    width: padded_right - padded_left,
    height: padded_bottom - padded_top,
  };
}

function rects_overlap(
  a: CanvasMarkerLabelRect,
  b: CanvasMarkerLabelRect,
  pad_x = 6,
  pad_y = 4,
): boolean {
  return (
    a.left < b.right + pad_x &&
    a.right + pad_x > b.left &&
    a.top < b.bottom + pad_y &&
    a.bottom + pad_y > b.top
  );
}

export function filter_cdf_markers(
  markers: readonly ExactCDFMarker[],
  mode: CdfMarkerMode,
): readonly ExactCDFMarker[] {
  if (mode === "none") return [];
  if (mode === "key") {
    return markers.filter((marker) => KEY_MARKER_KEYS.has(marker.key));
  }
  return markers;
}

/**
 * Computes marker positions and collision-resolved, font-measured label bounds
 * strictly constrained within `[plot.marker_label_top, plot.bottom - 16]` and
 * `[plot.left + 8, plot.right - 8]`.
 */
export function compute_canvas_marker_views(
  ctx: Pick<Canvas2DContext, "font" | "measureText">,
  markers: readonly ExactCDFMarker[],
  plot: ChartPlotBox,
  palette: VisualizePalette = DARK_VISUALIZE_PALETTE,
): CanvasMarkerView[] {
  if (markers.length === 0) return [];

  const p50 = markers.find((m) => m.key === "P50");
  const mean = markers.find((m) => m.key === "MEAN");
  const p50_is_greater_than_mean = (p50?.draw ?? 0n) > (mean?.draw ?? 0n);

  // Measure proximity between P50 and MEAN so MEAN avoids cutting across shallow
  // incoming curves when P50 is far away, while still separating cleanly when close.
  let p50_near_mean = false;
  if (p50 && mean) {
    const p50_px = plot.left + clamp(p50.x_ratio, 0, 1) * plot.width;
    const p50_py =
      plot.bottom -
      clamp(CDF_MARKER_VIEW_CONFIG.P50.quantile_level ?? p50.level, 0, 1) *
        plot.height;
    const mean_px = plot.left + clamp(mean.x_ratio, 0, 1) * plot.width;
    const mean_py = plot.bottom - clamp(mean.level, 0, 1) * plot.height;
    p50_near_mean = Math.hypot(p50_px - mean_px, p50_py - mean_py) < 150;
  }

  const raw_views = markers.map((marker) => {
    const visual = CANVAS_MARKER_VISUALS[marker.weight];
    const color = palette.markers[marker.key];
    const dot_color = palette.marker_dots[marker.key];
    const x = plot.left + clamp(marker.x_ratio, 0, 1) * plot.width;
    const marker_level =
      CDF_MARKER_VIEW_CONFIG[marker.key].quantile_level ?? marker.level;
    const y = plot.bottom - clamp(marker_level, 0, 1) * plot.height;

    let label_x = x - 24;
    let label_y = y - 22;
    let text_align: CanvasMarkerView["text_align"] = "right";
    let text_baseline: CanvasMarkerView["text_baseline"] = "middle";
    let label_text = marker.label;

    if (marker.key === "MIN") {
      // MIN prefers upper-right of endpoint per VISUALIZATION_DESIGN.md
      label_x = x + 16;
      label_y = y - 22;
      text_align = "left";
      text_baseline = "bottom";
    } else if (marker.key === "MAX") {
      // MAX prefers upper-left of endpoint per VISUALIZATION_DESIGN.md
      label_x = x - 24;
      label_y = y - 22;
      text_align = "right";
      text_baseline = "bottom";
      label_text = "MAX ";
    } else if (marker.key === "P5") {
      label_x = x + 18;
      label_y = y - 28;
      text_align = "left";
      text_baseline = "middle";
    } else if (marker.key === "MEAN") {
      if (p50_is_greater_than_mean && p50_near_mean) {
        label_x = x - 28;
        label_y = y + 14;
        text_align = "right";
        text_baseline = "top";
        label_text = "MEAN ";
      } else {
        // Open whitespace above-left of monotonic rising staircase
        label_x = x - 24;
        label_y = y - 24;
        text_align = "right";
        text_baseline = "bottom";
        label_text = "MEAN ";
      }
    } else if (marker.key === "P50") {
      label_x = p50_is_greater_than_mean ? x - 28 : x + 28;
      label_y = p50_is_greater_than_mean ? y - 14 : y + 18;
      text_align = p50_is_greater_than_mean ? "right" : "left";
      text_baseline = p50_is_greater_than_mean ? "bottom" : "top";
      label_text = p50_is_greater_than_mean ? "P50 " : "P50";
    } else if (marker.key === "P95") {
      label_x = x - 32;
      label_y = y - 26;
      text_align = "right";
      text_baseline = "middle";
    }

    ctx.font = make_font(
      visual.label_font_weight,
      visual.label_font_size,
      "mono",
    );
    const stroke_pad = visual.label_stroke_width / 2;
    const box = measure_text_box(
      ctx,
      label_text,
      visual.label_font_size,
      text_align,
    );
    const label_rect = compute_label_rect(
      label_x,
      label_y,
      text_align,
      text_baseline,
      box,
      stroke_pad,
    );

    return {
      marker,
      color,
      dot_color,
      x,
      y,
      label_x,
      label_y,
      text_align,
      text_baseline,
      label_text,
      box,
      stroke_pad,
      label_rect,
    };
  });

  const min_x = plot.left + 8;
  const max_x = plot.right - 8;
  const min_y = plot.marker_label_top;
  const max_y = plot.bottom - 16;

  function clamp_view(
    entry: (typeof raw_views)[number],
    lx: number,
    ly: number,
  ): { label_x: number; label_y: number; label_rect: CanvasMarkerLabelRect } {
    let rect = compute_label_rect(
      lx,
      ly,
      entry.text_align,
      entry.text_baseline,
      entry.box,
      entry.stroke_pad,
    );
    let dx = 0;
    let dy = 0;
    if (rect.left < min_x) dx = min_x - rect.left;
    else if (rect.right > max_x) dx = max_x - rect.right;
    if (rect.top < min_y) dy = min_y - rect.top;
    else if (rect.bottom > max_y) dy = max_y - rect.bottom;

    const next_x = lx + dx;
    const next_y = ly + dy;
    rect = compute_label_rect(
      next_x,
      next_y,
      entry.text_align,
      entry.text_baseline,
      entry.box,
      entry.stroke_pad,
    );
    return { label_x: next_x, label_y: next_y, label_rect: rect };
  }

  const placed_by_key = new Map<
    ExactCDFMarker["key"],
    { label_x: number; label_y: number; label_rect: CanvasMarkerLabelRect }
  >();
  const placed_rects: CanvasMarkerLabelRect[] = [];

  const priority_order: Record<ExactCDFMarker["key"], number> = {
    P50: 0,
    P95: 1,
    MEAN: 2,
    MIN: 3,
    MAX: 4,
    P25: 5,
    P75: 6,
    P5: 7,
  };
  const sorted = [...raw_views].sort(
    (a, b) => priority_order[a.marker.key] - priority_order[b.marker.key],
  );

  for (const entry of sorted) {
    let candidate = clamp_view(entry, entry.label_x, entry.label_y);
    if (
      placed_rects.some((other) => rects_overlap(candidate.label_rect, other))
    ) {
      const step = Math.max(28, Math.ceil(entry.label_rect.height * 0.7));
      let resolved = false;
      for (let attempt = 1; attempt <= 8 && !resolved; attempt += 1) {
        const offsets = [attempt * step, -attempt * step];
        for (const dy of offsets) {
          const trial = clamp_view(entry, entry.label_x, entry.label_y + dy);
          if (
            !placed_rects.some((other) =>
              rects_overlap(trial.label_rect, other),
            )
          ) {
            candidate = trial;
            resolved = true;
            break;
          }
        }
      }
      if (!resolved) {
        const shift_x =
          entry.text_align === "right"
            ? entry.label_rect.width + 44
            : -(entry.label_rect.width + 44);
        const trial = clamp_view(entry, entry.label_x + shift_x, entry.label_y);
        if (
          !placed_rects.some((other) => rects_overlap(trial.label_rect, other))
        ) {
          candidate = trial;
        }
      }
    }
    placed_by_key.set(entry.marker.key, candidate);
    placed_rects.push(candidate.label_rect);
  }

  return raw_views.map((entry) => {
    const final_pos = placed_by_key.get(entry.marker.key)!;
    return {
      marker: entry.marker,
      color: entry.color,
      dot_color: entry.dot_color,
      x: entry.x,
      y: entry.y,
      label_x: final_pos.label_x,
      label_y: final_pos.label_y,
      text_align: entry.text_align,
      text_baseline: entry.text_baseline,
      label_text: entry.label_text,
      label_rect: final_pos.label_rect,
    };
  });
}

export interface StairVertex {
  readonly x: number;
  readonly y: number;
}

export interface StaircaseGeometry {
  readonly vertices: readonly StairVertex[];
  readonly total_length: number;
}

const STAIRCASE_GEOMETRY_CACHE = new WeakMap<
  readonly ExactCDFPoint[],
  Map<string, StaircaseGeometry>
>();

const STAIRCASE_COLUMN_SUBDIVISIONS = 2;

function build_staircase_vertices(
  points: readonly ExactCDFPoint[],
  plot: ChartPlotBox,
): StairVertex[] {
  if (points.length === 0) return [];

  const vertices: StairVertex[] = [];
  const first_rel_x = clamp(points[0].x_ratio, 0, 1) * plot.width;
  const first_x = plot.left + first_rel_x;
  const first_y = plot.bottom - clamp(points[0].cumulative, 0, 1) * plot.height;

  vertices.push({ x: first_x, y: first_y });
  if (points.length === 1) return vertices;

  let col_key = Math.floor(first_rel_x * STAIRCASE_COLUMN_SUBDIVISIONS);
  let col_last_x = first_x;
  let col_last_y = first_y;
  let prev_y = first_y;
  let is_first_col = true;

  const flush_column = (is_final_col: boolean): void => {
    if (is_first_col) {
      if (is_final_col) {
        if (col_last_x !== first_x) {
          vertices.push({ x: col_last_x, y: first_y });
        }
        if (col_last_y !== first_y) {
          vertices.push({ x: col_last_x, y: col_last_y });
        }
      } else if (col_last_y !== first_y) {
        vertices.push({ x: first_x, y: col_last_y });
      }
      prev_y = col_last_y;
      is_first_col = false;
      return;
    }

    vertices.push({ x: col_last_x, y: prev_y });
    if (col_last_y !== prev_y) {
      vertices.push({ x: col_last_x, y: col_last_y });
    }
    prev_y = col_last_y;
  };

  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i];
    const rel_x = clamp(pt.x_ratio, 0, 1) * plot.width;
    const x = plot.left + rel_x;
    const y = plot.bottom - clamp(pt.cumulative, 0, 1) * plot.height;
    const key = Math.floor(rel_x * STAIRCASE_COLUMN_SUBDIVISIONS);

    if (key === col_key) {
      col_last_x = x;
      col_last_y = y;
    } else {
      flush_column(false);
      col_key = key;
      col_last_x = x;
      col_last_y = y;
    }
  }

  flush_column(true);
  return vertices;
}

/**
 * Prepares and caches the static staircase vertices (decimated per 0.5px pixel
 * column while preserving start/end anchors, monotonicity, and rectilinear
 * geometry) and total Manhattan path length for `(points, plot)`.
 */
export function get_staircase_geometry(
  points: readonly ExactCDFPoint[],
  plot: ChartPlotBox,
): StaircaseGeometry {
  const key = `${plot.left}:${plot.bottom}:${plot.width}:${plot.height}:${points.length}`;
  let by_plot = STAIRCASE_GEOMETRY_CACHE.get(points);
  const cached = by_plot?.get(key);
  if (cached) return cached;

  const vertices = build_staircase_vertices(points, plot);
  let total_length = 0;
  if (vertices.length >= 2) {
    const first = vertices[0];
    const last = vertices[vertices.length - 1];
    total_length = Math.abs(last.x - first.x) + Math.abs(last.y - first.y);
  }
  const geometry: StaircaseGeometry = { vertices, total_length };
  if (!by_plot) {
    by_plot = new Map();
    STAIRCASE_GEOMETRY_CACHE.set(points, by_plot);
  }
  by_plot.set(key, geometry);
  return geometry;
}

function stroke_partial_polyline(
  ctx: Canvas2DContext,
  geometry: StaircaseGeometry,
  fraction: number,
): void {
  const { vertices, total_length } = geometry;
  if (vertices.length === 0 || fraction <= 0) return;

  if (vertices.length === 1) {
    const pt = vertices[0];
    ctx.beginPath();
    ctx.moveTo(pt.x - 10, pt.y);
    ctx.lineTo(pt.x + 10, pt.y);
    ctx.stroke();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(vertices[0].x, vertices[0].y);

  if (fraction >= 1 || total_length <= 0) {
    for (let i = 1; i < vertices.length; i += 1) {
      ctx.lineTo(vertices[i].x, vertices[i].y);
    }
    ctx.stroke();
    return;
  }

  const target = clamp(fraction, 0, 1) * total_length;
  let walked = 0;
  for (let i = 1; i < vertices.length; i += 1) {
    const a = vertices[i - 1];
    const b = vertices[i];
    const seg_len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (walked + seg_len <= target) {
      ctx.lineTo(b.x, b.y);
      walked += seg_len;
    } else {
      const remain = target - walked;
      const t = seg_len > 0 ? remain / seg_len : 0;
      ctx.lineTo(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
      break;
    }
  }
  ctx.stroke();
}

/**
 * Draws the parameterized CDF chart slab at `(origin_x, origin_y)` with size
 * `(width, height)`. Uses flat solid/alpha fills (zero gradients), single-outline
 * 2.5D slab + recessed plot well, crisp 7.5px blue staircase, MEAN-only
 * horizontal guide, concentric target glyphs, and calibrated dual palettes.
 */
export function draw_cdf_chart(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  progress: AnimationProgress,
  origin_x = 0,
  origin_y = 0,
  width: number = CDF_CHART_SIZE.width,
  height: number = CDF_CHART_SIZE.height,
  precomputed_range_model?: CDFRangeModel,
): CanvasMarkerView[] {
  const palette = get_visualize_palette(data.theme);
  const T = palette.colors;
  const R = palette.rarity;
  const plot = get_chart_plot_box(origin_x, origin_y, width, height);
  const cdf_config = data.charts.cdf;
  const range_model =
    precomputed_range_model ??
    get_cached_cdf_range_model(data, cdf_config.x_range);
  const visible_markers = filter_cdf_markers(
    range_model.markers,
    cdf_config.markers,
  );

  // 1. 2.5D slab shell + corner ticks (frames 0–10)
  draw_chart_shell(
    ctx,
    palette,
    origin_x,
    origin_y,
    width,
    height,
    progress.chart_shell,
  );

  // Compute ticks & marker views deterministically in design coordinates
  ctx.font = make_font(400, 34, "mono");
  const raw_x_ticks = compute_bigint_x_ticks(range_model.x_domain_max, 6);
  const x_ticks = thin_x_ticks_for_width(ctx, raw_x_ticks, plot.width, 28, 34);
  const marker_views = compute_canvas_marker_views(
    ctx,
    visible_markers,
    plot,
    palette,
  );

  // 2. Header, recessed plot well, differentiated grids & axes (frames 10–16)
  if (progress.chart_surface.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.chart_surface.opacity;

    const truncation_pill = range_model.is_truncated
      ? {
          text: `横轴至 ${format_x_range_label(range_model.x_range)} · 尾外 ${format_tail_percent(range_model.tail_ratio)}`,
          color: R.blue.text,
          bg: T.truncation_pill_bg,
        }
      : undefined;

    draw_chart_header(
      ctx,
      palette,
      origin_x,
      origin_y,
      width,
      "模拟结果分布",
      "累计分布 / CDF",
      truncation_pill,
    );

    ctx.translate(0, progress.chart_surface.translate_y);

    draw_axes_base(
      ctx,
      palette,
      plot,
      Y_LEFT_AXIS_TICKS,
      1,
      "累计占比",
      x_ticks,
      data.axis_title,
      (v) => `${Math.round(v * 100)}%`,
    );

    // Subtle 5% & 95% full-width dashed reference lines + precision right-edge ticks & tags
    for (const ref of Y_REFERENCE_TICKS) {
      const yy = plot.bottom - ref * plot.height;
      const is_95 = ref === 0.95;
      const ref_text = `${Math.round(ref * 100)}%`;

      ctx.save();
      ctx.strokeStyle = is_95 ? R.red.main : T.ref_line;
      ctx.globalAlpha *= is_95 ? 0.34 : 1;
      ctx.lineWidth = 2;
      ctx.setLineDash([10, 12]);
      ctx.beginPath();
      ctx.moveTo(plot.left, yy);
      ctx.lineTo(plot.right, yy);
      ctx.stroke();
      ctx.restore();

      // Solid 8px end-tick anchoring right-edge label to reference line
      ctx.save();
      ctx.strokeStyle = is_95 ? R.red.main : T.axis_line;
      ctx.lineWidth = 2;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(plot.right, yy);
      ctx.lineTo(plot.right + 8, yy);
      ctx.stroke();

      ctx.font = make_font(is_95 ? 600 : 400, 28, "mono");
      const label_w = ctx.measureText(ref_text).width;
      const label_x = plot.right + 16;

      if (is_95) {
        const tag_x = label_x - 6;
        const tag_w = label_w + 12;
        const tag_h = 34;
        const tag_y = yy - tag_h / 2;
        ctx.fillStyle = T.cutoff_pill_bg;
        ctx.fillRect(tag_x, tag_y, tag_w, tag_h);
        ctx.save();
        ctx.strokeStyle = R.red.main;
        ctx.globalAlpha *= 0.35;
        ctx.lineWidth = 1.25;
        ctx.strokeRect(tag_x + 0.5, tag_y + 0.5, tag_w - 1, tag_h - 1);
        ctx.restore();
      }

      ctx.fillStyle = is_95 ? R.red.text : T.text_muted;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(ref_text, label_x, yy);
      ctx.restore();
    }

    ctx.restore();
  }

  // 3. Flat alpha area fill strictly under observed staircase (frames 48–54)
  const staircase =
    progress.curve_area > 0 || progress.curve > 0
      ? get_staircase_geometry(range_model.chart_points, plot)
      : null;

  if (progress.curve_area > 0 && staircase && staircase.vertices.length >= 2) {
    const stair_vertices = staircase.vertices;
    ctx.save();
    ctx.globalAlpha *= progress.curve_area;
    ctx.fillStyle = T.cdf_area;

    ctx.beginPath();
    ctx.moveTo(stair_vertices[0].x, stair_vertices[0].y);
    for (let i = 1; i < stair_vertices.length; i += 1) {
      ctx.lineTo(stair_vertices[i].x, stair_vertices[i].y);
    }
    const last = stair_vertices[stair_vertices.length - 1];
    const first = stair_vertices[0];
    ctx.lineTo(last.x, plot.bottom);
    ctx.lineTo(first.x, plot.bottom);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // 4. Marker stems + MEAN-only horizontal dashed guide (drawn behind main staircase)
  const marker_line_order = build_marker_line_order(
    marker_views.map((view) => ({ key: view.marker.key, position: view.x })),
  );
  const marker_line_index_by_key = new Map(
    marker_line_order.map((key, idx) => [key, idx]),
  );

  // Horizontal dashed guide ONLY for MEAN (avoids double-line clutter near 50%/95% refs)
  const mean_view = marker_views.find((v) => v.marker.key === "MEAN");
  if (mean_view && progress.mean_line.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.mean_line.opacity * 0.56;
    ctx.strokeStyle = mean_view.dot_color;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([10, 12]);
    const end_x =
      plot.left + (mean_view.x - plot.left) * progress.mean_line.scale;
    ctx.beginPath();
    ctx.moveTo(plot.left, mean_view.y);
    ctx.lineTo(end_x, mean_view.y);
    ctx.stroke();
    ctx.restore();
  }

  for (let index = 0; index < marker_views.length; index += 1) {
    const view = marker_views[index];
    const is_solid_stem =
      view.marker.key === "P50" || view.marker.key === "P95";
    const is_primary = is_solid_stem || view.marker.key === "MEAN";
    const line_progress = progress.marker_line(
      marker_line_index_by_key.get(view.marker.key) ?? index,
      view.marker.key,
    );

    if (line_progress.opacity > 0) {
      ctx.save();
      ctx.globalAlpha *= (is_primary ? 0.78 : 0.36) * line_progress.opacity;
      ctx.strokeStyle = view.dot_color;
      ctx.lineWidth = is_primary ? 3.2 : 2;
      if (is_solid_stem) {
        ctx.setLineDash([]);
      } else {
        ctx.setLineDash([10, 12]);
      }
      const top_y = plot.bottom - (plot.bottom - view.y) * line_progress.scale;
      ctx.beginPath();
      ctx.moveTo(view.x, plot.bottom);
      ctx.lineTo(view.x, top_y);
      ctx.stroke();

      // Precision X-axis base anchor tick on primary solid stems (P50 / P95)
      if (is_solid_stem) {
        ctx.fillStyle = view.dot_color;
        ctx.fillRect(view.x - 5, plot.bottom - 2, 10, 4);
      }
      ctx.restore();
    }
  }

  // 5. Main crisp 7.5px Blue rectilinear staircase (frames 16–48)
  if (progress.curve > 0 && staircase && staircase.vertices.length > 0) {
    ctx.save();
    ctx.strokeStyle = R.blue.main;
    ctx.lineWidth = 7.5;
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    ctx.miterLimit = 2;
    ctx.setLineDash([]);
    stroke_partial_polyline(ctx, staircase, progress.curve);
    ctx.restore();
  }

  // 6. Marker glyphs (concentric P50/P95 targets, hollow MEAN diamond) & haloed labels
  for (let index = 0; index < marker_views.length; index += 1) {
    const view = marker_views[index];
    const visual = CANVAS_MARKER_VISUALS[view.marker.weight];
    const group_progress = progress.marker_group(view.marker.key);

    if (group_progress.opacity > 0) {
      ctx.save();
      ctx.globalAlpha *= visual.opacity * group_progress.opacity;
      ctx.translate(0, group_progress.translate_y);
      ctx.setLineDash([]);

      if (view.marker.key === "MEAN") {
        const r = 16;
        ctx.beginPath();
        ctx.moveTo(view.x, view.y - r);
        ctx.lineTo(view.x + r, view.y);
        ctx.lineTo(view.x, view.y + r);
        ctx.lineTo(view.x - r, view.y);
        ctx.closePath();
        ctx.fillStyle = T.marker_halo;
        ctx.fill();
        ctx.strokeStyle = view.dot_color;
        ctx.lineWidth = 4.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(view.x, view.y, 3.2, 0, Math.PI * 2);
        ctx.fillStyle = view.dot_color;
        ctx.fill();
      } else if (view.marker.key === "P50" || view.marker.key === "P95") {
        const edge_pip =
          view.marker.key === "P50" ? R.gold.facets.edge : R.red.facets.edge;
        ctx.beginPath();
        ctx.arc(view.x, view.y, visual.point_radius + 6, 0, Math.PI * 2);
        ctx.fillStyle = T.marker_halo;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(view.x, view.y, visual.point_radius + 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = view.dot_color;
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(view.x, view.y, visual.point_radius - 2, 0, Math.PI * 2);
        ctx.fillStyle = view.dot_color;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(view.x, view.y, 2.8, 0, Math.PI * 2);
        ctx.fillStyle = edge_pip;
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(view.x, view.y, visual.point_radius + 4.5, 0, Math.PI * 2);
        ctx.fillStyle = T.marker_halo;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(view.x, view.y, visual.point_radius, 0, Math.PI * 2);
        ctx.fillStyle = view.dot_color;
        ctx.fill();
      }

      ctx.font = make_font(
        visual.label_font_weight,
        visual.label_font_size,
        "mono",
      );
      ctx.textAlign = view.text_align;
      ctx.textBaseline = view.text_baseline;
      ctx.lineJoin = "round";
      ctx.strokeStyle = T.marker_halo;
      ctx.lineWidth = visual.label_stroke_width;
      ctx.strokeText(view.label_text, view.label_x, view.label_y);
      ctx.fillStyle = view.color;
      ctx.fillText(view.label_text, view.label_x, view.label_y);

      ctx.restore();
    }
  }

  return marker_views;
}
