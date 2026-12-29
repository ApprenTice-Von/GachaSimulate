import type { FadeProgress } from "../animation/progress";
import type { TerminationReason } from "../types/analysis";
import type { ChartXRange, DisplayField } from "../types/display_config";
import type { ChartPlotBox, Rect } from "./layout";
import {
  draw_grouped_number,
  fit_text_ellipsis,
  measure_grouped_number_width,
} from "./text";
import {
  make_font,
  VISUALIZE_COLORS,
  VISUALIZE_FONT_SIZES,
  type Canvas2DContext,
} from "./theme";
import type { PositionedAxisTick } from "./ticks";

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function format_x_range_label(x_range: ChartXRange): string {
  if (x_range === "p995") return "P99.5";
  if (x_range === "p99") return "P99";
  return "全部";
}

/**
 * Formats a probability or rate in `[0, 1]` as a clean ungrouped percentage string.
 */
export function format_rate_percent(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0%";
  if (ratio >= 1) return "100%";
  const pct = ratio * 100;
  if (pct < 0.01) return "< 0.01%";
  if (pct < 1) return `${Number(pct.toFixed(2))}%`;
  if (pct < 10) return `${Number(pct.toFixed(2))}%`;
  return `${Number(pct.toFixed(1))}%`;
}

/**
 * Formats a clipped tail share in `[0, 1]` cleanly for plot headers and badges.
 */
export function format_tail_percent(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0%";
  const pct = ratio * 100;
  if (pct < 0.01) return "< 0.01%";
  if (pct < 0.1) return `${Number(pct.toFixed(2))}%`;
  return `${Number(pct.toFixed(1))}%`;
}

/**
 * Formats a Y-axis percentage tick cleanly without floating-point representation noise.
 */
export function format_axis_percent(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0%";
  const pct = ratio * 100;
  if (Math.abs(pct - Math.round(pct)) < 1e-6) {
    return `${Math.round(pct)}%`;
  }
  return `${Number(pct.toPrecision(4))}%`;
}

/**
 * Produces 4–6 clean percentage ticks spanning `[0, y_axis_max]`.
 */
export function compute_percentage_y_ticks(y_axis_max: number): number[] {
  if (!Number.isFinite(y_axis_max) || y_axis_max <= 0) {
    return [0, 0.25, 0.5, 0.75, 1];
  }
  const exp = Math.floor(Math.log10(y_axis_max));
  const base = 10 ** exp;
  const mantissa = y_axis_max / base;

  let steps = 4;
  if (
    Math.abs(mantissa - 1.5) < 0.02 ||
    Math.abs(mantissa - 3) < 0.02 ||
    Math.abs(mantissa - 6) < 0.02 ||
    Math.abs(mantissa - 7.5) < 0.02
  ) {
    steps = 3;
  } else if (Math.abs(mantissa - 2.5) < 0.02 || Math.abs(mantissa - 5) < 0.02) {
    steps = 5;
  }

  const ticks: number[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const val = i === steps ? y_axis_max : (y_axis_max * i) / steps;
    ticks.push(val);
  }
  return ticks;
}

/**
 * Measures the rendered horizontal width of a single integer (`start === end`)
 * or integer interval (`start–end`) using thin-gap 3-digit grouping on endpoints.
 */
export function measure_grouped_interval_width(
  ctx: Pick<Canvas2DContext, "measureText">,
  start: bigint,
  end: bigint,
  font_size: number,
): number {
  const start_text = start.toString();
  if (start === end) {
    return measure_grouped_number_width(ctx, start_text, font_size);
  }
  const end_text = end.toString();
  return (
    measure_grouped_number_width(ctx, start_text, font_size) +
    ctx.measureText("–").width +
    measure_grouped_number_width(ctx, end_text, font_size)
  );
}

/**
 * Computes a shrunk font size for a single grouped integer or grouped interval
 * (`start–end`) so extreme BigInt ranges (up to u64::MAX) never overflow.
 */
export function fit_interval_font_size(
  ctx: Pick<Canvas2DContext, "font" | "measureText">,
  start: bigint,
  end: bigint,
  base_size: number,
  max_width: number,
  build_font: (size: number) => string,
  min_size = 24,
): number {
  if (max_width <= 0) return base_size;
  ctx.font = build_font(base_size);
  const measured = measure_grouped_interval_width(ctx, start, end, base_size);
  if (measured <= max_width || measured <= 0) {
    return base_size;
  }
  const scaled = Math.floor((base_size * max_width) / measured);
  let candidate = Math.max(min_size, Math.min(base_size, scaled));
  ctx.font = build_font(candidate);
  while (
    candidate > min_size &&
    measure_grouped_interval_width(ctx, start, end, candidate) > max_width
  ) {
    candidate -= 1;
    ctx.font = build_font(candidate);
  }
  return candidate;
}

