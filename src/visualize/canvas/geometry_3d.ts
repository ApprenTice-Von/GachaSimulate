import { ease_out_cubic, segment_progress } from "../animation/progress";
import {
  draw_grouped_interval,
  draw_grouped_number,
  fit_interval_font_size,
  fit_number_font_size,
  fit_text_ellipsis,
  measure_grouped_interval_width,
  measure_grouped_number_width,
} from "./text";
import {
  make_font,
  type Canvas2DContext,
  type RarityPaletteEntry,
  type VisualizePalette,
} from "./theme";

export interface GeometryRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Crystal3DOptions {
  readonly yaw?: number;
  readonly pedestal?: boolean;
}

export interface SlabPanelOptions {
  readonly bottom_thick?: number;
  readonly right_thick?: number;
  readonly top_accent?: RarityPaletteEntry | null;
  readonly corners?: boolean;
}

export type HeroCalloutValue =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "interval"; readonly start: bigint; readonly end: bigint };

export interface HeroCalloutConfig {
  readonly title_top: string;
  readonly value: HeroCalloutValue;
  readonly unit_top?: string;
  readonly sub_label: string;
  readonly sub_value: HeroCalloutValue;
  readonly crystal_yaw?: number;
}

export type MetricTileValue =
  | { readonly kind: "number"; readonly text: string }
  | { readonly kind: "interval"; readonly start: bigint; readonly end: bigint }
  | { readonly kind: "text"; readonly text: string };

export type MetricTileCaptionHighlight =
  | { readonly kind: "text"; readonly text: string; readonly color?: string }
  | {
      readonly kind: "number";
      readonly text: string;
      readonly unit?: string;
      readonly color?: string;
    }
  | {
      readonly kind: "interval";
      readonly start: bigint;
      readonly end: bigint;
      readonly color?: string;
    }
  | {
      readonly kind: "survivors_pair";
      readonly actual: number;
      readonly min: number;
      readonly color?: string;
    };

export interface RaisedMetricTileConfig {
  readonly featured?: boolean;
  readonly key?: string;
  readonly label: string;
  readonly rarity: RarityPaletteEntry;
  readonly value: MetricTileValue;
  readonly value_color?: string;
  readonly value_base_size?: number;
  readonly unit?: string;
  readonly caption: string;
  readonly caption_highlight?: MetricTileCaptionHighlight;
  readonly crystal_yaw?: number;
}

type Vec3 = readonly [number, number, number];

const OCT_VERTS: readonly Vec3[] = [
  [0.74, 0, 0],
  [-0.74, 0, 0],
  [0, 1.04, 0],
  [0, -1.04, 0],
  [0, 0, 0.74],
  [0, 0, -0.74],
];

const OCT_FACES: readonly (readonly [number, number, number])[] = [
  [0, 2, 4],
  [0, 2, 5],
  [0, 3, 4],
  [0, 3, 5],
  [1, 2, 4],
  [1, 2, 5],
  [1, 3, 4],
  [1, 3, 5],
];

const OCT_PITCH = (15 * Math.PI) / 180;
const OCT_TILT = (-10 * Math.PI) / 180;
const LIGHT_DIR: Vec3 = [-0.45, -0.65, 0.61];
const LIGHT_NORM = Math.hypot(LIGHT_DIR[0], LIGHT_DIR[1], LIGHT_DIR[2]);

export const DEFAULT_CRYSTAL_YAW = (25 * Math.PI) / 180;

/**
 * Computes deterministic crystal yaw angle for animated scenes: rotates smoothly
 * over 16 degrees (`9° -> 25°`) with ease-out cubic across frames 30–48 and
 * locks identically at `25°` (`DEFAULT_CRYSTAL_YAW`) for frames 48–59.
 */
export function compute_crystal_yaw(frame_progress: number): number {
  const t = segment_progress(frame_progress, 30, 48, ease_out_cubic);
  if (t >= 1) {
    return DEFAULT_CRYSTAL_YAW;
  }
  return ((9 + 16 * t) * Math.PI) / 180;
}

