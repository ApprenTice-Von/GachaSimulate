import type { MarkerKey } from "../types/cdf";
import type { DisplayTheme } from "../types/display_config";
import type { ExactCDFMarker } from "../data/curve_model";
import type { MotifThemePalette } from "./motif_3d";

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
  readonly chip_bg: string;
  readonly chip_border: string;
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
  readonly well_shadow_inner: string;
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
  readonly pmf_bar_rim: string;
  readonly pmf_mode_front: string;
  readonly pmf_mode_side: string;
  readonly pmf_mode_cap: string;
  readonly pmf_mode_rim: string;
  readonly iqr_fill: string;
  readonly iqr_rim: string;
  readonly hazard_ci_fill: string;
  readonly hazard_ci_stroke: string;
  readonly hazard_area: string;
  readonly hazard_tail_line: string;
  readonly hazard_tail_zone: string;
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
  readonly motif: MotifThemePalette;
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
    text: "#9EACC4",
    main: "#94A3BC",
    tint: "rgba(158, 172, 196, 0.032)",
    chip_bg: "rgba(158, 172, 196, 0.10)",
    chip_border: "rgba(158, 172, 196, 0.34)",
    facets: {
      edge: "#EDF2FA",
      hi: "#CFD8E8",
      mid: "#95A4BD",
      side: "#62718A",
      dark: "#3C4659",
    },
    pedTop: "#2E394E",
    pedFront: "#1A2130",
    pedRim: "#677896",
  },
  green: {
    text: "#45C897",
    main: "#38B989",
    tint: "rgba(69, 200, 151, 0.03)",
    chip_bg: "rgba(69, 200, 151, 0.10)",
    chip_border: "rgba(69, 200, 151, 0.36)",
    facets: {
      edge: "#DCFCEB",
      hi: "#A6F0D1",
      mid: "#3AC08E",
      side: "#208460",
      dark: "#124E39",
    },
    pedTop: "#214039",
    pedFront: "#132925",
    pedRim: "#48A080",
  },
  blue: {
    text: "#5E9FF6",
    main: "#4A8CE8",
    tint: "rgba(94, 159, 246, 0.032)",
    chip_bg: "rgba(94, 159, 246, 0.11)",
    chip_border: "rgba(94, 159, 246, 0.38)",
    facets: {
      edge: "#E2EEFF",
      hi: "#B4D4FF",
      mid: "#4E90ED",
      side: "#295EB3",
      dark: "#173A73",
    },
    pedTop: "#233857",
    pedFront: "#152338",
    pedRim: "#558BD4",
  },
  purple: {
    text: "#B592FA",
    main: "#A17AF0",
    tint: "rgba(181, 146, 250, 0.032)",
    chip_bg: "rgba(181, 146, 250, 0.11)",
    chip_border: "rgba(181, 146, 250, 0.38)",
    facets: {
      edge: "#F3E8FF",
      hi: "#DFC8FF",
      mid: "#A87FF2",
      side: "#6F48B8",
      dark: "#432878",
    },
    pedTop: "#362C52",
    pedFront: "#201A33",
    pedRim: "#926ED6",
  },
  gold: {
    text: "#F0C45C",
    main: "#DFAC3E",
    tint: "rgba(240, 196, 92, 0.052)",
    chip_bg: "rgba(240, 196, 92, 0.12)",
    chip_border: "rgba(240, 196, 92, 0.42)",
    facets: {
      edge: "#FFF5CE",
      hi: "#FCE39A",
      mid: "#E6B340",
      side: "#A8771C",
      dark: "#6B490E",
    },
    pedTop: "#423726",
    pedFront: "#261F15",
    pedRim: "#B88E40",
  },
  red: {
    text: "#F46B7D",
    main: "#E4586C",
    tint: "rgba(244, 107, 125, 0.032)",
    chip_bg: "rgba(244, 107, 125, 0.11)",
    chip_border: "rgba(244, 107, 125, 0.38)",
    facets: {
      edge: "#FFE0E5",
      hi: "#FFB2BD",
      mid: "#E85E73",
      side: "#AD3549",
      dark: "#6B1D2C",
    },
    pedTop: "#422733",
    pedFront: "#26161E",
    pedRim: "#BD5365",
  },
};

