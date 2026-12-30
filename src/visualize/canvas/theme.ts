import type { MarkerKey } from "../types/cdf";
import type { DisplayTheme } from "../types/display_config";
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

export type RarityTier = "gray" | "green" | "blue" | "purple" | "gold" | "red";

export interface CrystalFacets {
  readonly edge: string;
  readonly hi: string;
  readonly mid: string;
  readonly side: string;
  readonly dark: string;
}

export interface RarityPaletteEntry {
  readonly text: string;
  readonly main: string;
  readonly tint: string;
  readonly facets: CrystalFacets;
  readonly pedTop: string;
  readonly pedFront: string;
  readonly pedRim: string;
}

export type RarityPalette = Readonly<Record<RarityTier, RarityPaletteEntry>>;

export interface VisualizePaletteColors {
  readonly canvas: string;
  readonly panel: string;
  readonly panel_well: string;
  readonly panel_inset: string;
  readonly panel_tile: string;
  readonly slab_bottom: string;
  readonly slab_right: string;
  readonly slab_rim_top: string;
  readonly slab_rim_left: string;
  readonly tile_bottom: string;
  readonly tile_right: string;
  readonly tile_rim_top: string;
  readonly well_shadow_top: string;
  readonly well_rim_bottom: string;
  readonly border: string;
  readonly corner: string;
  readonly hairline: string;
  readonly hairline_header: string;
  readonly axis_line: string;
  readonly grid_h: string;
  readonly grid_v: string;
  readonly ref_line: string;
  readonly text_primary: string;
  readonly text_secondary: string;
  readonly text_muted: string;
  readonly section_bar: string;
  readonly cdf_area: string;
  readonly pmf_bar_front: string;
  readonly pmf_bar_side: string;
  readonly pmf_bar_cap: string;
  readonly pmf_mode_front: string;
  readonly pmf_mode_side: string;
  readonly pmf_mode_cap: string;
  readonly iqr_fill: string;
  readonly iqr_rim: string;
  readonly hazard_ci_fill: string;
  readonly hazard_ci_stroke: string;
  readonly hazard_area: string;
  readonly hazard_tail_line: string;
  readonly cutoff_pill_bg: string;
  readonly truncation_pill_bg: string;
  readonly small_sample_pill_bg: string;
  readonly callout_bg: string;
  readonly callout_plinth: string;
  readonly marker_halo: string;
  readonly ruler_track: string;
  readonly pk: readonly string[];
}

export interface VisualizePalette {
  readonly name: DisplayTheme;
  readonly colors: VisualizePaletteColors;
  readonly rarity: RarityPalette;
  readonly markers: Readonly<Record<MarkerKey, string>>;
  readonly marker_dots: Readonly<Record<MarkerKey, string>>;
}

function build_marker_maps(rarity: RarityPalette): {
  readonly markers: Readonly<Record<MarkerKey, string>>;
  readonly marker_dots: Readonly<Record<MarkerKey, string>>;
} {
  return {
    markers: {
      MIN: rarity.gray.text,
      P5: rarity.green.text,
      P25: rarity.blue.text,
      P50: rarity.gold.text,
      MEAN: rarity.purple.text,
      P75: rarity.blue.text,
      P95: rarity.red.text,
      MAX: rarity.gray.text,
    },
    marker_dots: {
      MIN: rarity.gray.main,
      P5: rarity.green.main,
      P25: rarity.blue.main,
      P50: rarity.gold.main,
      MEAN: rarity.purple.main,
      P75: rarity.blue.main,
      P95: rarity.red.main,
      MAX: rarity.gray.main,
    },
  };
}

