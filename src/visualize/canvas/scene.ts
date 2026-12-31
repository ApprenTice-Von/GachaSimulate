import {
  build_animation_progress,
  type AnimationProgress,
} from "../animation/progress";
import {
  ANIMATION_TIMELINE,
  ANIMATION_TOTAL_MS,
  type QuantileFrames,
} from "../animation/timeline";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "../constants";
import type { CurveViewModel } from "../data/curve_model";
import type { CDFRangeModel } from "../data/distribution";
import type { ChartType, DisplayField } from "../types/display_config";
import { draw_cdf_chart, type CanvasMarkerView } from "./cdf_chart";
import {
  draw_grouped_interval,
  draw_sidebar_slab_chrome,
  fit_interval_font_size,
  format_rate_percent,
  format_x_range_label,
} from "./common";
import { get_cached_cdf_range_model } from "./derivation_cache";
import { draw_raised_metric_tile, draw_recessed_well } from "./geometry_3d";
import { draw_hazard_chart, draw_hazard_sidebar } from "./hazard_chart";
import {
  CHART_PREVIEW_SIZE,
  compute_editable_field_rects,
  compute_top_meta_layout,
  get_chart_plot_box,
  get_scene_body_layout,
  is_static_chart,
  quantile_reveal_frames_curve,
  SCENE_GEOMETRY,
  type EditableFieldRectMap,
  type Rect,
  type TopMetaRowLayout,
} from "./layout";
import { compute_motif_reveal } from "./motif_3d";
import { draw_pmf_chart, draw_pmf_sidebar } from "./pmf_chart";
import { draw_summary_body, draw_summary_preview } from "./summary_chart";
import {
  draw_grouped_number,
  fit_number_font_size,
  fit_text_ellipsis,
} from "./text";
import {
  get_visualize_palette,
  make_font,
  type Canvas2DContext,
  type VisualizePalette,
} from "./theme";

export interface RenderVisualizeSceneOptions {
  /** Chart scene to render. Defaults to "summary". */
  readonly chart_type?: ChartType;
  /** Animation elapsed time in milliseconds. Defaults to terminal idle state. */
  readonly elapsed_ms?: number;
  /** Optional fields whose text is currently overlaid by React `<input>` controls. */
  readonly hidden_fields?: ReadonlySet<DisplayField>;
  /** Output scale factor applied on top of 3840x2160 design coordinates. Defaults to 1. */
  readonly scale?: number;
  /** Whether to construct editable overlay field rects. Defaults to true. */
  readonly include_editable_rects?: boolean;
  /** Reserves the bottom note area in edit mode even when the active chart note is empty. */
  readonly reserve_note_slot?: boolean;
}

export interface RenderVisualizeSceneResult {
  readonly editable_rects: EditableFieldRectMap | null;
  readonly marker_views: readonly CanvasMarkerView[];
}

export interface RenderCDFPreviewOptions {
  readonly elapsed_ms?: number;
  readonly scale?: number;
}

export interface RenderChartPreviewOptions {
  readonly chart_type?: ChartType;
  readonly elapsed_ms?: number;
  readonly scale?: number;
}

const DEFAULT_QUANTILE_FRAMES: QuantileFrames = {
  P50: ANIMATION_TIMELINE.CURVE.start_frame,
  P95: ANIMATION_TIMELINE.CURVE.start_frame,
};

const MINI_RULER_PRECISION = 1_000_000_000n;
const MINI_RULER_DIVISOR = 1_000_000_000;

function mini_ruler_ratio(
  val: bigint,
  min_val: bigint,
  max_val: bigint,
): number {
  if (max_val <= min_val) return 0.5;
  if (val <= min_val) return 0;
  if (val >= max_val) return 1;
  const scaled = ((val - min_val) * MINI_RULER_PRECISION) / (max_val - min_val);
  return Number(scaled) / MINI_RULER_DIVISOR;
}