const LIGHT_RARITY: RarityPalette = {
  gray: {
    text: "#56647D",
    main: "#64738C",
    tint: "rgba(100, 115, 140, 0.028)",
    chip_bg: "rgba(100, 115, 140, 0.08)",
    chip_border: "rgba(100, 115, 140, 0.28)",
    facets: {
      edge: "#F7FAFE",
      hi: "#DCE4F0",
      mid: "#8B9AB3",
      side: "#63728B",
      dark: "#455269",
    },
    pedTop: "#DCE2EC",
    pedFront: "#B5C0D2",
    pedRim: "#F7F9FC",
  },
  green: {
    text: "#0E7A56",
    main: "#158F67",
    tint: "rgba(21, 143, 103, 0.025)",
    chip_bg: "rgba(21, 143, 103, 0.08)",
    chip_border: "rgba(21, 143, 103, 0.30)",
    facets: {
      edge: "#E6FCF2",
      hi: "#95E8C4",
      mid: "#229D72",
      side: "#147251",
      dark: "#0E523A",
    },
    pedTop: "#D8EAE3",
    pedFront: "#B1CFC4",
    pedRim: "#F2FBF7",
  },
  blue: {
    text: "#2358C4",
    main: "#2E65D6",
    tint: "rgba(46, 101, 214, 0.026)",
    chip_bg: "rgba(46, 101, 214, 0.08)",
    chip_border: "rgba(46, 101, 214, 0.30)",
    facets: {
      edge: "#EAF3FF",
      hi: "#A6CAFF",
      mid: "#3974E3",
      side: "#2351AF",
      dark: "#18387D",
    },
    pedTop: "#D9E4F5",
    pedFront: "#B4C7E5",
    pedRim: "#F2F7FF",
  },
  purple: {
    text: "#683CC2",
    main: "#7448CE",
    tint: "rgba(116, 72, 206, 0.026)",
    chip_bg: "rgba(116, 72, 206, 0.08)",
    chip_border: "rgba(116, 72, 206, 0.30)",
    facets: {
      edge: "#F6F0FF",
      hi: "#D9C1FF",
      mid: "#885CE0",
      side: "#6037B0",
      dark: "#432482",
    },
    pedTop: "#E3DCF2",
    pedFront: "#C3B7DE",
    pedRim: "#F8F5FF",
  },
  gold: {
    text: "#9E6108",
    main: "#C98A12",
    tint: "rgba(208, 146, 24, 0.042)",
    chip_bg: "rgba(201, 138, 18, 0.10)",
    chip_border: "rgba(201, 138, 18, 0.36)",
    facets: {
      edge: "#FFF9DC",
      hi: "#FBE08B",
      mid: "#DA9D1E",
      side: "#AA720C",
      dark: "#7D5106",
    },
    pedTop: "#EFE5CE",
    pedFront: "#D4C29E",
    pedRim: "#FFFBF0",
  },
  red: {
    text: "#C4304A",
    main: "#D63D57",
    tint: "rgba(214, 61, 87, 0.025)",
    chip_bg: "rgba(214, 61, 87, 0.08)",
    chip_border: "rgba(214, 61, 87, 0.30)",
    facets: {
      edge: "#FFEBEF",
      hi: "#FFAAB8",
      mid: "#DC445F",
      side: "#AC2941",
      dark: "#7D1B2D",
    },
    pedTop: "#F0DCE0",
    pedFront: "#D6B4BC",
    pedRim: "#FFF5F7",
  },
};

const DARK_MOTIF_PALETTE: MotifThemePalette = {
  body: {
    top: "#556687",
    left: "#364461",
    right: "#1E273C",
    deep: "#121826",
    edge: "#8599BF",
  },
  plinth: {
    top: "#1B2334",
    left: "#121826",
    right: "#0B0F19",
    rim: "#394764",
    groove: "#2A354E",
    cast_shadow: "#0A0E17",
  },
  rarities: {
    gold: {
      top: "#FFE59E",
      left: "#E4B242",
      right: "#A3721A",
      deep: "#68460E",
      edge: "#FFF7DA",
    },
    purple: {
      top: "#DCC7FF",
      left: "#A57BF0",
      right: "#6B44B5",
      deep: "#422678",
      edge: "#F4EBFF",
    },
    red: {
      top: "#FFB3BE",
      left: "#E85C70",
      right: "#AB3346",
      deep: "#6B1C29",
      edge: "#FFE0E5",
    },
    blue: {
      top: "#A6CEFF",
      left: "#4E90ED",
      right: "#295FB3",
      deep: "#17386E",
      edge: "#E2F1FF",
    },
    green: {
      top: "#8FECC6",
      left: "#34BC88",
      right: "#1D7F5B",
      deep: "#104D36",
      edge: "#D6FDEC",
    },
    gray: {
      top: "#CCD5E6",
      left: "#95A3BC",
      right: "#63708A",
      deep: "#3C4659",
      edge: "#EDF2FA",
    },
  },
};