const DARK_RARITY: RarityPalette = {
  gray: {
    text: "#9DAAC0",
    main: "#9DAAC0",
    tint: "rgba(157, 170, 192, 0.03)",
    facets: {
      edge: "#E2E8F2",
      hi: "#C7D1E2",
      mid: "#98A6BD",
      side: "#6B7890",
      dark: "#414A5C",
    },
    pedTop: "#2E394E",
    pedFront: "#1A2130",
    pedRim: "#677896",
  },
  green: {
    text: "#42CF99",
    main: "#3AC48F",
    tint: "rgba(66, 207, 153, 0.028)",
    facets: {
      edge: "#C9FBE6",
      hi: "#82E8BE",
      mid: "#3AC48F",
      side: "#228B64",
      dark: "#134E39",
    },
    pedTop: "#214039",
    pedFront: "#132925",
    pedRim: "#48A080",
  },
  blue: {
    text: "#5CA3FF",
    main: "#5098FF",
    tint: "rgba(87, 159, 255, 0.03)",
    facets: {
      edge: "#D4E8FF",
      hi: "#95C3FF",
      mid: "#5098FF",
      side: "#2B66BD",
      dark: "#17376E",
    },
    pedTop: "#233857",
    pedFront: "#152338",
    pedRim: "#558BD4",
  },
  purple: {
    text: "#B692FF",
    main: "#A97FF6",
    tint: "rgba(182, 146, 255, 0.03)",
    facets: {
      edge: "#EDE0FF",
      hi: "#D1B5FF",
      mid: "#A478F2",
      side: "#6E46B5",
      dark: "#3E2470",
    },
    pedTop: "#362C52",
    pedFront: "#201A33",
    pedRim: "#926ED6",
  },
  gold: {
    text: "#F4C75C",
    main: "#F0BF4C",
    tint: "rgba(244, 199, 92, 0.055)",
    facets: {
      edge: "#FFF5C8",
      hi: "#FFE18B",
      mid: "#F0BF4C",
      side: "#BA842A",
      dark: "#6B4316",
    },
    pedTop: "#423726",
    pedFront: "#261F15",
    pedRim: "#B88E40",
  },
  red: {
    text: "#FF7185",
    main: "#F26478",
    tint: "rgba(255, 113, 133, 0.03)",
    facets: {
      edge: "#FFD4DA",
      hi: "#FFA1AF",
      mid: "#F26478",
      side: "#B5384B",
      dark: "#691E2A",
    },
    pedTop: "#422733",
    pedFront: "#26161E",
    pedRim: "#BD5365",
  },
};

const LIGHT_RARITY: RarityPalette = {
  gray: {
    text: "#5A6780",
    main: "#65738B",
    tint: "rgba(101, 115, 139, 0.03)",
    facets: {
      edge: "#E8EDF5",
      hi: "#BDC8D9",
      mid: "#7E8CA6",
      side: "#536078",
      dark: "#2F384A",
    },
    pedTop: "#DCE2EC",
    pedFront: "#B5C0D2",
    pedRim: "#F7F9FC",
  },
  green: {
    text: "#097D57",
    main: "#129167",
    tint: "rgba(18, 145, 103, 0.026)",
    facets: {
      edge: "#D5FCEB",
      hi: "#6CDDB0",
      mid: "#1EA576",
      side: "#0F6D4D",
      dark: "#093F2C",
    },
    pedTop: "#D8EAE3",
    pedFront: "#B1CFC4",
    pedRim: "#F2FBF7",
  },
  blue: {
    text: "#225DE0",
    main: "#2A68EB",
    tint: "rgba(42, 104, 235, 0.026)",
    facets: {
      edge: "#DCEBFF",
      hi: "#87B8FF",
      mid: "#3574F2",
      side: "#1A4BB5",
      dark: "#0F2B6B",
    },
    pedTop: "#D9E4F5",
    pedFront: "#B4C7E5",
    pedRim: "#F2F7FF",
  },
  purple: {
    text: "#6E3ECD",
    main: "#7848D6",
    tint: "rgba(120, 72, 214, 0.028)",
    facets: {
      edge: "#F0E5FF",
      hi: "#C7A6FF",
      mid: "#8455E0",
      side: "#552DA6",
      dark: "#301763",
    },
    pedTop: "#E3DCF2",
    pedFront: "#C3B7DE",
    pedRim: "#F8F5FF",
  },
  gold: {
    text: "#A96C06",
    main: "#D49617",
    tint: "rgba(218, 160, 32, 0.045)",
    facets: {
      edge: "#FFF7CC",
      hi: "#FFDF78",
      mid: "#E2A622",
      side: "#A66C08",
      dark: "#5E3903",
    },
    pedTop: "#EFE5CE",
    pedFront: "#D4C29E",
    pedRim: "#FFFBF0",
  },
  red: {
    text: "#CC314B",
    main: "#DB3D57",
    tint: "rgba(219, 61, 87, 0.026)",
    facets: {
      edge: "#FFE0E5",
      hi: "#FF99AA",
      mid: "#E0445F",
      side: "#A32239",
      dark: "#5E1120",
    },
    pedTop: "#F0DCE0",
    pedFront: "#D6B4BC",
    pedRim: "#FFF5F7",
  },
};

