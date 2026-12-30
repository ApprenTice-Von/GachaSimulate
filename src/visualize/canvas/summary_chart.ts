import type { CurveViewModel } from "../data/curve_model";
import type { StatisticKey } from "../types/cdf";
import type { DisplayField } from "../types/display_config";
import {
  draw_section_heading,
  draw_termination_pk_bar,
  draw_unit_slot,
  format_rate_percent,
} from "./common";
import {
  DEFAULT_CRYSTAL_YAW,
  draw_3d_crystal,
  draw_recessed_well,
  draw_slab_panel,
} from "./geometry_3d";
import type { Rect } from "./layout";
import {
  draw_grouped_number,
  fit_number_font_size,
  fit_text_ellipsis,
  measure_grouped_number_width,
} from "./text";
import {
  get_visualize_palette,
  make_font,
  type Canvas2DContext,
  type RarityTier,
  type VisualizePalette,
} from "./theme";

const RULER_PRECISION = 1_000_000_000n;
const RULER_DIVISOR = 1_000_000_000;

const KPI_CARDS = [
  {
    key: "P50" as const,
    tier: "gold" as RarityTier,
    title_cn: "中位数 · 第 50 百分位",
    hint: "至少 50% 结果不超过该值",
  },
  {
    key: "MEAN" as const,
    tier: "purple" as RarityTier,
    title_cn: "平均值 · 数学期望",
    hint: "≤ 均值占比 ",
  },
  {
    key: "P95" as const,
    tier: "red" as RarityTier,
    title_cn: "高分位 · 第 95 百分位",
    hint: "至少 95% 结果不超过该值",
  },
] as const;

const INDEX_COLUMNS: readonly {
  readonly key: StatisticKey;
  readonly tier: RarityTier;
  readonly desc: string;
}[] = [
  { key: "MIN", tier: "gray", desc: "最小结果" },
  { key: "P5", tier: "green", desc: "第 5 百分位" },
  { key: "P25", tier: "blue", desc: "第 25 百分位" },
  { key: "P75", tier: "blue", desc: "第 75 百分位" },
  { key: "MAX", tier: "gray", desc: "最大结果" },
];

interface SummaryLayoutStyle {
  readonly card_gap: number;
  readonly card_pad_x: number;
  readonly kpi_row1_y: number;
  readonly kpi_label_size: number;
  readonly kpi_desc_size: number;
  readonly kpi_value_base: number;
  readonly kpi_value_min_std: number;
  readonly kpi_unit_size: number;
  readonly kpi_hint_size: number;
  readonly kpi_footer_h: number;
  readonly kpi_crystal_r: number;
  readonly kpi_crystal_right_inset: number;
  readonly kpi_compact_crystal_r: number;
  readonly tier2_pad_x: number;
  readonly tier2_header_y: number;
  readonly tier2_heading_size: number;
  readonly ruler_well_top: number;
  readonly ruler_well_h: number;
  readonly ruler_rail_y_offset: number;
  readonly ruler_band_h: number;
  readonly ruler_label_size: number;
  readonly ruler_sub_label_size: number;
  readonly index_label_size: number;
  readonly index_desc_size: number;
  readonly index_value_base: number;
  readonly index_unit_size: number;
  readonly pk_bar_height: number;
  readonly pk_heading_size: number;
  readonly pk_legend_size: number;
  readonly pk_legend_pct_size: number;
  readonly pk_pad_x: number;
  readonly pk_heading_y: number;
  readonly pk_bar_y: number;
}

const FULL_SCENE_STYLE: SummaryLayoutStyle = {
  card_gap: 42,
  card_pad_x: 52,
  kpi_row1_y: 66,
  kpi_label_size: 44,
  kpi_desc_size: 34,
  kpi_value_base: 186,
  kpi_value_min_std: 72,
  kpi_unit_size: 48,
  kpi_hint_size: 35,
  kpi_footer_h: 104,
  kpi_crystal_r: 68,
  kpi_crystal_right_inset: 134,
  kpi_compact_crystal_r: 22,
  tier2_pad_x: 52,
  tier2_header_y: 56,
  tier2_heading_size: 40,
  ruler_well_top: 108,
  ruler_well_h: 228,
  ruler_rail_y_offset: 122,
  ruler_band_h: 40,
  ruler_label_size: 34,
  ruler_sub_label_size: 32,
  index_label_size: 38,
  index_desc_size: 32,
  index_value_base: 84,
  index_unit_size: 34,
  pk_bar_height: 78,
  pk_heading_size: 40,
  pk_legend_size: 34,
  pk_legend_pct_size: 38,
  pk_pad_x: 52,
  pk_heading_y: 52,
  pk_bar_y: 114,
};

