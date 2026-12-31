import {
  draw_metric_motif,
  draw_mini_motif,
  type MetricMotifKind,
  type MotifRarityKey,
} from "./motif_3d";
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

export interface SlabPanelOptions {
  readonly bottom_thick?: number;
  readonly right_thick?: number;
  readonly top_accent?: RarityPaletteEntry | null;
  readonly tint?: string | null;
  readonly border_color?: string | null;
  readonly border_alpha?: number;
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
  readonly motif_kind: MetricMotifKind;
  readonly motif_rarity: MotifRarityKey;
  readonly motif_reveal?: number;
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
  readonly motif_kind: MetricMotifKind;
  readonly motif_rarity: MotifRarityKey;
  readonly motif_reveal?: number;
  readonly value: MetricTileValue;
  readonly value_color?: string;
  readonly value_base_size?: number;
  readonly unit?: string;
  readonly caption: string;
  readonly caption_highlight?: MetricTileCaptionHighlight;
}

/**
 * Draws a crisp architectural mono code chip (`P50`, `MEAN`, `MODE`, `IQR`,
 * `STD`, `P95`) with subtle rarity tint fill and hairline contour, returning
 * its exact horizontal width so the adjacent Chinese descriptor aligns cleanly.
 */
export function draw_rarity_key_chip(
  ctx: Canvas2DContext,
  x: number,
  center_y: number,
  key_text: string,
  rarity: RarityPaletteEntry,
  font_size: number,
): number {
  ctx.font = make_font(600, font_size, "mono");
  const text_w = ctx.measureText(key_text).width;
  const pad_x = Math.max(10, Math.round(font_size * 0.34));
  const chip_w = Math.ceil(text_w + pad_x * 2);
  const chip_h = Math.round(font_size * 1.24);
  const chip_y = center_y - chip_h / 2;

  ctx.fillStyle = rarity.chip_bg;
  ctx.fillRect(x, chip_y, chip_w, chip_h);

  ctx.strokeStyle = rarity.chip_border;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([]);
  ctx.strokeRect(x + 0.75, chip_y + 0.75, chip_w - 1.5, chip_h - 1.5);

  ctx.fillStyle = rarity.text;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(key_text, x + chip_w / 2, center_y + 0.5);

  return chip_w;
}

