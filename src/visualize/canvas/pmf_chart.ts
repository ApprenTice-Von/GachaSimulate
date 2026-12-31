import {
  ease_out_cubic,
  ease_out_quad,
  segment_progress,
  type AnimationProgress,
} from "../animation/progress";
import type { CurveViewModel } from "../data/curve_model";
import type { PMFBar, PMFModel } from "../data/pmf";
import type { DisplayField } from "../types/display_config";
import {
  clamp,
  compute_percentage_y_ticks,
  draw_axes_base,
  draw_chart_header,
  draw_chart_shell,
  draw_sidebar_slab_chrome,
  format_axis_percent,
  format_cv_percent,
  format_rate_percent,
  format_std_dev,
  format_tail_percent,
  format_x_range_label,
} from "./common";
import { get_cached_pmf_model } from "./derivation_cache";
import {
  draw_hero_callout,
  draw_raised_metric_tile,
  draw_recessed_well,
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

const PMF_RIGHT_MARGIN = 86;

interface RenderableBar {
  readonly x: number;
  readonly width: number;
  readonly center_ratio: number;
  readonly probability: number;
  readonly is_mode: boolean;
}

function build_renderable_bars(
  pmf_model: PMFModel,
  plot_left: number,
  plot_width: number,
): RenderableBar[] {
  const { bars, mode, mode_bin } = pmf_model;
  if (bars.length === 0) return [];

  const max_columns = Math.max(1, Math.ceil(plot_width));
  if (bars.length > max_columns * 2) {
    // High-bar-count guard (e.g. manual bin_width = 1 on 60k distinct draws):
    // bucket into 1px columns keeping max probability and preserving mode highlight.
    const cols = new Map<
      number,
      { probability: number; center_ratio: number; is_mode: boolean }
    >();
    for (const bar of bars) {
      const col = Math.min(
        max_columns - 1,
        Math.max(0, Math.floor(clamp(bar.x_center_ratio, 0, 1) * max_columns)),
      );
      const is_mode =
        mode_bin !== null &&
        bar.start === mode_bin.start &&
        bar.end === mode_bin.end;
      const existing = cols.get(col);
      if (!existing) {
        cols.set(col, {
          probability: bar.probability,
          center_ratio: bar.x_center_ratio,
          is_mode,
        });
      } else {
        if (bar.probability > existing.probability) {
          existing.probability = bar.probability;
        }
        if (is_mode) {
          existing.is_mode = true;
        }
      }
    }
    const result: RenderableBar[] = [];
    for (const [col, entry] of cols) {
      result.push({
        x: plot_left + col,
        width: 1.5,
        center_ratio: entry.center_ratio,
        probability: entry.probability,
        is_mode: entry.is_mode,
      });
    }
    return result;
  }

  const plot_right = plot_left + plot_width;
  const result = new Array<RenderableBar>(bars.length);
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    const is_mode =
      mode_bin !== null &&
      bar.start === mode_bin.start &&
      bar.end === mode_bin.end;
    const raw_x0 = plot_left + clamp(bar.x0_ratio, 0, 1) * plot_width;
    const raw_x1 = plot_left + clamp(bar.x1_ratio, 0, 1) * plot_width;
    const raw_w = Math.max(0, raw_x1 - raw_x0);

    let bar_x: number;
    let bar_w: number;
    if (mode === "discrete") {
      const center_x = plot_left + clamp(bar.x_center_ratio, 0, 1) * plot_width;
      bar_w = Math.max(3, Math.min(Math.max(raw_w * 0.8, 3), 56));
      bar_x = clamp(center_x - bar_w / 2, plot_left, plot_right - bar_w);
    } else {
      const gap = raw_w > 8 ? 3 : 0;
      bar_w = Math.max(2, raw_w - gap);
      bar_x = clamp(raw_x0 + gap / 2, plot_left, plot_right - bar_w);
    }

    result[i] = {
      x: bar_x,
      width: bar_w,
      center_ratio: bar.x_center_ratio,
      probability: bar.probability,
      is_mode,
    };
  }
  return result;
}

function format_pmf_subtitle(pmf_model: PMFModel): string {
  if (pmf_model.mode === "discrete") {
    return pmf_model.effective_bin_width > 1n
      ? `概率分布 / PMF · 精确离散 · 步长 = ${pmf_model.effective_bin_width.toString()}`
      : "概率分布 / PMF · 精确离散";
  }
  return `概率分布 / PMF · 等宽分箱 · 箱宽 = ${pmf_model.effective_bin_width.toString()}`;
}