/**
 * v3 Broadcast Video-Grade Dark Palette.
 * 100% flat solid / alpha fills & faceted crystal polygons (zero gradients).
 */
export const DARK_VISUALIZE_PALETTE: VisualizePalette = {
  name: "dark",
  colors: {
    canvas: "#0B0E15",
    panel: "#151A26",
    panel_well: "#0F141F",
    panel_inset: "#121826",
    panel_tile: "#1C2332",
    slab_bottom: "#080B12",
    slab_right: "#0D111B",
    slab_rim_top: "#3A4662",
    slab_rim_left: "#2D374E",
    tile_bottom: "#0A0E17",
    tile_right: "#121826",
    tile_rim_top: "#37435E",
    well_shadow_top: "#090D15",
    well_rim_bottom: "#252F44",
    border: "#2B354B",
    corner: "#69799C",
    hairline: "#232C40",
    hairline_header: "#293349",
    axis_line: "#475573",
    grid_h: "rgba(180, 198, 232, 0.085)",
    grid_v: "rgba(180, 198, 232, 0.048)",
    ref_line: "rgba(180, 198, 232, 0.16)",
    text_primary: "#F1F4FA",
    text_secondary: "#B4C0D4",
    text_muted: "#8695B0",
    section_bar: "#5E6E90",
    cdf_area: "rgba(80, 152, 255, 0.12)",
    pmf_bar_front: "#4C8FF0",
    pmf_bar_side: "#2B5AA3",
    pmf_bar_cap: "#9EC6FF",
    pmf_mode_front: "#EAB948",
    pmf_mode_side: "#A6761E",
    pmf_mode_cap: "#FFF3C2",
    iqr_fill: "rgba(80, 152, 255, 0.18)",
    iqr_rim: "#7EB6FF",
    hazard_ci_fill: "rgba(87, 159, 255, 0.17)",
    hazard_ci_stroke: "rgba(130, 188, 255, 0.42)",
    hazard_area: "rgba(87, 159, 255, 0.075)",
    hazard_tail_line: "rgba(157, 170, 192, 0.72)",
    cutoff_pill_bg: "rgba(255, 113, 133, 0.12)",
    truncation_pill_bg: "rgba(87, 159, 255, 0.14)",
    small_sample_pill_bg: "rgba(244, 199, 92, 0.14)",
    callout_bg: "#1E2436",
    callout_plinth: "#080B12",
    marker_halo: "#0F141F",
    ruler_track: "#1F273B",
    pk: ["#4B91F2", "#35B886", "#9D74EB", "#E3B548", "#EB6376", "#8392AA"],
  },
  rarity: DARK_RARITY,
  ...build_marker_maps(DARK_RARITY),
};

/**
 * v3 Broadcast Video-Grade Light Palette.
 * High-contrast dark ink text paired with luminous faceted crystal gems (zero gradients).
 */