function draw_top_bar(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  data: CurveViewModel,
  progress: AnimationProgress,
  meta_layout: TopMetaRowLayout,
  hidden_fields?: ReadonlySet<DisplayField>,
): void {
  const geo = SCENE_GEOMETRY;
  const T = palette.colors;

  // Flush-left Bold title (zero decorative left bar)
  const title_prog = progress.title_area(0);
  if (title_prog.opacity > 0 && !hidden_fields?.has("title")) {
    ctx.save();
    ctx.globalAlpha *= title_prog.opacity;
    ctx.translate(title_prog.translate_x, 0);

    ctx.font = make_font(600, 84, "ui");
    ctx.fillStyle = T.text_primary;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const title_text = fit_text_ellipsis(ctx, data.title, geo.title_rect.width);
    ctx.fillText(
      title_text,
      geo.title_rect.x,
      geo.title_rect.y + geo.title_rect.height / 2,
    );
    ctx.restore();
  }

  // Flush-left Medium subtitle
  const sub_prog = progress.title_area(1);
  if (
    sub_prog.opacity > 0 &&
    data.subtitle &&
    !hidden_fields?.has("subtitle")
  ) {
    ctx.save();
    ctx.globalAlpha *= sub_prog.opacity;
    ctx.translate(sub_prog.translate_x, 0);

    ctx.font = make_font(500, 38, "ui");
    ctx.fillStyle = T.text_secondary;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const sub_text = fit_text_ellipsis(
      ctx,
      data.subtitle,
      geo.subtitle_rect.width,
    );
    ctx.fillText(
      sub_text,
      geo.subtitle_rect.x,
      geo.subtitle_rect.y + geo.subtitle_rect.height / 2,
    );
    ctx.restore();
  }

  // Right telemetry row 0: 模拟目标：<target> (right-aligned to right slab edge)
  const meta0 = progress.metadata(0);
  if (meta0.opacity > 0) {
    const row = geo.meta_rows[0];
    const right_edge = row.x + row.width;
    const cy = row.y + row.height / 2;
    ctx.save();
    ctx.globalAlpha *= meta0.opacity;
    ctx.translate(meta0.translate_x, 0);

    // Subtle vertical divider separating editorial title block from telemetry spec rail
    ctx.save();
    ctx.globalAlpha *= 0.72;
    ctx.fillStyle = T.hairline_header;
    ctx.fillRect(
      geo.right_x - Math.round(geo.col_gap / 2),
      geo.top_bar.y + 8,
      1.5,
      geo.top_inner_h - 4,
    );
    ctx.restore();

    ctx.font = make_font(500, 32, "ui");
    ctx.fillStyle = T.text_muted;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("模拟目标：", row.x, cy);

    if (!hidden_fields?.has("target")) {
      ctx.font = make_font(500, 38, "ui");
      ctx.fillStyle = T.text_primary;
      ctx.textAlign = "right";
      const target_text = fit_text_ellipsis(
        ctx,
        data.target,
        meta_layout.target_value_width,
      );
      ctx.fillText(target_text, right_edge, cy);
    }

    // Crisp horizontal table hairline between telemetry rows 0 and 1
    ctx.save();
    ctx.globalAlpha *= 0.75;
    ctx.fillStyle = T.hairline;
    ctx.fillRect(row.x, row.y + 51, row.width, 1);
    ctx.restore();

    ctx.restore();
  }

  // Right telemetry row 1: 累计模拟次数：<runs> [10px] 次 (flush to right slab edge)
  const meta1 = progress.metadata(1);
  if (meta1.opacity > 0) {
    const row = geo.meta_rows[1];
    const right_edge = row.x + row.width;
    const cy = row.y + row.height / 2;
    ctx.save();
    ctx.globalAlpha *= meta1.opacity;
    ctx.translate(meta1.translate_x, 0);

    ctx.font = make_font(500, 32, "ui");
    ctx.fillStyle = T.text_muted;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const runs_label = "累计模拟次数：";
    ctx.fillText(runs_label, row.x, cy);
    const label_w = ctx.measureText(runs_label).width;

    ctx.font = make_font(400, 30, "ui");
    const unit_w = ctx.measureText("次").width;
    const unit_gap = 10;
    const max_runs_w = Math.max(
      80,
      row.width - label_w - unit_w - unit_gap - 12,
    );

    const runs_font_size = fit_number_font_size(
      ctx,
      data.runs_text,
      38,
      max_runs_w,
      (sz) => make_font(600, sz, "mono"),
      20,
    );

    ctx.font = make_font(400, 30, "ui");
    ctx.fillStyle = T.text_secondary;
    ctx.textAlign = "right";
    ctx.fillText("次", right_edge, cy + 2.5);

    ctx.font = make_font(600, runs_font_size, "mono");
    ctx.fillStyle = T.text_primary;
    draw_grouped_number(
      ctx,
      data.runs_text,
      right_edge - unit_w - unit_gap,
      cy,
      runs_font_size,
      "right",
    );

    // Crisp horizontal table hairline between telemetry rows 1 and 2
    ctx.save();
    ctx.globalAlpha *= 0.75;
    ctx.fillStyle = T.hairline;
    ctx.fillRect(row.x, row.y + 51, row.width, 1);
    ctx.restore();

    ctx.restore();
  }

  // Right telemetry row 2:
  // - summary / cdf / pmf: 累计<result_item_name>：  <total_result> [10px] <unit>
  // - hazard: 分析指标：  <result_item_name> (omits total_result and unit)
  const meta2 = progress.metadata(2);
  if (meta2.opacity > 0) {
    const row = geo.meta_rows[2];
    const right_edge = row.x + row.width;
    const cy = row.y + row.height / 2;
    ctx.save();
    ctx.globalAlpha *= meta2.opacity;
    ctx.translate(meta2.translate_x, 0);

    ctx.font = make_font(500, 32, "ui");
    ctx.fillStyle = T.text_muted;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    if (meta_layout.is_indicator_only) {
      ctx.fillText("分析指标：", row.x, cy);
      if (!hidden_fields?.has("result_item_name")) {
        ctx.font = make_font(500, 38, "ui");
        ctx.fillStyle = T.text_primary;
        ctx.textAlign = "right";
        const name_text = fit_text_ellipsis(
          ctx,
          data.result_item.name,
          meta_layout.result_name_width,
        );
        ctx.fillText(name_text, right_edge, cy);
      }
    } else {
      ctx.fillText("累计", row.x, cy);

      let colon_x = meta_layout.result_colon_x;
      if (!hidden_fields?.has("result_item_name")) {
        const name_text = fit_text_ellipsis(
          ctx,
          data.result_item.name,
          meta_layout.result_name_width,
        );
        ctx.fillText(name_text, meta_layout.result_name_x, cy);
        colon_x =
          meta_layout.result_name_x +
          Math.ceil(ctx.measureText(name_text).width);
      }
      ctx.fillText("：", colon_x, cy);

      // Right-aligned total result + calibrated optical unit spacing
      let num_right_x = right_edge;
      if (data.result_item_unit && meta_layout.result_unit_width > 0) {
        ctx.font = make_font(400, 30, "ui");
        ctx.fillStyle = T.text_secondary;
        ctx.textAlign = "right";
        const fitted_unit = fit_text_ellipsis(
          ctx,
          data.result_item_unit,
          meta_layout.result_unit_width,
        );
        ctx.fillText(fitted_unit, right_edge, cy + 2.5);
        num_right_x = right_edge - ctx.measureText(fitted_unit).width - 10;
      }

      ctx.font = make_font(600, meta_layout.result_number_font_size, "mono");
      ctx.fillStyle = T.text_primary;
      draw_grouped_number(
        ctx,
        data.total_result_text,
        num_right_x,
        cy,
        meta_layout.result_number_font_size,
        "right",
      );
    }
    ctx.restore();
  }

  // Clean full-width architectural header divider
  const divider_opacity = Math.max(
    title_prog.opacity,
    progress.chart_shell.opacity,
  );
  if (divider_opacity > 0) {
    const div_y = geo.top_bar.y + geo.top_bar.height - 14;
    ctx.save();
    ctx.globalAlpha *= divider_opacity;
    ctx.fillStyle = T.hairline_header;
    ctx.fillRect(geo.content_x, div_y, geo.content_w, 2);
    ctx.restore();
  }
}

