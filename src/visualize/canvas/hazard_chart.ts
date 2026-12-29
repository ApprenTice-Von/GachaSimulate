import {
  ease_out_quad,
  segment_progress,
  type AnimationProgress,
} from "../animation/progress";
import type { CurveViewModel } from "../data/curve_model";
import type { HazardModel, HazardPoint } from "../data/hazard";
import {
  clamp,
  compute_percentage_y_ticks,
  draw_chart_frame_header,
  draw_chart_shell,
  draw_grouped_interval,
  draw_section_label,
  draw_x_axis_ticks_and_title,
  fit_interval_font_size,
  format_axis_percent,
  format_rate_percent,
  measure_grouped_interval_width,
} from "./common";
import { get_cached_hazard_model } from "./derivation_cache";
import {
  CDF_CHART_MARGIN,
  CDF_CHART_SIZE,
  get_chart_plot_box,
  SCENE_GEOMETRY,
  type ChartPlotBox,
  type Rect,
} from "./layout";
import {
  draw_grouped_number,
  fit_number_font_size,
  fit_text_ellipsis,
} from "./text";
import {
  make_font,
  VISUALIZE_COLORS,
  VISUALIZE_FONT_SIZES,
  VISUALIZE_MARKER_COLORS,
  type Canvas2DContext,
} from "./theme";
import { compute_bigint_x_ticks, thin_x_ticks_for_width } from "./ticks";

const HAZARD_RIGHT_MARGIN = 72;

interface Point2D {
  readonly x: number;
  readonly y: number;
}

function format_hazard_subtitle(model: HazardModel): string {
  let base: string;
  if (model.mode === "step") {
    base =
      model.effective_bin_width > 1n
        ? `条件达成率 / Hazard · 单步条件达成率 · 步长 = ${model.effective_bin_width.toString()}`
        : "条件达成率 / Hazard · 单步条件达成率";
  } else {
    base = `条件达成率 / Hazard · 区间条件达成率 · 箱宽 = ${model.effective_bin_width.toString()}`;
  }
  if (model.is_sparse_fallback) {
    base += " · 稀疏观测点";
  }
  return base;
}

