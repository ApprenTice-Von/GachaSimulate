import {
  ease_out_quad,
  segment_progress,
  type AnimationProgress,
} from "../animation/progress";
import type { CurveViewModel } from "../data/curve_model";
import type { HazardModel, HazardPoint } from "../data/hazard";
import type { DisplayTheme } from "../types/display_config";
import {
  clamp,
  compute_percentage_y_ticks,
  draw_axes_base,
  draw_chart_header,
  draw_chart_shell,
  draw_sidebar_slab_chrome,
  format_axis_percent,
  format_rate_percent,
  type HeaderStatusPill,
} from "./common";
import { get_cached_hazard_model } from "./derivation_cache";
import {
  draw_hero_callout,
  draw_raised_metric_tile,
  draw_recessed_well,
  draw_slab_panel,
} from "./geometry_3d";
import {
  CDF_CHART_SIZE,
  get_chart_plot_box,
  type ChartPlotBox,
  type Rect,
} from "./layout";
import { compute_motif_reveal } from "./motif_3d";
import { fit_text_ellipsis, measure_grouped_interval_width } from "./text";
import {
  get_visualize_palette,
  make_font,
  type Canvas2DContext,
  type VisualizePalette,
} from "./theme";
import { compute_bigint_x_ticks, thin_x_ticks_for_width } from "./ticks";

const HAZARD_RIGHT_MARGIN = 86;

interface Point2D {
  readonly x: number;
  readonly y: number;
}

