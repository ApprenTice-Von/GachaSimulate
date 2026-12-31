import type { FadeProgress, MetricProgress } from "../animation/progress";
import type { TerminationReason } from "../types/analysis";
import type { ChartXRange, DisplayField } from "../types/display_config";
import { draw_recessed_well, draw_slab_panel } from "./geometry_3d";
import type { ChartPlotBox, Rect } from "./layout";
import {
  draw_grouped_interval,
  draw_grouped_number,
  fit_interval_font_size,
  fit_text_ellipsis,
  measure_grouped_interval_width,
} from "./text";
import {
  make_font,
  type Canvas2DContext,
  type VisualizePalette,
} from "./theme";
import type { PositionedAxisTick } from "./ticks";

export {
  draw_grouped_interval,
  fit_interval_font_size,
  measure_grouped_interval_width,
};

export interface HeaderStatusPill {
  readonly text: string;
  readonly color: string;
  readonly bg: string;
}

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
  if (pct < 10) return `${Number(pct.toFixed(2))}%`;
  return `${Number(pct.toFixed(1))}%`;
}

/**
 * Formats a non-negative coefficient of variation (`σ / μ`) as a percentage
 * without clamping at 100% (heavy-tailed distributions can legitimately exceed 100%).
 */
export function format_cv_percent(cv: number): string {
  if (!Number.isFinite(cv) || cv <= 0) return "0%";
  const pct = cv * 100;
  if (pct < 0.01) return "< 0.01%";
  if (pct < 10) return `${Number(pct.toFixed(2))}%`;
  if (pct < 1000) return `${Number(pct.toFixed(1))}%`;
  return `${Math.round(pct)}%`;
}

/**
 * Formats population standard deviation (`σ`) cleanly:
 * - `0` when zero
 * - canonical integer string (eligible for thin-gap 3-digit grouping, zero
 *   scientific notation) when `>= 10_000`
 * - 1–2 concise decimal places for smaller non-integer values
 */