function draw_mode_hero_callout(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  mode_bin: PMFBar,
  mode_kind: PMFModel["mode"],
  y_axis_max: number,
  unit: string,
  plot: ChartPlotBox,
  opacity: number,
  motif_reveal: number,
): void {
  if (opacity <= 0) return;

  const T = palette.colors;
  const R = palette.rarity;
  const mx = plot.left + clamp(mode_bin.x_center_ratio, 0, 1) * plot.width;
  const bar_h = clamp(mode_bin.probability / y_axis_max, 0, 1) * plot.height;
  const bar_top_y = plot.bottom - bar_h;
  const dot_y = clamp(bar_top_y - 18, plot.top + 22, plot.bottom - 24);

  // Tailored compact width calculation (eliminates bloated dead right whitespace)
  ctx.font = make_font(600, 30, "mono");
  const key_w = ctx.measureText("MODE").width;
  ctx.font = make_font(600, 44, "mono");
  const interval_w = measure_grouped_interval_width(
    ctx,
    mode_bin.start,
    mode_bin.end,
    44,
  );
  ctx.font = make_font(400, 28, "ui");
  const unit_w = unit ? Math.min(86, ctx.measureText(unit).width) + 8 : 0;
  const sub_label = mode_kind === "discrete" ? "单点峰值占比" : "区间峰值占比";
  const pct_str = format_rate_percent(mode_bin.probability);
  ctx.font = make_font(400, 27, "ui");
  const sub_l_w = ctx.measureText(sub_label).width;
  ctx.font = make_font(600, 30, "mono");
  const sub_v_w = ctx.measureText(pct_str).width;

  const desired_line1 = 78 + key_w + 14 + interval_w + unit_w + 30;
  const desired_line2 = 78 + sub_l_w + 12 + sub_v_w + 30;
  const max_callout_w = Math.max(
    320,
    Math.min(960, Math.floor(plot.width * 0.54)),
  );
  const callout_w = clamp(
    Math.max(344, desired_line1, desired_line2),
    320,
    max_callout_w,
  );
  const callout_h = 124;

  // Choose whichever horizontal side (left vs right of mode bar) has more plot whitespace
  const space_left = mx - plot.left;
  const space_right = plot.right - mx;
  const place_left = space_left >= space_right;

  let callout_x: number;
  if (place_left && space_left >= callout_w + 76) {
    callout_x = clamp(
      mx - callout_w - 150,
      plot.left + 24,
      mx - callout_w - 64,
    );
  } else if (!place_left && space_right >= callout_w + 76) {
    callout_x = clamp(mx + 150, mx + 64, plot.right - 24 - callout_w);
  } else if (space_left >= callout_w + 48) {
    callout_x = plot.left + 24;
  } else if (space_right >= callout_w + 48) {
    callout_x = plot.right - 24 - callout_w;
  } else {
    callout_x = clamp(
      mx - callout_w / 2,
      plot.left + 20,
      plot.right - 20 - callout_w,
    );
  }

  const callout_y = clamp(
    plot.top + 88,
    plot.top + 72,
    Math.max(plot.top + 72, plot.bottom - callout_h - 24),
  );
  const callout_mid_y = callout_y + callout_h / 2;

  ctx.save();
  ctx.globalAlpha *= opacity;

  // Single-bend architectural elbow leader line + border exit pip
  ctx.strokeStyle = R.gold.main;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([]);
  let exit_x: number;
  let exit_y: number;
  ctx.beginPath();
  if (callout_x + callout_w < mx - 18) {
    const elbow_x = Math.max(callout_x + callout_w + 18, mx - 42);
    exit_x = callout_x + callout_w;
    exit_y = callout_mid_y;
    ctx.moveTo(exit_x, exit_y);
    ctx.lineTo(elbow_x, callout_mid_y);
    ctx.lineTo(mx, dot_y);
  } else if (callout_x > mx + 18) {
    const elbow_x = Math.min(callout_x - 18, mx + 42);
    exit_x = callout_x;
    exit_y = callout_mid_y;
    ctx.moveTo(exit_x, exit_y);
    ctx.lineTo(elbow_x, callout_mid_y);
    ctx.lineTo(mx, dot_y);
  } else {
    exit_x = mx;
    exit_y = callout_y + callout_h;
    ctx.moveTo(exit_x, exit_y);
    ctx.lineTo(mx, dot_y);
  }
  ctx.stroke();

  // Haloed gold target anchor above mode spire
  ctx.beginPath();
  ctx.arc(mx, dot_y, 12, 0, Math.PI * 2);
  ctx.fillStyle = T.marker_halo;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(mx, dot_y, 7.5, 0, Math.PI * 2);
  ctx.fillStyle = R.gold.main;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(mx, dot_y, 2.2, 0, Math.PI * 2);
  ctx.fillStyle = R.gold.facets.edge;
  ctx.fill();

  draw_hero_callout(
    ctx,
    palette,
    callout_x,
    callout_y,
    callout_w,
    callout_h,
    R.gold,
    {
      title_top: "MODE",
      value: { kind: "interval", start: mode_bin.start, end: mode_bin.end },
      unit_top: unit,
      sub_label,
      sub_value: { kind: "text", text: pct_str },
      motif_kind: "mode",
      motif_rarity: "gold",
      motif_reveal,
    },
  );

  // Crisp 5px square gold exit junction pip anchored on callout perimeter
  ctx.fillStyle = R.gold.main;
  ctx.fillRect(exit_x - 2.5, exit_y - 2.5, 5, 5);

  ctx.restore();
}