const PREVIEW_STYLE: SummaryLayoutStyle = {
  card_gap: 28,
  card_pad_x: 36,
  kpi_row1_y: 50,
  kpi_label_size: 36,
  kpi_desc_size: 28,
  kpi_value_base: 126,
  kpi_value_min_std: 52,
  kpi_unit_size: 34,
  kpi_hint_size: 28,
  kpi_footer_h: 78,
  kpi_crystal_r: 46,
  kpi_crystal_right_inset: 96,
  kpi_compact_crystal_r: 16,
  tier2_pad_x: 36,
  tier2_header_y: 44,
  tier2_heading_size: 34,
  ruler_well_top: 84,
  ruler_well_h: 174,
  ruler_rail_y_offset: 94,
  ruler_band_h: 30,
  ruler_label_size: 28,
  ruler_sub_label_size: 26,
  index_label_size: 30,
  index_desc_size: 26,
  index_value_base: 60,
  index_unit_size: 28,
  pk_bar_height: 54,
  pk_heading_size: 34,
  pk_legend_size: 28,
  pk_legend_pct_size: 30,
  pk_pad_x: 36,
  pk_heading_y: 42,
  pk_bar_y: 88,
};

function compute_ruler_ratio(
  value: bigint,
  min_val: bigint,
  max_val: bigint,
): number {
  if (max_val <= min_val) return 0.5;
  if (value <= min_val) return 0;
  if (value >= max_val) return 1;
  const scaled = ((value - min_val) * RULER_PRECISION) / (max_val - min_val);
  return Number(scaled) / RULER_DIVISOR;
}

interface PlacedRulerLabel {
  readonly key: string;
  readonly text: string;
  readonly anchor_x: number;
  readonly color: string;
  label_x: number;
  readonly width: number;
}

/**
 * Resolves horizontal overlaps among a row of centered labels along
 * `[min_x, max_x]` while keeping every label strictly within bounds.
 */
function place_horizontal_labels(
  items: readonly Omit<PlacedRulerLabel, "label_x">[],
  min_x: number,
  max_x: number,
  gap: number,
): PlacedRulerLabel[] {
  if (items.length === 0) return [];
  const placed: PlacedRulerLabel[] = [...items]
    .sort((a, b) => a.anchor_x - b.anchor_x)
    .map((item) => ({
      ...item,
      label_x: Math.min(
        Math.max(item.anchor_x, min_x + item.width / 2),
        max_x - item.width / 2,
      ),
    }));

  for (let i = 1; i < placed.length; i += 1) {
    const prev = placed[i - 1];
    const curr = placed[i];
    const min_center = prev.label_x + prev.width / 2 + gap + curr.width / 2;
    if (curr.label_x < min_center) {
      curr.label_x = min_center;
    }
  }

  const last = placed[placed.length - 1];
  const overflow = last.label_x + last.width / 2 - max_x;
  if (overflow > 0) {
    last.label_x -= overflow;
    for (let i = placed.length - 2; i >= 0; i -= 1) {
      const next = placed[i + 1];
      const curr = placed[i];
      const max_center = next.label_x - next.width / 2 - gap - curr.width / 2;
      if (curr.label_x > max_center) {
        curr.label_x = max_center;
      }
    }
  }

  for (const item of placed) {
    item.label_x = Math.min(
      Math.max(item.label_x, min_x + item.width / 2),
      max_x - item.width / 2,
    );
  }
  return placed;
}