const LIGHT_MOTIF_PALETTE: MotifThemePalette = {
  body: {
    top: "#EEF3FA",
    left: "#C9D6E8",
    right: "#93A7C4",
    deep: "#768AA8",
    edge: "#FFFFFF",
    top_outline: "#B6C4D8",
  },
  plinth: {
    top: "#E4ECF6",
    left: "#C8D5E6",
    right: "#AABBD2",
    rim: "#FFFFFF",
    groove: "#B5C3D8",
    cast_shadow: "#BCC8DA",
  },
  rarities: {
    gold: {
      top: "#FFE38C",
      left: "#D49517",
      right: "#A86E08",
      deep: "#7D4F04",
      edge: "#FFF8D9",
    },
    purple: {
      top: "#D5BCFF",
      left: "#8052DA",
      right: "#5C33B0",
      deep: "#43228A",
      edge: "#F3EBFF",
    },
    red: {
      top: "#FFAEBC",
      left: "#D93E59",
      right: "#AC243C",
      deep: "#82172A",
      edge: "#FFE6EA",
    },
    blue: {
      top: "#9DC5FF",
      left: "#346EE2",
      right: "#1E4CB3",
      deep: "#143685",
      edge: "#E6F0FF",
    },
    green: {
      top: "#7CE2B8",
      left: "#1B9C6E",
      right: "#106F4E",
      deep: "#0B5038",
      edge: "#DAFFF0",
    },
    gray: {
      top: "#C7D2E3",
      left: "#8594AD",
      right: "#5A6880",
      deep: "#3E495E",
      edge: "#EEF3FA",
    },
  },
};

/**
 * Architectural Dark Palette (100% flat solid / alpha fills, zero gradients).
 * Calibrated obsidian-slate elevation ladder: canvas -> well -> slab -> raised tile.
 */
export const DARK_VISUALIZE_PALETTE: VisualizePalette = {
  name: "dark",
  colors: {
    canvas: "#0E1118",
    panel: "#161C27",
    panel_well: "#10151E",
    panel_inset: "#121722",
    panel_tile: "#1D2534",
    slab_bottom: "#05070B",
    slab_right: "#090C12",
    slab_rim_top: "#3E4C68",
    slab_rim_left: "#2E3950",
    tile_bottom: "#080B12",
    tile_right: "#0F141F",
    tile_rim_top: "#435270",
    well_shadow_top: "#070A10",
    well_shadow_inner: "rgba(7, 10, 16, 0.45)",
    well_rim_bottom: "#273145",
    border: "#2B354B",
    corner: "#6E7FA3",
    hairline: "#252E42",
    hairline_header: "#2C374F",
    axis_line: "#4C5B7A",
    grid_h: "rgba(186, 204, 236, 0.105)",
    grid_v: "rgba(186, 204, 236, 0.055)",
    ref_line: "rgba(186, 204, 236, 0.19)",
    text_primary: "#F2F5FB",
    text_secondary: "#B5C2D8",
    text_muted: "#8594B0",
    section_bar: "#687AA0",
    cdf_area: "rgba(78, 146, 240, 0.11)",
    pmf_bar_front: "#4686E0",
    pmf_bar_side: "#275194",
    pmf_bar_cap: "#8EB9FF",
    pmf_bar_rim: "#6DA4F5",
    pmf_mode_front: "#E6B340",
    pmf_mode_side: "#9C6D1A",
    pmf_mode_cap: "#FCE8A6",
    pmf_mode_rim: "#F5CF6E",
    iqr_fill: "rgba(78, 146, 240, 0.18)",
    iqr_rim: "#7EB5FF",
    hazard_ci_fill: "rgba(84, 152, 244, 0.16)",
    hazard_ci_stroke: "rgba(130, 186, 255, 0.44)",
    hazard_area: "rgba(84, 152, 244, 0.07)",
    hazard_tail_line: "rgba(157, 171, 194, 0.74)",
    hazard_tail_zone: "rgba(242, 102, 122, 0.045)",
    cutoff_pill_bg: "rgba(242, 102, 122, 0.12)",
    truncation_pill_bg: "rgba(87, 155, 245, 0.13)",
    small_sample_pill_bg: "rgba(240, 196, 92, 0.13)",
    callout_bg: "#1D2434",
    callout_plinth: "#06080E",
    marker_halo: "#10151E",
    ruler_track: "#1D2537",
    pk: ["#4A89E3", "#36B486", "#9A74E6", "#DFB145", "#E46275", "#7E8EA8"],
  },
  rarity: DARK_RARITY,
  motif: DARK_MOTIF_PALETTE,
  ...build_marker_maps(DARK_RARITY),
};