export const LIGHT_VISUALIZE_PALETTE: VisualizePalette = {
  name: "light",
  colors: {
    canvas: "#EDF0F5",
    panel: "#FFFFFF",
    panel_well: "#F5F7FB",
    panel_inset: "#EEF2F8",
    panel_tile: "#F8FAFD",
    slab_bottom: "#D4DCE8",
    slab_right: "#E0E6F0",
    slab_rim_top: "#FFFFFF",
    slab_rim_left: "#FFFFFF",
    tile_bottom: "#D6DEEA",
    tile_right: "#E2E8F2",
    tile_rim_top: "#FFFFFF",
    well_shadow_top: "#DCE2EC",
    well_rim_bottom: "#FFFFFF",
    border: "#D3DBE8",
    corner: "#7887A3",
    hairline: "#E2E8F1",
    hairline_header: "#D4DCE8",
    axis_line: "#8F9DB6",
    grid_h: "rgba(21, 28, 41, 0.075)",
    grid_v: "rgba(21, 28, 41, 0.042)",
    ref_line: "rgba(21, 28, 41, 0.15)",
    text_primary: "#151C29",
    text_secondary: "#45536A",
    text_muted: "#61708A",
    section_bar: "#5E6E8A",
    cdf_area: "rgba(36, 95, 224, 0.085)",
    pmf_bar_front: "#548AEB",
    pmf_bar_side: "#3163C7",
    pmf_bar_cap: "#98C1FF",
    pmf_mode_front: "#E0A41E",
    pmf_mode_side: "#9E6A08",
    pmf_mode_cap: "#FFF0B3",
    iqr_fill: "rgba(36, 95, 224, 0.13)",
    iqr_rim: "#245FE0",
    hazard_ci_fill: "rgba(36, 95, 224, 0.12)",
    hazard_ci_stroke: "rgba(36, 95, 224, 0.36)",
    hazard_area: "rgba(36, 95, 224, 0.055)",
    hazard_tail_line: "rgba(90, 103, 128, 0.68)",
    cutoff_pill_bg: "rgba(204, 49, 75, 0.09)",
    truncation_pill_bg: "rgba(34, 93, 224, 0.09)",
    small_sample_pill_bg: "rgba(212, 150, 23, 0.11)",
    callout_bg: "#FFFFFF",
    callout_plinth: "#C4CDDC",
    marker_halo: "#F5F7FB",
    ruler_track: "#DDE4F0",
    pk: ["#2965E3", "#159668", "#7646D4", "#CF9215", "#CF354E", "#65738B"],
  },
  rarity: LIGHT_RARITY,
  ...build_marker_maps(LIGHT_RARITY),
};

export function get_visualize_palette(
  theme: DisplayTheme = "dark",
): VisualizePalette {
  return theme === "light" ? LIGHT_VISUALIZE_PALETTE : DARK_VISUALIZE_PALETTE;
}

/**
 * Default dark color aliases retained for backwards compatibility with callers
 * reading flat token constants; all chart renderers consume `get_visualize_palette`.
 */