function project_oct(vert: Vec3, yaw_angle: number): Vec3 {
  const [x, y, z] = vert;
  const cy = Math.cos(yaw_angle);
  const sy = Math.sin(yaw_angle);
  const x1 = x * cy + z * sy;
  const y1 = y;
  const z1 = -x * sy + z * cy;

  const cp = Math.cos(OCT_PITCH);
  const sp = Math.sin(OCT_PITCH);
  const x2 = x1;
  const y2 = -y1 * cp + z1 * sp;
  const z2 = y1 * sp + z1 * cp;

  const ct = Math.cos(OCT_TILT);
  const st = Math.sin(OCT_TILT);
  return [x2 * ct - y2 * st, x2 * st + y2 * ct, z2];
}

/**
 * Draws a crisp 2-layer hard-edged faceted diamond pedestal (zero blurry/oval
 * drop shadows) underneath a 3D crystal.
 */
export function draw_diamond_pedestal(
  ctx: Canvas2DContext,
  cx: number,
  py: number,
  half_w: number,
  rarity: RarityPaletteEntry,
): void {
  const half_h = Math.max(5, Math.round(half_w * 0.24));
  const thick = Math.max(4, Math.round(half_w * 0.14));

  // Front-left bevel face
  ctx.fillStyle = rarity.pedFront;
  ctx.beginPath();
  ctx.moveTo(cx - half_w, py);
  ctx.lineTo(cx, py + half_h);
  ctx.lineTo(cx, py + half_h + thick);
  ctx.lineTo(cx - half_w, py + thick);
  ctx.closePath();
  ctx.fill();

  // Front-right bevel face (deeper shadow)
  ctx.save();
  ctx.fillStyle = rarity.pedFront;
  ctx.beginPath();
  ctx.moveTo(cx, py + half_h);
  ctx.lineTo(cx + half_w, py);
  ctx.lineTo(cx + half_w, py + thick);
  ctx.lineTo(cx, py + half_h + thick);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "rgba(0, 0, 0, 0.22)";
  ctx.fill();
  ctx.restore();

  // Top faceted diamond table
  ctx.fillStyle = rarity.pedTop;
  ctx.beginPath();
  ctx.moveTo(cx, py - half_h);
  ctx.lineTo(cx + half_w, py);
  ctx.lineTo(cx, py + half_h);
  ctx.lineTo(cx - half_w, py);
  ctx.closePath();
  ctx.fill();

  // Crisp upper-left specular rim on pedestal
  ctx.save();
  ctx.strokeStyle = rarity.pedRim;
  ctx.lineWidth = 2;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(cx - half_w + 1, py);
  ctx.lineTo(cx, py - half_h + 1);
  ctx.lineTo(cx + half_w * 0.55, py - half_h * 0.45);
  ctx.stroke();
  ctx.restore();
}

/**
 * Pure Canvas 2D 3D faceted elongated octahedron (6 vertices, 8 faces) with
 * deterministic directional lighting, 4-tone flat facet quantization, crisp
 * catch-light ridge, and optional architectural diamond pedestal.
 */