/**
 * Draws the parameterized PMF / Histogram chart at `(origin_x, origin_y)` with
 * size `(width, height)`. Uses mitered 3-facet 2.5D bars with catch-light left
 * rim (100% flat solid polygons, zero gradients), quiet T-capped reference
 * lines, and chamfered Gold Hero MODE callout card.
 */
export function draw_pmf_chart(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  progress: AnimationProgress,
  origin_x = 0,
  origin_y = 0,
  width: number = CDF_CHART_SIZE.width,
  height: number = CDF_CHART_SIZE.height,
  precomputed_model?: PMFModel,
): PMFModel {
  const palette = get_visualize_palette(data.theme);
  const T = palette.colors;
  const R = palette.rarity;
  const pmf_config = data.charts.pmf;
  const pmf_model =
    precomputed_model ??
    get_cached_pmf_model(data, {
      bin_width: pmf_config.bin_width,
      x_range: pmf_config.x_range,
    });
  const plot = get_chart_plot_box(
    origin_x,
    origin_y,
    width,
    height,
    PMF_RIGHT_MARGIN,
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

  ctx.font = make_font(400, 34, "mono");
  const raw_x_ticks = compute_bigint_x_ticks(pmf_model.x_domain_max, 6);
  const x_ticks = thin_x_ticks_for_width(ctx, raw_x_ticks, plot.width, 28, 34);
  const y_ticks = compute_percentage_y_ticks(pmf_model.y_axis_max);

  // 2. Header, recessed plot well, grids & axes (frames 10–16)
  if (progress.chart_surface.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.chart_surface.opacity;

    const truncation_pill = pmf_model.is_truncated
      ? {
          text: `显示至 ${format_x_range_label(pmf_model.x_range)} · 尾外 ${format_tail_percent(pmf_model.tail_ratio)}`,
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
      "概率分布",
      format_pmf_subtitle(pmf_model),
      truncation_pill,
    );

    ctx.translate(0, progress.chart_surface.translate_y);

    draw_axes_base(
      ctx,
      palette,
      plot,
      y_ticks,
      pmf_model.y_axis_max,
      pmf_model.mode === "discrete" ? "单点占比" : "区间占比",
      x_ticks,
      data.axis_title,
      format_axis_percent,
    );

    ctx.restore();
  }

  // 3. Mitered 3-facet 2.5D bars rising left-to-right (frames 16–48; 100% flat fills)
  const renderable_bars = build_renderable_bars(
    pmf_model,
    plot.left,
    plot.width,
  );
  if (renderable_bars.length > 0 && progress.frame_progress > 16) {
    ctx.save();
    for (const bar of renderable_bars) {
      const delay = clamp(bar.center_ratio, 0, 1) * 14;
      const rise = segment_progress(
        progress.frame_progress,
        16 + delay,
        34 + delay,
        ease_out_cubic,
      );
      if (rise <= 0) continue;

      const full_h =
        clamp(bar.probability / pmf_model.y_axis_max, 0, 1) * plot.height;
      const bar_h = full_h * rise;
      if (bar_h <= 0.25) continue;

      const bar_y = plot.bottom - bar_h;
      const front_col = bar.is_mode ? T.pmf_mode_front : T.pmf_bar_front;
      const side_col = bar.is_mode ? T.pmf_mode_side : T.pmf_bar_side;
      const cap_col = bar.is_mode ? T.pmf_mode_cap : T.pmf_bar_cap;
      const rim_col = bar.is_mode ? T.pmf_mode_rim : T.pmf_bar_rim;

      if (bar.width >= 10) {
        const side_w = clamp(Math.round(bar.width * 0.22), 3, 8);
        const front_w = bar.width - side_w;
        const cap_h = bar.is_mode ? 5.5 : 4;

        if (bar_h >= cap_h + 2) {
          // Front main face + crisp 1.5px left catch-light rim
          ctx.fillStyle = front_col;
          ctx.fillRect(bar.x, bar_y + cap_h, front_w, bar_h - cap_h);
          ctx.fillStyle = rim_col;
          ctx.fillRect(bar.x, bar_y + cap_h, 1.5, bar_h - cap_h);

          // Mitered top cap polygon meeting right face at 45-degree seam
          ctx.fillStyle = cap_col;
          ctx.beginPath();
          ctx.moveTo(bar.x, bar_y);
          ctx.lineTo(bar.x + bar.width, bar_y);
          ctx.lineTo(bar.x + front_w, bar_y + cap_h);
          ctx.lineTo(bar.x, bar_y + cap_h);
          ctx.closePath();
          ctx.fill();

          // Mitered right shadow face polygon
          ctx.fillStyle = side_col;
          ctx.beginPath();
          ctx.moveTo(bar.x + front_w, bar_y + cap_h);
          ctx.lineTo(bar.x + bar.width, bar_y);
          ctx.lineTo(bar.x + bar.width, plot.bottom);
          ctx.lineTo(bar.x + front_w, plot.bottom);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.fillStyle = front_col;
          ctx.fillRect(bar.x, bar_y, front_w, bar_h);
          ctx.fillStyle = side_col;
          ctx.fillRect(bar.x + front_w, bar_y, side_w, bar_h);
        }
      } else if (bar.width >= 4) {
        ctx.fillStyle = front_col;
        ctx.fillRect(bar.x, bar_y, bar.width, bar_h);
        if (bar_h >= 3) {
          ctx.fillStyle = cap_col;
          ctx.fillRect(bar.x, bar_y, bar.width, bar.is_mode ? 4 : 3);
        }
      } else {
        ctx.fillStyle = front_col;
        ctx.fillRect(bar.x, bar_y, bar.width, bar_h);
      }

      // Subtle gold base index tick anchored to X-axis under the MODE spire
      if (bar.is_mode && rise >= 0.95) {
        ctx.fillStyle = R.gold.main;
        ctx.fillRect(bar.x, plot.bottom - 1, Math.max(bar.width, 6), 4);
      }
    }
    ctx.restore();
  }

  // 4. Quiet T-capped P50 / MEAN / P95 vertical reference lines (frames 36–52)
  const ref_opacity = segment_progress(
    progress.frame_progress,
    36,
    52,
    ease_out_quad,
  );
  if (pmf_config.show_reference_lines && ref_opacity > 0) {
    const visible_refs = pmf_model.reference_lines.filter((r) => r.visible);
    if (visible_refs.length > 0) {
      ctx.save();

      ctx.font = make_font(600, 28, "mono");
      const placed_refs = [...visible_refs]
        .map((ref) => {
          const x = plot.left + clamp(ref.x_ratio, 0, 1) * plot.width;
          const w = ctx.measureText(ref.label).width + 12;
          return {
            ref,
            x,
            label_x: clamp(x, plot.left + w / 2 + 6, plot.right - w / 2 - 6),
            w,
          };
        })
        .sort((a, b) => a.x - b.x);

      for (let i = 1; i < placed_refs.length; i += 1) {
        const prev = placed_refs[i - 1];
        const curr = placed_refs[i];
        const min_cx = prev.label_x + prev.w / 2 + 14 + curr.w / 2;
        if (curr.label_x < min_cx) curr.label_x = min_cx;
      }
      const last_ref = placed_refs[placed_refs.length - 1];
      if (last_ref.label_x + last_ref.w / 2 > plot.right - 6) {
        const shift = last_ref.label_x + last_ref.w / 2 - (plot.right - 6);
        last_ref.label_x -= shift;
        for (let i = placed_refs.length - 2; i >= 0; i -= 1) {
          const next = placed_refs[i + 1];
          const curr = placed_refs[i];
          const max_cx = next.label_x - next.w / 2 - 14 - curr.w / 2;
          if (curr.label_x > max_cx) curr.label_x = max_cx;
        }
      }

      for (const item of placed_refs) {
        const color = palette.markers[item.ref.key];
        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha *= ref_opacity * 0.48;
        ctx.lineWidth = 2.5;
        ctx.setLineDash([10, 12]);
        ctx.beginPath();
        ctx.moveTo(item.x, plot.top + 56);
        ctx.lineTo(item.x, plot.bottom);
        ctx.stroke();

        // Crisp 4px precision pin anchoring top of vertical reference line
        ctx.setLineDash([]);
        ctx.fillStyle = color;
        ctx.fillRect(item.x - 2, plot.top + 54, 4, 4);
        ctx.restore();

        ctx.save();
        ctx.globalAlpha *= ref_opacity * 0.88;
        ctx.font = make_font(600, 28, "mono");
        ctx.fillStyle = color;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(item.ref.label, item.label_x, plot.top + 36);
        ctx.restore();
      }

      ctx.restore();
    }
  }

  // 5. Sole Tier-1 Hero Focus: Chamfered Gold MODE Callout Card (frames 38–55)
  if (pmf_model.mode_bin) {
    const mode_opacity = segment_progress(
      progress.frame_progress,
      38,
      55,
      ease_out_quad,
    );
    draw_mode_hero_callout(
      ctx,
      palette,
      pmf_model.mode_bin,
      pmf_model.mode,
      pmf_model.y_axis_max,
      data.result_item_unit,
      plot,
      mode_opacity,
      compute_motif_reveal(progress.frame_progress),
    );
  }

  return pmf_model;
}

/**
 * Draws the right sidebar slab for PMF:
 * 3 symmetrical 2.5D raised tiles with bespoke 2:1 dimetric monoliths:
 *   Card 1 (Gold featured): MODE (众数峰值 / 峰值区间)
 *   Card 2 (Blue): IQR (中间 50% 区间 + 四分位跨度)
 *   Card 3 (Purple): STD (标准差 + 相对波动 CV)
 * Plus bottom recessed 2-row binning & sample range summary well.
 */
export function draw_pmf_sidebar(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  pmf_model: PMFModel,
  sidebar_rect: Rect,
  unit_rect: Rect | null,
  progress: AnimationProgress,
  hidden_fields?: ReadonlySet<DisplayField>,
): void {
  const palette = get_visualize_palette(data.theme);
  const T = palette.colors;
  const R = palette.rarity;
  const motif_reveal = compute_motif_reveal(progress.frame_progress);

  const layout = draw_sidebar_slab_chrome(
    ctx,
    palette,
    sidebar_rect,
    "分布形态",
    data.result_item_unit,
    unit_rect,
    progress.stat_surface,
    progress.stat_content(0),
    hidden_fields,
    210,
  );

  // --- Card 1 (Gold featured): MODE ---
  const mode_anim = progress.stat_content(1);
  if (mode_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= mode_anim.opacity;
    ctx.translate(mode_anim.translate_x, 0);
    const mode_bin = pmf_model.mode_bin;
    draw_raised_metric_tile(ctx, palette, layout.tile_rects[0], {
      featured: true,
      key: "MODE",
      label: pmf_model.mode === "discrete" ? "众数峰值" : "峰值区间",
      rarity: R.gold,
      motif_kind: "mode",
      motif_rarity: "gold",
      motif_reveal,
      value: mode_bin
        ? { kind: "interval", start: mode_bin.start, end: mode_bin.end }
        : { kind: "text", text: "—" },
      unit: mode_bin ? data.result_item_unit || undefined : undefined,
      caption: "峰值占比",
      caption_highlight: mode_bin
        ? {
            kind: "text",
            text: format_rate_percent(mode_bin.probability),
            color: T.text_primary,
          }
        : undefined,
    });
    ctx.restore();
  }

  // --- Card 2 (Blue): IQR ---
  const iqr_anim = progress.stat_content(2);
  if (iqr_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= iqr_anim.opacity;
    ctx.translate(iqr_anim.translate_x, 0);
    draw_raised_metric_tile(ctx, palette, layout.tile_rects[1], {
      key: "IQR",
      label: "中间 50% 区间",
      rarity: R.blue,
      motif_kind: "iqr",
      motif_rarity: "blue",
      motif_reveal,
      value: {
        kind: "interval",
        start: pmf_model.iqr.p25,
        end: pmf_model.iqr.p75,
      },
      unit: data.result_item_unit || undefined,
      caption: "四分位跨度",
      caption_highlight: {
        kind: "number",
        text: pmf_model.iqr.span.toString(),
        unit: data.result_item_unit || undefined,
        color: R.blue.text,
      },
    });
    ctx.restore();
  }

  // --- Card 3 (Purple): STD (Exact Population Standard Deviation + CV) ---
  const std_anim = progress.stat_content(3);
  if (std_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= std_anim.opacity;
    ctx.translate(std_anim.translate_x, 0);
    const std_text = format_std_dev(pmf_model.std_dev);
    const is_integer_digits = /^\d+$/.test(std_text);
    draw_raised_metric_tile(ctx, palette, layout.tile_rects[2], {
      key: "STD",
      label: "标准差",
      rarity: R.purple,
      motif_kind: "std",
      motif_rarity: "purple",
      motif_reveal,
      value: is_integer_digits
        ? { kind: "number", text: std_text }
        : { kind: "text", text: std_text },
      unit: data.result_item_unit || undefined,
      caption: pmf_model.cv !== null ? "相对波动 CV" : "分布无波动",
      caption_highlight:
        pmf_model.cv !== null
          ? {
              kind: "text",
              text: format_cv_percent(pmf_model.cv),
              color: R.purple.text,
            }
          : undefined,
    });
    ctx.restore();
  }

  // --- Bottom Recessed Well: 2-row Binning & Sample Range Summary ---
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

    const binning_val =
      pmf_model.mode === "discrete"
        ? pmf_model.effective_bin_width > 1n
          ? `精确离散（步长 ${pmf_model.effective_bin_width.toString()}）`
          : "精确离散（单点统计）"
        : `等宽分箱（箱宽 ${pmf_model.effective_bin_width.toString()}）`;

    const range_val = pmf_model.is_truncated
      ? `至 ${format_x_range_label(pmf_model.x_range)} · 尾外 ${format_tail_percent(pmf_model.tail_ratio)}（未重归一化）`
      : `100% 完整样本 · ${pmf_model.bars.length} 柱`;

    ctx.textBaseline = "middle";

    // Row 1: 分箱口径
    ctx.font = make_font(400, 30, "ui");
    ctx.fillStyle = T.text_muted;
    ctx.textAlign = "left";
    ctx.fillText("分箱口径", f.x, row1_y);
    const l1_w = ctx.measureText("分箱口径").width;
    const avail_v1 = Math.max(120, f.width - l1_w - 16);
    ctx.font = make_font(500, 30, "ui");
    ctx.fillStyle = T.text_primary;
    ctx.textAlign = "right";
    ctx.fillText(
      fit_text_ellipsis(ctx, binning_val, avail_v1),
      f.x + f.width,
      row1_y,
    );

    ctx.fillStyle = T.hairline;
    ctx.fillRect(f.x, div_y, f.width, 1.5);

    // Row 2: 样本范围 (shrinks down to 22px if needed so "（未重归一化）" never truncates)
    ctx.font = make_font(400, 30, "ui");
    ctx.fillStyle = T.text_muted;
    ctx.textAlign = "left";
    ctx.fillText("样本范围", f.x, row2_y);
    const l2_w = ctx.measureText("样本范围").width;
    const avail_v2 = Math.max(120, f.width - l2_w - 16);

    let v2_size = 30;
    ctx.font = make_font(500, v2_size, "ui");
    while (v2_size > 22 && ctx.measureText(range_val).width > avail_v2) {
      v2_size -= 1;
      ctx.font = make_font(500, v2_size, "ui");
    }
    ctx.fillStyle = T.text_primary;
    ctx.textAlign = "right";
    ctx.fillText(
      fit_text_ellipsis(ctx, range_val, avail_v2),
      f.x + f.width,
      row2_y,
    );

    ctx.restore();
  }
}