export function format_std_dev(std_dev: number): string {
  if (!Number.isFinite(std_dev) || std_dev <= 0) return "0";
  if (std_dev >= 10_000) {
    return BigInt(Math.round(std_dev)).toString();
  }
  if (std_dev >= 10) {
    return std_dev.toFixed(1).replace(/\.0$/, "");
  }
  if (std_dev >= 1) {
    return std_dev.toFixed(2).replace(/\.?0+$/, "");
  }
  if (std_dev < 0.01) {
    return "< 0.01";
  }
  return std_dev.toFixed(2).replace(/\.?0+$/, "");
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
 * Draws the precision neutral vertical bar (with subtle top catch-light cap) +
 * Medium section heading.
 */
export function draw_section_heading(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  title: string,
  x: number,
  center_y: number,
  size = 42,
): void {
  const bh = Math.round(size * 0.66);
  const top_y = center_y - bh / 2;
  ctx.fillStyle = palette.colors.section_bar;
  ctx.fillRect(x, top_y, 4.5, bh);
  ctx.fillStyle = palette.colors.corner;
  ctx.fillRect(x, top_y, 4.5, 3);

  ctx.font = make_font(500, size, "ui");
  ctx.fillStyle = palette.colors.text_primary;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(title, x + 18, center_y);
}

/**
 * Draws the animated 2.5D chart slab shell (single outline, extruded bottom
 * and right thickness polygons, precision 4-corner registration ticks; zero gradients).
 */
export function draw_chart_shell(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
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
  draw_slab_panel(ctx, palette, x, y, width, height, {
    corners: true,
    bottom_thick: 8,
    right_thick: 4,
  });
  ctx.restore();
}

/**
 * Draws the chart slab header row: left neutral architectural bar + title,
 * optional right-side framed status pill(s), right-aligned subtitle, and 1.5px
 * bottom hairline with subtle left registration tick at `origin_y + 108`.
 */
export function draw_chart_header(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  origin_x: number,
  origin_y: number,
  width: number,
  title: string,
  subtitle: string,
  pill?: HeaderStatusPill | readonly HeaderStatusPill[],
): void {
  const T = palette.colors;
  const cy = origin_y + 62;
  draw_section_heading(ctx, palette, title, origin_x + 48, cy, 42);
  ctx.font = make_font(500, 42, "ui");
  const title_end_x = origin_x + 48 + 18 + ctx.measureText(title).width;

  let right_cursor = origin_x + width - 48;
  const pills: readonly HeaderStatusPill[] =
    pill === undefined
      ? []
      : Array.isArray(pill)
        ? pill
        : [pill as HeaderStatusPill];

  if (pills.length > 0) {
    const pill_gap = 14;
    ctx.font = make_font(500, 30, "ui");
    for (let i = pills.length - 1; i >= 0; i -= 1) {
      const current = pills[i];
      const remaining = i + 1;
      const avail_zone = Math.max(120, right_cursor - title_end_x - 36);
      const max_pill_text_w = Math.max(
        120,
        (avail_zone - pill_gap * (remaining - 1)) / remaining - 42,
      );
      const fitted_pill = fit_text_ellipsis(ctx, current.text, max_pill_text_w);
      const pw = ctx.measureText(fitted_pill).width + 38;
      const ph = 44;
      const px = right_cursor - pw;
      const py = cy - ph / 2;

      ctx.fillStyle = current.bg;
      ctx.fillRect(px, py, pw, ph);

      ctx.save();
      ctx.strokeStyle = current.color;
      ctx.globalAlpha *= 0.38;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([]);
      ctx.strokeRect(px + 0.75, py + 0.75, pw - 1.5, ph - 1.5);
      ctx.restore();

      ctx.fillStyle = current.color;
      ctx.fillRect(px, py, 4, ph);

      ctx.fillStyle = current.color;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(fitted_pill, px + pw / 2 + 2, cy);

      right_cursor = px - (i > 0 ? pill_gap : 26);
    }
  }

  if (subtitle) {
    const avail_sub_w = right_cursor - title_end_x - 24;
    if (avail_sub_w > 60) {
      ctx.font = make_font(400, 32, "ui");
      ctx.fillStyle = T.text_muted;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(
        fit_text_ellipsis(ctx, subtitle, avail_sub_w),
        right_cursor,
        cy,
      );
    }
  }

  ctx.fillStyle = T.hairline;
  ctx.fillRect(origin_x + 48, origin_y + 108, width - 96, 1.5);
}

/**
 * Draws the shared recessed plot well, anchored top-left Y-axis title inside
 * the well, differentiated horizontal/vertical dashed grids, crisp 2.5px axes
 * with origin cross-tick, grouped X ticks, and X-axis title.
 */
export function draw_axes_base(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  plot: ChartPlotBox,
  y_ticks: readonly number[],
  y_max: number,
  y_title: string,
  x_ticks: readonly PositionedAxisTick[],
  x_title: string,
  y_fmt: (value: number) => string,
): void {
  const T = palette.colors;

  draw_recessed_well(
    ctx,
    palette,
    plot.well_x,
    plot.well_y,
    plot.well_width,
    plot.well_height,
  );

  // Top-left Y-axis title cleanly aligned to Y spine inside recessed well
  ctx.font = make_font(500, 30, "ui");
  ctx.fillStyle = T.text_secondary;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(y_title, plot.left, plot.top - 52);

  // Differentiated horizontal (stronger) & vertical (quieter) dashed grids
  ctx.save();
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 10]);
  ctx.strokeStyle = T.grid_h;
  for (const t of y_ticks) {
    if (t === 0) continue;
    const yy = Math.round(plot.bottom - (t / y_max) * plot.height) + 0.5;
    ctx.beginPath();
    ctx.moveTo(plot.left, yy);
    ctx.lineTo(plot.right, yy);
    ctx.stroke();
  }
  ctx.strokeStyle = T.grid_v;
  for (const tick of x_ticks) {
    if (tick.value === 0n) continue;
    const xx = Math.round(plot.left + tick.tick_x) + 0.5;
    ctx.beginPath();
    ctx.moveTo(xx, plot.top);
    ctx.lineTo(xx, plot.bottom);
    ctx.stroke();
  }
  ctx.restore();

  // Crisp 2.5px axes spines with subtle origin cross-extension
  ctx.strokeStyle = T.axis_line;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(plot.left, plot.top);
  ctx.lineTo(plot.left, plot.bottom + 6);
  ctx.moveTo(plot.left - 6, plot.bottom);
  ctx.lineTo(plot.right, plot.bottom);
  ctx.stroke();

  // Y ticks & labels
  ctx.font = make_font(400, 34, "mono");
  ctx.fillStyle = T.text_secondary;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const t of y_ticks) {
    const yy = plot.bottom - (t / y_max) * plot.height;
    ctx.beginPath();
    ctx.moveTo(plot.left - 10, yy);
    ctx.lineTo(plot.left, yy);
    ctx.stroke();
    ctx.fillText(y_fmt(t), plot.left - 22, yy);
  }

  // X ticks & grouped integer labels
  ctx.font = make_font(400, 34, "mono");
  ctx.fillStyle = T.text_secondary;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const tick of x_ticks) {
    const xx = plot.left + tick.tick_x;
    ctx.beginPath();
    ctx.moveTo(xx, plot.bottom);
    ctx.lineTo(xx, plot.bottom + 10);
    ctx.stroke();
    draw_grouped_number(
      ctx,
      tick.label,
      plot.left + tick.label_x,
      plot.bottom + 20,
      34,
      "center",
    );
  }

  // X-axis title
  ctx.font = make_font(500, 34, "ui");
  ctx.fillStyle = T.text_secondary;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText(
    fit_text_ellipsis(ctx, x_title, plot.width),
    plot.left + plot.width / 2,
    plot.bottom + 120,
  );
}