function stroke_partial_euclidean_polyline(
  ctx: Canvas2DContext,
  vertices: readonly Point2D[],
  fraction: number,
): void {
  if (vertices.length === 0 || fraction <= 0) return;

  if (vertices.length === 1) {
    const pt = vertices[0];
    ctx.beginPath();
    ctx.moveTo(pt.x - 10, pt.y);
    ctx.lineTo(pt.x + 10, pt.y);
    ctx.stroke();
    return;
  }

  let total_length = 0;
  for (let i = 1; i < vertices.length; i += 1) {
    total_length += Math.hypot(
      vertices[i].x - vertices[i - 1].x,
      vertices[i].y - vertices[i - 1].y,
    );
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
    const seg_len = Math.hypot(b.x - a.x, b.y - a.y);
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

function draw_degenerate_hazard_body(
  ctx: Canvas2DContext,
  model: HazardModel,
  plot: ChartPlotBox,
  opacity: number,
): void {
  if (opacity <= 0) return;
  const reason =
    model.degenerate_reason ??
    "所有模拟结果均集中于同一数值，不存在随过程变化的条件达成率。";

  ctx.save();
  ctx.globalAlpha *= opacity;

  const box_w = Math.min(plot.width - 120, 1520);
  const box_h = 240;
  const box_x = plot.left + (plot.width - box_w) / 2;
  const box_y = plot.top + (plot.height - box_h) / 2;

  ctx.fillStyle = VISUALIZE_COLORS.panel_soft;
  ctx.fillRect(box_x, box_y, box_w, box_h);
  ctx.strokeStyle = VISUALIZE_COLORS.hairline_strong;
  ctx.lineWidth = 2;
  ctx.strokeRect(box_x + 1, box_y + 1, box_w - 2, box_h - 2);

  ctx.font = make_font(500, VISUALIZE_FONT_SIZES.heading, "ui");
  ctx.fillStyle = VISUALIZE_COLORS.text_primary;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("条件达成率不适用", box_x + box_w / 2, box_y + box_h * 0.36);

  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
  ctx.fillStyle = VISUALIZE_COLORS.text_muted;
  ctx.fillText(
    fit_text_ellipsis(ctx, reason, box_w - 80),
    box_x + box_w / 2,
    box_y + box_h * 0.68,
  );

  ctx.restore();
}

function draw_hazard_peak_callout(
  ctx: Canvas2DContext,
  peak: HazardPoint,
  peak_x: number,
  peak_y: number,
  plot: ChartPlotBox,
  opacity: number,
  avoid_rect: Rect | null,
): void {
  if (opacity <= 0) return;

  ctx.save();
  ctx.globalAlpha *= opacity;

  // Gold peak dot with dark cutout ring
  ctx.beginPath();
  ctx.arc(peak_x, peak_y, 15, 0, Math.PI * 2);
  ctx.fillStyle = VISUALIZE_COLORS.panel;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(peak_x, peak_y, 10, 0, Math.PI * 2);
  ctx.fillStyle = VISUALIZE_COLORS.rarity_gold;
  ctx.fill();

  const font_size = VISUALIZE_FONT_SIZES.meta;
  const prefix = `可靠峰值 ${format_rate_percent(peak.rate)} · `;
  ctx.font = make_font(600, font_size, "mono");
  const prefix_w = ctx.measureText(prefix).width;
  const interval_w = measure_grouped_interval_width(
    ctx,
    peak.bin_start,
    peak.bin_end,
    font_size,
  );
  const pad_x = 18;
  const badge_w = Math.min(plot.width - 24, prefix_w + interval_w + pad_x * 2);
  const badge_h = 50;

  let badge_x = clamp(
    peak_x - badge_w / 2,
    plot.left + 12,
    plot.right - 12 - badge_w,
  );
  let badge_y = peak_y - badge_h - 24;
  if (badge_y < plot.marker_label_top + 6) {
    badge_y = Math.min(plot.bottom - badge_h - 16, peak_y + 26);
  }

  // Avoid overlapping the cutoff badge if present
  if (avoid_rect) {
    const overlaps =
      badge_x < avoid_rect.x + avoid_rect.width + 12 &&
      badge_x + badge_w + 12 > avoid_rect.x &&
      badge_y < avoid_rect.y + avoid_rect.height + 8 &&
      badge_y + badge_h + 8 > avoid_rect.y;
    if (overlaps) {
      const shifted_left = avoid_rect.x - badge_w - 16;
      if (shifted_left >= plot.left + 12) {
        badge_x = shifted_left;
      } else {
        badge_y = Math.min(
          plot.bottom - badge_h - 16,
          avoid_rect.y + avoid_rect.height + 14,
        );
      }
    }
  }

  // Flat solid badge card (zero gradients)
  ctx.fillStyle = VISUALIZE_COLORS.badge_bg;
  ctx.fillRect(badge_x, badge_y, badge_w, badge_h);
  ctx.strokeStyle = VISUALIZE_COLORS.rarity_gold;
  ctx.lineWidth = 2;
  ctx.strokeRect(badge_x + 1, badge_y + 1, badge_w - 2, badge_h - 2);

  const cy = badge_y + badge_h / 2;
  const inner_left = badge_x + pad_x;
  const max_text_w = badge_w - pad_x * 2;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  if (prefix_w + interval_w <= max_text_w) {
    ctx.fillStyle = VISUALIZE_COLORS.rarity_gold;
    ctx.fillText(prefix, inner_left, cy);
    ctx.fillStyle = VISUALIZE_COLORS.text_primary;
    draw_grouped_interval(
      ctx,
      peak.bin_start,
      peak.bin_end,
      inner_left + prefix_w,
      cy,
      font_size,
      "left",
    );
  } else {
    ctx.fillStyle = VISUALIZE_COLORS.rarity_gold;
    ctx.fillText(
      fit_text_ellipsis(ctx, `${prefix}${peak.label}`, max_text_w),
      inner_left,
      cy,
    );
  }

  ctx.restore();
}

/**
 * Draws the parameterized discrete Hazard Rate chart with Wilson 95% confidence
 * band and low-sample tail handling at `(origin_x, origin_y)` with size
 * `(width, height)`. Uses flat solid/alpha fills only (zero gradients) and
 * fades in the Wilson CI band and dashed tail strictly at frames 48–54 after
 * the main solid curve completes at frame 48.
 */
export function draw_hazard_chart(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  progress: AnimationProgress,
  origin_x = 0,
  origin_y = 0,
  width: number = CDF_CHART_SIZE.width,
  height: number = CDF_CHART_SIZE.height,
  precomputed_model?: HazardModel,
): HazardModel {
  const hazard_config = data.charts.hazard;
  const model =
    precomputed_model ??
    get_cached_hazard_model(data, {
      bin_width: hazard_config.bin_width,
    });
  const plot = get_chart_plot_box(
    origin_x,
    origin_y,
    width,
    height,
    HAZARD_RIGHT_MARGIN,
  );

  // 1. Flat chart shell (frames 0–10)
  draw_chart_shell(
    ctx,
    origin_x,
    origin_y,
    width,
    height,
    progress.chart_shell,
  );

  // Degenerate distribution guard: clean centered neutral callout, no distorted curve
  if (model.is_degenerate) {
    if (progress.chart_surface.opacity > 0) {
      ctx.save();
      ctx.globalAlpha *= progress.chart_surface.opacity;
      draw_chart_frame_header(
        ctx,
        origin_x,
        origin_y,
        width,
        "条件达成率",
        "条件达成率 / Hazard",
      );
      ctx.restore();
    }
    draw_degenerate_hazard_body(
      ctx,
      model,
      plot,
      progress.chart_surface.opacity,
    );
    return model;
  }

  const show_ci = hazard_config.show_confidence_band;
  const show_tail = hazard_config.show_low_sample_tail;
  const active_x_domain = show_tail
    ? model.full_x_domain_max
    : model.reliable_x_domain_max;
  const get_x_ratio = (pt: HazardPoint): number =>
    show_tail ? pt.x_ratio : pt.x_ratio_reliable;
  const y_axis_max = model.y_axis_max;

  const to_x = (pt: HazardPoint): number =>
    plot.left + clamp(get_x_ratio(pt), 0, 1) * plot.width;
  const to_y = (rate: number): number =>
    plot.bottom - (rate / y_axis_max) * plot.height;

  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "mono");
  const raw_x_ticks = compute_bigint_x_ticks(active_x_domain, 6);
  const x_ticks = thin_x_ticks_for_width(ctx, raw_x_ticks, plot.width);
  const y_ticks = compute_percentage_y_ticks(y_axis_max);

  // 2. Frame header, grid & axes (frames 10–16)
  if (progress.chart_surface.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.chart_surface.opacity;

    const sample_badge = model.is_small_sample
      ? "小样本参考 · 阈值已放宽"
      : undefined;

    draw_chart_frame_header(
      ctx,
      origin_x,
      origin_y,
      width,
      "条件达成率",
      format_hazard_subtitle(model),
      sample_badge,
    );

    ctx.translate(0, progress.chart_surface.translate_y);

    // Horizontal Y-axis title above top tick
    ctx.font = make_font(500, VISUALIZE_FONT_SIZES.meta, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText("条件达成率", plot.left - 18, plot.top - 58);

    // Dashed Cartesian grid
    ctx.save();
    ctx.strokeStyle = VISUALIZE_COLORS.cdf_grid;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 10]);
    for (const tick of y_ticks) {
      const y = plot.bottom - (tick / y_axis_max) * plot.height;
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

    // Axes lines
    ctx.strokeStyle = VISUALIZE_COLORS.hairline_strong;
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(plot.left, plot.top);
    ctx.lineTo(plot.left, plot.bottom);
    ctx.lineTo(plot.right, plot.bottom);
    ctx.stroke();

    // Left adaptive Y-axis percentage ticks
    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const tick of y_ticks) {
      const y = plot.bottom - (tick / y_axis_max) * plot.height;
      ctx.beginPath();
      ctx.moveTo(plot.left - 8, y);
      ctx.lineTo(plot.left, y);
      ctx.stroke();
      ctx.fillText(format_axis_percent(tick), plot.left - 18, y);
    }

    draw_x_axis_ticks_and_title(
      ctx,
      plot,
      x_ticks,
      data.axis_title,
      origin_y + height - CDF_CHART_MARGIN.bottom,
    );

    ctx.restore();
  }

  const reliable_pts = model.reliable_points;
  const reliable_vertices: Point2D[] = reliable_pts.map((pt) => ({
    x: to_x(pt),
    y: to_y(pt.rate),
  }));

  // 3. Wilson 95% CI polygon band over reliable segment — STRICTLY frames 48–54 (progress.curve_area)
  if (show_ci && progress.curve_area > 0 && reliable_pts.length > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.left, plot.top, plot.width, plot.height);
    ctx.clip();
    ctx.globalAlpha *= progress.curve_area;

    if (reliable_pts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(to_x(reliable_pts[0]), to_y(reliable_pts[0].ci_high));
      for (let i = 1; i < reliable_pts.length; i += 1) {
        ctx.lineTo(to_x(reliable_pts[i]), to_y(reliable_pts[i].ci_high));
      }
      for (let i = reliable_pts.length - 1; i >= 0; i -= 1) {
        ctx.lineTo(to_x(reliable_pts[i]), to_y(reliable_pts[i].ci_low));
      }
      ctx.closePath();
      ctx.fillStyle = VISUALIZE_COLORS.hazard_ci_fill;
      ctx.fill();

      // Subtle flat upper/lower confidence bounds
      ctx.strokeStyle = VISUALIZE_COLORS.hazard_ci_stroke;
      ctx.lineWidth = 2;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(to_x(reliable_pts[0]), to_y(reliable_pts[0].ci_high));
      for (let i = 1; i < reliable_pts.length; i += 1) {
        ctx.lineTo(to_x(reliable_pts[i]), to_y(reliable_pts[i].ci_high));
      }
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(to_x(reliable_pts[0]), to_y(reliable_pts[0].ci_low));
      for (let i = 1; i < reliable_pts.length; i += 1) {
        ctx.lineTo(to_x(reliable_pts[i]), to_y(reliable_pts[i].ci_low));
      }
      ctx.stroke();
    } else {
      // Single reliable point: crisp vertical CI whisker
      const pt = reliable_pts[0];
      const px = to_x(pt);
      const y_hi = to_y(pt.ci_high);
      const y_lo = to_y(pt.ci_low);
      ctx.strokeStyle = VISUALIZE_COLORS.hazard_ci_stroke;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(px, y_hi);
      ctx.lineTo(px, y_lo);
      ctx.moveTo(px - 10, y_hi);
      ctx.lineTo(px + 10, y_hi);
      ctx.moveTo(px - 10, y_lo);
      ctx.lineTo(px + 10, y_lo);
      ctx.stroke();
    }

    ctx.restore();
  }

  // 4. Low-sample dashed tail curve — STRICTLY frames 48–54 (progress.curve_area)
  if (show_tail && progress.curve_area > 0 && model.tail_points.length > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.left, plot.top, plot.width, plot.height);
    ctx.clip();
    ctx.globalAlpha *= progress.curve_area;
    ctx.strokeStyle = VISUALIZE_COLORS.hazard_tail_line;
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.setLineDash([12, 12]);

    ctx.beginPath();
    const tail_start =
      reliable_pts.length > 0
        ? reliable_pts[reliable_pts.length - 1]
        : model.tail_points[0];
    ctx.moveTo(to_x(tail_start), to_y(tail_start.rate));
    for (const pt of model.tail_points) {
      ctx.lineTo(to_x(pt), to_y(pt.rate));
    }
    ctx.stroke();
    ctx.restore();
  }

  // 5. Main high-confidence solid hazard curve (frames 16–48; progress.curve)
  if (progress.curve > 0 && reliable_vertices.length > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.left, plot.top, plot.width, plot.height);
    ctx.clip();
    ctx.strokeStyle = VISUALIZE_COLORS.hazard_line;
    ctx.lineWidth = 6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.setLineDash([]);
    stroke_partial_euclidean_polyline(ctx, reliable_vertices, progress.curve);

    // Subtle vertex dots for low/moderate point counts once curve finishes
    if (progress.curve >= 1 && reliable_vertices.length <= 40) {
      ctx.fillStyle = VISUALIZE_COLORS.hazard_line;
      for (const v of reliable_vertices) {
        ctx.beginPath();
        ctx.arc(v.x, v.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // 6. Cutoff vertical boundary & badge (frames 38–55)
  const annotation_opacity = segment_progress(
    progress.frame_progress,
    38,
    55,
    ease_out_quad,
  );
  let cutoff_badge_rect: Rect | null = null;
  if (model.has_low_sample_tail && annotation_opacity > 0) {
    const cutoff_x = show_tail
      ? model.reliable_cutoff_x_ratio !== null
        ? plot.left + clamp(model.reliable_cutoff_x_ratio, 0, 1) * plot.width
        : null
      : reliable_pts.length > 0
        ? to_x(reliable_pts[reliable_pts.length - 1])
        : null;

    if (cutoff_x !== null) {
      ctx.save();
      ctx.globalAlpha *= annotation_opacity;
      ctx.strokeStyle = VISUALIZE_COLORS.hazard_cutoff_line;
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 10]);
      ctx.beginPath();
      ctx.moveTo(cutoff_x, plot.top + 8);
      ctx.lineTo(cutoff_x, plot.bottom);
      ctx.stroke();

      const badge_text = show_tail ? "低样本尾部起点" : "低样本尾部已隐藏";
      ctx.setLineDash([]);
      ctx.font = make_font(500, VISUALIZE_FONT_SIZES.meta, "ui");
      const text_w = ctx.measureText(badge_text).width;
      const bw = text_w + 28;
      const bh = 44;
      const preferred_bx =
        show_tail && cutoff_x + 12 + bw <= plot.right - 12
          ? cutoff_x + 12
          : cutoff_x - bw - 12;
      const bx = clamp(preferred_bx, plot.left + 12, plot.right - 12 - bw);
      const by = plot.top + 10;
      cutoff_badge_rect = { x: bx, y: by, width: bw, height: bh };

      ctx.fillStyle = VISUALIZE_COLORS.badge_bg;
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = VISUALIZE_COLORS.hazard_cutoff_line;
      ctx.lineWidth = 2;
      ctx.strokeRect(bx + 1, by + 1, bw - 2, bh - 2);

      ctx.fillStyle = VISUALIZE_COLORS.rarity_red;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badge_text, bx + bw / 2, by + bh / 2);
      ctx.restore();
    }
  }

  // 7. Reliable peak annotation (frames 38–55)
  if (model.reliable_peak && annotation_opacity > 0) {
    const peak_x = to_x(model.reliable_peak);
    const peak_y = clamp(
      to_y(model.reliable_peak.rate),
      plot.top + 4,
      plot.bottom - 4,
    );
    draw_hazard_peak_callout(
      ctx,
      model.reliable_peak,
      peak_x,
      peak_y,
      plot,
      annotation_opacity,
      cutoff_badge_rect,
    );
  }

  return model;
}