function format_hazard_subtitle(model: HazardModel): string {
  let base: string;
  if (model.mode === "step") {
    base =
      model.effective_bin_width > 1n
        ? `单步条件达成率 · 步长 = ${model.effective_bin_width.toString()}`
        : "单步条件达成率";
  } else {
    base = `区间条件达成率 · 箱宽 = ${model.effective_bin_width.toString()}`;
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
  palette: VisualizePalette,
  model: HazardModel,
  plot: ChartPlotBox,
  opacity: number,
): void {
  if (opacity <= 0) return;
  const T = palette.colors;
  const reason =
    model.degenerate_reason ??
    "所有模拟结果均集中于同一数值，不存在随过程变化的条件达成率。";

  ctx.save();
  ctx.globalAlpha *= opacity;

  draw_recessed_well(
    ctx,
    palette,
    plot.well_x,
    plot.well_y,
    plot.well_width,
    plot.well_height,
  );

  const box_w = Math.min(plot.well_width - 140, 1460);
  const box_h = 264;
  const box_x = plot.well_x + (plot.well_width - box_w) / 2;
  const box_y = plot.well_y + (plot.well_height - box_h) / 2;
  const cx = box_x + box_w / 2;

  draw_slab_panel(ctx, palette, box_x, box_y, box_w, box_h, {
    bottom_thick: 6,
    right_thick: 3,
  });

  // Neutral machined top cap bar
  ctx.fillStyle = T.section_bar;
  ctx.fillRect(box_x, box_y, box_w, 4);
  ctx.fillStyle = T.corner;
  ctx.fillRect(box_x, box_y, box_w, 1.5);

  // Subtle geometric hollow diamond datum glyph
  const dy = box_y + 52;
  const dr = 11;
  ctx.strokeStyle = T.corner;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(cx, dy - dr);
  ctx.lineTo(cx + dr, dy);
  ctx.lineTo(cx, dy + dr);
  ctx.lineTo(cx - dr, dy);
  ctx.closePath();
  ctx.stroke();

  ctx.font = make_font(500, 44, "ui");
  ctx.fillStyle = T.text_primary;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("条件达成率不适用", cx, box_y + 118);

  ctx.fillStyle = T.hairline;
  ctx.fillRect(cx - 120, box_y + 156, 240, 1.5);

  ctx.font = make_font(400, 32, "ui");
  ctx.fillStyle = T.text_secondary;
  ctx.fillText(fit_text_ellipsis(ctx, reason, box_w - 96), cx, box_y + 204);

  ctx.restore();
}

function rects_overlap_pad(a: Rect, b: Rect, pad = 12): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

function draw_hazard_peak_hero_callout(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  peak: HazardPoint,
  pk_x: number,
  pk_y: number,
  plot: ChartPlotBox,
  opacity: number,
  motif_reveal: number,
  avoid_rect: Rect | null,
): void {
  if (opacity <= 0) return;

  const T = palette.colors;
  const R = palette.rarity;
  const rate_str = format_rate_percent(peak.rate);
  const sub_label = "可靠段峰值位置";

  ctx.save();
  ctx.globalAlpha *= opacity;

  // Tailored compact width calculation (strictly NO unit on Hazard!)
  ctx.font = make_font(600, 30, "mono");
  const key_w = ctx.measureText("PEAK").width;
  ctx.font = make_font(600, 44, "mono");
  const val_w = ctx.measureText(rate_str).width;
  ctx.font = make_font(400, 27, "ui");
  const sub_l_w = ctx.measureText(sub_label).width;
  ctx.font = make_font(600, 30, "mono");
  const sub_v_w = measure_grouped_interval_width(
    ctx,
    peak.bin_start,
    peak.bin_end,
    30,
  );

  const desired_w = Math.max(
    344,
    78 + key_w + 14 + val_w + 30,
    78 + sub_l_w + 12 + sub_v_w + 30,
  );
  const max_w = Math.max(320, Math.min(960, Math.floor(plot.width * 0.56)));
  const call_w = clamp(desired_w, 320, max_w);
  const call_h = 124;

  // Prefer side with more horizontal room (left when peak is on right, right when on left)
  const space_left = pk_x - plot.left;
  const space_right = plot.right - pk_x;
  let call_x: number;
  if (space_left >= call_w + 88) {
    call_x = clamp(pk_x - call_w - 110, plot.left + 20, pk_x - call_w - 60);
  } else if (space_right >= call_w + 88) {
    call_x = clamp(pk_x + 110, pk_x + 60, plot.right - 20 - call_w);
  } else {
    call_x = clamp(pk_x - call_w / 2, plot.left + 20, plot.right - 20 - call_w);
  }

  let call_y = clamp(
    pk_y - 26,
    plot.top + 20,
    Math.max(plot.top + 20, plot.bottom - call_h - 20),
  );

  if (
    avoid_rect &&
    rects_overlap_pad(
      { x: call_x, y: call_y, width: call_w, height: call_h },
      avoid_rect,
      14,
    )
  ) {
    const below_y = avoid_rect.y + avoid_rect.height + 20;
    if (below_y + call_h <= plot.bottom - 20) {
      call_y = below_y;
    } else if (avoid_rect.x - call_w - 20 >= plot.left + 20) {
      call_x = avoid_rect.x - call_w - 20;
    }
  }

  // Unified crisp horizontal-elbow leader line matching PMF MODE callout
  const call_mid_y = call_y + Math.round(call_h * 0.36);
  ctx.strokeStyle = R.gold.main;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([]);
  let exit_x: number;
  let exit_y: number;
  ctx.beginPath();
  if (call_x + call_w <= pk_x - 20) {
    exit_x = call_x + call_w;
    exit_y = call_mid_y;
    const elbow_x = Math.max(exit_x + 18, pk_x - 42);
    ctx.moveTo(exit_x, exit_y);
    ctx.lineTo(elbow_x, exit_y);
    ctx.lineTo(pk_x - 16, pk_y);
  } else if (call_x >= pk_x + 20) {
    exit_x = call_x;
    exit_y = call_mid_y;
    const elbow_x = Math.min(exit_x - 18, pk_x + 42);
    ctx.moveTo(exit_x, exit_y);
    ctx.lineTo(elbow_x, exit_y);
    ctx.lineTo(pk_x + 16, pk_y);
  } else {
    exit_x = pk_x;
    exit_y = call_y + call_h < pk_y ? call_y + call_h : call_y;
    ctx.moveTo(exit_x, exit_y);
    ctx.lineTo(pk_x, pk_y);
  }
  ctx.stroke();

  // Concentric gold target glyph at peak vertex
  ctx.beginPath();
  ctx.arc(pk_x, pk_y, 17, 0, Math.PI * 2);
  ctx.fillStyle = T.marker_halo;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(pk_x, pk_y, 13.5, 0, Math.PI * 2);
  ctx.strokeStyle = R.gold.main;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(pk_x, pk_y, 9, 0, Math.PI * 2);
  ctx.fillStyle = R.gold.main;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(pk_x, pk_y, 2.5, 0, Math.PI * 2);
  ctx.fillStyle = R.gold.facets.edge;
  ctx.fill();

  draw_hero_callout(ctx, palette, call_x, call_y, call_w, call_h, R.gold, {
    title_top: "PEAK",
    value: { kind: "text", text: rate_str },
    unit_top: "",
    sub_label,
    sub_value: { kind: "interval", start: peak.bin_start, end: peak.bin_end },
    motif_kind: "peak",
    motif_rarity: "gold",
    motif_reveal,
  });

  ctx.fillStyle = R.gold.main;
  ctx.fillRect(exit_x - 2.5, exit_y - 2.5, 5, 5);

  ctx.restore();
}

/**
 * Draws the discrete Hazard Rate chart with a SINGLE plot area (no inset zoom
 * box), recessed well, Wilson 95% CI band (strictly frames 48–54), optional
 * low-sample tail zone wash & dashed curve (strictly frames 48–54), and
 * chamfered Gold Hero Peak callout. Uses flat solid/alpha fills only.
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
  const palette = get_visualize_palette(data.theme);
  const T = palette.colors;
  const R = palette.rarity;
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

  // 1. 2.5D slab shell (frames 0–10)
  draw_chart_shell(
    ctx,
    palette,
    origin_x,
    origin_y,
    width,
    height,
    progress.chart_shell,
  );

  // Degenerate distribution guard: centered 2.5D slab inside recessed well
  if (model.is_degenerate) {
    if (progress.chart_surface.opacity > 0) {
      ctx.save();
      ctx.globalAlpha *= progress.chart_surface.opacity;
      draw_chart_header(
        ctx,
        palette,
        origin_x,
        origin_y,
        width,
        "条件达成率",
        "单步条件达成率",
      );
      ctx.restore();
    }
    draw_degenerate_hazard_body(
      ctx,
      palette,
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

  ctx.font = make_font(400, 34, "mono");
  const raw_x_ticks = compute_bigint_x_ticks(active_x_domain, 6);
  const x_ticks = thin_x_ticks_for_width(ctx, raw_x_ticks, plot.width, 28, 34);
  const y_ticks = compute_percentage_y_ticks(y_axis_max);

  // 2. Header (with framed status pills), recessed well, grids & axes (frames 10–16)
  if (progress.chart_surface.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.chart_surface.opacity;

    const status_pills: HeaderStatusPill[] = [];
    if (model.is_small_sample) {
      status_pills.push({
        text: "小样本参考 · 阈值已放宽",
        color: R.gold.text,
        bg: T.small_sample_pill_bg,
      });
    }
    if (model.has_low_sample_tail && !show_tail) {
      status_pills.push({
        text: "低样本尾部已隐藏",
        color: R.red.text,
        bg: T.cutoff_pill_bg,
      });
    }

    draw_chart_header(
      ctx,
      palette,
      origin_x,
      origin_y,
      width,
      "条件达成率",
      format_hazard_subtitle(model),
      status_pills.length > 0 ? status_pills : undefined,
    );

    ctx.translate(0, progress.chart_surface.translate_y);

    draw_axes_base(
      ctx,
      palette,
      plot,
      y_ticks,
      y_axis_max,
      "条件达成率",
      x_ticks,
      data.axis_title,
      format_axis_percent,
    );

    ctx.restore();
  }

  const reliable_pts = model.reliable_points;
  const reliable_vertices: Point2D[] = reliable_pts.map((pt) => ({
    x: to_x(pt),
    y: to_y(pt.rate),
  }));

  // 3. Subtle flat area fill under curve + Wilson 95% CI polygon band — STRICTLY frames 48–54
  if (progress.curve_area > 0 && reliable_pts.length > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.left, plot.top, plot.width, plot.height);
    ctx.clip();
    ctx.globalAlpha *= progress.curve_area;

    if (reliable_pts.length >= 2) {
      ctx.fillStyle = T.hazard_area;
      ctx.beginPath();
      ctx.moveTo(to_x(reliable_pts[0]), plot.bottom);
      for (const pt of reliable_pts) {
        ctx.lineTo(to_x(pt), to_y(pt.rate));
      }
      ctx.lineTo(to_x(reliable_pts[reliable_pts.length - 1]), plot.bottom);
      ctx.closePath();
      ctx.fill();
    }

    if (show_ci) {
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
        ctx.fillStyle = T.hazard_ci_fill;
        ctx.fill();

        ctx.strokeStyle = T.hazard_ci_stroke;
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
        const pt = reliable_pts[0];
        const px = to_x(pt);
        const y_hi = to_y(pt.ci_high);
        const y_lo = to_y(pt.ci_low);
        ctx.strokeStyle = T.hazard_ci_stroke;
        ctx.lineWidth = 3;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(px, y_hi);
        ctx.lineTo(px, y_lo);
        ctx.moveTo(px - 10, y_hi);
        ctx.lineTo(px + 10, y_hi);
        ctx.moveTo(px - 10, y_lo);
        ctx.lineTo(px + 10, y_lo);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  // 4. Optional low-sample tail zone wash & dashed tail curve — STRICTLY frames 48–54
  if (show_tail && progress.curve_area > 0 && model.tail_points.length > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.left, plot.top, plot.width, plot.height);
    ctx.clip();
    ctx.globalAlpha *= progress.curve_area;

    if (model.reliable_cutoff_x_ratio !== null) {
      const zone_x =
        plot.left + clamp(model.reliable_cutoff_x_ratio, 0, 1) * plot.width;
      if (zone_x < plot.right) {
        ctx.fillStyle = T.hazard_tail_zone;
        ctx.fillRect(zone_x, plot.top, plot.right - zone_x, plot.height);
      }
    }

    ctx.strokeStyle = T.hazard_tail_line;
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

  // 5. Main high-confidence 7.5px solid Blue curve (frames 16–48)
  if (progress.curve > 0 && reliable_vertices.length > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.left, plot.top, plot.width, plot.height);
    ctx.clip();
    ctx.strokeStyle = R.blue.main;
    ctx.lineWidth = 7.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.setLineDash([]);
    stroke_partial_euclidean_polyline(ctx, reliable_vertices, progress.curve);

    if (progress.curve >= 1 && reliable_vertices.length <= 40) {
      ctx.fillStyle = R.blue.main;
      for (const v of reliable_vertices) {
        ctx.beginPath();
        ctx.arc(v.x, v.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // 6. Cutoff vertical boundary line + framed tail-start tag (frames 38–55)
  const annotation_opacity = segment_progress(
    progress.frame_progress,
    38,
    55,
    ease_out_quad,
  );
  let tail_tag_rect: Rect | null = null;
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
      ctx.strokeStyle = R.red.main;
      ctx.lineWidth = 2.5;
      ctx.setLineDash([10, 12]);
      ctx.beginPath();
      ctx.moveTo(cutoff_x, plot.top + 8);
      ctx.lineTo(cutoff_x, plot.bottom);
      ctx.stroke();

      // Precision caliper top & bottom anchor ticks on cutoff boundary
      ctx.setLineDash([]);
      ctx.fillStyle = R.red.main;
      ctx.fillRect(cutoff_x - 8, plot.top + 4, 16, 3);
      ctx.fillRect(cutoff_x - 2, plot.top + 7, 4, 4);
      ctx.fillRect(cutoff_x - 5, plot.bottom - 1.5, 10, 3);

      if (show_tail) {
        const tag_text = "低样本尾部起点";
        ctx.font = make_font(500, 28, "ui");
        const tw = ctx.measureText(tag_text).width;
        const bw = tw + 28;
        const bh = 40;
        const preferred_bx =
          cutoff_x + 14 + bw <= plot.right - 12
            ? cutoff_x + 14
            : cutoff_x - bw - 14;
        const bx = clamp(preferred_bx, plot.left + 12, plot.right - 12 - bw);
        const by = plot.top + 12;
        tail_tag_rect = { x: bx, y: by, width: bw, height: bh };

        ctx.fillStyle = T.cutoff_pill_bg;
        ctx.fillRect(bx, by, bw, bh);
        ctx.save();
        ctx.strokeStyle = R.red.main;
        ctx.globalAlpha *= 0.38;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(bx + 0.75, by + 0.75, bw - 1.5, bh - 1.5);
        ctx.restore();
        ctx.fillStyle = R.red.main;
        ctx.fillRect(bx, by, 4, bh);

        ctx.fillStyle = R.red.text;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(tag_text, bx + bw / 2 + 2, by + bh / 2);
      }

      ctx.restore();
    }
  }

  // 7. Sole Tier-1 Hero Focus: Chamfered Gold Peak Callout Card (frames 38–55)
  if (model.reliable_peak && annotation_opacity > 0) {
    const pk_x = to_x(model.reliable_peak);
    const pk_y = clamp(
      to_y(model.reliable_peak.rate),
      plot.top + 6,
      plot.bottom - 6,
    );
    draw_hazard_peak_hero_callout(
      ctx,
      palette,
      model.reliable_peak,
      pk_x,
      pk_y,
      plot,
      annotation_opacity,
      compute_motif_reveal(progress.frame_progress),
      tail_tag_rect,
    );
  }

  return model;
}

/**
 * Draws the right sidebar slab for Hazard (strictly NO unit):
 *   Card 1 (Gold featured): 可靠段峰值 (peak.rate + 峰值位置 interval)
 *   Card 2 (Green): 前段基线率 (baseline_rate + P25 及以前可靠段均值)
 *   Card 3 (Blue): 可靠分析上限 (cutoff + actual survivors at cutoff >= min)
 * Plus bottom recessed 2-row Wilson 95% CI & tail strategy summary well.
 */
export function draw_hazard_sidebar(
  ctx: Canvas2DContext,
  model: HazardModel,
  sidebar_rect: Rect,
  progress: AnimationProgress,
  show_confidence_band: boolean,
  show_low_sample_tail: boolean,
  theme: DisplayTheme = "dark",
): void {
  const palette = get_visualize_palette(theme);
  const T = palette.colors;
  const R = palette.rarity;
  const motif_reveal = compute_motif_reveal(progress.frame_progress);

  const layout = draw_sidebar_slab_chrome(
    ctx,
    palette,
    sidebar_rect,
    "条件概率摘要",
    "",
    null,
    progress.stat_surface,
    progress.stat_content(0),
    undefined,
    210,
  );

  // --- Card 1 (Gold featured): 可靠段峰值 ---
  const peak_anim = progress.stat_content(1);
  if (peak_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= peak_anim.opacity;
    ctx.translate(peak_anim.translate_x, 0);
    const peak = model.reliable_peak;
    const valid = !model.is_degenerate && peak !== null;
    draw_raised_metric_tile(ctx, palette, layout.tile_rects[0], {
      featured: true,
      label: "可靠段峰值",
      rarity: R.gold,
      motif_kind: "peak",
      motif_rarity: "gold",
      motif_reveal,
      value: {
        kind: "text",
        text: valid ? format_rate_percent(peak.rate) : "—",
      },
      caption: valid ? "峰值位置" : "—",
      caption_highlight: valid
        ? {
            kind: "interval",
            start: peak.bin_start,
            end: peak.bin_end,
            color: T.text_primary,
          }
        : undefined,
    });
    ctx.restore();
  }

  // --- Card 2 (Green): 前段基线率 ---
  const base_anim = progress.stat_content(2);
  if (base_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= base_anim.opacity;
    ctx.translate(base_anim.translate_x, 0);
    const valid = !model.is_degenerate && model.baseline_rate !== null;
    draw_raised_metric_tile(ctx, palette, layout.tile_rects[1], {
      label: "前段基线率",
      rarity: R.green,
      motif_kind: "baseline",
      motif_rarity: "green",
      motif_reveal,
      value: {
        kind: "text",
        text: valid ? format_rate_percent(model.baseline_rate!) : "—",
      },
      caption: model.is_degenerate ? "分布为单点常量" : "P25 及以前可靠段均值",
    });
    ctx.restore();
  }

  // --- Card 3 (Blue): 可靠分析上限 ---
  const cut_anim = progress.stat_content(3);
  if (cut_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= cut_anim.opacity;
    ctx.translate(cut_anim.translate_x, 0);
    const cutoff = model.reliable_cutoff_draw;
    const cutoff_point =
      model.reliable_points.length > 0
        ? model.reliable_points[model.reliable_points.length - 1]
        : null;
    const valid = !model.is_degenerate && cutoff !== null;

    let caption = "无变化区间";
    let caption_highlight:
      | {
          readonly kind: "survivors_pair";
          readonly actual: number;
          readonly min: number;
          readonly color: string;
        }
      | undefined;

    if (valid) {
      if (
        model.exact_counts &&
        cutoff_point !== null &&
        cutoff_point.surv_count !== null &&
        model.min_reliable_survivors !== null
      ) {
        caption = "幸存样本";
        caption_highlight = {
          kind: "survivors_pair",
          actual: cutoff_point.surv_count,
          min: model.min_reliable_survivors,
          color: T.text_secondary,
        };
      } else {
        caption = `幸存占比 ≥ ${format_rate_percent(model.min_reliable_surv_ratio)}`;
      }
    }

    draw_raised_metric_tile(ctx, palette, layout.tile_rects[2], {
      label: "可靠分析上限",
      rarity: R.blue,
      motif_kind: "limit",
      motif_rarity: "blue",
      motif_reveal,
      value: valid
        ? { kind: "number", text: cutoff.toString() }
        : { kind: "text", text: "—" },
      caption,
      caption_highlight,
    });
    ctx.restore();
  }

  // --- Bottom Recessed Well: 2-row Wilson 95% CI & Tail Strategy Summary ---
  const foot_anim = progress.stat_content(4);
  if (foot_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= foot_anim.opacity;
    ctx.translate(foot_anim.translate_x, 0);

    draw_recessed_well(
      ctx,
      palette,
      layout.footer_well_rect.x,
      layout.footer_well_rect.y,
      layout.footer_well_rect.width,
      layout.footer_well_rect.height,
    );

    const f = layout.footer_inner_rect;
    const row1_y = f.y + 62;
    const div_y = f.y + 105;
    const row2_y = f.y + 148;

    const ci_val = model.is_degenerate
      ? "单一数值，无条件概率曲线"
      : show_confidence_band
        ? "Wilson 95% 区间带"
        : "已隐藏";
    const tail_val = model.is_degenerate
      ? "可切换至核心指标或概率分布"
      : model.has_low_sample_tail
        ? show_low_sample_tail
          ? "低样本尾部虚线续绘"
          : "低样本尾部已截断隐藏"
        : model.is_small_sample
          ? "总样本偏小，阈值已放宽"
          : "全程幸存样本均达可靠阈值";

    ctx.textBaseline = "middle";

    ctx.font = make_font(400, 30, "ui");
    ctx.fillStyle = T.text_muted;
    ctx.textAlign = "left";
    ctx.fillText("置信区间", f.x, row1_y);
    const l1_w = ctx.measureText("置信区间").width;
    ctx.font = make_font(500, 30, "ui");
    ctx.fillStyle = T.text_primary;
    ctx.textAlign = "right";
    ctx.fillText(
      fit_text_ellipsis(ctx, ci_val, Math.max(120, f.width - l1_w - 16)),
      f.x + f.width,
      row1_y,
    );

    ctx.fillStyle = T.hairline;
    ctx.fillRect(f.x, div_y, f.width, 1.5);

    ctx.font = make_font(400, 30, "ui");
    ctx.fillStyle = T.text_muted;
    ctx.textAlign = "left";
    ctx.fillText("尾部策略", f.x, row2_y);
    const l2_w = ctx.measureText("尾部策略").width;
    ctx.font = make_font(500, 30, "ui");
    ctx.fillStyle = T.text_primary;
    ctx.textAlign = "right";
    ctx.fillText(
      fit_text_ellipsis(ctx, tail_val, Math.max(120, f.width - l2_w - 16)),
      f.x + f.width,
      row2_y,
    );

    ctx.restore();
  }
}