function draw_kpi_tier(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  data: CurveViewModel,
  tier_rect: Rect,
  style: SummaryLayoutStyle,
): void {
  const T = palette.colors;
  const card_w = (tier_rect.width - style.card_gap * 2) / 3;
  const unit_suffix = data.result_item_unit ? ` ${data.result_item_unit}` : "";

  for (let i = 0; i < KPI_CARDS.length; i += 1) {
    const def = KPI_CARDS[i];
    const r_set = palette.rarity[def.tier];
    const reading = data.statistic[def.key];
    const cx = tier_rect.x + i * (card_w + style.card_gap);
    const cy = tier_rect.y;
    const ch = tier_rect.height;

    draw_slab_panel(ctx, palette, cx, cy, card_w, ch, {
      top_accent: r_set,
      bottom_thick: 6,
      right_thick: 3,
    });

    const ix = cx + style.card_pad_x;
    const iw = card_w - style.card_pad_x * 2;
    const row1_y = cy + style.kpi_row1_y;

    const div_y = cy + ch - style.kpi_footer_h;
    ctx.fillStyle = T.hairline;
    ctx.fillRect(ix, div_y, iw, 1.5);

    const mid_y = (row1_y + 26 + div_y) / 2;
    const crystal_cx = cx + card_w - style.kpi_crystal_right_inset;
    const crystal_cy = mid_y - 8;

    // Measure optional unit reserve
    let unit_reserve = 0;
    let fitted_unit = "";
    if (unit_suffix) {
      ctx.font = make_font(400, style.kpi_unit_size, "ui");
      const max_u = Math.min(iw * 0.24, ctx.measureText(unit_suffix).width);
      fitted_unit = fit_text_ellipsis(ctx, unit_suffix, max_u);
      unit_reserve = ctx.measureText(fitted_unit).width + 10;
    }

    // Check if value + unit coexist cleanly with full right-side 3D crystal
    const avail_std_num_w = Math.max(
      0,
      crystal_cx - style.kpi_crystal_r - 36 - ix - unit_reserve,
    );
    const std_size = fit_number_font_size(
      ctx,
      reading.text,
      style.kpi_value_base,
      avail_std_num_w,
      (sz) => make_font(600, sz, "mono"),
      style.kpi_value_min_std,
    );
    ctx.font = make_font(600, std_size, "mono");
    const std_fits =
      measure_grouped_number_width(ctx, reading.text, std_size) <=
      avail_std_num_w + 0.5;

    const compact_crystal = !std_fits;
    const val_size = compact_crystal
      ? fit_number_font_size(
          ctx,
          reading.text,
          style.kpi_value_base,
          Math.max(80, iw - unit_reserve),
          (sz) => make_font(600, sz, "mono"),
          28,
        )
      : std_size;

    // Row 1: Key + Chinese title (reserving room if compact crystal moves here)
    const row1_right = compact_crystal
      ? cx + card_w - style.card_pad_x - style.kpi_compact_crystal_r * 2 - 16
      : cx + card_w - style.card_pad_x;
    ctx.font = make_font(600, style.kpi_label_size, "mono");
    ctx.fillStyle = r_set.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(def.key, ix, row1_y);
    const kw = ctx.measureText(def.key).width;

    ctx.font = make_font(500, style.kpi_desc_size, "ui");
    ctx.fillStyle = T.text_secondary;
    const avail_desc = Math.max(40, row1_right - (ix + kw + 18));
    ctx.fillText(
      fit_text_ellipsis(ctx, def.title_cn, avail_desc),
      ix + kw + 18,
      row1_y,
    );

    // Hero Value + optional unit
    const val_y = mid_y + val_size * 0.34;
    ctx.font = make_font(600, val_size, "mono");
    ctx.fillStyle = r_set.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const num_w = draw_grouped_number(
      ctx,
      reading.text,
      ix,
      val_y,
      val_size,
      "left",
    );

    if (fitted_unit) {
      const unit_right = compact_crystal
        ? ix + iw
        : crystal_cx - style.kpi_crystal_r - 24;
      const ux = ix + num_w + 10;
      const avail_u = unit_right - ux;
      if (avail_u > 8) {
        ctx.font = make_font(400, style.kpi_unit_size, "ui");
        ctx.fillStyle = T.text_secondary;
        ctx.fillText(fit_text_ellipsis(ctx, fitted_unit, avail_u), ux, val_y);
      }
    }

    // 3D Octahedron + diamond pedestal (or compact relocated header crystal for u64::MAX)
    if (compact_crystal) {
      draw_3d_crystal(
        ctx,
        cx + card_w - style.card_pad_x - style.kpi_compact_crystal_r,
        row1_y,
        style.kpi_compact_crystal_r,
        r_set,
        { yaw: DEFAULT_CRYSTAL_YAW, pedestal: false },
      );
    } else {
      draw_3d_crystal(ctx, crystal_cx, crystal_cy, style.kpi_crystal_r, r_set, {
        yaw: DEFAULT_CRYSTAL_YAW,
        pedestal: true,
      });
    }

    // Bottom caption anchored cleanly below hairline
    const cap_y = div_y + style.kpi_footer_h / 2;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    if (def.key === "MEAN") {
      ctx.font = make_font(500, style.kpi_hint_size, "ui");
      ctx.fillStyle = T.text_muted;
      ctx.fillText(def.hint, ix, cap_y);
      const hw = ctx.measureText(def.hint).width;
      ctx.font = make_font(600, style.kpi_hint_size + 3, "mono");
      ctx.fillStyle = r_set.text;
      ctx.fillText(
        format_rate_percent(data.statistic.MEAN_LEVEL),
        ix + hw + 6,
        cap_y,
      );
    } else {
      ctx.font = make_font(500, style.kpi_hint_size, "ui");
      ctx.fillStyle = T.text_muted;
      ctx.fillText(fit_text_ellipsis(ctx, def.hint, iw), ix, cap_y);
    }
  }
}