export function draw_3d_crystal(
  ctx: Canvas2DContext,
  cx: number,
  cy: number,
  radius: number,
  rarity: RarityPaletteEntry,
  opts: Crystal3DOptions = {},
): void {
  const yaw = opts.yaw ?? DEFAULT_CRYSTAL_YAW;
  const pedestal = opts.pedestal ?? true;

  ctx.save();
  ctx.setLineDash([]);
  if (pedestal) {
    draw_diamond_pedestal(ctx, cx, cy + radius * 1.18, radius * 0.86, rarity);
  }
  ctx.translate(cx, cy);

  const proj = OCT_VERTS.map((v) => project_oct(v, yaw));
  interface VisibleFace {
    readonly pts: readonly [Vec3, Vec3, Vec3];
    readonly dot: number;
    readonly depth: number;
  }

  const visible: VisibleFace[] = [];
  for (const face of OCT_FACES) {
    const a = proj[face[0]];
    const b = proj[face[1]];
    const c = proj[face[2]];
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const mx = (a[0] + b[0] + c[0]) / 3;
    const my = (a[1] + b[1] + c[1]) / 3;
    const mz = (a[2] + b[2] + c[2]) / 3;
    if (nx * mx + ny * my + nz * mz < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const n_len = Math.hypot(nx, ny, nz) || 1;
    nx /= n_len;
    ny /= n_len;
    nz /= n_len;
    if (nz <= 0.01) continue;
    const dot =
      (LIGHT_DIR[0] * nx + LIGHT_DIR[1] * ny + LIGHT_DIR[2] * nz) / LIGHT_NORM;
    visible.push({ pts: [a, b, c], dot, depth: mz });
  }
  visible.sort((f1, f2) => f1.depth - f2.depth);

  // Quantize visible faces cleanly into the 4 pure facet tones (hi/mid/side/dark)
  const ranked = [...visible].sort((a, b) => b.dot - a.dot);
  const f_tones = rarity.facets;
  const tone_map = new Map<VisibleFace, string>();
  if (ranked.length >= 4) {
    tone_map.set(ranked[0], f_tones.hi);
    tone_map.set(ranked[1], f_tones.mid);
    tone_map.set(ranked[2], f_tones.side);
    for (let k = 3; k < ranked.length; k += 1) {
      tone_map.set(ranked[k], f_tones.dark);
    }
  } else {
    ranked.forEach((f, idx) => {
      tone_map.set(
        f,
        idx === 0 ? f_tones.hi : idx === 1 ? f_tones.mid : f_tones.dark,
      );
    });
  }

  for (const f of visible) {
    const fill = tone_map.get(f) ?? f_tones.mid;
    ctx.beginPath();
    ctx.moveTo(f.pts[0][0] * radius, f.pts[0][1] * radius);
    ctx.lineTo(f.pts[1][0] * radius, f.pts[1][1] * radius);
    ctx.lineTo(f.pts[2][0] * radius, f.pts[2][1] * radius);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = fill;
    ctx.lineWidth = 0.75;
    ctx.stroke();
  }

  // Crisp specular catch-light along brightest upper-left ridge + subtle front-center ridge
  if (ranked.length > 0) {
    const top_face = ranked[0];
    const top_verts = [...top_face.pts].sort(
      (p, q) => p[0] + p[1] - (q[0] + q[1]),
    );
    ctx.strokeStyle = f_tones.edge;
    ctx.lineWidth = Math.max(2, radius * 0.055);
    ctx.lineCap = "butt";
    ctx.beginPath();
    ctx.moveTo(top_verts[0][0] * radius, top_verts[0][1] * radius);
    ctx.lineTo(top_verts[1][0] * radius, top_verts[1][1] * radius);
    ctx.stroke();

    const apex_top = proj[2];
    const front_eq = proj[4][2] >= proj[5][2] ? proj[4] : proj[5];
    ctx.save();
    ctx.globalAlpha *= 0.45;
    ctx.strokeStyle = f_tones.edge;
    ctx.lineWidth = Math.max(1.5, radius * 0.036);
    ctx.beginPath();
    ctx.moveTo(apex_top[0] * radius, apex_top[1] * radius);
    ctx.lineTo(front_eq[0] * radius, front_eq[1] * radius);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

/**
 * Draws crisp flush 4-corner precision ticks on primary slabs.
 */
export function draw_corner_ticks(
  ctx: Canvas2DContext,
  x: number,
  y: number,
  w: number,
  h: number,
  arm: number,
  thick: number,
  color: string,
): void {
  const r = x + w;
  const b = y + h;
  ctx.fillStyle = color;
  ctx.fillRect(x, y, arm, thick);
  ctx.fillRect(x, y, thick, arm);
  ctx.fillRect(r - arm, y, arm, thick);
  ctx.fillRect(r - thick, y, thick, arm);
  ctx.fillRect(x, b - thick, arm, thick);
  ctx.fillRect(x, b - arm, thick, arm);
  ctx.fillRect(r - arm, b - thick, arm, thick);
  ctx.fillRect(r - thick, b - arm, thick, arm);
}

/**
 * Draws a 2.5D architectural extruded slab panel with flat solid faces, true
 * bottom & right thickness bevel polygons, single crisp 2px outline, and
 * optional rarity top accent or precision corner ticks.
 */
export function draw_slab_panel(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: SlabPanelOptions = {},
): void {
  const T = palette.colors;
  const b_thick = opts.bottom_thick ?? 8;
  const r_thick = opts.right_thick ?? 4;
  const top_accent = opts.top_accent ?? null;

  // 1. Extruded right bevel polygon
  if (r_thick > 0) {
    ctx.fillStyle = T.slab_right;
    ctx.beginPath();
    ctx.moveTo(x + w, y);
    ctx.lineTo(x + w + r_thick, y + r_thick);
    ctx.lineTo(x + w + r_thick, y + h + b_thick);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
    ctx.fill();
  }

  // 2. Extruded bottom plinth polygon
  if (b_thick > 0) {
    ctx.fillStyle = T.slab_bottom;
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x + w + r_thick, y + h + b_thick);
    ctx.lineTo(x + r_thick, y + h + b_thick);
    ctx.closePath();
    ctx.fill();
  }

  // 3. Flat panel face
  ctx.fillStyle = T.panel;
  ctx.fillRect(x, y, w, h);

  // 4. Single crisp 2px outline
  ctx.strokeStyle = T.border;
  ctx.lineWidth = 2;
  ctx.setLineDash([]);
  ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);

  // 5. Top catch-light or 6px solid rarity bar
  if (top_accent) {
    ctx.fillStyle = top_accent.main;
    ctx.fillRect(x, y, w, 6);
    ctx.fillStyle = top_accent.facets.hi;
    ctx.fillRect(x, y, w, 2);
  } else {
    ctx.fillStyle = T.slab_rim_top;
    ctx.fillRect(x + 2, y + 1, w - 4, 2);
    ctx.fillStyle = T.slab_rim_left;
    ctx.fillRect(x + 1, y + 2, 2, h - 4);
  }

  if (opts.corners) {
    draw_corner_ticks(ctx, x, y, w, h, 30, 4, T.corner);
  }
}

/**
 * Draws a recessed machined plot/footer well with top/left shadow lip and
 * bottom/right catch-light rim (no heavy full-box outline).
 */
export function draw_recessed_well(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  x: number,
  y: number,
  w: number,
  h: number,
  fill_override?: string,
): void {
  const T = palette.colors;
  ctx.fillStyle = fill_override ?? T.panel_well;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = T.well_shadow_top;
  ctx.fillRect(x, y, w, 3);
  ctx.fillRect(x, y, 3, h);
  ctx.fillStyle = T.well_rim_bottom;
  ctx.fillRect(x, y + h - 2, w, 2);
  ctx.fillRect(x + w - 2, y, 2, h);
}

/**
 * Draws a broadcast-grade chamfered hero callout card (top-right 18px chamfer,
 * solid underside plinth, left 6px rarity prism stripe, mini 3D octahedron).
 * Automatically scales wide BigInt values so extreme intervals never overflow.
 */
export function draw_hero_callout(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  x: number,
  y: number,
  w: number,
  h: number,
  rarity: RarityPaletteEntry,
  cfg: HeroCalloutConfig,
): void {
  const T = palette.colors;
  const cut = 18;
  const plinth = 6;

  const trace_poly = (ox: number, oy: number) => {
    ctx.beginPath();
    ctx.moveTo(x + ox, y + oy);
    ctx.lineTo(x + w - cut + ox, y + oy);
    ctx.lineTo(x + w + ox, y + cut + oy);
    ctx.lineTo(x + w + ox, y + h + oy);
    ctx.lineTo(x + ox, y + h + oy);
    ctx.closePath();
  };

  // Solid underside plinth
  ctx.fillStyle = T.callout_plinth;
  trace_poly(3, plinth);
  ctx.fill();

  // Main chamfered solid body
  ctx.fillStyle = T.callout_bg;
  trace_poly(0, 0);
  ctx.fill();

  // Structural contour
  ctx.strokeStyle = T.border;
  ctx.lineWidth = 2;
  ctx.setLineDash([]);
  trace_poly(0, 0);
  ctx.stroke();

  // Left 6px rarity prism stripe + top highlight lip
  ctx.fillStyle = rarity.main;
  ctx.fillRect(x, y, 6, h);
  ctx.fillStyle = rarity.facets.hi;
  ctx.fillRect(x, y, 2.5, h);
  ctx.fillStyle = rarity.main;
  ctx.fillRect(x, y, w - cut, 2.5);

  // Mini 3D Octahedron anchored on the left inside callout
  draw_3d_crystal(ctx, x + 42, y + h / 2, 18, rarity, {
    yaw: cfg.crystal_yaw ?? DEFAULT_CRYSTAL_YAW,
    pedestal: false,
  });

  const tx = x + 78;
  const inner_right = x + w - 26;
  const inner_w = Math.max(80, inner_right - tx);

  // Line 1: Key + Hero Value + optional lighter unit
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = make_font(600, 32, "mono");
  ctx.fillStyle = rarity.text;
  ctx.fillText(cfg.title_top, tx, y + 38);
  const title_w = ctx.measureText(cfg.title_top).width;

  const val_x = tx + title_w + 16;
  let unit_reserve = 0;
  let fitted_unit = "";
  if (cfg.unit_top) {
    ctx.font = make_font(400, 30, "ui");
    const max_unit_w = Math.min(90, inner_w * 0.25);
    fitted_unit = fit_text_ellipsis(ctx, cfg.unit_top, max_unit_w);
    unit_reserve = ctx.measureText(fitted_unit).width + 10;
  }
  const avail_val_w = Math.max(1, inner_right - val_x - unit_reserve);

  let drawn_val_w: number;
  if (cfg.value.kind === "interval") {
    const val_size = fit_interval_font_size(
      ctx,
      cfg.value.start,
      cfg.value.end,
      44,
      avail_val_w,
      (sz) => make_font(600, sz, "mono"),
      10,
    );
    ctx.font = make_font(600, val_size, "mono");
    ctx.fillStyle = T.text_primary;
    drawn_val_w = draw_grouped_interval(
      ctx,
      cfg.value.start,
      cfg.value.end,
      val_x,
      y + 36,
      val_size,
      "left",
    );
  } else {
    const val_size = fit_number_font_size(
      ctx,
      cfg.value.text,
      44,
      avail_val_w,
      (sz) => make_font(600, sz, "mono"),
      10,
    );
    ctx.font = make_font(600, val_size, "mono");
    ctx.fillStyle = T.text_primary;
    drawn_val_w = draw_grouped_number(
      ctx,
      cfg.value.text,
      val_x,
      y + 36,
      val_size,
      "left",
    );
  }

  if (fitted_unit) {
    const ux = val_x + drawn_val_w + 10;
    const avail_u = inner_right - ux;
    if (avail_u > 12) {
      ctx.font = make_font(400, 30, "ui");
      ctx.fillStyle = T.text_secondary;
      ctx.fillText(fit_text_ellipsis(ctx, fitted_unit, avail_u), ux, y + 40);
    }
  }

  // Line 2: Sub-caption + Highlight
  const sub_y = y + h - 30;
  let sub_label_size = 28;
  ctx.font = make_font(400, sub_label_size, "ui");
  let fitted_sub_label = cfg.sub_label;
  let sub_w = ctx.measureText(fitted_sub_label).width;
  let sub_val_x = tx + sub_w + 12;
  let avail_sub_w = Math.max(1, inner_right - sub_val_x);

  if (cfg.sub_value.kind === "interval") {
    ctx.font = make_font(600, 16, "mono");
    const min_comfortable_w = measure_grouped_interval_width(
      ctx,
      cfg.sub_value.start,
      cfg.sub_value.end,
      16,
    );
    if (min_comfortable_w > avail_sub_w) {
      sub_label_size = 22;
      ctx.font = make_font(400, sub_label_size, "ui");
      const max_sub_label_w = Math.max(60, inner_w * 0.34);
      fitted_sub_label = fit_text_ellipsis(ctx, cfg.sub_label, max_sub_label_w);
      sub_w = ctx.measureText(fitted_sub_label).width;
      sub_val_x = tx + sub_w + 10;
      avail_sub_w = Math.max(1, inner_right - sub_val_x);
    }
  }

  ctx.font = make_font(400, sub_label_size, "ui");
  ctx.fillStyle = T.text_muted;
  ctx.fillText(fitted_sub_label, tx, sub_y);

  if (cfg.sub_value.kind === "interval") {
    const sub_size = fit_interval_font_size(
      ctx,
      cfg.sub_value.start,
      cfg.sub_value.end,
      32,
      avail_sub_w,
      (sz) => make_font(600, sz, "mono"),
      10,
    );
    ctx.font = make_font(600, sub_size, "mono");
    ctx.fillStyle = rarity.text;
    draw_grouped_interval(
      ctx,
      cfg.sub_value.start,
      cfg.sub_value.end,
      sub_val_x,
      sub_y,
      sub_size,
      "left",
    );
  } else {
    const sub_size = fit_number_font_size(
      ctx,
      cfg.sub_value.text,
      32,
      avail_sub_w,
      (sz) => make_font(600, sz, "mono"),
      10,
    );
    ctx.font = make_font(600, sub_size, "mono");
    ctx.fillStyle = rarity.text;
    ctx.fillText(
      fit_text_ellipsis(ctx, cfg.sub_value.text, avail_sub_w),
      sub_val_x,
      sub_y,
    );
  }
}

function fit_tile_value_size(
  ctx: Canvas2DContext,
  value: MetricTileValue,
  base_size: number,
  max_width: number,
  min_size: number,
): { readonly font_size: number; readonly fits: boolean } {
  if (max_width <= 0) {
    return { font_size: min_size, fits: false };
  }
  const measure_at = (sz: number): number => {
    ctx.font = make_font(600, sz, "mono");
    if (value.kind === "interval") {
      return measure_grouped_interval_width(ctx, value.start, value.end, sz);
    }
    if (value.kind === "number") {
      return measure_grouped_number_width(ctx, value.text, sz);
    }
    return ctx.measureText(value.text).width;
  };

  if (measure_at(base_size) <= max_width) {
    return { font_size: base_size, fits: true };
  }
  const font_size =
    value.kind === "interval"
      ? fit_interval_font_size(
          ctx,
          value.start,
          value.end,
          base_size,
          max_width,
          (sz) => make_font(600, sz, "mono"),
          min_size,
        )
      : fit_number_font_size(
          ctx,
          value.text,
          base_size,
          max_width,
          (sz) => make_font(600, sz, "mono"),
          min_size,
        );
  return { font_size, fits: measure_at(font_size) <= max_width + 0.5 };
}

/**
 * Symmetrical 2.5D raised metric tile with aligned 3D faceted octahedron on a
 * 2-layer diamond pedestal. Includes automatic `u64::MAX` overflow protection:
 * when a wide numeral or interval cannot coexist with the standard right-side
 * crystal at `>= 60px`, the crystal cleanly relocates as a compact `r = 18`
 * badge in the label row and the numeral claims the full inner width (down to
 * `16px`) so 20-digit values never clip or collide.
 */
export function draw_raised_metric_tile(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  rect: GeometryRect,
  cfg: RaisedMetricTileConfig,
): void {
  const T = palette.colors;
  const { x, y, width: w, height: h } = rect;
  const featured = cfg.featured === true;
  const b_thick = featured ? 8 : 6;
  const r_thick = featured ? 4 : 3;
  const tile_h = Math.max(120, h - b_thick);
  const r_set = cfg.rarity;

  // Extruded right & bottom tile bevels
  ctx.fillStyle = T.tile_right;
  ctx.beginPath();
  ctx.moveTo(x + w, y);
  ctx.lineTo(x + w + r_thick, y + r_thick);
  ctx.lineTo(x + w + r_thick, y + tile_h + b_thick);
  ctx.lineTo(x + w, y + tile_h);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = T.tile_bottom;
  ctx.beginPath();
  ctx.moveTo(x, y + tile_h);
  ctx.lineTo(x + w, y + tile_h);
  ctx.lineTo(x + w + r_thick, y + tile_h + b_thick);
  ctx.lineTo(x + r_thick, y + tile_h + b_thick);
  ctx.closePath();
  ctx.fill();

  // Base tile face + restrained semantic rarity tint
  ctx.fillStyle = T.panel_tile;
  ctx.fillRect(x, y, w, tile_h);
  ctx.fillStyle = r_set.tint;
  ctx.fillRect(x, y, w, tile_h);

  // Structural border
  ctx.save();
  ctx.strokeStyle = featured ? r_set.main : T.border;
  ctx.globalAlpha *= featured ? (palette.name === "dark" ? 0.55 : 0.45) : 0.85;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([]);
  ctx.strokeRect(x + 0.75, y + 0.75, w - 1.5, tile_h - 1.5);
  ctx.restore();

  // Crisp top specular rim
  ctx.save();
  ctx.fillStyle = featured ? r_set.facets.hi : T.tile_rim_top;
  ctx.globalAlpha *= featured ? 0.5 : 0.4;
  ctx.fillRect(x + 6, y + 1.5, w - 8, 2);
  ctx.restore();

  // Left 6px beveled rarity edge
  ctx.fillStyle = r_set.main;
  ctx.fillRect(x, y, 6, tile_h);
  ctx.fillStyle = r_set.facets.hi;
  ctx.fillRect(x, y, 2, tile_h);

  const pad_x = 36;
  const tx = x + pad_x;
  const tw = Math.max(80, w - pad_x * 2);

  // Bottom caption band geometry
  const footer_band_h = Math.min(78, Math.round(tile_h * 0.26));
  const div_y = y + tile_h - footer_band_h;
  ctx.fillStyle = T.hairline;
  ctx.fillRect(tx, div_y, tw, 1.5);

  const label_y = y + 48;
  const mid_center = (label_y + 24 + div_y) / 2;
  const crystal_r = featured ? 44 : 36;
  const crystal_cx = x + w - 82;
  const crystal_cy = mid_center - 8;
  const base_val_size = cfg.value_base_size ?? (featured ? 128 : 108);

  // Measure optional unit reserve cleanly
  const unit_text = cfg.unit ? ` ${cfg.unit}` : "";
  let unit_reserve = 0;
  let fitted_unit = "";
  if (unit_text) {
    ctx.font = make_font(400, 36, "ui");
    const max_unit_w = Math.min(tw * 0.22, ctx.measureText(unit_text).width);
    fitted_unit = fit_text_ellipsis(ctx, unit_text, max_unit_w);
    unit_reserve = ctx.measureText(fitted_unit).width + 6;
  }

  // Decide between standard right-side crystal vs compact relocated header crystal
  const avail_std_val_w = Math.max(
    0,
    crystal_cx - crystal_r - 28 - tx - unit_reserve,
  );
  const std_fit = fit_tile_value_size(
    ctx,
    cfg.value,
    base_val_size,
    avail_std_val_w,
    60,
  );
  const compact_crystal = !std_fit.fits;

  let val_size = std_fit.font_size;
  if (compact_crystal) {
    const full_avail_w = Math.max(40, tw - unit_reserve);
    val_size = fit_tile_value_size(
      ctx,
      cfg.value,
      base_val_size,
      full_avail_w,
      16,
    ).font_size;
  }

  // Row 1: Key + Label (reserving space on the right when crystal relocates here)
  const label_right_limit = compact_crystal
    ? x + w - pad_x - 46
    : x + w - pad_x;
  let cursor_x = tx;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  if (cfg.key) {
    ctx.font = make_font(600, 36, "mono");
    ctx.fillStyle = r_set.text;
    ctx.fillText(cfg.key, cursor_x, label_y);
    cursor_x += ctx.measureText(cfg.key).width + 14;
  }
  const avail_label_w = Math.max(24, label_right_limit - cursor_x);
  ctx.font = make_font(500, 34, "ui");
  ctx.fillStyle = cfg.key ? T.text_muted : r_set.text;
  ctx.fillText(
    fit_text_ellipsis(ctx, cfg.label, avail_label_w),
    cursor_x,
    label_y,
  );

  // Row 2: Value + optional unit
  const val_y = mid_center + val_size * 0.34;
  ctx.font = make_font(600, val_size, "mono");
  ctx.fillStyle = cfg.value_color ?? r_set.text;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  let drawn_val_w: number;
  if (cfg.value.kind === "interval") {
    drawn_val_w = draw_grouped_interval(
      ctx,
      cfg.value.start,
      cfg.value.end,
      tx,
      val_y,
      val_size,
      "left",
    );
  } else if (cfg.value.kind === "number") {
    drawn_val_w = draw_grouped_number(
      ctx,
      cfg.value.text,
      tx,
      val_y,
      val_size,
      "left",
    );
  } else {
    ctx.fillText(cfg.value.text, tx, val_y);
    drawn_val_w = ctx.measureText(cfg.value.text).width;
  }

  if (fitted_unit) {
    const unit_right_limit = compact_crystal
      ? x + w - pad_x
      : crystal_cx - crystal_r - 20;
    const ux = tx + drawn_val_w + 6;
    const avail_u = unit_right_limit - ux;
    if (avail_u > 8) {
      ctx.font = make_font(400, 36, "ui");
      ctx.fillStyle = T.text_secondary;
      ctx.fillText(fit_text_ellipsis(ctx, fitted_unit, avail_u), ux, val_y);
    }
  }

  // Draw the 3D faceted octahedron (standard with pedestal, or compact relocated in label row)
  const yaw = cfg.crystal_yaw ?? DEFAULT_CRYSTAL_YAW;
  if (compact_crystal) {
    draw_3d_crystal(ctx, x + w - pad_x - 20, label_y, 18, r_set, {
      yaw,
      pedestal: false,
    });
  } else {
    draw_3d_crystal(ctx, crystal_cx, crystal_cy, crystal_r, r_set, {
      yaw,
      pedestal: true,
    });
  }

  // Row 3: Caption centered inside bottom band (strictly bounded within tx .. tx + tw)
  const cap_y = div_y + footer_band_h / 2;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  if (!cfg.caption_highlight) {
    ctx.font = make_font(400, 32, "ui");
    ctx.fillStyle = T.text_muted;
    ctx.fillText(fit_text_ellipsis(ctx, cfg.caption, tw), tx, cap_y);
    return;
  }

  ctx.font = make_font(400, 32, "ui");
  ctx.fillStyle = T.text_muted;
  ctx.fillText(cfg.caption, tx, cap_y);
  const cap_w = ctx.measureText(cfg.caption).width;
  const hi_x = tx + cap_w + 10;
  const avail_hi_w = Math.max(40, tx + tw - hi_x);
  const hi = cfg.caption_highlight;
  const hi_color = hi.color ?? T.text_primary;

  if (hi.kind === "text") {
    const sz = fit_number_font_size(
      ctx,
      hi.text,
      34,
      avail_hi_w,
      (s) => make_font(600, s, "mono"),
      18,
    );
    ctx.font = make_font(600, sz, "mono");
    ctx.fillStyle = hi_color;
    ctx.fillText(fit_text_ellipsis(ctx, hi.text, avail_hi_w), hi_x, cap_y);
  } else if (hi.kind === "number") {
    const suffix = hi.unit ? ` ${hi.unit}` : "";
    let suf_reserve = 0;
    let fitted_suf = "";
    if (suffix) {
      ctx.font = make_font(400, 30, "ui");
      fitted_suf = fit_text_ellipsis(
        ctx,
        suffix,
        Math.min(avail_hi_w * 0.25, 96),
      );
      suf_reserve = ctx.measureText(fitted_suf).width + 4;
    }
    const max_num_w = Math.max(40, avail_hi_w - suf_reserve);
    const sz = fit_number_font_size(
      ctx,
      hi.text,
      34,
      max_num_w,
      (s) => make_font(600, s, "mono"),
      16,
    );
    ctx.font = make_font(600, sz, "mono");
    ctx.fillStyle = hi_color;
    const nw = draw_grouped_number(ctx, hi.text, hi_x, cap_y, sz, "left");
    if (fitted_suf) {
      const ux = hi_x + nw + 4;
      const rem_u = tx + tw - ux;
      if (rem_u > 8) {
        ctx.font = make_font(400, 30, "ui");
        ctx.fillStyle = T.text_secondary;
        ctx.fillText(fit_text_ellipsis(ctx, fitted_suf, rem_u), ux, cap_y);
      }
    }
  } else if (hi.kind === "interval") {
    const sz = fit_interval_font_size(
      ctx,
      hi.start,
      hi.end,
      34,
      avail_hi_w,
      (s) => make_font(600, s, "mono"),
      10,
    );
    ctx.font = make_font(600, sz, "mono");
    ctx.fillStyle = hi_color;
    draw_grouped_interval(ctx, hi.start, hi.end, hi_x, cap_y, sz, "left");
  } else {
    // survivors_pair: "<actual>（≥ <min>）" with thin-gap grouping on both integers
    const actual_str = String(hi.actual);
    const min_str = String(hi.min);
    const mid_sep = "（≥ ";
    const end_sep = "）";

    const measure_pair = (sz: number): number => {
      ctx.font = make_font(600, sz, "mono");
      return (
        measure_grouped_number_width(ctx, actual_str, sz) +
        ctx.measureText(mid_sep).width +
        measure_grouped_number_width(ctx, min_str, sz) +
        ctx.measureText(end_sep).width
      );
    };

    let sz = 32;
    while (sz > 16 && measure_pair(sz) > avail_hi_w) {
      sz -= 1;
    }
    ctx.font = make_font(600, sz, "mono");
    ctx.fillStyle = hi_color;
    let cx_cur = hi_x;
    cx_cur += draw_grouped_number(ctx, actual_str, cx_cur, cap_y, sz, "left");
    ctx.fillText(mid_sep, cx_cur, cap_y);
    cx_cur += ctx.measureText(mid_sep).width;
    cx_cur += draw_grouped_number(ctx, min_str, cx_cur, cap_y, sz, "left");
    ctx.fillText(end_sep, cx_cur, cap_y);
  }
}