/**
 * Draws the right-aligned unit display inside the editable unit slot when
 * non-empty and not hidden by an active React `<input>` overlay.
 */
export function draw_unit_slot(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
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
  ctx.font = make_font(400, 32, "ui");
  ctx.fillStyle = palette.colors.text_muted;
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

export interface SidebarSlabLayout {
  readonly content_rect: Rect;
  readonly footer_well_rect: Rect;
  readonly footer_inner_rect: Rect;
  readonly tile_rects: readonly [Rect, Rect, Rect];
}

/**
 * Draws the shared right sidebar 2.5D slab shell, heading, optional unit slot,
 * and bottom divider, and returns exact content / 3-tile / footer rects.
 */
export function draw_sidebar_slab_chrome(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  sidebar_rect: Rect,
  title: string,
  unit_text: string,
  unit_rect: Rect | null,
  surface_progress: FadeProgress,
  heading_progress: MetricProgress,
  hidden_fields?: ReadonlySet<DisplayField>,
  footer_h = 210,
): SidebarSlabLayout {
  const { x: sx, y: sy, width: sw, height: sh } = sidebar_rect;

  if (surface_progress.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= surface_progress.opacity;
    ctx.translate(0, surface_progress.translate_y);
    draw_slab_panel(ctx, palette, sx, sy, sw, sh, {
      corners: true,
      bottom_thick: 8,
      right_thick: 4,
    });
    ctx.restore();
  }

  const cy = sy + 62;
  if (heading_progress.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= heading_progress.opacity;
    ctx.translate(heading_progress.translate_x, 0);
    draw_section_heading(ctx, palette, title, sx + 44, cy, 42);
    ctx.fillStyle = palette.colors.hairline;
    ctx.fillRect(sx + 44, sy + 108, sw - 88, 1.5);
    ctx.restore();

    if (unit_rect && unit_text) {
      draw_unit_slot(
        ctx,
        palette,
        unit_text,
        unit_rect,
        heading_progress.opacity,
        hidden_fields,
      );
    }
  }

  const inner_x = sx + 44;
  const inner_w = sw - 88;
  const content_top = sy + 142;
  const footer_y = sy + sh - 36 - footer_h;
  const content_h = Math.max(300, footer_y - content_top - 30);

  const gap = 30;
  const h1 = Math.round((content_h - gap * 2) * 0.36);
  const h2 = Math.round((content_h - gap * 2 - h1) / 2);
  const h3 = content_h - gap * 2 - h1 - h2;

  const tile_rects: readonly [Rect, Rect, Rect] = [
    { x: inner_x, y: content_top, width: inner_w, height: h1 },
    { x: inner_x, y: content_top + h1 + gap, width: inner_w, height: h2 },
    {
      x: inner_x,
      y: content_top + h1 + h2 + gap * 2,
      width: inner_w,
      height: h3,
    },
  ];

  return {
    content_rect: {
      x: inner_x,
      y: content_top,
      width: inner_w,
      height: content_h,
    },
    footer_well_rect: {
      x: inner_x,
      y: footer_y,
      width: inner_w,
      height: footer_h,
    },
    footer_inner_rect: {
      x: inner_x + 30,
      y: footer_y,
      width: inner_w - 60,
      height: footer_h,
    },
    tile_rects,
  };
}

export interface TerminationBarOptions {
  readonly bar_height?: number;
  readonly heading_font_size?: number;
  readonly legend_font_size?: number;
  readonly legend_pct_size?: number;
  readonly padding_x?: number;
  readonly heading_offset_y?: number;
  readonly bar_offset_y?: number;
  readonly draw_card_frame?: boolean;
}

/**
 * Draws a crisp slanted parallelogram legend swatch echoing the 2.5D prism
 * bar's chamfer cut angle.
 */
function draw_slanted_swatch(
  ctx: Canvas2DContext,
  x: number,
  cy: number,
  w: number,
  h: number,
  color: string,
  highlight_alpha: number,
): void {
  const top = cy - h / 2;
  const bot = cy + h / 2;
  const skew = 4;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x + skew, top);
  ctx.lineTo(x + w + skew, top);
  ctx.lineTo(x + w, bot);
  ctx.lineTo(x, bot);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();

  ctx.clip();
  ctx.fillStyle = `rgba(255, 255, 255, ${highlight_alpha})`;
  ctx.fillRect(x, top, w + skew, 3);
  ctx.restore();
}