/**
 * Draws the slim right sidebar for the Hazard full scene:
 * 前段基线率, 可靠段峰值, 可靠分析上限, plus methodology note.
 * Intentionally omits `result_item_unit` (primary readings are `%`).
 */
export function draw_hazard_sidebar(
  ctx: Canvas2DContext,
  model: HazardModel,
  sidebar_rect: Rect,
  progress: AnimationProgress,
  show_confidence_band: boolean,
  show_low_sample_tail: boolean,
): void {
  // Top hairline surface
  if (progress.stat_surface.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.stat_surface.opacity;
    ctx.translate(0, progress.stat_surface.translate_y);
    ctx.fillStyle = VISUALIZE_COLORS.hairline_strong;
    ctx.fillRect(sidebar_rect.x, sidebar_rect.y, sidebar_rect.width, 2);
    ctx.restore();
  }

  const heading_y = sidebar_rect.y + SCENE_GEOMETRY.stat_pad_top;
  const heading_anim = progress.stat_content(0);
  if (heading_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= heading_anim.opacity;
    ctx.translate(heading_anim.translate_x, 0);
    draw_section_label(
      ctx,
      "条件概率摘要",
      VISUALIZE_COLORS.section_accent,
      sidebar_rect.x,
      heading_y + SCENE_GEOMETRY.stat_heading_h / 2,
    );
    ctx.restore();
  }

  const footer_h = 180;
  const cards_top = heading_y + SCENE_GEOMETRY.stat_heading_h + 12;
  const cards_h = sidebar_rect.y + sidebar_rect.height - cards_top - footer_h;
  const block_h = cards_h / 3;

  // --- Block 1: 前段基线率 ---
  const base_anim = progress.stat_content(1);
  if (base_anim.opacity > 0) {
    const row_y = cards_top;
    ctx.save();
    ctx.globalAlpha *= base_anim.opacity;
    ctx.translate(base_anim.translate_x, 0);

    ctx.fillStyle = VISUALIZE_COLORS.hairline;
    ctx.fillRect(sidebar_rect.x, row_y + block_h - 2, sidebar_rect.width, 2);

    ctx.font = make_font(500, VISUALIZE_FONT_SIZES.body, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.cyan;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("前段基线率", sidebar_rect.x, row_y + 72);

    const val_text =
      !model.is_degenerate && model.baseline_rate !== null
        ? format_rate_percent(model.baseline_rate)
        : "—";
    const val_size = fit_number_font_size(
      ctx,
      val_text,
      116,
      sidebar_rect.width,
      (sz) => make_font(600, sz, "mono"),
      40,
    );
    ctx.font = make_font(600, val_size, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.cyan;
    ctx.fillText(
      val_text,
      sidebar_rect.x,
      row_y + block_h * 0.58 + val_size * 0.28,
    );

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.textBaseline = "middle";
    ctx.fillText(
      model.is_degenerate ? "分布为单点常量" : "P25 以前可靠段均值",
      sidebar_rect.x,
      row_y + block_h - 42,
    );

    ctx.restore();
  }

  // --- Block 2: 可靠段峰值 ---
  const peak_anim = progress.stat_content(2);
  if (peak_anim.opacity > 0) {
    const row_y = cards_top + block_h;
    ctx.save();
    ctx.globalAlpha *= peak_anim.opacity;
    ctx.translate(peak_anim.translate_x, 0);

    ctx.fillStyle = VISUALIZE_COLORS.hairline;
    ctx.fillRect(sidebar_rect.x, row_y + block_h - 2, sidebar_rect.width, 2);

    ctx.font = make_font(500, VISUALIZE_FONT_SIZES.body, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.rarity_gold;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("可靠段峰值", sidebar_rect.x, row_y + 72);

    const peak = model.reliable_peak;
    const val_text =
      !model.is_degenerate && peak !== null
        ? format_rate_percent(peak.rate)
        : "—";
    const val_size = fit_number_font_size(
      ctx,
      val_text,
      116,
      sidebar_rect.width,
      (sz) => make_font(600, sz, "mono"),
      40,
    );
    ctx.font = make_font(600, val_size, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.rarity_gold;
    ctx.fillText(
      val_text,
      sidebar_rect.x,
      row_y + block_h * 0.58 + val_size * 0.28,
    );

    const sub_y = row_y + block_h - 42;
    ctx.textBaseline = "middle";
    if (!model.is_degenerate && peak !== null) {
      ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
      ctx.fillStyle = VISUALIZE_COLORS.text_faint;
      const prefix = "峰值位置 ";
      ctx.fillText(prefix, sidebar_rect.x, sub_y);
      const pw = ctx.measureText(prefix).width;

      const max_pos_w = Math.max(80, sidebar_rect.width - pw - 8);
      const pos_size = fit_interval_font_size(
        ctx,
        peak.bin_start,
        peak.bin_end,
        VISUALIZE_FONT_SIZES.content,
        max_pos_w,
        (sz) => make_font(600, sz, "mono"),
        16,
      );
      ctx.font = make_font(600, pos_size, "mono");
      ctx.fillStyle = VISUALIZE_COLORS.text_primary;
      draw_grouped_interval(
        ctx,
        peak.bin_start,
        peak.bin_end,
        sidebar_rect.x + pw + 4,
        sub_y,
        pos_size,
        "left",
      );
    } else {
      ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
      ctx.fillStyle = VISUALIZE_COLORS.text_faint;
      ctx.fillText("—", sidebar_rect.x, sub_y);
    }

    ctx.restore();
  }

  // --- Block 3: 可靠分析上限 ---
  const cut_anim = progress.stat_content(3);
  if (cut_anim.opacity > 0) {
    const row_y = cards_top + block_h * 2;
    ctx.save();
    ctx.globalAlpha *= cut_anim.opacity;
    ctx.translate(cut_anim.translate_x, 0);

    ctx.fillStyle = VISUALIZE_COLORS.hairline;
    ctx.fillRect(sidebar_rect.x, row_y + block_h - 2, sidebar_rect.width, 2);

    ctx.font = make_font(500, VISUALIZE_FONT_SIZES.body, "ui");
    ctx.fillStyle = VISUALIZE_MARKER_COLORS.P95;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("可靠分析上限", sidebar_rect.x, row_y + 72);

    const cutoff = model.reliable_cutoff_draw;
    if (!model.is_degenerate && cutoff !== null) {
      const cut_text = cutoff.toString();
      const val_size = fit_number_font_size(
        ctx,
        cut_text,
        104,
        sidebar_rect.width,
        (sz) => make_font(600, sz, "mono"),
        32,
      );
      ctx.font = make_font(600, val_size, "mono");
      ctx.fillStyle = VISUALIZE_MARKER_COLORS.P95;
      draw_grouped_number(
        ctx,
        cut_text,
        sidebar_rect.x,
        row_y + block_h * 0.58 + val_size * 0.28,
        val_size,
        "left",
      );
    } else {
      ctx.font = make_font(600, 104, "mono");
      ctx.fillStyle = VISUALIZE_MARKER_COLORS.P95;
      ctx.fillText("—", sidebar_rect.x, row_y + block_h * 0.58 + 30);
    }

    const sub_y = row_y + block_h - 42;
    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.textBaseline = "middle";
    if (model.is_degenerate) {
      ctx.fillText("无变化区间", sidebar_rect.x, sub_y);
    } else if (model.min_reliable_survivors !== null) {
      const prefix = "幸存样本 ≥ ";
      ctx.fillText(prefix, sidebar_rect.x, sub_y);
      const pw = ctx.measureText(prefix).width;
      ctx.font = make_font(600, VISUALIZE_FONT_SIZES.meta, "mono");
      ctx.fillStyle = VISUALIZE_COLORS.text_muted;
      draw_grouped_number(
        ctx,
        String(model.min_reliable_survivors),
        sidebar_rect.x + pw + 2,
        sub_y,
        VISUALIZE_FONT_SIZES.meta,
        "left",
      );
    } else {
      ctx.fillText(
        `幸存占比 ≥ ${format_rate_percent(model.min_reliable_surv_ratio)}`,
        sidebar_rect.x,
        sub_y,
      );
    }

    ctx.restore();
  }

  // --- Bottom Methodology Note ---
  const foot_anim = progress.stat_content(4);
  if (foot_anim.opacity > 0) {
    const foot_y = sidebar_rect.y + sidebar_rect.height - footer_h + 24;
    ctx.save();
    ctx.globalAlpha *= foot_anim.opacity;
    ctx.translate(foot_anim.translate_x, 0);

    const line1 = model.is_degenerate
      ? "统计口径：单一数值，无条件概率曲线"
      : show_confidence_band
        ? "置信区间：Wilson 95% 区间带"
        : "置信区间：已隐藏";
    const line2 = model.is_degenerate
      ? "提示：可切换至核心指标或概率分布查看"
      : model.has_low_sample_tail
        ? show_low_sample_tail
          ? "尾部策略：低样本尾部虚线续绘"
          : "尾部策略：低样本尾部已截断隐藏"
        : model.is_small_sample
          ? "样本提示：总样本偏小，阈值已放宽"
          : "尾部策略：全程幸存样本均达可靠阈值";

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(
      fit_text_ellipsis(ctx, line1, sidebar_rect.width),
      sidebar_rect.x,
      foot_y,
    );
    ctx.fillText(
      fit_text_ellipsis(ctx, line2, sidebar_rect.width),
      sidebar_rect.x,
      foot_y + 52,
    );

    ctx.restore();
  }
}
