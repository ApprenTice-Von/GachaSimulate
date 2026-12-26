import {
  build_marker_line_order,
  type AnimationProgress,
} from "../animation/progress";
import type {
  CurveViewModel,
  ExactCDFMarker,
  ExactCDFPoint,
} from "../data/curve_model";
import { CDF_MARKER_VIEW_CONFIG } from "../view/cdf_view_config";
import {
  CDF_CHART_MARGIN,
  CDF_CHART_SIZE,
  get_chart_plot_box,
  type ChartPlotBox,
} from "./layout";
import {
  draw_grouped_number,
  fit_text_ellipsis,
  measure_text_box,
} from "./text";
import {
  CANVAS_MARKER_VISUALS,
  make_font,
  VISUALIZE_COLORS,
  VISUALIZE_FONT_SIZES,
  VISUALIZE_MARKER_COLORS,
  type Canvas2DContext,
} from "./theme";
import { compute_bigint_x_ticks, thin_x_ticks_for_width } from "./ticks";

const Y_LEFT_AXIS_TICKS = [0, 0.25, 0.5, 0.75, 1] as const;
const Y_REFERENCE_TICKS = [0.05, 0.95] as const;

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
  readonly x: number;
  readonly y: number;
  readonly label_x: number;
  readonly label_y: number;
  readonly text_align: "left" | "right" | "center";
  readonly text_baseline: "alphabetic" | "top" | "bottom" | "middle";
  readonly label_text: string;
  readonly label_rect: CanvasMarkerLabelRect;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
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
    // alphabetic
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

/**
 * Computes marker positions and collision-resolved, font-measured label bounds
 * strictly constrained within `[plot.marker_label_top, plot.bottom - 16]` and
 * `[plot.left + 8, plot.right - 8]`.
 */
