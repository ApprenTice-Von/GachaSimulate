import type { Canvas2DContext, Canvas2DTextMetrics } from "./theme";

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
  const measured = ctx.measureText(text).width;
  if (measured <= max_width || measured <= 0) {
    return base_size;
  }
  const scaled = Math.floor((base_size * max_width) / measured);
  let candidate = Math.max(min_size, Math.min(base_size, scaled));
  ctx.font = build_font(candidate);
  while (candidate > min_size && ctx.measureText(text).width > max_width) {
    candidate -= 1;
    ctx.font = build_font(candidate);
  }
  return candidate;
}