function draw_quantile_span_and_index_tier(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  data: CurveViewModel,
  tier_rect: Rect,
  style: SummaryLayoutStyle,
): void {
  const T = palette.colors;
  const R = palette.rarity;
  const stat = data.statistic;
  const min_val = stat.MIN.value;
  const max_val = stat.MAX.value;
  const iqr_span =
    stat.P75.value >= stat.P25.value ? stat.P75.value - stat.P25.value : 0n;

  draw_slab_panel(
    ctx,
    palette,
    tier_rect.x,
    tier_rect.y,
    tier_rect.width,
    tier_rect.height,
    { bottom_thick: 8, right_thick: 4 },
  );

  const inner_x = tier_rect.x + style.tier2_pad_x;
  const inner_w = tier_rect.width - style.tier2_pad_x * 2;
  const header_cy = tier_rect.y + style.tier2_header_y;

  draw_section_heading(
    ctx,
    palette,
    "分布跨度与分位索引",
    inner_x,
    header_cy,
    style.tier2_heading_size,
  );

  // Right-aligned IQR badge (bounded cleanly for extreme u64::MAX spans)
  const unit_suffix = data.result_item_unit ? ` ${data.result_item_unit}` : "";
  const iqr_prefix = "P25–P75 跨度 ";
  const max_iqr_badge_w = Math.floor(inner_w * 0.48);
  const badge_label_sz = Math.max(26, style.ruler_label_size);
  ctx.font = make_font(400, badge_label_sz, "ui");
  const prefix_w = ctx.measureText(iqr_prefix).width;
  const fitted_unit = unit_suffix
    ? fit_text_ellipsis(ctx, unit_suffix, Math.floor(max_iqr_badge_w * 0.25))
    : "";
  const unit_w = fitted_unit ? ctx.measureText(fitted_unit).width : 0;
  const max_num_w = Math.max(80, max_iqr_badge_w - prefix_w - unit_w - 8);
  const iqr_num_text = iqr_span.toString();
  const iqr_num_size = fit_number_font_size(
    ctx,
    iqr_num_text,
    badge_label_sz + 4,
    max_num_w,
    (sz) => make_font(600, sz, "mono"),
    20,
  );
  ctx.font = make_font(600, iqr_num_size, "mono");
  const iqr_num_w = measure_grouped_number_width(
    ctx,
    iqr_num_text,
    iqr_num_size,
  );
  const right_edge = inner_x + inner_w;
  if (fitted_unit) {
    ctx.font = make_font(400, badge_label_sz, "ui");
    ctx.fillStyle = T.text_muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(fitted_unit, right_edge, header_cy);
  }
  ctx.font = make_font(600, iqr_num_size, "mono");
  ctx.fillStyle = R.blue.text;
  draw_grouped_number(
    ctx,
    iqr_num_text,
    right_edge - unit_w,
    header_cy,
    iqr_num_size,
    "right",
  );
  ctx.font = make_font(400, badge_label_sz, "ui");
  ctx.fillStyle = T.text_muted;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(iqr_prefix, right_edge - unit_w - iqr_num_w - 6, header_cy);

  // Recessed quantile ruler stage
  const ruler_well_y = tier_rect.y + style.ruler_well_top;
  const max_well_h = Math.max(
    120,
    Math.round((tier_rect.height - style.ruler_well_top - 28) * 0.56),
  );
  const ruler_well_h = Math.min(style.ruler_well_h, max_well_h);
  draw_recessed_well(
    ctx,
    palette,
    inner_x,
    ruler_well_y,
    inner_w,
    ruler_well_h,
  );

  const rail_pad_x = 56;
  const rail_l = inner_x + rail_pad_x;
  const rail_w = Math.max(100, inner_w - rail_pad_x * 2);
  const rail_r = rail_l + rail_w;
  const rail_y =
    ruler_well_y +
    Math.round((style.ruler_rail_y_offset / style.ruler_well_h) * ruler_well_h);
  const pos_x = (v: bigint) =>
    rail_l + compute_ruler_ratio(v, min_val, max_val) * rail_w;

  // Precision ruler track (12px) + end caps + quartile micro-ticks
  ctx.fillStyle = T.ruler_track;
  ctx.fillRect(rail_l, rail_y - 6, rail_w, 12);
  ctx.fillStyle = T.axis_line;
  ctx.fillRect(rail_l - 2, rail_y - 22, 4, 44);
  ctx.fillRect(rail_r - 2, rail_y - 22, 4, 44);
  for (const frac of [0.25, 0.5, 0.75]) {
    const gx = rail_l + frac * rail_w;
    ctx.fillStyle = T.hairline;
    ctx.fillRect(gx - 1, rail_y - 12, 2, 24);
  }

  // Substantive beveled P25–P75 blue IQR band
  const p25_x = pos_x(stat.P25.value);
  const p75_x = pos_x(stat.P75.value);
  const iqr_w = Math.max(6, p75_x - p25_x);
  const band_h = style.ruler_band_h;
  const half_b = band_h / 2;
  ctx.fillStyle = T.iqr_fill;
  ctx.fillRect(p25_x, rail_y - half_b, iqr_w, band_h);
  ctx.fillStyle = R.blue.facets.hi;
  ctx.fillRect(p25_x, rail_y - half_b, iqr_w, 4);
  ctx.fillStyle = R.blue.main;
  ctx.fillRect(p25_x, rail_y + half_b - 4, iqr_w, 4);
  ctx.fillRect(p25_x - 2, rail_y - half_b, 4, band_h);
  ctx.fillRect(p25_x + iqr_w - 2, rail_y - half_b, 4, band_h);

  // Anchor points: P5 green, P95 red, P50 gold, MEAN purple hollow diamond
  const p5_x = pos_x(stat.P5.value);
  const p50_x = pos_x(stat.P50.value);
  const mean_x = pos_x(stat.MEAN.value);
  const p95_x = pos_x(stat.P95.value);

  ctx.beginPath();
  ctx.arc(p5_x, rail_y, 9, 0, Math.PI * 2);
  ctx.fillStyle = R.green.main;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(p95_x, rail_y, 17, 0, Math.PI * 2);
  ctx.fillStyle = T.panel_well;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(p95_x, rail_y, 11, 0, Math.PI * 2);
  ctx.fillStyle = R.red.main;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(p50_x, rail_y, 19, 0, Math.PI * 2);
  ctx.fillStyle = T.panel_well;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(p50_x, rail_y, 13, 0, Math.PI * 2);
  ctx.fillStyle = R.gold.main;
  ctx.fill();

  const dr = 16;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(mean_x, rail_y - dr);
  ctx.lineTo(mean_x + dr, rail_y);
  ctx.lineTo(mean_x, rail_y + dr);
  ctx.lineTo(mean_x - dr, rail_y);
  ctx.closePath();
  ctx.fillStyle = T.panel_well;
  ctx.fill();
  ctx.strokeStyle = R.purple.main;
  ctx.lineWidth = 5;
  ctx.setLineDash([]);
  ctx.stroke();
  ctx.restore();

  // Upper collision-avoided labels (P50, MEAN, P95)
  ctx.font = make_font(600, style.ruler_label_size, "mono");
  const upper_specs = [
    { key: "P50", text: "P50", anchor_x: p50_x, color: R.gold.text },
    { key: "MEAN", text: "MEAN", anchor_x: mean_x, color: R.purple.text },
    { key: "P95", text: "P95", anchor_x: p95_x, color: R.red.text },
  ].map((s) => ({ ...s, width: ctx.measureText(s.text).width + 12 }));
  const upper_placed = place_horizontal_labels(upper_specs, rail_l, rail_r, 18);
  const stem_top = Math.max(
    ruler_well_y + style.ruler_label_size + 14,
    rail_y - 48,
  );

  for (const u of upper_placed) {
    ctx.strokeStyle = u.color;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(u.anchor_x, rail_y - Math.max(22, half_b + 4));
    ctx.lineTo(u.label_x, stem_top);
    ctx.stroke();

    ctx.font = make_font(600, style.ruler_label_size, "mono");
    ctx.fillStyle = u.color;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(u.text, u.label_x, stem_top - 6);
  }

  // Lower collision-avoided labels (MIN, P5, P25, P75, MAX; or MIN = MAX)
  ctx.font = make_font(600, style.ruler_sub_label_size, "mono");
  const lower_specs =
    max_val <= min_val
      ? [
          {
            key: "CONST",
            text: "MIN = MAX",
            anchor_x: rail_l + rail_w / 2,
            color: R.gray.text,
            width: ctx.measureText("MIN = MAX").width + 8,
          },
        ]
      : [
          { key: "MIN", text: "MIN", anchor_x: rail_l, color: R.gray.text },
          { key: "P5", text: "P5", anchor_x: p5_x, color: R.green.text },
          { key: "P25", text: "P25", anchor_x: p25_x, color: R.blue.text },
          { key: "P75", text: "P75", anchor_x: p75_x, color: R.blue.text },
          { key: "MAX", text: "MAX", anchor_x: rail_r, color: R.gray.text },
        ].map((s) => ({ ...s, width: ctx.measureText(s.text).width + 8 }));
  const lower_placed = place_horizontal_labels(lower_specs, rail_l, rail_r, 14);
  const lower_y = Math.min(
    ruler_well_y + ruler_well_h - style.ruler_sub_label_size - 10,
    rail_y + Math.max(26, half_b + 14),
  );
  ctx.font = make_font(600, style.ruler_sub_label_size, "mono");
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const l of lower_placed) {
    ctx.fillStyle = l.color;
    ctx.fillText(l.text, l.label_x, lower_y);
  }

  // Tightly paired 5-column index strip (MIN / P5 / P25 / P75 / MAX)
  const strip_top = ruler_well_y + ruler_well_h + 22;
  const strip_bottom = tier_rect.y + tier_rect.height - 26;
  const strip_h = Math.max(96, strip_bottom - strip_top);
  const strip_mid = strip_top + strip_h / 2;
  const col_w = inner_w / INDEX_COLUMNS.length;

  for (let i = 0; i < INDEX_COLUMNS.length; i += 1) {
    const col = INDEX_COLUMNS[i];
    const reading = stat[col.key];
    const col_x = inner_x + i * col_w;
    const pad = i === 0 ? 0 : Math.min(40, Math.round(col_w * 0.06));
    const cell_x = col_x + pad;
    const cell_w = col_w - pad - (i < INDEX_COLUMNS.length - 1 ? 24 : 0);

    if (i > 0) {
      ctx.fillStyle = T.hairline;
      ctx.fillRect(col_x, strip_top + 12, 1.5, Math.max(20, strip_h - 24));
    }

    const label_y = strip_mid - Math.round(strip_h * 0.24);
    ctx.font = make_font(600, style.index_label_size, "mono");
    ctx.fillStyle = R[col.tier].text;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(col.key, cell_x, label_y);
    const kw = ctx.measureText(col.key).width;

    ctx.font = make_font(500, style.index_desc_size, "ui");
    ctx.fillStyle = T.text_muted;
    const avail_desc = Math.max(20, cell_w - kw - 14);
    ctx.fillText(
      fit_text_ellipsis(ctx, col.desc, avail_desc),
      cell_x + kw + 14,
      label_y,
    );

    ctx.font = make_font(400, style.index_unit_size, "ui");
    const desired_unit_w = unit_suffix
      ? Math.min(cell_w * 0.25, ctx.measureText(unit_suffix).width)
      : 0;
    const max_num_w = Math.max(
      60,
      cell_w - (desired_unit_w > 0 ? desired_unit_w + 8 : 0),
    );
    const val_size = fit_number_font_size(
      ctx,
      reading.text,
      style.index_value_base,
      max_num_w,
      (sz) => make_font(600, sz, "mono"),
      24,
    );

    const val_y = strip_mid + Math.round(strip_h * 0.34);
    ctx.font = make_font(600, val_size, "mono");
    ctx.fillStyle = T.text_primary;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const num_w = draw_grouped_number(
      ctx,
      reading.text,
      cell_x,
      val_y,
      val_size,
      "left",
    );

    if (unit_suffix) {
      const ux = cell_x + num_w + 6;
      const avail_u = cell_x + cell_w - ux;
      if (avail_u > 8) {
        ctx.font = make_font(400, style.index_unit_size, "ui");
        ctx.fillStyle = T.text_secondary;
        ctx.fillText(fit_text_ellipsis(ctx, unit_suffix, avail_u), ux, val_y);
      }
    }
  }
}

