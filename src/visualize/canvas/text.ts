import type { Canvas2DContext, Canvas2DTextMetrics } from "./theme";

/** Horizontal gap between 3-digit integer groups, expressed in em of current font size. */
export const NUMBER_GROUP_GAP_EM = 0.22;

/** Minimum digit count to enable 3-digit thin-gap grouping (4-digit integers stay compact). */
export const NUMBER_GROUP_MIN_DIGITS = 5;

/**
 * Splits a canonical unsigned integer string with >= 5 digits into 3-digit groups
 * from right to left (e.g. "1000000" -> ["1", "000", "000"]). Shorter or non-integer
 * strings are returned as a single unsplit element.
 */
export function split_integer_groups(text: string): readonly string[] {
  if (text.length < NUMBER_GROUP_MIN_DIGITS || !/^\d+$/.test(text)) {
    return [text];
  }
  const first_len = text.length % 3 || 3;
  const groups: string[] = [text.slice(0, first_len)];
  for (let i = first_len; i < text.length; i += 3) {
    groups.push(text.slice(i, i + 3));
  }
  return groups;
}

/**
 * Measures the rendered horizontal width of an integer using 3-digit thin-gap
 * pixel spacing (`font_size * NUMBER_GROUP_GAP_EM` between groups).
 */
export function measure_grouped_number_width(
  ctx: Pick<Canvas2DContext, "measureText">,
  text: string,
  font_size: number,
): number {
  const groups = split_integer_groups(text);
  if (groups.length <= 1) {
    return ctx.measureText(text).width;
  }
  const gap = font_size * NUMBER_GROUP_GAP_EM;
  let total = gap * (groups.length - 1);
  for (const group of groups) {
    total += ctx.measureText(group).width;
  }
  return total;
}

/**
 * Draws a canonical integer string onto Canvas 2D with pixel-level thin-gap
 * grouping instead of punctuation, avoiding full-width monospace commas.
 * Returns the exact rendered horizontal width in design pixels.
 */
export function draw_grouped_number(
  ctx: Pick<Canvas2DContext, "fillText" | "measureText" | "textAlign">,
  text: string,
  x: number,
  y: number,
  font_size: number,
  align: "left" | "center" | "right" = "left",
): number {
  const groups = split_integer_groups(text);
  const prev_align = ctx.textAlign;
  if (groups.length <= 1) {
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
    ctx.textAlign = prev_align;
    return ctx.measureText(text).width;
  }
  const gap = font_size * NUMBER_GROUP_GAP_EM;
  const widths = groups.map((group) => ctx.measureText(group).width);
  let total = gap * (groups.length - 1);
  for (const w of widths) {
    total += w;
  }
  let cursor_x = x;
  if (align === "center") {
    cursor_x = x - total / 2;
  } else if (align === "right") {
    cursor_x = x - total;
  }
  ctx.textAlign = "left";
  for (let i = 0; i < groups.length; i += 1) {
    ctx.fillText(groups[i], cursor_x, y);
    cursor_x += widths[i] + gap;
  }
  ctx.textAlign = prev_align;
  return total;
}

export interface MeasuredTextBox {
  readonly width: number;
  readonly left: number;
  readonly right: number;
  readonly ascent: number;
  readonly descent: number;
  readonly height: number;
}

/**
 * Computes glyph bounding box metrics from Canvas2D `measureText`, with safe
 * geometric fallbacks when actualBoundingBox* fields are absent (e.g. mocks).
 */
export function measure_text_box(
  ctx: Pick<Canvas2DContext, "measureText">,
  text: string,
  font_size: number,
  align: CanvasTextAlign = "left",
): MeasuredTextBox {
  const m: Canvas2DTextMetrics = ctx.measureText(text);
  const width = Math.max(0, m.width);
  let fallback_left = 0;
  let fallback_right = width;
  if (align === "right" || align === "end") {
    fallback_left = width;
    fallback_right = 0;
  } else if (align === "center") {
    fallback_left = width / 2;
    fallback_right = width / 2;
  }
  const left =
    typeof m.actualBoundingBoxLeft === "number" &&
    Number.isFinite(m.actualBoundingBoxLeft)
      ? m.actualBoundingBoxLeft
      : fallback_left;
  const right =
    typeof m.actualBoundingBoxRight === "number" &&
    Number.isFinite(m.actualBoundingBoxRight)
      ? m.actualBoundingBoxRight
      : fallback_right;
  const ascent =
    typeof m.actualBoundingBoxAscent === "number" &&
    Number.isFinite(m.actualBoundingBoxAscent) &&
    m.actualBoundingBoxAscent > 0
      ? m.actualBoundingBoxAscent
      : font_size * 0.8;
  const descent =
    typeof m.actualBoundingBoxDescent === "number" &&
    Number.isFinite(m.actualBoundingBoxDescent) &&
    m.actualBoundingBoxDescent >= 0
      ? m.actualBoundingBoxDescent
      : font_size * 0.2;
  return {
    width,
    left,
    right,
    ascent,
    descent,
    height: ascent + descent,
  };
}

/**
 * Truncates `text` to a single line that fits within `max_width` pixels in the
 * current canvas font, appending `…` when clipped. Operates on Unicode code
 * points so surrogate pairs are never split.
 */
export function fit_text_ellipsis(
  ctx: Pick<Canvas2DContext, "measureText">,
  text: string,
  max_width: number,
): string {
  if (!text || max_width <= 0) {
    return "";
  }
  if (ctx.measureText(text).width <= max_width) {
    return text;
  }
  const ellipsis = "…";
  const ellipsis_width = ctx.measureText(ellipsis).width;
  if (ellipsis_width >= max_width) {
    return ellipsis;
  }
  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    const candidate = chars.slice(0, mid).join("") + ellipsis;
    if (ctx.measureText(candidate).width <= max_width) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  if (low <= 0) {
    return ellipsis;
  }
  return chars.slice(0, low).join("") + ellipsis;
}

/**
 * Computes a shrunk font size for long numeric readings so extreme values
 * (up to u64::MAX, 20 digits) stay crisp and never overflow their slot.
 */
export function fit_number_font_size(
  ctx: Pick<Canvas2DContext, "font" | "measureText">,
  text: string,
  base_size: number,
  max_width: number,
  build_font: (size: number) => string,
  min_size = 24,
): number {
  if (!text || max_width <= 0) {
    return base_size;
  }
  ctx.font = build_font(base_size);
  const measured = measure_grouped_number_width(ctx, text, base_size);
  if (measured <= max_width || measured <= 0) {
    return base_size;
  }
  const scaled = Math.floor((base_size * max_width) / measured);
  let candidate = Math.max(min_size, Math.min(base_size, scaled));
  ctx.font = build_font(candidate);
  while (
    candidate > min_size &&
    measure_grouped_number_width(ctx, text, candidate) > max_width
  ) {
    candidate -= 1;
    ctx.font = build_font(candidate);
  }
  return candidate;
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
  min_size = 16,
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
