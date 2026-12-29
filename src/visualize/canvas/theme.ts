import type { MarkerKey } from "../types/cdf";
import type { ExactCDFMarker } from "../data/curve_model";

/**
 * Minimal subset of CanvasRenderingContext2D / OffscreenCanvasRenderingContext2D
 * used by the shared Canvas 2D scene so rendering and layout measurement can run
 * in both browsers and deterministic Node test harnesses.
 */
export interface Canvas2DGradient {
  addColorStop(offset: number, color: string): void;
}

export interface Canvas2DTextMetrics {
  readonly width: number;
  readonly actualBoundingBoxLeft?: number;
  readonly actualBoundingBoxRight?: number;
  readonly actualBoundingBoxAscent?: number;
  readonly actualBoundingBoxDescent?: number;
}

export interface Canvas2DContext {
  fillStyle: string | Canvas2DGradient | CanvasPattern;
  strokeStyle: string | Canvas2DGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  miterLimit?: number;
  globalAlpha: number;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  save(): void;
  restore(): void;
  scale(x: number, y: number): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
  ): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  setLineDash(segments: number[]): void;
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): Canvas2DGradient;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  strokeText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): Canvas2DTextMetrics;
}

/**
 * Shared visualization design tokens resolved to concrete Canvas 2D values.
 * Kept in exact parity with src/visualize/styles/tokens.css.
 */
export const VISUALIZE_COLORS = {
  canvas: "#12101b",
  panel: "#17151f",
  panel_soft: "#211e2c",
  hairline: "#373143",
  hairline_strong: "#514761",
  text_primary: "#f7f3ff",
  text_muted: "rgba(247, 243, 255, 0.78)",
  text_faint: "rgba(247, 243, 255, 0.6)",
  cyan: "#22d3ee",
  rarity_gray: "#9ba7b9",
  rarity_green: "#58d88e",
  rarity_blue: "#4d9dff",
  rarity_purple: "#b48aff",
  rarity_gold: "#f3c45c",
  rarity_red: "#f87586",
  /** Unified neutral accent bar for sub-sections (keeps coral red exclusive to main title). */
  section_accent: "#6f6584",
  /** color-mix(in srgb, #4d9dff 48%, #373143) */
  cdf_frame: "#42659d",
  cdf_border: "#2d283b",
  cdf_corner: "#5a5070",
  cdf_line: "#22d3ee",
  cdf_grid: "rgba(241, 238, 232, 0.08)",
  cdf_ref_line: "rgba(241, 238, 232, 0.14)",
  marker_label_stroke: "#17151f",
  /** Flat solid / low-alpha chart series tokens (zero gradients for 8-bit H.264 banding safety). */
  pmf_bar_fill: "rgba(34, 211, 238, 0.5)",
  pmf_bar_cap: "#22d3ee",
  pmf_mode_fill: "rgba(243, 196, 92, 0.82)",
  pmf_mode_cap: "#f3c45c",
  hazard_line: "#22d3ee",
  hazard_ci_fill: "rgba(34, 211, 238, 0.14)",
  hazard_ci_stroke: "rgba(34, 211, 238, 0.3)",
  hazard_tail_line: "rgba(155, 167, 185, 0.65)",
  hazard_cutoff_line: "rgba(248, 117, 134, 0.72)",
  iqr_band_fill: "rgba(151, 187, 223, 0.24)",
  iqr_band_stroke: "#97bbdf",
  ruler_track: "#2b263a",
  badge_bg: "#211e2c",
  pk_segments: [
    "#6ee7b7",
    "#34b98a",
    "#1f8063",
    "#175443",
    "#64748b",
    "#475569",
    "#94a3b8",
    "#334155",
  ] as readonly string[],
} as const;

export const VISUALIZE_MARKER_COLORS: Readonly<Record<MarkerKey, string>> = {
  MIN: VISUALIZE_COLORS.rarity_gray,
  P5: VISUALIZE_COLORS.rarity_gray,
  P25: "#97bbdf",
  P50: VISUALIZE_COLORS.rarity_gold,
  MEAN: VISUALIZE_COLORS.rarity_purple,
  P75: "#97bbdf",
  P95: "#73b8ff",
  MAX: VISUALIZE_COLORS.rarity_gray,
};

/** Fixed 3840x2160 design-canvas font scale (decoupled from Workbench desktop scale). */
export const VISUALIZE_FONT_SIZES = {
  meta: 34,
  content: 38,
  body: 42,
  heading: 48,
  title: 70,
  value: 78,
  display: 96,
  reading: 128,
  hero: 144,
} as const;

export const VISUALIZE_FONT_FAMILIES = {
  ui: 'SourceHanSansSC, "Segoe UI", sans-serif',
  mono: '"JetBrains Mono", SourceHanSansSC, monospace',
} as const;

export interface CanvasMarkerVisual {
  readonly opacity: number;
  readonly stroke_width: number;
  readonly point_radius: number;
  readonly label_font_size: number;
  readonly label_font_weight: number;
  readonly label_stroke_width: number;
}

export const CANVAS_MARKER_VISUALS: Readonly<
  Record<ExactCDFMarker["weight"], CanvasMarkerVisual>
> = {
  faint: {
    opacity: 0.85,
    stroke_width: 3,
    point_radius: 9,
    label_font_size: VISUALIZE_FONT_SIZES.content,
    label_font_weight: 600,
    label_stroke_width: 10,
  },
  normal: {
    opacity: 0.9,
    stroke_width: 3.5,
    point_radius: 9,
    label_font_size: VISUALIZE_FONT_SIZES.body,
    label_font_weight: 600,
    label_stroke_width: 10,
  },
  strong: {
    opacity: 0.95,
    stroke_width: 4,
    point_radius: 14,
    label_font_size: VISUALIZE_FONT_SIZES.heading,
    label_font_weight: 600,
    label_stroke_width: 11,
  },
  primary: {
    opacity: 0.95,
    stroke_width: 4,
    point_radius: 14,
    label_font_size: VISUALIZE_FONT_SIZES.title,
    label_font_weight: 600,
    label_stroke_width: 12,
  },
};

export function make_font(
  weight: number,
  size_px: number,
  family: "ui" | "mono",
): string {
  return `${weight} ${size_px}px ${VISUALIZE_FONT_FAMILIES[family]}`;
}

const REQUIRED_FONT_SPECS = [
  "400 36px SourceHanSansSC",
  "500 46px SourceHanSansSC",
  "700 40px SourceHanSansSC",
  '400 36px "JetBrains Mono"',
  '600 36px "JetBrains Mono"',
] as const;

/**
 * Ensures bundled SourceHanSansSC and JetBrains Mono faces are loaded before
 * measuring text widths, marker bounds, or rendering export frames.
 */
export async function wait_for_canvas_fonts(): Promise<void> {
  if (typeof document === "undefined" || !("fonts" in document)) {
    return;
  }
  await Promise.allSettled(
    REQUIRED_FONT_SPECS.map((spec) => document.fonts.load(spec)),
  );
  await document.fonts.ready;
}
