import type { CurveViewModel } from "../data/curve_model";
import type { StatisticKey } from "../types/cdf";
import type { DisplayField } from "../types/display_config";
import {
  draw_chart_shell,
  draw_section_label,
  draw_termination_pk_bar,
  draw_unit_slot,
  format_rate_percent,
} from "./common";
import { SCENE_GEOMETRY, type Rect } from "./layout";
import {
  draw_grouped_number,
  fit_number_font_size,
  fit_text_ellipsis,
  measure_grouped_number_width,
} from "./text";
import {
  make_font,
  VISUALIZE_COLORS,
  VISUALIZE_FONT_SIZES,
  VISUALIZE_MARKER_COLORS,
  type Canvas2DContext,
} from "./theme";

const RULER_PRECISION = 1_000_000_000n;
const RULER_DIVISOR = 1_000_000_000;

const KPI_CARDS = [
  {
    key: "P50" as const,
    title_cn: "中位数 · 第 50 百分位",
    hint: "一半模拟结果不超过该值",
  },
  {
    key: "MEAN" as const,
    title_cn: "平均值",
    hint: "",
  },
  {
    key: "P95" as const,
    title_cn: "高分位 · 第 95 百分位",
    hint: "95% 模拟结果不超过该值",
  },
] as const;

const INDEX_COLUMNS: readonly {
  readonly key: StatisticKey;
  readonly desc: string;
}[] = [
  { key: "MIN", desc: "最小结果" },
  { key: "P5", desc: "第 5 百分位" },
  { key: "P25", desc: "第 25 百分位" },
  { key: "P75", desc: "第 75 百分位" },
  { key: "MAX", desc: "最大结果" },
];

interface SummaryLayoutStyle {
  readonly card_gap: number;
  readonly card_pad_x: number;
  readonly card_pad_y: number;
  readonly kpi_label_size: number;
  readonly kpi_desc_size: number;
  readonly kpi_value_base: number;
  readonly kpi_unit_size: number;
  readonly kpi_hint_size: number;
  readonly tier2_pad_x: number;
  readonly tier2_pad_y: number;
  readonly ruler_label_size: number;
  readonly ruler_sub_label_size: number;
  readonly index_label_size: number;
  readonly index_desc_size: number;
  readonly index_value_base: number;
  readonly index_unit_size: number;
  readonly pk_bar_height: number;
  readonly pk_heading_size: number;
  readonly pk_legend_size: number;
  readonly pk_pad_x: number;
  readonly pk_pad_top: number;
}

const FULL_SCENE_STYLE: SummaryLayoutStyle = {
  card_gap: 40,
  card_pad_x: 48,
  card_pad_y: 40,
  kpi_label_size: VISUALIZE_FONT_SIZES.heading,
  kpi_desc_size: VISUALIZE_FONT_SIZES.content,
  kpi_value_base: 164,
  kpi_unit_size: 46,
  kpi_hint_size: VISUALIZE_FONT_SIZES.meta,
  tier2_pad_x: 48,
  tier2_pad_y: 30,
  ruler_label_size: VISUALIZE_FONT_SIZES.content,
  ruler_sub_label_size: VISUALIZE_FONT_SIZES.meta,
  index_label_size: VISUALIZE_FONT_SIZES.body,
  index_desc_size: VISUALIZE_FONT_SIZES.meta,
  index_value_base: VISUALIZE_FONT_SIZES.value,
  index_unit_size: VISUALIZE_FONT_SIZES.meta,
  pk_bar_height: 56,
  pk_heading_size: VISUALIZE_FONT_SIZES.body,
  pk_legend_size: VISUALIZE_FONT_SIZES.content,
  pk_pad_x: 48,
  pk_pad_top: 28,
};