function draw_three_tier_summary(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  data: CurveViewModel,
  area: Rect,
  style: SummaryLayoutStyle,
  tier_gap: number,
): void {
  const avail_h = area.height - tier_gap * 2;
  const t1_h = Math.round(avail_h * 0.37);
  const t2_h = Math.round(avail_h * 0.39);
  const t3_h = avail_h - t1_h - t2_h;

  const tier1: Rect = { x: area.x, y: area.y, width: area.width, height: t1_h };
  const tier2: Rect = {
    x: area.x,
    y: tier1.y + tier1.height + tier_gap,
    width: area.width,
    height: t2_h,
  };
  const tier3: Rect = {
    x: area.x,
    y: tier2.y + tier2.height + tier_gap,
    width: area.width,
    height: t3_h,
  };

  draw_kpi_tier(ctx, palette, data, tier1, style);
  draw_quantile_span_and_index_tier(ctx, palette, data, tier2, style);
  draw_termination_pk_bar(ctx, palette, tier3, data.termination_reason, {
    bar_height: style.pk_bar_height,
    heading_font_size: style.pk_heading_size,
    legend_font_size: style.pk_legend_size,
    legend_pct_size: style.pk_legend_pct_size,
    padding_x: style.pk_pad_x,
    heading_offset_y: style.pk_heading_y,
    bar_offset_y: style.pk_bar_y,
    draw_card_frame: true,
  });
}