/**
 * Draws the right sidebar slab for CDF:
 * 3 symmetrical 2.5D raised tiles (P50 Gold featured / MEAN Purple / P95 Red)
 * with bespoke 2:1 dimetric semantic monoliths, plus bottom recessed MIN–MAX
 * well with precision mini range ruler (beveled IQR blue bar + haloed P50 gold dot).
 */
function draw_cdf_sidebar(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  data: CurveViewModel,
  range_model: CDFRangeModel,
  sidebar_rect: Rect,
  unit_rect: Rect | null,
  progress: AnimationProgress,
  hidden_fields?: ReadonlySet<DisplayField>,
): void {
  const T = palette.colors;
  const R = palette.rarity;
  const motif_reveal = compute_motif_reveal(progress.frame_progress);
  const footer_h = range_model.is_truncated ? 228 : 210;

  const layout = draw_sidebar_slab_chrome(
    ctx,
    palette,
    sidebar_rect,
    "核心指标",
    data.result_item_unit,
    unit_rect,
    progress.stat_surface,
    progress.stat_content(0),
    hidden_fields,
    footer_h,
  );

  // Card 1 (Gold featured): P50
  const p50_anim = progress.stat_content(1, "P50");
  if (p50_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= p50_anim.opacity;
    ctx.translate(p50_anim.translate_x, 0);
    draw_raised_metric_tile(ctx, palette, layout.tile_rects[0], {
      featured: true,
      key: "P50",
      label: "中位数",
      rarity: R.gold,
      motif_kind: "p50",
      motif_rarity: "gold",
      motif_reveal,
      value: { kind: "number", text: data.statistic.P50.text },
      unit: data.result_item_unit || undefined,
      caption: "至少 50% 结果不超过该值",
    });
    ctx.restore();
  }

  // Card 2 (Purple): MEAN
  const mean_anim = progress.stat_content(2, "MEAN");
  if (mean_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= mean_anim.opacity;
    ctx.translate(mean_anim.translate_x, 0);
    draw_raised_metric_tile(ctx, palette, layout.tile_rects[1], {
      key: "MEAN",
      label: "平均值",
      rarity: R.purple,
      motif_kind: "mean",
      motif_rarity: "purple",
      motif_reveal,
      value: { kind: "number", text: data.statistic.MEAN.text },
      unit: data.result_item_unit || undefined,
      caption: "≤ 均值占比 ",
      caption_highlight: {
        kind: "text",
        text: format_rate_percent(data.statistic.MEAN_LEVEL),
        color: R.purple.text,
      },
    });
    ctx.restore();
  }

  // Card 3 (Red): P95
  const p95_anim = progress.stat_content(3, "P95");
  if (p95_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= p95_anim.opacity;
    ctx.translate(p95_anim.translate_x, 0);
    draw_raised_metric_tile(ctx, palette, layout.tile_rects[2], {
      key: "P95",
      label: "第 95 百分位",
      rarity: R.red,
      motif_kind: "p95",
      motif_rarity: "red",
      motif_reveal,
      value: { kind: "number", text: data.statistic.P95.text },
      unit: data.result_item_unit || undefined,
      caption: "至少 95% 结果不超过该值",
    });
    ctx.restore();
  }

  // Bottom recessed well: MIN – MAX + precision mini range ruler
  const span_anim = progress.stat_content(4);
  if (span_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= span_anim.opacity;
    ctx.translate(span_anim.translate_x, 0);

    draw_recessed_well(
      ctx,
      palette,
      layout.footer_well_rect.x,
      layout.footer_well_rect.y,
      layout.footer_well_rect.width,
      layout.footer_well_rect.height,
    );

    const f = layout.footer_inner_rect;
    const min_val = data.statistic.MIN.value;
    const max_val = data.statistic.MAX.value;
    const unit_clean = data.result_item_unit.trim();

    ctx.font = make_font(600, 28, "mono");
    ctx.fillStyle = T.text_secondary;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("MIN – MAX", f.x, f.y + 40);
    const kw = ctx.measureText("MIN – MAX").width;

    ctx.font = make_font(400, 26, "ui");
    ctx.fillStyle = T.text_muted;
    ctx.textAlign = "right";
    ctx.fillText(
      fit_text_ellipsis(
        ctx,
        "观测跨度 · 含 IQR/P50",
        Math.max(40, f.width - kw - 14),
      ),
      f.x + f.width,
      f.y + 40,
    );

    // Compact precision range ruler echoing Summary
    const r_y = f.y + 88;
    ctx.fillStyle = T.ruler_track;
    ctx.fillRect(f.x, r_y - 4, f.width, 8);
    ctx.fillStyle = T.well_shadow_top;
    ctx.fillRect(f.x, r_y - 4, f.width, 1.5);

    const p25_x =
      f.x +
      mini_ruler_ratio(data.statistic.P25.value, min_val, max_val) * f.width;
    const p75_x =
      f.x +
      mini_ruler_ratio(data.statistic.P75.value, min_val, max_val) * f.width;
    const p50_x =
      f.x +
      mini_ruler_ratio(data.statistic.P50.value, min_val, max_val) * f.width;
    const iqr_w = Math.max(4, p75_x - p25_x);

    ctx.fillStyle = R.blue.main;
    ctx.fillRect(p25_x, r_y - 5.5, iqr_w, 11);
    ctx.fillStyle = R.blue.facets.hi;
    ctx.fillRect(p25_x, r_y - 5.5, iqr_w, 2.5);

    ctx.fillStyle = T.axis_line;
    ctx.fillRect(f.x, r_y - 10, 3, 20);
    ctx.fillRect(f.x + f.width - 3, r_y - 10, 3, 20);

    // Haloed gold P50 jewel dot so it separates crisply from blue IQR bar
    ctx.beginPath();
    ctx.arc(p50_x, r_y, 9.5, 0, Math.PI * 2);
    ctx.fillStyle = T.panel_well;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p50_x, r_y, 6, 0, Math.PI * 2);
    ctx.fillStyle = R.gold.main;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p50_x, r_y, 1.8, 0, Math.PI * 2);
    ctx.fillStyle = R.gold.facets.edge;
    ctx.fill();

    // MIN – MAX grouped interval reading + tightened unit spacing
    const unit_gap = 10;
    ctx.font = make_font(400, 30, "ui");
    const desired_unit_w = unit_clean
      ? Math.min(f.width * 0.22, ctx.measureText(unit_clean).width)
      : 0;
    const max_span_w = Math.max(
      80,
      f.width - (desired_unit_w > 0 ? desired_unit_w + unit_gap : 0),
    );
    const span_size = fit_interval_font_size(
      ctx,
      min_val,
      max_val,
      54,
      max_span_w,
      (sz) => make_font(600, sz, "mono"),
      16,
    );

    const val_baseline = f.y + (range_model.is_truncated ? 164 : 172);
    ctx.font = make_font(600, span_size, "mono");
    ctx.fillStyle = T.text_primary;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const drawn_w = draw_grouped_interval(
      ctx,
      min_val,
      max_val,
      f.x,
      val_baseline,
      span_size,
      "left",
    );

    if (unit_clean) {
      const ux = f.x + drawn_w + unit_gap;
      const avail_u = f.x + f.width - ux;
      if (avail_u > 8) {
        ctx.font = make_font(400, 30, "ui");
        ctx.fillStyle = T.text_secondary;
        ctx.fillText(
          fit_text_ellipsis(ctx, unit_clean, avail_u),
          ux,
          val_baseline - 1,
        );
      }
    }

    if (range_model.is_truncated) {
      ctx.font = make_font(400, 26, "ui");
      ctx.fillStyle = T.text_muted;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        fit_text_ellipsis(
          ctx,
          `完整统计 · 横轴截断至 ${format_x_range_label(range_model.x_range)}`,
          f.width,
        ),
        f.x,
        f.y + 200,
      );
    }

    ctx.restore();
  }
}