/**
 * Architectural Light Palette (100% flat solid / alpha fills, zero gradients).
 * Physically consistent elevation ladder: well (#EDF1F7) < alabaster slab (#F7F9FC) < raised white tile (#FFFFFF).
 */
export const LIGHT_VISUALIZE_PALETTE: VisualizePalette = {
  name: "light",
  colors: {
    canvas: "#E7ECF3",
    panel: "#F7F9FC",
    panel_well: "#EDF1F7",
    panel_inset: "#EFF3F9",
    panel_tile: "#FFFFFF",
    slab_bottom: "#CBD4E2",
    slab_right: "#D8E0EC",
    slab_rim_top: "#FFFFFF",
    slab_rim_left: "#FFFFFF",
    tile_bottom: "#CFD8E6",
    tile_right: "#DCE3EE",
    tile_rim_top: "#FFFFFF",
    well_shadow_top: "#CED7E5",
    well_shadow_inner: "rgba(186, 198, 218, 0.48)",
    well_rim_bottom: "#FFFFFF",
    border: "#CBD4E2",
    corner: "#7A89A4",
    hairline: "#DDE3EE",
    hairline_header: "#CBD4E2",
    axis_line: "#8594AE",
    grid_h: "rgba(20, 29, 44, 0.115)",
    grid_v: "rgba(20, 29, 44, 0.058)",
    ref_line: "rgba(20, 29, 44, 0.19)",
    text_primary: "#141B27",
    text_secondary: "#44526A",
    text_muted: "#5F6F8A",
    section_bar: "#5E6F8C",
    cdf_area: "rgba(42, 98, 212, 0.08)",
    pmf_bar_front: "#3C76D8",
    pmf_bar_side: "#2450A3",
    pmf_bar_cap: "#8BB4F6",
    pmf_bar_rim: "#6496EA",
    pmf_mode_front: "#D69819",
    pmf_mode_side: "#946107",
    pmf_mode_cap: "#FBE396",
    pmf_mode_rim: "#EBB53B",
    iqr_fill: "rgba(42, 98, 212, 0.125)",
    iqr_rim: "#2A62D4",
    hazard_ci_fill: "rgba(42, 98, 212, 0.12)",
    hazard_ci_stroke: "rgba(42, 98, 212, 0.38)",
    hazard_area: "rgba(42, 98, 212, 0.05)",
    hazard_tail_line: "rgba(88, 102, 128, 0.72)",
    hazard_tail_zone: "rgba(198, 49, 75, 0.042)",
    cutoff_pill_bg: "rgba(198, 49, 75, 0.085)",
    truncation_pill_bg: "rgba(37, 92, 201, 0.085)",
    small_sample_pill_bg: "rgba(196, 134, 16, 0.10)",
    callout_bg: "#FFFFFF",
    callout_plinth: "#C4CEDE",
    marker_halo: "#EDF1F7",
    ruler_track: "#D8E0EC",
    pk: ["#3268CF", "#188D64", "#6E46C4", "#C98D16", "#C83851", "#65748D"],
  },
  rarity: LIGHT_RARITY,
  motif: LIGHT_MOTIF_PALETTE,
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
  ui: '"IBM Plex Sans SC", "Microsoft YaHei", "Segoe UI", sans-serif',
  mono: '"JetBrains Mono", "IBM Plex Sans SC", "Microsoft YaHei", monospace',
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
    point_radius: 13,
    label_font_size: 46,
    label_font_weight: 600,
    label_stroke_width: 9,
  },
  primary: {
    opacity: 1,
    stroke_width: 3.5,
    point_radius: 14,
    label_font_size: 54,
    label_font_weight: 600,
    label_stroke_width: 9,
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
  '400 36px "IBM Plex Sans SC"',
  '500 46px "IBM Plex Sans SC"',
  '600 84px "IBM Plex Sans SC"',
  '400 36px "JetBrains Mono"',
  '600 120px "JetBrains Mono"',
] as const;

/**
 * Ensures bundled IBM Plex Sans SC and JetBrains Mono faces are loaded before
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