const PREVIEW_STYLE: SummaryLayoutStyle = {
  card_gap: 28,
  card_pad_x: 36,
  card_pad_y: 28,
  kpi_label_size: 40,
  kpi_desc_size: 32,
  kpi_value_base: 124,
  kpi_unit_size: 36,
  kpi_hint_size: 28,
  tier2_pad_x: 36,
  tier2_pad_y: 22,
  ruler_label_size: 32,
  ruler_sub_label_size: 26,
  index_label_size: 34,
  index_desc_size: 26,
  index_value_base: 60,
  index_unit_size: 28,
  pk_bar_height: 44,
  pk_heading_size: 36,
  pk_legend_size: 30,
  pk_pad_x: 36,
  pk_pad_top: 22,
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

  // Forward pass: push overlapping right neighbors rightward
  for (let i = 1; i < placed.length; i += 1) {
    const prev = placed[i - 1];
    const curr = placed[i];
    const min_center = prev.label_x + prev.width / 2 + gap + curr.width / 2;
    if (curr.label_x < min_center) {
      curr.label_x = min_center;
    }
  }

  // Backward pass: clamp last inside max_x and cascade leftward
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

  // Final safety clamp inside [min_x, max_x]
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
  data: CurveViewModel,
  tier_rect: Rect,
  style: SummaryLayoutStyle,
): void {
  const card_w = (tier_rect.width - style.card_gap * 2) / 3;
  const unit_suffix = data.result_item_unit ? ` ${data.result_item_unit}` : "";

  for (let i = 0; i < KPI_CARDS.length; i += 1) {
    const def = KPI_CARDS[i];
    const reading = data.statistic[def.key];
    const color = VISUALIZE_MARKER_COLORS[def.key];
    const card_x = tier_rect.x + i * (card_w + style.card_gap);
    const card_y = tier_rect.y;
    const card_h = tier_rect.height;

    // Flat solid card surface + crisp 2px border + 6px solid top accent bar (zero gradients)
    ctx.fillStyle = VISUALIZE_COLORS.panel;
    ctx.fillRect(card_x, card_y, card_w, card_h);
    ctx.strokeStyle = VISUALIZE_COLORS.cdf_border;
    ctx.lineWidth = 2;
    ctx.strokeRect(card_x + 1, card_y + 1, card_w - 2, card_h - 2);
    ctx.fillStyle = color;
    ctx.fillRect(card_x, card_y, card_w, 6);

    const inner_x = card_x + style.card_pad_x;
    const inner_w = card_w - style.card_pad_x * 2;
    const top_y = card_y + style.card_pad_y + style.kpi_label_size / 2;

    // Key badge + Chinese title
    ctx.font = make_font(600, style.kpi_label_size, "mono");
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(def.key, inner_x, top_y);
    const key_w = ctx.measureText(def.key).width;

    ctx.font = make_font(400, style.kpi_desc_size, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    const avail_desc = Math.max(40, inner_w - key_w - 20);
    ctx.fillText(
      fit_text_ellipsis(ctx, def.title_cn, avail_desc),
      inner_x + key_w + 20,
      top_y,
    );

    // Hero SemiBold grouped value + unit
    ctx.font = make_font(400, style.kpi_unit_size, "ui");
    const desired_unit_w = unit_suffix
      ? Math.min(inner_w * 0.24, ctx.measureText(unit_suffix).width)
      : 0;
    const max_num_w = inner_w - (desired_unit_w > 0 ? desired_unit_w + 12 : 0);
    const value_font_size = fit_number_font_size(
      ctx,
      reading.text,
      style.kpi_value_base,
      max_num_w,
      (sz) => make_font(600, sz, "mono"),
      36,
    );

    const value_baseline = card_y + card_h * 0.56 + value_font_size * 0.34;
    ctx.font = make_font(600, value_font_size, "mono");
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const num_w = draw_grouped_number(
      ctx,
      reading.text,
      inner_x,
      value_baseline,
      value_font_size,
      "left",
    );

    if (unit_suffix) {
      const unit_x = inner_x + num_w + 10;
      const avail_unit = inner_x + inner_w - unit_x;
      if (avail_unit > 0) {
        ctx.font = make_font(400, style.kpi_unit_size, "ui");
        ctx.fillStyle = VISUALIZE_COLORS.text_muted;
        ctx.fillText(
          fit_text_ellipsis(ctx, unit_suffix, avail_unit),
          unit_x,
          value_baseline,
        );
      }
    }

    // Bottom sub-reading line (MEAN shows <= mean percentage; P50/P95 show crisp concise hint)
    const bottom_cy =
      card_y + card_h - style.card_pad_y - style.kpi_hint_size / 2;
    if (def.key === "MEAN") {
      const level_label = "≤ 均值占比 ";
      const level_value = format_rate_percent(data.statistic.MEAN_LEVEL);
      ctx.font = make_font(400, style.kpi_hint_size, "ui");
      ctx.fillStyle = VISUALIZE_COLORS.text_faint;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(level_label, inner_x, bottom_cy);
      const lw = ctx.measureText(level_label).width;

      ctx.font = make_font(600, style.kpi_hint_size + 4, "mono");
      ctx.fillStyle = VISUALIZE_COLORS.rarity_purple;
      ctx.fillText(level_value, inner_x + lw + 4, bottom_cy);
    } else {
      ctx.font = make_font(400, style.kpi_hint_size, "ui");
      ctx.fillStyle = VISUALIZE_COLORS.text_faint;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        fit_text_ellipsis(ctx, def.hint, inner_w),
        inner_x,
        bottom_cy,
      );
    }
  }
}