function draw_page_note(
  ctx: Canvas2DContext,
  palette: VisualizePalette,
  note_text: string,
  note_rect: Rect,
  progress: AnimationProgress,
  hidden_fields?: ReadonlySet<DisplayField>,
): void {
  if (!note_text || hidden_fields?.has("note") || progress.note.opacity <= 0) {
    return;
  }
  ctx.save();
  ctx.globalAlpha *= progress.note.opacity;
  ctx.translate(0, progress.note.translate_y);
  ctx.font = make_font(500, 36, "ui");
  ctx.fillStyle = palette.colors.text_secondary;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const fitted = fit_text_ellipsis(ctx, note_text, note_rect.width);
  ctx.fillText(fitted, note_rect.x, note_rect.y + note_rect.height / 2);
  ctx.restore();
}

/**
 * Renders the full 3840x2160 visualization scene (Dark or Light theme) onto
 * `ctx` at the requested chart type and animation timestamp (`elapsed_ms`).
 * Used identically by interactive preview, edit backdrop, and 4K PNG/MP4 export.
 */
export function render_visualize_scene(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  options: RenderVisualizeSceneOptions = {},
): RenderVisualizeSceneResult {
  const palette = get_visualize_palette(data.theme);
  const chart_type = options.chart_type ?? "summary";
  const note_text = data.charts[chart_type].note;
  const has_note_slot =
    note_text.length > 0 || options.reserve_note_slot === true;
  const body_layout = get_scene_body_layout(chart_type, has_note_slot);

  const elapsed_ms = is_static_chart(chart_type)
    ? ANIMATION_TOTAL_MS
    : (options.elapsed_ms ?? ANIMATION_TOTAL_MS);
  const scale = options.scale ?? 1;

  let cdf_range_model: CDFRangeModel | undefined;
  let quantiles = DEFAULT_QUANTILE_FRAMES;
  if (chart_type === "cdf") {
    cdf_range_model = get_cached_cdf_range_model(data, data.charts.cdf.x_range);
    const cdf_plot = get_chart_plot_box(
      body_layout.chart_rect.x,
      body_layout.chart_rect.y,
      body_layout.chart_rect.width,
      body_layout.chart_rect.height,
    );
    quantiles = quantile_reveal_frames_curve(cdf_range_model, cdf_plot);
  }
  const progress = build_animation_progress(elapsed_ms, quantiles);

  ctx.save();
  if (scale !== 1) {
    ctx.scale(scale, scale);
  }

  // Clean solid matte backdrop — NO outer screen border, NO background grid, ZERO gradients
  ctx.fillStyle = palette.colors.canvas;
  ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

  // Single-pass top-bar metadata layout shared between drawing and editable rects
  const meta_layout = compute_top_meta_layout(ctx, data, chart_type);
  const editable_rects =
    options.include_editable_rects === false
      ? null
      : compute_editable_field_rects(
          ctx,
          data,
          meta_layout,
          chart_type,
          options.reserve_note_slot,
        );

  draw_top_bar(
    ctx,
    palette,
    data,
    progress,
    meta_layout,
    options.hidden_fields,
  );

  let marker_views: CanvasMarkerView[] = [];
  if (chart_type === "summary") {
    draw_summary_body(
      ctx,
      data,
      body_layout.body_rect,
      body_layout.unit_rect,
      options.hidden_fields,
    );
  } else if (chart_type === "cdf") {
    marker_views = draw_cdf_chart(
      ctx,
      data,
      progress,
      body_layout.chart_rect.x,
      body_layout.chart_rect.y,
      body_layout.chart_rect.width,
      body_layout.chart_rect.height,
      cdf_range_model,
    );
    draw_cdf_sidebar(
      ctx,
      palette,
      data,
      cdf_range_model!,
      body_layout.sidebar_rect,
      body_layout.unit_rect,
      progress,
      options.hidden_fields,
    );
  } else if (chart_type === "pmf") {
    const pmf_model = draw_pmf_chart(
      ctx,
      data,
      progress,
      body_layout.chart_rect.x,
      body_layout.chart_rect.y,
      body_layout.chart_rect.width,
      body_layout.chart_rect.height,
    );
    draw_pmf_sidebar(
      ctx,
      data,
      pmf_model,
      body_layout.sidebar_rect,
      body_layout.unit_rect,
      progress,
      options.hidden_fields,
    );
  } else {
    const hazard_model = draw_hazard_chart(
      ctx,
      data,
      progress,
      body_layout.chart_rect.x,
      body_layout.chart_rect.y,
      body_layout.chart_rect.width,
      body_layout.chart_rect.height,
    );
    draw_hazard_sidebar(
      ctx,
      hazard_model,
      body_layout.sidebar_rect,
      progress,
      data.charts.hazard.show_confidence_band,
      data.charts.hazard.show_low_sample_tail,
      data.theme,
    );
  }

  draw_page_note(
    ctx,
    palette,
    note_text,
    body_layout.note_rect,
    progress,
    options.hidden_fields,
  );

  ctx.restore();

  return { editable_rects, marker_views };
}