export const VISUALIZE_COLORS = {
  canvas: DARK_VISUALIZE_PALETTE.colors.canvas,
  panel: DARK_VISUALIZE_PALETTE.colors.panel,
  panel_soft: DARK_VISUALIZE_PALETTE.colors.panel_tile,
  hairline: DARK_VISUALIZE_PALETTE.colors.hairline,
  hairline_strong: DARK_VISUALIZE_PALETTE.colors.axis_line,
  text_primary: DARK_VISUALIZE_PALETTE.colors.text_primary,
  text_muted: DARK_VISUALIZE_PALETTE.colors.text_secondary,
  text_faint: DARK_VISUALIZE_PALETTE.colors.text_muted,
  cyan: DARK_VISUALIZE_PALETTE.rarity.blue.main,
  rarity_gray: DARK_VISUALIZE_PALETTE.rarity.gray.text,
  rarity_green: DARK_VISUALIZE_PALETTE.rarity.green.text,
  rarity_blue: DARK_VISUALIZE_PALETTE.rarity.blue.text,
  rarity_purple: DARK_VISUALIZE_PALETTE.rarity.purple.text,
  rarity_gold: DARK_VISUALIZE_PALETTE.rarity.gold.text,
  rarity_red: DARK_VISUALIZE_PALETTE.rarity.red.text,
  section_accent: DARK_VISUALIZE_PALETTE.colors.section_bar,
  cdf_frame: DARK_VISUALIZE_PALETTE.colors.border,
  cdf_border: DARK_VISUALIZE_PALETTE.colors.border,
  cdf_corner: DARK_VISUALIZE_PALETTE.colors.corner,
  cdf_line: DARK_VISUALIZE_PALETTE.rarity.blue.main,
  cdf_grid: DARK_VISUALIZE_PALETTE.colors.grid_h,
  cdf_ref_line: DARK_VISUALIZE_PALETTE.colors.ref_line,
  marker_label_stroke: DARK_VISUALIZE_PALETTE.colors.marker_halo,
  pmf_bar_fill: DARK_VISUALIZE_PALETTE.colors.pmf_bar_front,
  pmf_bar_cap: DARK_VISUALIZE_PALETTE.colors.pmf_bar_cap,
  pmf_mode_fill: DARK_VISUALIZE_PALETTE.colors.pmf_mode_front,
  pmf_mode_cap: DARK_VISUALIZE_PALETTE.colors.pmf_mode_cap,
  hazard_line: DARK_VISUALIZE_PALETTE.rarity.blue.main,
  hazard_ci_fill: DARK_VISUALIZE_PALETTE.colors.hazard_ci_fill,
  hazard_ci_stroke: DARK_VISUALIZE_PALETTE.colors.hazard_ci_stroke,
  hazard_tail_line: DARK_VISUALIZE_PALETTE.colors.hazard_tail_line,
  hazard_cutoff_line: DARK_VISUALIZE_PALETTE.rarity.red.main,
  iqr_band_fill: DARK_VISUALIZE_PALETTE.colors.iqr_fill,
  iqr_band_stroke: DARK_VISUALIZE_PALETTE.colors.iqr_rim,
  ruler_track: DARK_VISUALIZE_PALETTE.colors.ruler_track,
  badge_bg: DARK_VISUALIZE_PALETTE.colors.callout_bg,
  pk_segments: DARK_VISUALIZE_PALETTE.colors.pk,
} as const;

export const VISUALIZE_MARKER_COLORS: Readonly<Record<MarkerKey, string>> =
  DARK_VISUALIZE_PALETTE.markers;

/** Fixed 3840x2160 design-canvas font scale (decoupled from Workbench desktop scale). */
export const VISUALIZE_FONT_SIZES = {
  meta: 32,
  content: 36,
  body: 42,
  heading: 44,
  title: 54,
  value: 84,
  display: 84,
  reading: 108,
  hero: 128,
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
    opacity: 0.9,
    stroke_width: 2,
    point_radius: 9,
    label_font_size: 34,
    label_font_weight: 600,
    label_stroke_width: 7.5,
  },
  normal: {
    opacity: 0.95,
    stroke_width: 2,
    point_radius: 9,
    label_font_size: 34,
    label_font_weight: 600,
    label_stroke_width: 7.5,
  },
  strong: {
    opacity: 1,
    stroke_width: 3.5,
    point_radius: 14,
    label_font_size: 46,
    label_font_weight: 600,
    label_stroke_width: 7.5,
  },
  primary: {
    opacity: 1,
    stroke_width: 3.5,
    point_radius: 14,
    label_font_size: 54,
    label_font_weight: 600,
    label_stroke_width: 7.5,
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
  "700 84px SourceHanSansSC",
  '400 36px "JetBrains Mono"',
  '600 120px "JetBrains Mono"',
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