/**
 * Draws the slanted 2.5D prism PK bar inside a recessed track well plus an
 * even-column (or clean multi-row wrapped) slanted-swatch legend for
 * `termination_reason`. Shared by Summary full scene and 2800x1400 preview.
 */
export function draw_termination_pk_bar(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  region: Rect,
  termination_reason: readonly TerminationReason[],
  options: TerminationBarOptions = {},
): void {
  const T = palette.colors;
  const is_dark = palette.name === "dark";
  const bar_h = options.bar_height ?? 78;
  const heading_font_size = options.heading_font_size ?? 40;
  const legend_font_size = options.legend_font_size ?? 34;
  const legend_pct_size = options.legend_pct_size ?? 38;
  const pad_x = options.padding_x ?? 52;
  const heading_offset_y = options.heading_offset_y ?? 52;
  const bar_offset_y = options.bar_offset_y ?? 114;

  if (options.draw_card_frame) {
    draw_slab_panel(
      ctx,
      palette,
      region.x,
      region.y,
      region.width,
      region.height,
      {
        bottom_thick: 8,
        right_thick: 4,
      },
    );
  }

  const inner_x = region.x + pad_x;
  const inner_w = Math.max(0, region.width - pad_x * 2);
  const heading_cy = region.y + heading_offset_y;

  draw_section_heading(
    ctx,
    palette,
    "达成路径分布",
    inner_x,
    heading_cy,
    heading_font_size,
  );

  ctx.font = make_font(400, Math.max(26, heading_font_size - 8), "ui");
  ctx.fillStyle = T.text_muted;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(
    `${termination_reason.length} 条达成路径`,
    inner_x + inner_w,
    heading_cy,
  );

  // Recessed track well behind beveled slanted prism segments
  const bar_y = region.y + bar_offset_y;
  draw_recessed_well(
    ctx,
    palette,
    inner_x - 4,
    bar_y - 4,
    inner_w + 8,
    bar_h + 8,
  );

  const seg_gap = 8;
  const slant = 13;
  const min_slant_w = 64;

  const segments: Array<{
    readonly raw_left: number;
    readonly raw_right: number;
    readonly width: number;
    readonly color: string;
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
      color: T.pk[i % T.pk.length],
    });
  }

  const top_bevel_alpha = is_dark ? 0.22 : 0.28;
  const bot_bevel_alpha = is_dark ? 0.26 : 0.16;
  const half_gap = seg_gap / 2;

  for (let idx = 0; idx < segments.length; idx += 1) {
    const seg = segments[idx];
    const has_left = idx > 0;
    const has_right = idx < segments.length - 1;
    const sl =
      has_left &&
      seg.width > min_slant_w &&
      segments[idx - 1].width > min_slant_w
        ? slant
        : 0;
    const sr =
      has_right &&
      seg.width > min_slant_w &&
      segments[idx + 1].width > min_slant_w
        ? slant
        : 0;

    const hl = has_left ? half_gap : 0;
    const hr = has_right ? half_gap : 0;
    const left_top = seg.raw_left + hl + sl;
    const right_top = seg.raw_right - hr + sr;
    const right_bot = seg.raw_right - hr - sr;
    const left_bot = seg.raw_left + hl - sl;

    if (right_top <= left_top && right_bot <= left_bot) continue;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(left_top, bar_y);
    ctx.lineTo(right_top, bar_y);
    ctx.lineTo(right_bot, bar_y + bar_h);
    ctx.lineTo(left_bot, bar_y + bar_h);
    ctx.closePath();
    ctx.fillStyle = seg.color;
    ctx.fill();

    // Calibrated 2.5D top catch-light rim, grounded bottom lip & crisp leading chamfer edge
    ctx.clip();
    const min_x = Math.min(left_top, left_bot);
    const max_x = Math.max(right_top, right_bot);
    ctx.fillStyle = `rgba(255, 255, 255, ${top_bevel_alpha})`;
    ctx.fillRect(min_x, bar_y, max_x - min_x, 3.5);
    ctx.fillStyle = `rgba(0, 0, 0, ${bot_bevel_alpha})`;
    ctx.fillRect(min_x, bar_y + bar_h - 5.5, max_x - min_x, 5.5);
    ctx.strokeStyle = `rgba(255, 255, 255, ${is_dark ? 0.16 : 0.22})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left_top, bar_y);
    ctx.lineTo(left_bot, bar_y + bar_h);
    ctx.stroke();
    ctx.restore();
  }

  // Legend: balanced even-column layout for <= 4 paths when labels fit; auto-wrap otherwise
  if (termination_reason.length === 0) return;
  const legend_top = bar_y + bar_h;
  const legend_bottom = region.y + region.height;
  const legend_cy = legend_top + Math.round((legend_bottom - legend_top) / 2);
  const swatch_w = Math.round(legend_font_size * 0.64);
  const swatch_h = Math.round(legend_font_size * 0.68);

  let use_even_cols = termination_reason.length <= 4;
  if (use_even_cols) {
    const col_w = inner_w / termination_reason.length;
    for (const item of termination_reason) {
      ctx.font = make_font(500, legend_font_size, "ui");
      const rw = ctx.measureText(item.reason).width;
      ctx.font = make_font(600, legend_pct_size, "mono");
      const pw = ctx.measureText(`${item.proportion}%`).width;
      if (swatch_w + 4 + 14 + rw + 18 + pw + 32 > col_w) {
        use_even_cols = false;
        break;
      }
    }
  }

  if (use_even_cols) {
    const col_w = inner_w / termination_reason.length;
    for (let i = 0; i < termination_reason.length; i += 1) {
      const item = termination_reason[i];
      const col_x = inner_x + i * col_w;
      const lx = i === 0 ? col_x : col_x + 28;
      if (i > 0) {
        ctx.fillStyle = T.hairline;
        ctx.fillRect(col_x, legend_cy - 20, 1.5, 40);
      }
      draw_slanted_swatch(
        ctx,
        lx,
        legend_cy,
        swatch_w,
        swatch_h,
        T.pk[i % T.pk.length],
        top_bevel_alpha,
      );

      ctx.font = make_font(500, legend_font_size, "ui");
      ctx.fillStyle = T.text_secondary;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(item.reason, lx + swatch_w + 18, legend_cy);
      const rw = ctx.measureText(item.reason).width;

      ctx.font = make_font(600, legend_pct_size, "mono");
      ctx.fillStyle = T.text_primary;
      ctx.fillText(
        `${item.proportion}%`,
        lx + swatch_w + 18 + rw + 18,
        legend_cy,
      );
    }
    return;
  }

  // Wrapped flow legend for 5+ paths or wide labels
  const row_font = Math.min(legend_font_size, 32);
  const pct_font = Math.min(legend_pct_size, 34);
  const sw_small = Math.round(row_font * 0.6);
  const max_x = inner_x + inner_w;
  const max_y = legend_bottom - 14;
  const line_step = row_font + 14;
  let cursor_x = inner_x;
  let cursor_y = legend_top + 24 + row_font / 2;

  for (let i = 0; i < termination_reason.length; i += 1) {
    if (cursor_y + row_font / 2 > max_y) break;
    const item = termination_reason[i];
    const pct_text = `${item.proportion}%`;
    ctx.font = make_font(600, pct_font, "mono");
    const pct_w = ctx.measureText(pct_text).width;
    ctx.font = make_font(500, row_font, "ui");
    const max_name_w = Math.max(80, inner_w - sw_small - 18 - 16 - pct_w);
    const fitted_name = fit_text_ellipsis(ctx, item.reason, max_name_w);
    const name_w = ctx.measureText(fitted_name).width;
    const item_w = sw_small + 18 + name_w + 14 + pct_w;

    if (cursor_x > inner_x && cursor_x + item_w > max_x) {
      cursor_x = inner_x;
      cursor_y += line_step;
      if (cursor_y + row_font / 2 > max_y) break;
    }

    draw_slanted_swatch(
      ctx,
      cursor_x,
      cursor_y,
      sw_small,
      sw_small,
      T.pk[i % T.pk.length],
      top_bevel_alpha,
    );

    ctx.font = make_font(500, row_font, "ui");
    ctx.fillStyle = T.text_secondary;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(fitted_name, cursor_x + sw_small + 18, cursor_y);

    ctx.font = make_font(600, pct_font, "mono");
    ctx.fillStyle = T.text_primary;
    ctx.fillText(pct_text, cursor_x + sw_small + 18 + name_w + 14, cursor_y);

    cursor_x += item_w + 38;
  }
}