/**
 * Draws crisp flush 4-corner precision registration ticks on primary slabs.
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
 * bottom & right thickness bevel polygons, single crisp 2px outline, machined
 * 3-plane rarity top bezel (or top/left catch-light hairlines), and optional
 * precision 4-corner registration ticks. Zero gradients.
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

  // 3. Flat panel face + optional semantic wash
  ctx.fillStyle = T.panel;
  ctx.fillRect(x, y, w, h);
  if (opts.tint) {
    ctx.fillStyle = opts.tint;
    ctx.fillRect(x, y, w, h);
  }

  // 4. Single crisp 2px structural outline
  ctx.save();
  ctx.strokeStyle = opts.border_color ?? T.border;
  if (opts.border_alpha !== undefined) {
    ctx.globalAlpha *= opts.border_alpha;
  }
  ctx.lineWidth = 2;
  ctx.setLineDash([]);
  ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  ctx.restore();

  // 5. Machined 3-plane 6px rarity top bezel or clean top/left catch-light rims
  if (top_accent) {
    ctx.fillStyle = top_accent.main;
    ctx.fillRect(x, y, w, 6);
    ctx.fillStyle = top_accent.facets.hi;
    ctx.fillRect(x, y, w, 2);
    ctx.save();
    ctx.globalAlpha *= palette.name === "dark" ? 0.48 : 0.22;
    ctx.fillStyle = T.well_shadow_top;
    ctx.fillRect(x, y + 4.5, w, 1.5);
    ctx.restore();
  } else {
    ctx.fillStyle = T.slab_rim_top;
    ctx.fillRect(x + 2, y + 1, w - 4, 2);
    ctx.fillStyle = T.slab_rim_left;
    ctx.fillRect(x + 1, y + 2, 2, h - 4);
  }

  if (opts.corners) {
    draw_corner_ticks(ctx, x + 1, y + 1, w - 2, h - 2, 22, 2.5, T.corner);
  }
}

/**
 * Draws a recessed machined plot/footer well with 2-step top/left shadow lip
 * and bottom/right catch-light bevel (100% flat fills, zero gradients).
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

  // Outer 1px crisp structural recess border
  ctx.strokeStyle = T.hairline;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

  // Primary 3px inner top & left shadow overhang + 2px softer inner bevel step
  ctx.fillStyle = T.well_shadow_top;
  ctx.fillRect(x, y, w, 3);
  ctx.fillRect(x, y, 3, h);
  ctx.fillStyle = T.well_shadow_inner;
  ctx.fillRect(x + 3, y + 3, Math.max(0, w - 5), 2);
  ctx.fillRect(x + 3, y + 3, 2, Math.max(0, h - 5));

  // Bottom & right catch-light bevel
  ctx.fillStyle = T.well_rim_bottom;
  ctx.fillRect(x + 1, y + h - 2, Math.max(0, w - 2), 2);
  ctx.fillRect(x + w - 2, y + 1, 2, Math.max(0, h - 2));
}

/**
 * Draws a precision chamfered hero callout card (top-right 18px chamfer, solid
 * underside plinth, machined 6px rarity left stripe, 2.5px top gold lip, lower
 * machined inset band, and mini 2:1 dimetric monolith emblem). Automatically
 * scales wide BigInt intervals so extreme values never overflow.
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

  // Main chamfered solid body + clipped machined lower caption band
  ctx.fillStyle = T.callout_bg;
  trace_poly(0, 0);
  ctx.fill();

  const split_y = y + Math.round(h * 0.56);
  ctx.save();
  trace_poly(0, 0);
  ctx.clip();
  ctx.fillStyle = T.panel_inset;
  ctx.fillRect(x, split_y, w, h - (split_y - y));
  ctx.fillStyle = T.hairline;
  ctx.fillRect(x + 76, split_y, Math.max(0, w - 96), 1.5);
  ctx.restore();

  // Continuous rarity-tinted structural contour across the 45-degree chamfer
  ctx.save();
  ctx.strokeStyle = rarity.main;
  ctx.globalAlpha *= palette.name === "dark" ? 0.56 : 0.48;
  ctx.lineWidth = 2;
  ctx.setLineDash([]);
  trace_poly(0, 0);
  ctx.stroke();
  ctx.restore();

  // Left 6px machined rarity prism stripe + top 2.5px gold lip (`w - 18`)
  ctx.fillStyle = rarity.main;
  ctx.fillRect(x, y, 6, h);
  ctx.fillStyle = rarity.facets.hi;
  ctx.fillRect(x, y, 2, h);
  ctx.save();
  ctx.globalAlpha *= palette.name === "dark" ? 0.45 : 0.22;
  ctx.fillStyle = T.well_shadow_top;
  ctx.fillRect(x + 4.5, y, 1.5, h);
  ctx.restore();
  ctx.fillStyle = rarity.main;
  ctx.fillRect(x, y, w - cut, 2.5);

  // Mini 2:1 dimetric monolith anchored cleanly on the left inside callout
  draw_mini_motif(
    ctx,
    x + 43,
    y + h / 2,
    20,
    cfg.motif_kind,
    cfg.motif_rarity,
    palette.motif,
    cfg.motif_reveal ?? 1,
  );

  const tx = x + 78;
  const inner_right = x + w - 24;
  const inner_w = Math.max(80, inner_right - tx);

  // Line 1: Key + Hero Value + optional lighter unit
  const line1_y = y + Math.round((split_y - y) / 2) + 2;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = make_font(600, 30, "mono");
  ctx.fillStyle = rarity.text;
  ctx.fillText(cfg.title_top, tx, line1_y);
  const title_w = ctx.measureText(cfg.title_top).width;

  const val_x = tx + title_w + 14;
  let unit_reserve = 0;
  let fitted_unit = "";
  if (cfg.unit_top) {
    ctx.font = make_font(400, 28, "ui");
    const max_unit_w = Math.min(86, inner_w * 0.25);
    fitted_unit = fit_text_ellipsis(ctx, cfg.unit_top, max_unit_w);
    unit_reserve = ctx.measureText(fitted_unit).width + 8;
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
      line1_y - 1,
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
      line1_y - 1,
      val_size,
      "left",
    );
  }

  if (fitted_unit) {
    const ux = val_x + drawn_val_w + 8;
    const avail_u = inner_right - ux;
    if (avail_u > 12) {
      ctx.font = make_font(400, 28, "ui");
      ctx.fillStyle = T.text_secondary;
      ctx.fillText(
        fit_text_ellipsis(ctx, fitted_unit, avail_u),
        ux,
        line1_y + 3,
      );
    }
  }

  // Line 2: Sub-caption + Highlight inside machined lower band
  const sub_y = split_y + Math.round((y + h - split_y) / 2);
  let sub_label_size = 27;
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
      30,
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
      30,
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
 * Symmetrical 2.5D raised metric tile with machined lower footer plinth,
 * architectural key chip, and bespoke 2:1 dimetric semantic monolith. Includes
 * automatic `u64::MAX` overflow protection: when a wide numeral or interval
 * cannot coexist with the standard right-side sculpture at `>= 60px`, the
 * monolith relocates as a compact `r = 18` emblem in the eyebrow row and the
 * numeral claims the full inner width (down to `16px`) with zero overflow.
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

  // Machined lower footer plinth band (subtle recessed inset under divider)
  const pad_x = 34;
  const tx = x + pad_x;
  const tw = Math.max(80, w - pad_x * 2);
  const footer_band_h = Math.min(76, Math.round(tile_h * 0.26));
  const div_y = y + tile_h - footer_band_h;

  ctx.fillStyle = T.panel_inset;
  ctx.fillRect(x + 6, div_y, Math.max(0, w - 7.5), footer_band_h - 1.5);
  ctx.fillStyle = T.hairline;
  ctx.fillRect(x + 6, div_y, Math.max(0, w - 7.5), 1.5);

  // Structural border
  ctx.save();
  ctx.strokeStyle = featured ? r_set.main : T.border;
  ctx.globalAlpha *= featured ? (palette.name === "dark" ? 0.54 : 0.44) : 0.88;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([]);
  ctx.strokeRect(x + 0.75, y + 0.75, w - 1.5, tile_h - 1.5);
  ctx.restore();

  // Crisp top specular rim
  ctx.save();
  ctx.fillStyle = featured ? r_set.facets.hi : T.tile_rim_top;
  ctx.globalAlpha *= featured ? 0.52 : 0.55;
  ctx.fillRect(x + 6, y + 1.5, w - 8, 2);
  ctx.restore();

  // Left 6px machined 3-plane rarity bevel edge
  ctx.fillStyle = r_set.main;
  ctx.fillRect(x, y, 6, tile_h);
  ctx.fillStyle = r_set.facets.hi;
  ctx.fillRect(x, y, 2, tile_h);
  ctx.save();
  ctx.globalAlpha *= palette.name === "dark" ? 0.45 : 0.2;
  ctx.fillStyle = T.well_shadow_top;
  ctx.fillRect(x + 4.5, y, 1.5, tile_h);
  ctx.restore();

  const label_y = y + 48;
  const mid_center = (label_y + 24 + div_y) / 2;
  const motif_size = featured ? 52 : 46;
  const motif_cx = x + w - 102;
  const motif_cy = mid_center + 4;
  const base_val_size = cfg.value_base_size ?? (featured ? 124 : 104);

  // Measure optional unit cleanly (NO leading space — calibrated explicit gap)
  const unit_text = cfg.unit ? cfg.unit.trim() : "";
  const unit_gap = 12;
  let unit_reserve = 0;
  let fitted_unit = "";
  if (unit_text) {
    ctx.font = make_font(400, 34, "ui");
    const max_unit_w = Math.min(tw * 0.22, ctx.measureText(unit_text).width);
    fitted_unit = fit_text_ellipsis(ctx, unit_text, max_unit_w);
    unit_reserve = ctx.measureText(fitted_unit).width + unit_gap;
  }

  // Decide between standard right-side 3D monolith vs compact relocated eyebrow emblem
  const motif_left_bound = motif_cx - motif_size * 1.18;
  const avail_std_val_w = Math.max(
    0,
    motif_left_bound - 24 - tx - unit_reserve,
  );
  const std_fit = fit_tile_value_size(
    ctx,
    cfg.value,
    base_val_size,
    avail_std_val_w,
    60,
  );
  const compact_motif = !std_fit.fits;

  let val_size = std_fit.font_size;
  if (compact_motif) {
    const full_avail_w = Math.max(40, tw - unit_reserve);
    val_size = fit_tile_value_size(
      ctx,
      cfg.value,
      base_val_size,
      full_avail_w,
      16,
    ).font_size;
  }

  // Row 1: Architectural key chip (or precision pip) + Chinese descriptor
  const label_right_limit = compact_motif ? x + w - pad_x - 48 : x + w - pad_x;
  let cursor_x = tx;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  if (cfg.key) {
    const chip_w = draw_rarity_key_chip(
      ctx,
      cursor_x,
      label_y,
      cfg.key,
      r_set,
      32,
    );
    cursor_x += chip_w + 14;
  } else {
    // Crisp 8x8px chamfered rarity indicator diamond for unkeyed Hazard tiles
    const pr = 5.5;
    const px = cursor_x + pr;
    ctx.fillStyle = r_set.main;
    ctx.beginPath();
    ctx.moveTo(px, label_y - pr);
    ctx.lineTo(px + pr, label_y);
    ctx.lineTo(px, label_y + pr);
    ctx.lineTo(px - pr, label_y);
    ctx.closePath();
    ctx.fill();
    cursor_x += pr * 2 + 12;
  }

  const avail_label_w = Math.max(24, label_right_limit - cursor_x);
  ctx.font = make_font(500, 34, "ui");
  ctx.fillStyle = cfg.key ? T.text_secondary : r_set.text;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(
    fit_text_ellipsis(ctx, cfg.label, avail_label_w),
    cursor_x,
    label_y,
  );

  // Row 2: Hero Value + tightened optical unit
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
    const unit_right_limit = compact_motif
      ? x + w - pad_x
      : motif_left_bound - 14;
    const ux = tx + drawn_val_w + unit_gap;
    const avail_u = unit_right_limit - ux;
    if (avail_u > 8) {
      ctx.font = make_font(400, 34, "ui");
      ctx.fillStyle = T.text_secondary;
      ctx.fillText(fit_text_ellipsis(ctx, fitted_unit, avail_u), ux, val_y - 2);
    }
  }

  // Draw the 2:1 dimetric semantic monolith (full plinth or compact eyebrow emblem)
  const reveal = cfg.motif_reveal ?? 1;
  if (compact_motif) {
    draw_mini_motif(
      ctx,
      x + w - pad_x - 20,
      label_y,
      18,
      cfg.motif_kind,
      cfg.motif_rarity,
      palette.motif,
      reveal,
    );
  } else {
    draw_metric_motif(
      ctx,
      motif_cx,
      motif_cy,
      motif_size,
      cfg.motif_kind,
      cfg.motif_rarity,
      palette.motif,
      reveal,
    );
  }

  // Row 3: Machined footer telemetry band (left caption, right-aligned highlight)
  const cap_y = div_y + footer_band_h / 2;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  if (!cfg.caption_highlight) {
    ctx.font = make_font(400, 30, "ui");
    ctx.fillStyle = T.text_muted;
    ctx.fillText(fit_text_ellipsis(ctx, cfg.caption, tw), tx, cap_y);
    return;
  }

  ctx.font = make_font(400, 30, "ui");
  ctx.fillStyle = T.text_muted;
  ctx.fillText(cfg.caption, tx, cap_y);
  const cap_w = ctx.measureText(cfg.caption).width;
  const min_hi_x = tx + cap_w + 14;
  const right_edge = tx + tw;
  const avail_hi_w = Math.max(40, right_edge - min_hi_x);
  const hi = cfg.caption_highlight;
  const hi_color = hi.color ?? T.text_primary;

  if (hi.kind === "text") {
    const sz = fit_number_font_size(
      ctx,
      hi.text,
      32,
      avail_hi_w,
      (s) => make_font(600, s, "mono"),
      18,
    );
    ctx.font = make_font(600, sz, "mono");
    const fitted = fit_text_ellipsis(ctx, hi.text, avail_hi_w);
    const fw = ctx.measureText(fitted).width;
    ctx.fillStyle = hi_color;
    ctx.textAlign = "left";
    ctx.fillText(fitted, Math.max(min_hi_x, right_edge - fw), cap_y);
  } else if (hi.kind === "number") {
    const suffix = hi.unit ? hi.unit.trim() : "";
    const suf_gap = 8;
    let suf_reserve = 0;
    let fitted_suf = "";
    if (suffix) {
      ctx.font = make_font(400, 28, "ui");
      fitted_suf = fit_text_ellipsis(
        ctx,
        suffix,
        Math.min(avail_hi_w * 0.25, 92),
      );
      suf_reserve = ctx.measureText(fitted_suf).width + suf_gap;
    }
    const max_num_w = Math.max(40, avail_hi_w - suf_reserve);
    const sz = fit_number_font_size(
      ctx,
      hi.text,
      32,
      max_num_w,
      (s) => make_font(600, s, "mono"),
      16,
    );
    ctx.font = make_font(600, sz, "mono");
    const num_w = measure_grouped_number_width(ctx, hi.text, sz);
    const total_w = num_w + (fitted_suf ? suf_reserve : 0);
    const start_x = Math.max(min_hi_x, right_edge - total_w);

    ctx.fillStyle = hi_color;
    const nw = draw_grouped_number(ctx, hi.text, start_x, cap_y, sz, "left");
    if (fitted_suf) {
      const ux = start_x + nw + suf_gap;
      const rem_u = right_edge - ux;
      if (rem_u > 8) {
        ctx.font = make_font(400, 28, "ui");
        ctx.fillStyle = T.text_secondary;
        ctx.textAlign = "left";
        ctx.fillText(fit_text_ellipsis(ctx, fitted_suf, rem_u), ux, cap_y + 1);
      }
    }
  } else if (hi.kind === "interval") {
    const sz = fit_interval_font_size(
      ctx,
      hi.start,
      hi.end,
      32,
      avail_hi_w,
      (s) => make_font(600, s, "mono"),
      10,
    );
    ctx.font = make_font(600, sz, "mono");
    const int_w = measure_grouped_interval_width(ctx, hi.start, hi.end, sz);
    const start_x = Math.max(min_hi_x, right_edge - int_w);
    ctx.fillStyle = hi_color;
    draw_grouped_interval(ctx, hi.start, hi.end, start_x, cap_y, sz, "left");
  } else {
    // survivors_pair: "<actual>（≥ <min>）" right-aligned with thin-gap grouping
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

    let sz = 30;
    while (sz > 16 && measure_pair(sz) > avail_hi_w) {
      sz -= 1;
    }
    const pair_w = measure_pair(sz);
    ctx.font = make_font(600, sz, "mono");
    ctx.fillStyle = hi_color;
    ctx.textAlign = "left";
    let cx_cur = Math.max(min_hi_x, right_edge - pair_w);
    cx_cur += draw_grouped_number(ctx, actual_str, cx_cur, cap_y, sz, "left");
    ctx.fillText(mid_sep, cx_cur, cap_y);
    cx_cur += ctx.measureText(mid_sep).width;
    cx_cur += draw_grouped_number(ctx, min_str, cx_cur, cap_y, sz, "left");
    ctx.fillText(end_sep, cx_cur, cap_y);
  }
}