/**
 * Draws a single integer or integer interval (`start–end`) using thin-gap
 * 3-digit grouping on each endpoint. Returns the rendered horizontal width.
 */
export function draw_grouped_interval(
  ctx: Pick<Canvas2DContext, "fillText" | "measureText" | "textAlign">,
  start: bigint,
  end: bigint,
  x: number,
  y: number,
  font_size: number,
  align: "left" | "center" | "right" = "left",
): number {
  const start_text = start.toString();
  if (start === end) {
    return draw_grouped_number(ctx, start_text, x, y, font_size, align);
  }
  const end_text = end.toString();
  const start_w = measure_grouped_number_width(ctx, start_text, font_size);
  const sep = "–";
  const sep_w = ctx.measureText(sep).width;
  const end_w = measure_grouped_number_width(ctx, end_text, font_size);
  const total_w = start_w + sep_w + end_w;

  let cursor_x = x;
  if (align === "center") {
    cursor_x = x - total_w / 2;
  } else if (align === "right") {
    cursor_x = x - total_w;
  }

  const prev_align = ctx.textAlign;
  ctx.textAlign = "left";
  draw_grouped_number(ctx, start_text, cursor_x, y, font_size, "left");
  ctx.fillText(sep, cursor_x + start_w, y);
  draw_grouped_number(
    ctx,
    end_text,
    cursor_x + start_w + sep_w,
    y,
    font_size,
    "left",
  );
  ctx.textAlign = prev_align;
  return total_w;
}

export function draw_section_label(
  ctx: Canvas2DContext,
  title: string,
  accent: string,
  x: number,
  center_y: number,
  font_size: number = VISUALIZE_FONT_SIZES.body,
): void {
  const bar_h = Math.round(font_size * 0.67);
  ctx.fillStyle = accent;
  ctx.fillRect(x, center_y - bar_h / 2, 8, bar_h);
  ctx.font = make_font(500, font_size, "ui");
  ctx.fillStyle = VISUALIZE_COLORS.text_primary;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(title, x + 8 + 16, center_y);
}