/**
 * Renders the static 3-tier Core Metrics Overview body in the 3840x2160 full
 * scene. Ignores animation time completely and emits zero gradients.
 */
export function draw_summary_body(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  body_rect: Rect,
  unit_rect: Rect | null,
  hidden_fields?: ReadonlySet<DisplayField>,
): void {
  const palette = get_visualize_palette(data.theme);
  const heading_cy = body_rect.y + 26;

  draw_section_heading(ctx, palette, "核心指标", body_rect.x, heading_cy, 42);
  if (unit_rect) {
    draw_unit_slot(
      ctx,
      palette,
      data.result_item_unit,
      unit_rect,
      1,
      hidden_fields,
    );
  }

  const tiers_top = body_rect.y + 68;
  const tiers_area: Rect = {
    x: body_rect.x,
    y: tiers_top,
    width: body_rect.width,
    height: body_rect.y + body_rect.height - tiers_top,
  };

  draw_three_tier_summary(ctx, palette, data, tiers_area, FULL_SCENE_STYLE, 38);
}

/**
 * Renders the compact 2800x1400 static Summary preview using the exact same
 * v3 Light & Dark slab, 3D crystal, quantile ruler, and beveled PK bar styling.
 */
export function draw_summary_preview(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  width: number,
  height: number,
): void {
  const palette = get_visualize_palette(data.theme);
  ctx.fillStyle = palette.colors.canvas;
  ctx.fillRect(0, 0, width, height);

  const pad_x = 40;
  const pad_y = 32;
  const area: Rect = {
    x: pad_x,
    y: pad_y,
    width: width - pad_x * 2,
    height: height - pad_y * 2,
  };

  draw_three_tier_summary(ctx, palette, data, area, PREVIEW_STYLE, 24);
}