function draw_quantile_span_and_index_tier(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  tier_rect: Rect,
  style: SummaryLayoutStyle,
): void {
  const stat = data.statistic;
  const min_val = stat.MIN.value;
  const max_val = stat.MAX.value;
  const iqr_span =
    stat.P75.value >= stat.P25.value ? stat.P75.value - stat.P25.value : 0n;

  // Flat solid panel frame (zero gradients)
  ctx.fillStyle = VISUALIZE_COLORS.panel;
  ctx.fillRect(tier_rect.x, tier_rect.y, tier_rect.width, tier_rect.height);
  ctx.strokeStyle = VISUALIZE_COLORS.cdf_border;
  ctx.lineWidth = 2;
  ctx.strokeRect(
    tier_rect.x + 1,
    tier_rect.y + 1,
    tier_rect.width - 2,
    tier_rect.height - 2,
  );

  const inner_x = tier_rect.x + style.tier2_pad_x;
  const inner_w = tier_rect.width - style.tier2_pad_x * 2;
  const header_cy = tier_rect.y + style.tier2_pad_y + style.pk_heading_size / 2;

  draw_section_label(
    ctx,
    "分布跨度与分位索引",
    VISUALIZE_COLORS.section_accent,
    inner_x,
    header_cy,
    style.pk_heading_size,
  );

  // Right-aligned IQR span badge (bounded so extreme u64::MAX / long units never collide with heading)
  const unit_suffix = data.result_item_unit ? ` ${data.result_item_unit}` : "";
  const iqr_prefix = "P25–P75 跨度 ";
  const max_iqr_badge_w = Math.floor(inner_w * 0.48);
  ctx.font = make_font(400, style.ruler_sub_label_size, "ui");
  const prefix_w = ctx.measureText(iqr_prefix).width;
  const max_unit_w = Math.floor(max_iqr_badge_w * 0.25);
  const fitted_unit = unit_suffix
    ? fit_text_ellipsis(ctx, unit_suffix, max_unit_w)
    : "";
  const unit_w = fitted_unit ? ctx.measureText(fitted_unit).width : 0;
  const max_num_w = Math.max(80, max_iqr_badge_w - prefix_w - unit_w - 8);
  const iqr_num_text = iqr_span.toString();
  const iqr_num_size = fit_number_font_size(
    ctx,
    iqr_num_text,
    style.ruler_sub_label_size + 2,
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
    ctx.font = make_font(400, style.ruler_sub_label_size, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(fitted_unit, right_edge, header_cy);
  }
  ctx.font = make_font(600, iqr_num_size, "mono");
  ctx.fillStyle = VISUALIZE_COLORS.iqr_band_stroke;
  draw_grouped_number(
    ctx,
    iqr_num_text,
    right_edge - unit_w,
    header_cy,
    iqr_num_size,
    "right",
  );
  ctx.font = make_font(400, style.ruler_sub_label_size, "ui");
  ctx.fillStyle = VISUALIZE_COLORS.text_faint;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(iqr_prefix, right_edge - unit_w - iqr_num_w - 4, header_cy);

  // Split remaining height into Upper Half (geometric ruler) and Lower Half (5-column index strip)
  const content_top =
    tier_rect.y + style.tier2_pad_y + style.pk_heading_size + 14;
  const content_h =
    tier_rect.y + tier_rect.height - style.tier2_pad_y - content_top;
  const ruler_h = Math.round(content_h * 0.52);
  const divider_y = content_top + ruler_h;

  // --- Upper Half: Pure geometric horizontal quantile span ruler ---
  const rail_pad_x = 40;
  const rail_left = inner_x + rail_pad_x;
  const rail_w = Math.max(100, inner_w - rail_pad_x * 2);
  const rail_right = rail_left + rail_w;
  const rail_cy = content_top + ruler_h * 0.56;
  const pos_x = (val: bigint) =>
    rail_left + compute_ruler_ratio(val, min_val, max_val) * rail_w;

  // Full MIN — MAX track rail
  const track_h = 10;
  ctx.fillStyle = VISUALIZE_COLORS.ruler_track;
  ctx.fillRect(rail_left, rail_cy - track_h / 2, rail_w, track_h);

  // Crisp end caps at MIN & MAX
  ctx.fillStyle = VISUALIZE_COLORS.hairline_strong;
  ctx.fillRect(rail_left - 2, rail_cy - 18, 4, 36);
  ctx.fillRect(rail_right - 2, rail_cy - 18, 4, 36);

  // Highlighted P25–P75 IQR thick band (flat alpha fill + solid top/bottom strokes)
  const p25_x = pos_x(stat.P25.value);
  const p75_x = pos_x(stat.P75.value);
  const iqr_w = Math.max(6, p75_x - p25_x);
  const band_h = 28;
  ctx.fillStyle = VISUALIZE_COLORS.iqr_band_fill;
  ctx.fillRect(p25_x, rail_cy - band_h / 2, iqr_w, band_h);
  ctx.fillStyle = VISUALIZE_COLORS.iqr_band_stroke;
  ctx.fillRect(p25_x, rail_cy - band_h / 2, iqr_w, 3);
  ctx.fillRect(p25_x, rail_cy + band_h / 2 - 3, iqr_w, 3);
  ctx.fillRect(p25_x - 2, rail_cy - band_h / 2, 4, band_h);
  ctx.fillRect(p25_x + iqr_w - 2, rail_cy - band_h / 2, 4, band_h);

  // Anchor markers on the rail: P5, P50, MEAN, P95
  const p5_x = pos_x(stat.P5.value);
  const p50_x = pos_x(stat.P50.value);
  const mean_x = pos_x(stat.MEAN.value);
  const p95_x = pos_x(stat.P95.value);

  // P5 small neutral dot
  ctx.beginPath();
  ctx.arc(p5_x, rail_cy, 8, 0, Math.PI * 2);
  ctx.fillStyle = VISUALIZE_MARKER_COLORS.P5;
  ctx.fill();

  // P95 dot with dark cutout ring
  ctx.beginPath();
  ctx.arc(p95_x, rail_cy, 15, 0, Math.PI * 2);
  ctx.fillStyle = VISUALIZE_COLORS.panel;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(p95_x, rail_cy, 10, 0, Math.PI * 2);
  ctx.fillStyle = VISUALIZE_MARKER_COLORS.P95;
  ctx.fill();

  // P50 dot with dark cutout ring
  ctx.beginPath();
  ctx.arc(p50_x, rail_cy, 17, 0, Math.PI * 2);
  ctx.fillStyle = VISUALIZE_COLORS.panel;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(p50_x, rail_cy, 12, 0, Math.PI * 2);
  ctx.fillStyle = VISUALIZE_MARKER_COLORS.P50;
  ctx.fill();

  // MEAN hollow purple diamond (matching VISUALIZATION_DESIGN.md)
  const dr = 14;
  ctx.beginPath();
  ctx.moveTo(mean_x, rail_cy - dr);
  ctx.lineTo(mean_x + dr, rail_cy);
  ctx.lineTo(mean_x, rail_cy + dr);
  ctx.lineTo(mean_x - dr, rail_cy);
  ctx.closePath();
  ctx.fillStyle = VISUALIZE_COLORS.panel;
  ctx.fill();
  ctx.strokeStyle = VISUALIZE_MARKER_COLORS.MEAN;
  ctx.lineWidth = 4;
  ctx.stroke();

  // Upper collision-avoided labels: P50, MEAN, P95
  ctx.font = make_font(600, style.ruler_label_size, "mono");
  const upper_specs = [
    {
      key: "P50",
      text: "P50",
      anchor_x: p50_x,
      color: VISUALIZE_MARKER_COLORS.P50,
    },
    {
      key: "MEAN",
      text: "MEAN",
      anchor_x: mean_x,
      color: VISUALIZE_MARKER_COLORS.MEAN,
    },
    {
      key: "P95",
      text: "P95",
      anchor_x: p95_x,
      color: VISUALIZE_MARKER_COLORS.P95,
    },
  ].map((s) => ({
    ...s,
    width: ctx.measureText(s.text).width + 12,
  }));
  const upper_placed = place_horizontal_labels(
    upper_specs,
    rail_left,
    rail_right,
    18,
  );
  const upper_label_y = rail_cy - band_h / 2 - 22;

  for (const item of upper_placed) {
    // Short leader line connecting anchor to label
    ctx.strokeStyle = item.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(item.anchor_x, rail_cy - band_h / 2 - 2);
    ctx.lineTo(item.label_x, upper_label_y + 4);
    ctx.stroke();

    ctx.font = make_font(600, style.ruler_label_size, "mono");
    ctx.fillStyle = item.color;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(item.text, item.label_x, upper_label_y);
  }

  // Lower collision-avoided anchor labels: MIN, P5, P25, P75, MAX
  ctx.font = make_font(400, style.ruler_sub_label_size, "mono");
  const lower_candidates =
    max_val <= min_val
      ? [
          {
            key: "CONST",
            text: "MIN = MAX",
            anchor_x: rail_left + rail_w / 2,
            color: VISUALIZE_COLORS.text_faint,
            width: ctx.measureText("MIN = MAX").width + 8,
          },
        ]
      : [
          {
            key: "MIN",
            text: "MIN",
            anchor_x: rail_left,
            color: VISUALIZE_COLORS.text_faint,
          },
          {
            key: "P5",
            text: "P5",
            anchor_x: p5_x,
            color: VISUALIZE_MARKER_COLORS.P5,
          },
          {
            key: "P25",
            text: "P25",
            anchor_x: p25_x,
            color: VISUALIZE_COLORS.iqr_band_stroke,
          },
          {
            key: "P75",
            text: "P75",
            anchor_x: p75_x,
            color: VISUALIZE_COLORS.iqr_band_stroke,
          },
          {
            key: "MAX",
            text: "MAX",
            anchor_x: rail_right,
            color: VISUALIZE_COLORS.text_faint,
          },
        ].map((s) => ({
          ...s,
          width: ctx.measureText(s.text).width + 8,
        }));

  const lower_placed = place_horizontal_labels(
    lower_candidates,
    rail_left,
    rail_right,
    14,
  );
  const lower_label_y = rail_cy + band_h / 2 + 16;
  ctx.font = make_font(400, style.ruler_sub_label_size, "mono");
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const item of lower_placed) {
    ctx.fillStyle = item.color;
    ctx.fillText(item.text, item.label_x, lower_label_y);
  }

  // Horizontal hairline separating ruler from 5-column index strip
  ctx.fillStyle = VISUALIZE_COLORS.hairline;
  ctx.fillRect(inner_x, divider_y, inner_w, 2);

  // --- Lower Half: 5-column large-font index strip (MIN, P5, P25, P75, MAX) ---
  const strip_top = divider_y + 16;
  const strip_h =
    tier_rect.y + tier_rect.height - style.tier2_pad_y - strip_top;
  const col_w = inner_w / INDEX_COLUMNS.length;

  for (let i = 0; i < INDEX_COLUMNS.length; i += 1) {
    const col = INDEX_COLUMNS[i];
    const reading = stat[col.key];
    const col_x = inner_x + i * col_w;
    const cell_pad = i === 0 ? 0 : 28;
    const cell_x = col_x + cell_pad;
    const cell_w = col_w - cell_pad - (i < INDEX_COLUMNS.length - 1 ? 24 : 0);

    if (i > 0) {
      ctx.fillStyle = VISUALIZE_COLORS.hairline;
      ctx.fillRect(col_x, strip_top + 6, 2, Math.max(20, strip_h - 12));
    }

    // Label + description row
    const label_y = strip_top + style.index_label_size * 0.65;
    ctx.font = make_font(600, style.index_label_size, "mono");
    ctx.fillStyle = VISUALIZE_MARKER_COLORS[col.key];
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(col.key, cell_x, label_y);
    const key_w = ctx.measureText(col.key).width;

    ctx.font = make_font(400, style.index_desc_size, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    const avail_desc = Math.max(20, cell_w - key_w - 14);
    ctx.fillText(
      fit_text_ellipsis(ctx, col.desc, avail_desc),
      cell_x + key_w + 14,
      label_y,
    );

    // Value + optional unit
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
      26,
    );

    const val_baseline = strip_top + strip_h - 12;
    ctx.font = make_font(600, val_size, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_primary;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const num_w = draw_grouped_number(
      ctx,
      reading.text,
      cell_x,
      val_baseline,
      val_size,
      "left",
    );

    if (unit_suffix) {
      const ux = cell_x + num_w + 8;
      const avail_u = cell_x + cell_w - ux;
      if (avail_u > 0) {
        ctx.font = make_font(400, style.index_unit_size, "ui");
        ctx.fillStyle = VISUALIZE_COLORS.text_muted;
        ctx.fillText(
          fit_text_ellipsis(ctx, unit_suffix, avail_u),
          ux,
          val_baseline,
        );
      }
    }
  }
}

function draw_three_tier_summary(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  area: Rect,
  style: SummaryLayoutStyle,
  tier_gap: number,
): void {
  const avail_h = area.height - tier_gap * 2;
  const tier1_h = Math.round(avail_h * 0.39);
  const tier2_h = Math.round(avail_h * 0.37);
  const tier3_h = avail_h - tier1_h - tier2_h;

  const tier1: Rect = {
    x: area.x,
    y: area.y,
    width: area.width,
    height: tier1_h,
  };
  const tier2: Rect = {
    x: area.x,
    y: tier1.y + tier1.height + tier_gap,
    width: area.width,
    height: tier2_h,
  };
  const tier3: Rect = {
    x: area.x,
    y: tier2.y + tier2.height + tier_gap,
    width: area.width,
    height: tier3_h,
  };

  draw_kpi_tier(ctx, data, tier1, style);
  draw_quantile_span_and_index_tier(ctx, data, tier2, style);
  draw_termination_pk_bar(ctx, tier3, data.termination_reason, {
    bar_height: style.pk_bar_height,
    heading_font_size: style.pk_heading_size,
    legend_font_size: style.pk_legend_size,
    padding_x: style.pk_pad_x,
    padding_top: style.pk_pad_top,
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
  const heading_cy =
    body_rect.y +
    SCENE_GEOMETRY.summary_heading_pad_top +
    SCENE_GEOMETRY.summary_heading_h / 2;

  draw_section_label(
    ctx,
    "核心指标",
    VISUALIZE_COLORS.section_accent,
    body_rect.x,
    heading_cy,
    VISUALIZE_FONT_SIZES.body,
  );

  if (unit_rect) {
    draw_unit_slot(ctx, data.result_item_unit, unit_rect, 1, hidden_fields);
  }

  const tiers_top =
    body_rect.y +
    SCENE_GEOMETRY.summary_heading_pad_top +
    SCENE_GEOMETRY.summary_heading_h +
    16;
  const tiers_area: Rect = {
    x: body_rect.x,
    y: tiers_top,
    width: body_rect.width,
    height: body_rect.y + body_rect.height - tiers_top,
  };

  draw_three_tier_summary(ctx, data, tiers_area, FULL_SCENE_STYLE, 34);
}

/**
 * Renders the compact 2800x1400 static Summary preview without top-bar or note
 * chrome. Ignores animation time completely and emits zero gradients.
 */
export function draw_summary_preview(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  width: number,
  height: number,
): void {
  // Flat shell frame matching preview chart container language
  draw_chart_shell(ctx, 0, 0, width, height, { opacity: 1, translate_y: 0 });

  const pad_x = 44;
  const pad_y = 36;
  const area: Rect = {
    x: pad_x,
    y: pad_y,
    width: width - pad_x * 2,
    height: height - pad_y * 2,
  };

  draw_three_tier_summary(ctx, data, area, PREVIEW_STYLE, 24);
}