/**
 * Renders the standalone 2800x1400 preview canvas for the requested chart type.
 */
export function render_chart_preview(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  options: RenderChartPreviewOptions = {},
): readonly CanvasMarkerView[] {
  const palette = get_visualize_palette(data.theme);
  const chart_type = options.chart_type ?? "summary";
  const elapsed_ms = is_static_chart(chart_type)
    ? ANIMATION_TOTAL_MS
    : (options.elapsed_ms ?? ANIMATION_TOTAL_MS);
  const scale = options.scale ?? 1;
  const width = CHART_PREVIEW_SIZE.width;
  const height = CHART_PREVIEW_SIZE.height;

  ctx.save();
  if (scale !== 1) {
    ctx.scale(scale, scale);
  }
  ctx.clearRect(0, 0, width, height);

  let marker_views: CanvasMarkerView[] = [];
  if (chart_type === "summary") {
    draw_summary_preview(ctx, data, width, height);
  } else {
    ctx.fillStyle = palette.colors.canvas;
    ctx.fillRect(0, 0, width, height);
    if (chart_type === "cdf") {
      const range_model = get_cached_cdf_range_model(
        data,
        data.charts.cdf.x_range,
      );
      const plot = get_chart_plot_box(0, 0, width, height);
      const progress = build_animation_progress(
        elapsed_ms,
        quantile_reveal_frames_curve(range_model, plot),
      );
      marker_views = draw_cdf_chart(
        ctx,
        data,
        progress,
        0,
        0,
        width,
        height,
        range_model,
      );
    } else if (chart_type === "pmf") {
      const progress = build_animation_progress(
        elapsed_ms,
        DEFAULT_QUANTILE_FRAMES,
      );
      draw_pmf_chart(ctx, data, progress, 0, 0, width, height);
    } else {
      const progress = build_animation_progress(
        elapsed_ms,
        DEFAULT_QUANTILE_FRAMES,
      );
      draw_hazard_chart(ctx, data, progress, 0, 0, width, height);
    }
  }

  ctx.restore();
  return marker_views;
}

/**
 * Compatibility wrapper rendering the standalone 2800x1400 CDF chart preview.
 */
export function render_cdf_preview(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  options: RenderCDFPreviewOptions = {},
): readonly CanvasMarkerView[] {
  return render_chart_preview(ctx, data, {
    chart_type: "cdf",
    elapsed_ms: options.elapsed_ms,
    scale: options.scale,
  });
}