export function compute_canvas_marker_views(
  ctx: Pick<Canvas2DContext, "font" | "measureText">,
  markers: readonly ExactCDFMarker[],
  plot: ChartPlotBox,
): CanvasMarkerView[] {
  if (markers.length === 0) return [];

  const p50 = markers.find((m) => m.key === "P50");
  const mean = markers.find((m) => m.key === "MEAN");
  const p50_is_greater_than_mean = (p50?.draw ?? 0n) > (mean?.draw ?? 0n);

  const raw_views = markers.map((marker) => {
    const visual = CANVAS_MARKER_VISUALS[marker.weight];
    const color = VISUALIZE_MARKER_COLORS[marker.key];
    const x = plot.left + clamp(marker.x_ratio, 0, 1) * plot.width;
    const marker_level =
      CDF_MARKER_VIEW_CONFIG[marker.key].quantile_level ?? marker.level;
    const y = plot.bottom - clamp(marker_level, 0, 1) * plot.height;

    let label_x = x - 16;
    let label_y = y - 20;
    let text_align: CanvasMarkerView["text_align"] = "right";
    let text_baseline: CanvasMarkerView["text_baseline"] = "alphabetic";
    let label_text = marker.label;

    if (marker.key === "MIN") {
      // MIN prefers upper-right of endpoint per VISUALIZATION_DESIGN.md
      label_x = x + 16;
      label_y = y - 20;
      text_align = "left";
      text_baseline = "bottom";
    } else if (marker.key === "MAX") {
      // MAX prefers upper-left of endpoint per VISUALIZATION_DESIGN.md
      label_x = x - 24;
      label_y = y - 20;
      text_align = "right";
      text_baseline = "bottom";
      label_text = "MAX ";
    } else if (marker.key === "MEAN") {
      label_x = x - 28;
      label_y = p50_is_greater_than_mean ? y + 8 : y - 8;
      text_align = "right";
      text_baseline = p50_is_greater_than_mean ? "top" : "bottom";
      label_text = "MEAN ";
    } else if (marker.key === "P50") {
      label_x = x - 28;
      label_y = p50_is_greater_than_mean ? y - 8 : y + 8;
      text_align = "right";
      text_baseline = p50_is_greater_than_mean ? "bottom" : "top";
      label_text = "P50 ";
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

  // First clamp every label inside the allowed region, then resolve vertical
  // collisions while preserving boundary constraints.
  const placed_by_key = new Map<
    ExactCDFMarker["key"],
    { label_x: number; label_y: number; label_rect: CanvasMarkerLabelRect }
  >();
  const placed_rects: CanvasMarkerLabelRect[] = [];

  // Process primary/strong labels first so key quantiles stay closest to their points.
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
      // Try alternating vertical offsets and finally horizontal flip if needed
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
        // Try nudging horizontally opposite the anchor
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

function draw_corner_brackets(
  ctx: Canvas2DContext,
  x: number,
  y: number,
  w: number,
  h: number,
  inset: number,
  arm_w: number,
  arm_h: number,
  thickness: number,
  color: string,
  alpha: number,
): void {
  const left = x + inset;
  const top = y + inset;
  const right = x + w - inset;
  const bottom = y + h - inset;

  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = color;

  // Top-left
  ctx.fillRect(left, top, arm_w, thickness);
  ctx.fillRect(left, top, thickness, arm_h);
  // Top-right
  ctx.fillRect(right - arm_w, top, arm_w, thickness);
  ctx.fillRect(right - thickness, top, thickness, arm_h);
  // Bottom-left
  ctx.fillRect(left, bottom - thickness, arm_w, thickness);
  ctx.fillRect(left, bottom - arm_h, thickness, arm_h);
  // Bottom-right
  ctx.fillRect(right - arm_w, bottom - thickness, arm_w, thickness);
  ctx.fillRect(right - thickness, bottom - arm_h, thickness, arm_h);

  ctx.restore();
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

// Quantize horizontal coordinates into 0.5px columns (at most 2 * width + 1
// columns; 4,977 columns / 9,954 vertices for the 2488px design plot width).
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

  // Always preserve the exact start anchor.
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
        // Every point falls into a single 0.5px column: preserve the exact end
        // anchor with a valid rectilinear step.
        if (col_last_x !== first_x) {
          vertices.push({ x: col_last_x, y: first_y });
        }
        if (col_last_y !== first_y) {
          vertices.push({ x: col_last_x, y: col_last_y });
        }
      } else if (col_last_y !== first_y) {
        // Collapse intra-column steps in the first column into a single
        // vertical rise from entry y (first_y) to exit y (col_last_y).
        vertices.push({ x: first_x, y: col_last_y });
      }
      prev_y = col_last_y;
      is_first_col = false;
      return;
    }

    // Subsequent column: horizontal run at entry y (prev_y), then vertical rise
    // to exit y (col_last_y).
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
 * geometry) and total Manhattan path length for `(points, plot)`. Since CDF
 * staircases are monotonic in both axes, the total path length equals
 * `|last.x - first.x| + |last.y - first.y|`, identical to the undecimated path.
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
    // Single-point CDF: draw a visible short horizontal mark + dot at the observation.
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
 * Draws the shared 2800x1400 CDF chart region at `(origin_x, origin_y)`.
 * Used identically by standalone chart preview, interactive full scene, and
 * 4K PNG/MP4 export.
 */
export function draw_cdf_chart(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  progress: AnimationProgress,
  origin_x = 0,
  origin_y = 0,
): CanvasMarkerView[] {
  const width = CDF_CHART_SIZE.width;
  const height = CDF_CHART_SIZE.height;
  const plot = get_chart_plot_box(origin_x, origin_y);

  // 1. Chart shell background, hairline border & dual-line card corner brackets
  if (progress.chart_shell.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.chart_shell.opacity;
    ctx.translate(0, progress.chart_shell.translate_y);

    // 155deg gradient from panel_soft (#211e2c) to panel (#17151f) at 65%
    const bg_grad = ctx.createLinearGradient(
      origin_x,
      origin_y,
      origin_x + width * 0.42,
      origin_y + height,
    );
    bg_grad.addColorStop(0, VISUALIZE_COLORS.panel_soft);
    bg_grad.addColorStop(0.65, VISUALIZE_COLORS.panel);
    bg_grad.addColorStop(1, VISUALIZE_COLORS.panel);
    ctx.fillStyle = bg_grad;
    ctx.fillRect(origin_x, origin_y, width, height);

    // Inward 2px border
    ctx.strokeStyle = VISUALIZE_COLORS.cdf_border;
    ctx.lineWidth = 2;
    ctx.strokeRect(origin_x + 1, origin_y + 1, width - 2, height - 2);

    // Dual-line card corners (outer 64x48, inner 36x24 @ 0.65 opacity)
    draw_corner_brackets(
      ctx,
      origin_x,
      origin_y,
      width,
      height,
      0,
      64,
      48,
      4,
      VISUALIZE_COLORS.cdf_corner,
      1,
    );
    draw_corner_brackets(
      ctx,
      origin_x,
      origin_y,
      width,
      height,
      12,
      36,
      24,
      4,
      VISUALIZE_COLORS.cdf_corner,
      0.65,
    );
    ctx.restore();
  }

  // Compute ticks and marker views in design coordinates regardless of animation frame
  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "mono");
  const raw_x_ticks = compute_bigint_x_ticks(data.x_domain_max, 6);
  const x_ticks = thin_x_ticks_for_width(ctx, raw_x_ticks, plot.width);
  const marker_views = compute_canvas_marker_views(ctx, data.markers, plot);

  // 2. Chart frame header, axes, grid & ticks (surface layer)
  if (progress.chart_surface.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.chart_surface.opacity;

    // Frame label ("模拟结果分布" + "累计分布 / CDF")
    const label_y = origin_y + 32;
    ctx.fillStyle = VISUALIZE_COLORS.section_accent;
    ctx.fillRect(origin_x + 48, label_y + 6, 8, 28);

    ctx.font = make_font(500, VISUALIZE_FONT_SIZES.body, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_primary;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("模拟结果分布", origin_x + 48 + 8 + 16, label_y + 20);

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText("累计分布 / CDF", origin_x + width - 48, label_y + 20);

    ctx.translate(0, progress.chart_surface.translate_y);

    // Horizontal Y-axis title ("累计占比") cleanly above the 100% tick
    ctx.font = make_font(500, VISUALIZE_FONT_SIZES.meta, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText("累计占比", plot.left - 18, plot.top - 58);

    // Dashed Cartesian grid for uniform Y ticks & X ticks
    ctx.save();
    ctx.strokeStyle = VISUALIZE_COLORS.cdf_grid;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 10]);

    for (const tick of Y_LEFT_AXIS_TICKS) {
      const y = plot.bottom - tick * plot.height;
      ctx.beginPath();
      ctx.moveTo(plot.left, y);
      ctx.lineTo(plot.right, y);
      ctx.stroke();
    }
    for (const tick of x_ticks) {
      const x = plot.left + tick.ratio * plot.width;
      ctx.beginPath();
      ctx.moveTo(x, plot.top);
      ctx.lineTo(x, plot.bottom);
      ctx.stroke();
    }
    ctx.restore();

    // Subtle full-width dashed reference lines for 5% and 95% + right-side labels
    ctx.save();
    ctx.strokeStyle = VISUALIZE_COLORS.cdf_ref_line;
    ctx.lineWidth = 2;
    ctx.setLineDash([14, 12]);
    for (const tick of Y_REFERENCE_TICKS) {
      const y = plot.bottom - tick * plot.height;
      ctx.beginPath();
      ctx.moveTo(plot.left, y);
      ctx.lineTo(plot.right, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "mono");
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (const tick of Y_REFERENCE_TICKS) {
      const y = plot.bottom - tick * plot.height;
      ctx.fillStyle =
        tick === 0.95
          ? "rgba(115, 184, 255, 0.88)"
          : VISUALIZE_COLORS.text_faint;
      ctx.fillText(`${Math.round(tick * 100)}%`, plot.right + 16, y);
    }
    ctx.restore();

    // Axes lines
    ctx.strokeStyle = VISUALIZE_COLORS.hairline_strong;
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(plot.left, plot.top);
    ctx.lineTo(plot.left, plot.bottom);
    ctx.lineTo(plot.right, plot.bottom);
    ctx.stroke();

    // Left uniform Y ticks & labels (0%, 25%, 50%, 75%, 100%)
    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const tick of Y_LEFT_AXIS_TICKS) {
      const y = plot.bottom - tick * plot.height;
      ctx.beginPath();
      ctx.moveTo(plot.left - 8, y);
      ctx.lineTo(plot.left, y);
      ctx.stroke();
      ctx.fillText(`${Math.round(tick * 100)}%`, plot.left - 18, y);
    }

    // X ticks & exact integer labels (clamped inside [plot.left, plot.right])
    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const tick of x_ticks) {
      const tick_x = plot.left + tick.tick_x;
      ctx.beginPath();
      ctx.moveTo(tick_x, plot.bottom);
      ctx.lineTo(tick_x, plot.bottom + 8);
      ctx.stroke();
      draw_grouped_number(
        ctx,
        tick.label,
        plot.left + tick.label_x,
        plot.bottom + 14,
        VISUALIZE_FONT_SIZES.content,
        "center",
      );
    }

    // X-axis title with ellipsis truncation
    ctx.font = make_font(500, VISUALIZE_FONT_SIZES.heading, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const fitted_axis_title = fit_text_ellipsis(
      ctx,
      data.axis_title,
      plot.width,
    );
    ctx.fillText(
      fitted_axis_title,
      plot.left + plot.width / 2,
      origin_y + height - CDF_CHART_MARGIN.bottom,
    );

    ctx.restore();
  }

  // 3. Observed CDF area fill (clean flat tint to avoid H.264 8-bit gradient banding)
  const staircase =
    progress.curve_area > 0 || progress.curve > 0
      ? get_staircase_geometry(data.chart_points, plot)
      : null;

  if (progress.curve_area > 0 && staircase && staircase.vertices.length >= 2) {
    const stair_vertices = staircase.vertices;
    ctx.save();
    ctx.globalAlpha *= progress.curve_area;
    ctx.fillStyle = "rgba(34, 211, 238, 0.08)";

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

  // 4. Marker guide lines (drawn BEFORE the main CDF curve so the cyan curve sits cleanly on top)
  const marker_line_order = build_marker_line_order(
    marker_views.map((view) => ({ key: view.marker.key, position: view.x })),
  );
  const marker_line_index_by_key = new Map(
    marker_line_order.map((key, idx) => [key, idx]),
  );

  // MEAN horizontal dashed guide
  const mean_view = marker_views.find((v) => v.marker.key === "MEAN");
  if (mean_view && progress.mean_line.opacity > 0) {
    const mean_visual = CANVAS_MARKER_VISUALS[mean_view.marker.weight];
    ctx.save();
    ctx.globalAlpha *= progress.mean_line.opacity;
    ctx.strokeStyle = mean_view.color;
    ctx.lineWidth = mean_visual.stroke_width;
    ctx.setLineDash([14, 18]);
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
    const visual = CANVAS_MARKER_VISUALS[view.marker.weight];
    const line_progress = progress.marker_line(
      marker_line_index_by_key.get(view.marker.key) ?? index,
      view.marker.key,
    );

    // P50 / P95 solid horizontal probability guides
    if (
      (view.marker.key === "P50" || view.marker.key === "P95") &&
      line_progress.opacity > 0
    ) {
      ctx.save();
      ctx.globalAlpha *= visual.opacity * line_progress.opacity * 0.45;
      ctx.strokeStyle = view.color;
      ctx.lineWidth = 3;
      ctx.setLineDash([]);
      const end_x = plot.left + (view.x - plot.left) * line_progress.scale;
      ctx.beginPath();
      ctx.moveTo(plot.left, view.y);
      ctx.lineTo(end_x, view.y);
      ctx.stroke();
      ctx.restore();
    }

    // Vertical marker line from baseline up to marker point
    if (line_progress.opacity > 0) {
      ctx.save();
      ctx.globalAlpha *= visual.opacity * line_progress.opacity;
      ctx.strokeStyle = view.color;
      ctx.lineWidth = visual.stroke_width;
      if (view.marker.key === "P50" || view.marker.key === "P95") {
        ctx.setLineDash([]);
      } else {
        ctx.setLineDash([14, 18]);
      }
      const top_y = plot.bottom - (plot.bottom - view.y) * line_progress.scale;
      ctx.beginPath();
      ctx.moveTo(view.x, plot.bottom);
      ctx.lineTo(view.x, top_y);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 5. Main CDF staircase curve (crisp rectilinear steps on top of guide lines)
  if (progress.curve > 0 && staircase && staircase.vertices.length > 0) {
    ctx.save();
    ctx.strokeStyle = VISUALIZE_COLORS.cdf_line;
    ctx.lineWidth = 7;
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    ctx.miterLimit = 2;
    ctx.setLineDash([]);
    stroke_partial_polyline(ctx, staircase, progress.curve);
    ctx.restore();
  }

  // 6. Marker points/diamond & font-measured labels (on top of the curve)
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
        const r = 15;
        ctx.beginPath();
        ctx.moveTo(view.x, view.y - r);
        ctx.lineTo(view.x + r, view.y);
        ctx.lineTo(view.x, view.y + r);
        ctx.lineTo(view.x - r, view.y);
        ctx.closePath();
        ctx.fillStyle = VISUALIZE_COLORS.panel;
        ctx.fill();
        ctx.strokeStyle = view.color;
        ctx.lineWidth = 4.5;
        ctx.stroke();
      } else {
        const is_key = view.marker.key === "P50" || view.marker.key === "P95";
        const ring_width = is_key ? 5 : 4;
        // Outer dark cutout ring for crisp separation against the cyan staircase
        ctx.beginPath();
        ctx.arc(
          view.x,
          view.y,
          visual.point_radius + ring_width,
          0,
          Math.PI * 2,
        );
        ctx.fillStyle = VISUALIZE_COLORS.panel;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(view.x, view.y, visual.point_radius, 0, Math.PI * 2);
        ctx.fillStyle = view.color;
        ctx.fill();
      }

      // Label with thick dark knockout stroke for legibility over grid and curve
      ctx.font = make_font(
        visual.label_font_weight,
        visual.label_font_size,
        "mono",
      );
      ctx.textAlign = view.text_align;
      ctx.textBaseline = view.text_baseline;
      ctx.lineJoin = "round";
      ctx.strokeStyle = VISUALIZE_COLORS.marker_label_stroke;
      ctx.lineWidth = visual.label_stroke_width;
      ctx.strokeText(view.label_text, view.label_x, view.label_y);
      ctx.fillStyle = view.color;
      ctx.fillText(view.label_text, view.label_x, view.label_y);

      ctx.restore();
    }
  }

  return marker_views;
}
