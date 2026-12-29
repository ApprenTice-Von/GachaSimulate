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
  draw_chart_frame_header,
  draw_chart_shell,
  draw_grouped_interval,
  draw_section_label,
  draw_unit_slot,
  draw_x_axis_ticks_and_title,
  fit_interval_font_size,
  format_axis_percent,
  format_rate_percent,
  format_tail_percent,
  format_x_range_label,
  measure_grouped_interval_width,
} from "./common";
import { get_cached_pmf_model } from "./derivation_cache";
import {
  CDF_CHART_MARGIN,
  CDF_CHART_SIZE,
  get_chart_plot_box,
  SCENE_GEOMETRY,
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

const PMF_RIGHT_MARGIN = 72;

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
      bar_w = Math.max(3, Math.min(Math.max(raw_w * 0.76, 3), 56));
      bar_x = clamp(center_x - bar_w / 2, plot_left, plot_right - bar_w);
    } else {
      const gap = raw_w > 8 ? 2 : 0;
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

function draw_mode_callout(
  ctx: Canvas2DContext,
  mode_bin: PMFBar,
  y_axis_max: number,
  plot: ReturnType<typeof get_chart_plot_box>,
  opacity: number,
  ref_label_bottom: number,
): void {
  if (opacity <= 0) return;

  const anchor_x =
    plot.left + clamp(mode_bin.x_center_ratio, 0, 1) * plot.width;
  const bar_h = clamp(mode_bin.probability / y_axis_max, 0, 1) * plot.height;
  const bar_top_y = plot.bottom - bar_h;

  const font_size = VISUALIZE_FONT_SIZES.meta;
  const prefix = "MODE ";
  const pct_part = ` · ${format_rate_percent(mode_bin.probability)}`;

  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.font = make_font(600, font_size, "mono");
  const prefix_w = ctx.measureText(prefix).width;
  const interval_w = measure_grouped_interval_width(
    ctx,
    mode_bin.start,
    mode_bin.end,
    font_size,
  );
  const pct_w = ctx.measureText(pct_part).width;
  const content_w = prefix_w + interval_w + pct_w;

  const pad_x = 18;
  const badge_w = Math.min(plot.width - 24, content_w + pad_x * 2);
  const badge_h = 52;
  const badge_x = clamp(
    anchor_x - badge_w / 2,
    plot.left + 12,
    plot.right - 12 - badge_w,
  );

  // Place cleanly above the peak bar; if the bar reaches near the top of the plot,
  // use the dedicated headroom band [marker_label_top + 6, plot.top - 8] so the
  // badge never obscures tall bars or top reference-line pills.
  const headroom_top = plot.marker_label_top + 6;
  const preferred_top = bar_top_y - badge_h - 20;
  let badge_y: number;
  if (preferred_top >= ref_label_bottom + 8) {
    badge_y = preferred_top;
  } else if (plot.top - badge_h - 10 >= headroom_top) {
    badge_y = plot.top - badge_h - 10;
  } else {
    badge_y = Math.max(headroom_top, preferred_top);
  }
  badge_y = Math.min(badge_y, plot.bottom - badge_h - 16);

  // Crisp vertical leader line if badge sits clearly above bar top
  if (badge_y + badge_h + 4 < bar_top_y) {
    ctx.strokeStyle = VISUALIZE_COLORS.rarity_gold;
    ctx.lineWidth = 3;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(anchor_x, badge_y + badge_h);
    ctx.lineTo(anchor_x, bar_top_y - 2);
    ctx.stroke();
  }

  // Flat solid badge card (zero gradients)
  ctx.fillStyle = VISUALIZE_COLORS.badge_bg;
  ctx.fillRect(badge_x, badge_y, badge_w, badge_h);
  ctx.strokeStyle = VISUALIZE_COLORS.rarity_gold;
  ctx.lineWidth = 2;
  ctx.strokeRect(badge_x + 1, badge_y + 1, badge_w - 2, badge_h - 2);

  // Badge text: MODE <grouped start[-end]> · <pct>%
  const cy = badge_y + badge_h / 2;
  const inner_left = badge_x + pad_x;
  const max_text_w = badge_w - pad_x * 2;
  ctx.font = make_font(600, font_size, "mono");
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  if (content_w <= max_text_w) {
    ctx.fillStyle = VISUALIZE_COLORS.rarity_gold;
    ctx.fillText(prefix, inner_left, cy);
    const drawn_interval_w = draw_grouped_interval(
      ctx,
      mode_bin.start,
      mode_bin.end,
      inner_left + prefix_w,
      cy,
      font_size,
      "left",
    );
    ctx.fillStyle = VISUALIZE_COLORS.text_primary;
    ctx.fillText(pct_part, inner_left + prefix_w + drawn_interval_w, cy);
  } else {
    ctx.fillStyle = VISUALIZE_COLORS.rarity_gold;
    const compact = fit_text_ellipsis(
      ctx,
      `${prefix}${mode_bin.label}${pct_part}`,
      max_text_w,
    );
    ctx.fillText(compact, inner_left, cy);
  }

  ctx.restore();
}

/**
 * Draws the parameterized PMF / Histogram chart at `(origin_x, origin_y)` with
 * size `(width, height)`. Uses flat solid fills (zero gradients), WeakMap-cached
 * `PMFModel`, and 60-frame wave-rise animation completing by frame 57.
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

  // 1. Flat chart shell (frames 0–10)
  draw_chart_shell(
    ctx,
    origin_x,
    origin_y,
    width,
    height,
    progress.chart_shell,
  );

  // Precompute ticks cleanly
  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "mono");
  const raw_x_ticks = compute_bigint_x_ticks(pmf_model.x_domain_max, 6);
  const x_ticks = thin_x_ticks_for_width(ctx, raw_x_ticks, plot.width);
  const y_ticks = compute_percentage_y_ticks(pmf_model.y_axis_max);

  // 2. Header, grid & axes (frames 10–16)
  if (progress.chart_surface.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.chart_surface.opacity;

    const truncation_badge = pmf_model.is_truncated
      ? `显示至 ${format_x_range_label(pmf_model.x_range)} · 尾外 ${format_tail_percent(pmf_model.tail_ratio)}`
      : undefined;

    draw_chart_frame_header(
      ctx,
      origin_x,
      origin_y,
      width,
      "概率分布",
      format_pmf_subtitle(pmf_model),
      truncation_badge,
    );

    ctx.translate(0, progress.chart_surface.translate_y);

    // Horizontal Y-axis title above top tick
    ctx.font = make_font(500, VISUALIZE_FONT_SIZES.meta, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(
      pmf_model.mode === "discrete" ? "单点占比" : "区间占比",
      plot.left - 18,
      plot.top - 58,
    );

    // Dashed Cartesian grid
    ctx.save();
    ctx.strokeStyle = VISUALIZE_COLORS.cdf_grid;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 10]);
    for (const tick of y_ticks) {
      const y = plot.bottom - (tick / pmf_model.y_axis_max) * plot.height;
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

    // Adaptive Y-axis ticks
    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const tick of y_ticks) {
      const y = plot.bottom - (tick / pmf_model.y_axis_max) * plot.height;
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

  // 3. Bars rising smoothly left-to-right (frames 16–48; flat solid fills, zero gradients)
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
      ctx.fillStyle = bar.is_mode
        ? VISUALIZE_COLORS.pmf_mode_fill
        : VISUALIZE_COLORS.pmf_bar_fill;
      ctx.fillRect(bar.x, bar_y, bar.width, bar_h);

      // Crisp flat top cap (and border highlight for MODE bar)
      if (bar_h >= 3) {
        ctx.fillStyle = bar.is_mode
          ? VISUALIZE_COLORS.pmf_mode_cap
          : VISUALIZE_COLORS.pmf_bar_cap;
        ctx.fillRect(bar.x, bar_y, bar.width, bar.is_mode ? 4 : 2);
      }
      if (bar.is_mode && bar.width >= 6 && bar_h >= 6) {
        ctx.strokeStyle = VISUALIZE_COLORS.rarity_gold;
        ctx.lineWidth = 2;
        ctx.strokeRect(bar.x + 1, bar_y + 1, bar.width - 2, bar_h - 2);
      }
    }
    ctx.restore();
  }

  // 4. Optional P50 / MEAN / P95 vertical reference lines (frames 36–52)
  let ref_label_bottom = plot.top;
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
      ctx.globalAlpha *= ref_opacity;

      // Resolve horizontal label collision at top of plot
      ctx.font = make_font(600, VISUALIZE_FONT_SIZES.meta, "mono");
      const placed_refs = [...visible_refs]
        .map((ref) => {
          const x = plot.left + clamp(ref.x_ratio, 0, 1) * plot.width;
          const w = ctx.measureText(ref.label).width + 16;
          return {
            ref,
            x,
            label_x: clamp(x, plot.left + w / 2, plot.right - w / 2),
            w,
          };
        })
        .sort((a, b) => a.x - b.x);

      for (let i = 1; i < placed_refs.length; i += 1) {
        const prev = placed_refs[i - 1];
        const curr = placed_refs[i];
        const min_cx = prev.label_x + prev.w / 2 + 12 + curr.w / 2;
        if (curr.label_x < min_cx) curr.label_x = min_cx;
      }
      const last_ref = placed_refs[placed_refs.length - 1];
      if (last_ref.label_x + last_ref.w / 2 > plot.right - 6) {
        const shift = last_ref.label_x + last_ref.w / 2 - (plot.right - 6);
        last_ref.label_x -= shift;
        for (let i = placed_refs.length - 2; i >= 0; i -= 1) {
          const next = placed_refs[i + 1];
          const curr = placed_refs[i];
          const max_cx = next.label_x - next.w / 2 - 12 - curr.w / 2;
          if (curr.label_x > max_cx) curr.label_x = max_cx;
        }
      }

      const label_top_y = plot.top + 8;
      const label_h = 38;
      ref_label_bottom = label_top_y + label_h;

      for (const item of placed_refs) {
        const color = VISUALIZE_MARKER_COLORS[item.ref.key];
        ctx.strokeStyle = color;
        ctx.lineWidth = item.ref.key === "P50" ? 3 : 2.5;
        ctx.setLineDash([12, 12]);
        ctx.beginPath();
        ctx.moveTo(item.x, ref_label_bottom + 4);
        ctx.lineTo(item.x, plot.bottom);
        ctx.stroke();

        // Compact top label pill
        ctx.setLineDash([]);
        ctx.fillStyle = VISUALIZE_COLORS.panel;
        ctx.fillRect(item.label_x - item.w / 2, label_top_y, item.w, label_h);
        ctx.font = make_font(600, VISUALIZE_FONT_SIZES.meta, "mono");
        ctx.fillStyle = color;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(item.ref.label, item.label_x, label_top_y + label_h / 2);
      }

      ctx.restore();
    }
  }

  // 5. Prominent MODE peak callout badge (frames 38–55)
  if (pmf_model.mode_bin) {
    const mode_opacity = segment_progress(
      progress.frame_progress,
      38,
      55,
      ease_out_quad,
    );
    draw_mode_callout(
      ctx,
      pmf_model.mode_bin,
      pmf_model.y_axis_max,
      plot,
      mode_opacity,
      ref_label_bottom,
    );
  }

  return pmf_model;
}

/**
 * Draws the slim right sidebar for the PMF full scene:
 * MODE (peak + share), IQR (P25–P75 + span), MEAN / P50 skew comparison,
 * and binning/truncation metadata.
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
  const unit_suffix = data.result_item_unit ? ` ${data.result_item_unit}` : "";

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
      "分布形态",
      VISUALIZE_COLORS.section_accent,
      sidebar_rect.x,
      heading_y + SCENE_GEOMETRY.stat_heading_h / 2,
    );
    ctx.restore();
    if (unit_rect) {
      draw_unit_slot(
        ctx,
        data.result_item_unit,
        unit_rect,
        heading_anim.opacity,
        hidden_fields,
      );
    }
  }

  const footer_h = 180;
  const cards_top = heading_y + SCENE_GEOMETRY.stat_heading_h + 12;
  const cards_h = sidebar_rect.y + sidebar_rect.height - cards_top - footer_h;
  const block_h = cards_h / 3;

  // --- Block 1: MODE (Peak draw / interval + share %) ---
  const mode_anim = progress.stat_content(1);
  if (mode_anim.opacity > 0) {
    const row_y = cards_top;
    ctx.save();
    ctx.globalAlpha *= mode_anim.opacity;
    ctx.translate(mode_anim.translate_x, 0);

    ctx.fillStyle = VISUALIZE_COLORS.hairline;
    ctx.fillRect(sidebar_rect.x, row_y + block_h - 2, sidebar_rect.width, 2);

    ctx.font = make_font(600, VISUALIZE_FONT_SIZES.body, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.rarity_gold;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const title_y = row_y + 72;
    ctx.fillText("MODE", sidebar_rect.x, title_y);
    const label_w = ctx.measureText("MODE").width;

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.fillText(
      pmf_model.mode === "discrete" ? "众数峰值" : "峰值区间",
      sidebar_rect.x + label_w + 16,
      title_y,
    );

    const mode_bin = pmf_model.mode_bin;
    if (mode_bin) {
      ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
      const desired_unit_w = unit_suffix
        ? Math.min(
            sidebar_rect.width * 0.22,
            ctx.measureText(unit_suffix).width,
          )
        : 0;
      const max_val_w =
        sidebar_rect.width - (desired_unit_w > 0 ? desired_unit_w + 8 : 0);
      const val_size = fit_interval_font_size(
        ctx,
        mode_bin.start,
        mode_bin.end,
        112,
        max_val_w,
        (sz) => make_font(600, sz, "mono"),
        16,
      );
      const val_y = row_y + block_h * 0.58 + val_size * 0.28;
      ctx.font = make_font(600, val_size, "mono");
      ctx.fillStyle = VISUALIZE_COLORS.rarity_gold;
      const drawn_w = draw_grouped_interval(
        ctx,
        mode_bin.start,
        mode_bin.end,
        sidebar_rect.x,
        val_y,
        val_size,
        "left",
      );
      if (unit_suffix) {
        const ux = sidebar_rect.x + drawn_w + 8;
        const avail_u = sidebar_rect.x + sidebar_rect.width - ux;
        if (avail_u > 0) {
          ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
          ctx.fillStyle = VISUALIZE_COLORS.text_muted;
          ctx.fillText(fit_text_ellipsis(ctx, unit_suffix, avail_u), ux, val_y);
        }
      }

      // Share % sub-reading
      const sub_y = row_y + block_h - 42;
      ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
      ctx.fillStyle = VISUALIZE_COLORS.text_faint;
      ctx.textBaseline = "middle";
      const share_label = "峰值占比 ";
      ctx.fillText(share_label, sidebar_rect.x, sub_y);
      const sw = ctx.measureText(share_label).width;

      ctx.font = make_font(600, VISUALIZE_FONT_SIZES.content, "mono");
      ctx.fillStyle = VISUALIZE_COLORS.text_primary;
      ctx.fillText(
        format_rate_percent(mode_bin.probability),
        sidebar_rect.x + sw + 4,
        sub_y,
      );
    }

    ctx.restore();
  }

  // --- Block 2: IQR (P25 – P75 range + span) ---
  const iqr_anim = progress.stat_content(2);
  if (iqr_anim.opacity > 0) {
    const row_y = cards_top + block_h;
    ctx.save();
    ctx.globalAlpha *= iqr_anim.opacity;
    ctx.translate(iqr_anim.translate_x, 0);

    ctx.fillStyle = VISUALIZE_COLORS.hairline;
    ctx.fillRect(sidebar_rect.x, row_y + block_h - 2, sidebar_rect.width, 2);

    ctx.font = make_font(600, VISUALIZE_FONT_SIZES.body, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.iqr_band_stroke;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const title_y = row_y + 72;
    ctx.fillText("IQR", sidebar_rect.x, title_y);
    const label_w = ctx.measureText("IQR").width;

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.fillText(
      "中间 50% 区间 (P25–P75)",
      sidebar_rect.x + label_w + 16,
      title_y,
    );

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
    const desired_unit_w = unit_suffix
      ? Math.min(sidebar_rect.width * 0.22, ctx.measureText(unit_suffix).width)
      : 0;
    const max_val_w =
      sidebar_rect.width - (desired_unit_w > 0 ? desired_unit_w + 8 : 0);
    const val_size = fit_interval_font_size(
      ctx,
      pmf_model.iqr.p25,
      pmf_model.iqr.p75,
      92,
      max_val_w,
      (sz) => make_font(600, sz, "mono"),
      16,
    );
    const val_y = row_y + block_h * 0.58 + val_size * 0.28;
    ctx.font = make_font(600, val_size, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_primary;
    const drawn_w = draw_grouped_interval(
      ctx,
      pmf_model.iqr.p25,
      pmf_model.iqr.p75,
      sidebar_rect.x,
      val_y,
      val_size,
      "left",
    );
    if (unit_suffix) {
      const ux = sidebar_rect.x + drawn_w + 8;
      const avail_u = sidebar_rect.x + sidebar_rect.width - ux;
      if (avail_u > 0) {
        ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
        ctx.fillStyle = VISUALIZE_COLORS.text_muted;
        ctx.fillText(fit_text_ellipsis(ctx, unit_suffix, avail_u), ux, val_y);
      }
    }

    // Span sub-reading (fit into remaining sidebar width so 20-digit u64::MAX never overflows)
    const sub_y = row_y + block_h - 42;
    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.textBaseline = "middle";
    const span_prefix = "四分位跨度 ";
    ctx.fillText(span_prefix, sidebar_rect.x, sub_y);
    const spw = ctx.measureText(span_prefix).width;

    const span_text = pmf_model.iqr.span.toString();
    const desired_span_unit_w = unit_suffix
      ? Math.min(sidebar_rect.width * 0.16, ctx.measureText(unit_suffix).width)
      : 0;
    const max_span_num_w = Math.max(
      80,
      sidebar_rect.width -
        spw -
        4 -
        (desired_span_unit_w > 0 ? desired_span_unit_w + 4 : 0),
    );
    const span_font_size = fit_number_font_size(
      ctx,
      span_text,
      VISUALIZE_FONT_SIZES.content,
      max_span_num_w,
      (sz) => make_font(600, sz, "mono"),
      18,
    );

    ctx.font = make_font(600, span_font_size, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.iqr_band_stroke;
    const span_num_w = draw_grouped_number(
      ctx,
      span_text,
      sidebar_rect.x + spw + 4,
      sub_y,
      span_font_size,
      "left",
    );
    if (unit_suffix) {
      const ux = sidebar_rect.x + spw + 4 + span_num_w + 4;
      const avail_u = sidebar_rect.x + sidebar_rect.width - ux;
      if (avail_u > 0) {
        ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
        ctx.fillStyle = VISUALIZE_COLORS.text_muted;
        ctx.fillText(fit_text_ellipsis(ctx, unit_suffix, avail_u), ux, sub_y);
      }
    }

    ctx.restore();
  }

  // --- Block 3: MEAN / P50 Skew Comparison ---
  const skew_anim = progress.stat_content(3);
  if (skew_anim.opacity > 0) {
    const row_y = cards_top + block_h * 2;
    ctx.save();
    ctx.globalAlpha *= skew_anim.opacity;
    ctx.translate(skew_anim.translate_x, 0);

    ctx.fillStyle = VISUALIZE_COLORS.hairline;
    ctx.fillRect(sidebar_rect.x, row_y + block_h - 2, sidebar_rect.width, 2);

    ctx.font = make_font(600, VISUALIZE_FONT_SIZES.body, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.rarity_purple;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const title_y = row_y + 72;
    ctx.fillText("MEAN / P50", sidebar_rect.x, title_y);
    const label_w = ctx.measureText("MEAN / P50").width;

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.fillText("偏态对照", sidebar_rect.x + label_w + 16, title_y);

    const mean_stat = data.statistic.MEAN;
    const p50_stat = data.statistic.P50;
    const half_w = (sidebar_rect.width - 28) / 2;

    const pairs = [
      {
        label: "MEAN",
        reading: mean_stat,
        color: VISUALIZE_MARKER_COLORS.MEAN,
        x: sidebar_rect.x,
      },
      {
        label: "P50",
        reading: p50_stat,
        color: VISUALIZE_MARKER_COLORS.P50,
        x: sidebar_rect.x + half_w + 28,
      },
    ] as const;

    const sub_label_y = row_y + 132;
    const num_baseline = row_y + block_h * 0.65 + 24;
    for (const pair of pairs) {
      ctx.font = make_font(600, VISUALIZE_FONT_SIZES.meta, "mono");
      ctx.fillStyle = pair.color;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(pair.label, pair.x, sub_label_y);

      const sz = fit_number_font_size(
        ctx,
        pair.reading.text,
        74,
        half_w,
        (s) => make_font(600, s, "mono"),
        18,
      );
      ctx.font = make_font(600, sz, "mono");
      ctx.fillStyle = pair.color;
      ctx.textBaseline = "alphabetic";
      draw_grouped_number(
        ctx,
        pair.reading.text,
        pair.x,
        num_baseline,
        sz,
        "left",
      );
    }

    const skew_desc =
      mean_stat.value > p50_stat.value
        ? "MEAN > P50 · 右偏长尾分布"
        : mean_stat.value < p50_stat.value
          ? "MEAN < P50 · 左偏高集中"
          : "MEAN = P50 · 近似对称分布";

    const sub_y = row_y + block_h - 42;
    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    ctx.textBaseline = "middle";
    ctx.fillText(
      fit_text_ellipsis(ctx, skew_desc, sidebar_rect.width),
      sidebar_rect.x,
      sub_y,
    );

    ctx.restore();
  }

  // --- Bottom Binning & Truncation Note ---
  const foot_anim = progress.stat_content(4);
  if (foot_anim.opacity > 0) {
    const foot_y = sidebar_rect.y + sidebar_rect.height - footer_h + 24;
    ctx.save();
    ctx.globalAlpha *= foot_anim.opacity;
    ctx.translate(foot_anim.translate_x, 0);

    const line1 =
      pmf_model.mode === "discrete"
        ? pmf_model.effective_bin_width > 1n
          ? `分箱口径：精确离散（步长 ${pmf_model.effective_bin_width.toString()}）`
          : "分箱口径：精确离散（单点统计）"
        : `分箱口径：等宽直方图（箱宽 ${pmf_model.effective_bin_width.toString()}）`;
    const line2 = pmf_model.is_truncated
      ? `截断范围：至 ${format_x_range_label(pmf_model.x_range)} · 尾外 ${format_tail_percent(pmf_model.tail_ratio)}（未重归一化）`
      : `完整范围：覆盖 100% 观测样本（${pmf_model.bars.length} 个柱体）`;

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