export function draw_corner_brackets(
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

/**
 * Draws the shared flat chart shell with inward 2px hairline border and dual-line
 * card corner brackets. Uses ONLY flat solid fills (zero gradients) to eliminate
 * 8-bit H.264 banding.
 */
export function draw_chart_shell(
  ctx: Canvas2DContext,
  x: number,
  y: number,
  width: number,
  height: number,
  shell_progress: FadeProgress,
): void {
  if (shell_progress.opacity <= 0) return;
  ctx.save();
  ctx.globalAlpha *= shell_progress.opacity;
  ctx.translate(0, shell_progress.translate_y);

  // Flat solid surface fill (no gradient)
  ctx.fillStyle = VISUALIZE_COLORS.panel;
  ctx.fillRect(x, y, width, height);

  // Inward 2px border
  ctx.strokeStyle = VISUALIZE_COLORS.cdf_border;
  ctx.lineWidth = 2;
  ctx.strokeRect(x + 1, y + 1, width - 2, height - 2);

  // Dual-line card corners (outer 64x48, inner 36x24 @ 0.65 opacity)
  draw_corner_brackets(
    ctx,
    x,
    y,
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
    x,
    y,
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

/**
 * Draws the standard chart frame header row: left accent bar + title, right
 * aligned subtitle/badge with safe horizontal ellipsis truncation.
 */
export function draw_chart_frame_header(
  ctx: Canvas2DContext,
  origin_x: number,
  origin_y: number,
  width: number,
  title: string,
  subtitle: string,
  highlight_badge?: string,
): void {
  const label_y = origin_y + 32;
  const center_y = label_y + 20;

  ctx.fillStyle = VISUALIZE_COLORS.section_accent;
  ctx.fillRect(origin_x + 48, label_y + 6, 8, 28);

  ctx.font = make_font(500, VISUALIZE_FONT_SIZES.body, "ui");
  ctx.fillStyle = VISUALIZE_COLORS.text_primary;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(title, origin_x + 48 + 8 + 16, center_y);
  const title_end_x = origin_x + 72 + ctx.measureText(title).width;

  let right_cursor = origin_x + width - 48;
  const max_right_section_w = Math.max(200, right_cursor - title_end_x - 36);

  if (highlight_badge) {
    ctx.font = make_font(500, VISUALIZE_FONT_SIZES.meta, "ui");
    const max_badge_text_w = Math.max(120, max_right_section_w - 40);
    const fitted_badge = fit_text_ellipsis(
      ctx,
      highlight_badge,
      max_badge_text_w,
    );
    const badge_text_w = ctx.measureText(fitted_badge).width;
    const badge_pad_x = 18;
    const badge_w = badge_text_w + badge_pad_x * 2;
    const badge_h = 46;
    const badge_x = right_cursor - badge_w;
    const badge_y = center_y - badge_h / 2;

    ctx.fillStyle = VISUALIZE_COLORS.badge_bg;
    ctx.fillRect(badge_x, badge_y, badge_w, badge_h);
    ctx.strokeStyle = VISUALIZE_COLORS.cdf_frame;
    ctx.lineWidth = 2;
    ctx.strokeRect(badge_x + 1, badge_y + 1, badge_w - 2, badge_h - 2);

    ctx.fillStyle = VISUALIZE_COLORS.text_primary;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(fitted_badge, badge_x + badge_w / 2, center_y);

    right_cursor = badge_x - 20;
  }

  if (subtitle) {
    const avail_sub_w = right_cursor - title_end_x - 24;
    if (avail_sub_w > 60) {
      ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
      ctx.fillStyle = VISUALIZE_COLORS.text_faint;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      const fitted_sub = fit_text_ellipsis(ctx, subtitle, avail_sub_w);
      ctx.fillText(fitted_sub, right_cursor, center_y);
    }
  }
}

/**
 * Draws the shared X-axis ticks (thin-gap grouped integers clamped inside plot)
 * and X-axis title.
 */
export function draw_x_axis_ticks_and_title(
  ctx: Canvas2DContext,
  plot: ChartPlotBox,
  x_ticks: readonly PositionedAxisTick[],
  axis_title: string,
  title_bottom_y: number,
): void {
  ctx.strokeStyle = VISUALIZE_COLORS.hairline_strong;
  ctx.lineWidth = 2;
  ctx.setLineDash([]);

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

  ctx.font = make_font(500, VISUALIZE_FONT_SIZES.heading, "ui");
  ctx.fillStyle = VISUALIZE_COLORS.text_muted;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  const fitted_axis_title = fit_text_ellipsis(ctx, axis_title, plot.width);
  ctx.fillText(fitted_axis_title, plot.left + plot.width / 2, title_bottom_y);
}

/**
 * Draws the right-aligned unit display inside the editable unit slot when
 * non-empty and not hidden by an active React `<input>` overlay.
 */
export function draw_unit_slot(
  ctx: Canvas2DContext,
  unit: string,
  unit_rect: Rect,
  opacity: number,
  hidden_fields?: ReadonlySet<DisplayField>,
): void {
  if (!unit || hidden_fields?.has("result_item_unit") || opacity <= 0) {
    return;
  }
  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
  ctx.fillStyle = VISUALIZE_COLORS.text_muted;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const text = fit_text_ellipsis(ctx, `单位：${unit}`, unit_rect.width);
  ctx.fillText(
    text,
    unit_rect.x + unit_rect.width,
    unit_rect.y + unit_rect.height / 2,
  );
  ctx.restore();
}

export interface TerminationBarOptions {
  readonly bar_height?: number;
  readonly heading_font_size?: number;
  readonly legend_font_size?: number;
  readonly padding_x?: number;
  readonly padding_top?: number;
  readonly draw_card_frame?: boolean;
}

/**
 * Draws the slanted segmented PK bar and swatch legend for `termination_reason`
 * inside `region`. Shared by Summary full scene and Summary preview.
 */
export function draw_termination_pk_bar(
  ctx: Canvas2DContext,
  region: Rect,
  termination_reason: readonly TerminationReason[],
  options: TerminationBarOptions = {},
): void {
  const bar_h = options.bar_height ?? 56;
  const heading_font_size =
    options.heading_font_size ?? VISUALIZE_FONT_SIZES.body;
  const legend_font_size =
    options.legend_font_size ?? VISUALIZE_FONT_SIZES.content;
  const pad_x = options.padding_x ?? 40;
  const pad_top = options.padding_top ?? 28;

  if (options.draw_card_frame) {
    ctx.fillStyle = VISUALIZE_COLORS.panel;
    ctx.fillRect(region.x, region.y, region.width, region.height);
    ctx.strokeStyle = VISUALIZE_COLORS.cdf_border;
    ctx.lineWidth = 2;
    ctx.strokeRect(
      region.x + 1,
      region.y + 1,
      region.width - 2,
      region.height - 2,
    );
  }

  const inner_x = region.x + pad_x;
  const inner_w = Math.max(0, region.width - pad_x * 2);
  const heading_cy = region.y + pad_top + heading_font_size / 2;

  draw_section_label(
    ctx,
    "达成路径分布",
    VISUALIZE_COLORS.section_accent,
    inner_x,
    heading_cy,
    heading_font_size,
  );

  // Right-aligned reason count hint
  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
  ctx.fillStyle = VISUALIZE_COLORS.text_faint;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(
    `${termination_reason.length} 条达成路径`,
    inner_x + inner_w,
    heading_cy,
  );

  // PK segmented bar with slanted seams & 6px gap
  const bar_y = region.y + pad_top + heading_font_size + 24;
  const seg_gap = 6;
  const slant_s = 22;
  const min_slant_w = 2 * slant_s + 8;

  ctx.fillStyle = VISUALIZE_COLORS.panel_soft;
  ctx.fillRect(inner_x, bar_y, inner_w, bar_h);

  const segments: Array<{
    raw_left: number;
    raw_right: number;
    width: number;
    color: string;
  }> = [];
  let cumulative = 0;
  for (let i = 0; i < termination_reason.length; i += 1) {
    const item = termination_reason[i];
    const start_pct = cumulative;
    cumulative += item.proportion;
    if (item.proportion <= 0) continue;
    const raw_left = inner_x + (start_pct / 100) * inner_w;
    const raw_right = inner_x + (cumulative / 100) * inner_w;
    segments.push({
      raw_left,
      raw_right,
      width: raw_right - raw_left,
      color:
        VISUALIZE_COLORS.pk_segments[i % VISUALIZE_COLORS.pk_segments.length],
    });
  }

  const half_gap = seg_gap / 2;
  const half_slant = slant_s / 2;
  for (let idx = 0; idx < segments.length; idx += 1) {
    const seg = segments[idx];
    const has_left = idx > 0;
    const has_right = idx < segments.length - 1;
    const slant_left =
      has_left &&
      seg.width >= min_slant_w &&
      segments[idx - 1].width >= min_slant_w
        ? half_slant
        : 0;
    const slant_right =
      has_right &&
      seg.width >= min_slant_w &&
      segments[idx + 1].width >= min_slant_w
        ? half_slant
        : 0;

    const left_top = seg.raw_left + (has_left ? half_gap + slant_left : 0);
    const left_bot = seg.raw_left + (has_left ? half_gap - slant_left : 0);
    const right_top = seg.raw_right - (has_right ? half_gap - slant_right : 0);
    const right_bot = seg.raw_right - (has_right ? half_gap + slant_right : 0);

    if (right_top <= left_top && right_bot <= left_bot) continue;

    ctx.fillStyle = seg.color;
    ctx.beginPath();
    ctx.moveTo(left_top, bar_y);
    ctx.lineTo(right_top, bar_y);
    ctx.lineTo(right_bot, bar_y + bar_h);
    ctx.lineTo(left_bot, bar_y + bar_h);
    ctx.closePath();
    ctx.fill();
  }

  // Swatch legend row(s) clipped cleanly inside the card height
  const legend_y = bar_y + bar_h + 28;
  const max_y = region.y + region.height - 16;
  const max_x = inner_x + inner_w;
  const swatch_size = Math.round(legend_font_size * 0.52);
  let cursor_x = inner_x;
  let cursor_y = legend_y + legend_font_size / 2;
  const line_step = legend_font_size + 14;

  for (let i = 0; i < termination_reason.length; i += 1) {
    if (cursor_y + legend_font_size / 2 > max_y) break;
    const item = termination_reason[i];
    const color =
      VISUALIZE_COLORS.pk_segments[i % VISUALIZE_COLORS.pk_segments.length];
    const pct_text = `${item.proportion}%`;

    ctx.font = make_font(600, legend_font_size, "mono");
    const pct_w = ctx.measureText(pct_text).width;
    ctx.font = make_font(400, legend_font_size, "ui");
    const max_name_w = Math.max(80, inner_w - swatch_size - 16 - 16 - pct_w);
    const fitted_name = fit_text_ellipsis(ctx, item.reason, max_name_w);
    const name_w = ctx.measureText(fitted_name).width;
    const item_w = swatch_size + 14 + name_w + 14 + pct_w;

    if (cursor_x > inner_x && cursor_x + item_w > max_x) {
      cursor_x = inner_x;
      cursor_y += line_step;
      if (cursor_y + legend_font_size / 2 > max_y) break;
    }

    ctx.fillStyle = color;
    ctx.fillRect(
      cursor_x,
      cursor_y - swatch_size / 2,
      swatch_size,
      swatch_size,
    );

    ctx.font = make_font(400, legend_font_size, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(fitted_name, cursor_x + swatch_size + 14, cursor_y);

    ctx.font = make_font(600, legend_font_size, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_primary;
    ctx.fillText(pct_text, cursor_x + swatch_size + 14 + name_w + 14, cursor_y);

    cursor_x += item_w + 40;
  }
}
