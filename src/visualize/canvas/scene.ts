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
import { get_statistic_description } from "../view/statistic_view_config";
import { draw_cdf_chart, type CanvasMarkerView } from "./cdf_chart";
import {
  draw_grouped_interval,
  draw_section_label,
  draw_unit_slot,
  fit_interval_font_size,
  format_rate_percent,
  format_x_range_label,
} from "./common";
import { get_cached_cdf_range_model } from "./derivation_cache";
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
import { draw_pmf_chart, draw_pmf_sidebar } from "./pmf_chart";
import { draw_summary_body, draw_summary_preview } from "./summary_chart";
import {
  draw_grouped_number,
  fit_number_font_size,
  fit_text_ellipsis,
} from "./text";
import {
  make_font,
  VISUALIZE_COLORS,
  VISUALIZE_FONT_SIZES,
  VISUALIZE_MARKER_COLORS,
  type Canvas2DContext,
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

const CDF_SIDEBAR_KEYS = ["P50", "MEAN", "P95"] as const;

function draw_top_bar(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  progress: AnimationProgress,
  meta_layout: TopMetaRowLayout,
  hidden_fields?: ReadonlySet<DisplayField>,
): void {
  const geo = SCENE_GEOMETRY;

  // Title + coral red accent bar
  const title_prog = progress.title_area(0);
  if (title_prog.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= title_prog.opacity;
    ctx.translate(title_prog.translate_x, 0);

    const accent_h = Math.round(VISUALIZE_FONT_SIZES.display * 0.8);
    const accent_y =
      geo.title_rect.y + Math.round(VISUALIZE_FONT_SIZES.display * 0.2);
    ctx.fillStyle = VISUALIZE_COLORS.rarity_red;
    ctx.fillRect(geo.left_x, accent_y, geo.title_accent_w, accent_h);

    if (!hidden_fields?.has("title")) {
      ctx.font = make_font(500, VISUALIZE_FONT_SIZES.display, "ui");
      ctx.fillStyle = VISUALIZE_COLORS.text_primary;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const title_text = fit_text_ellipsis(
        ctx,
        data.title,
        geo.title_rect.width,
      );
      ctx.fillText(
        title_text,
        geo.title_rect.x,
        geo.title_rect.y + geo.title_rect.height / 2,
      );
    }
    ctx.restore();
  }

  // Subtitle
  const sub_prog = progress.title_area(1);
  if (
    sub_prog.opacity > 0 &&
    data.subtitle &&
    !hidden_fields?.has("subtitle")
  ) {
    ctx.save();
    ctx.globalAlpha *= sub_prog.opacity;
    ctx.translate(sub_prog.translate_x, 0);

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.body, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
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

  // Right metadata row 0: 模拟目标：<target>
  const meta0 = progress.metadata(0);
  if (meta0.opacity > 0) {
    const row = geo.meta_rows[0];
    const cy = row.y + row.height / 2;
    ctx.save();
    ctx.globalAlpha *= meta0.opacity;
    ctx.translate(meta0.translate_x, 0);

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("模拟目标：", row.x, cy);

    if (!hidden_fields?.has("target")) {
      ctx.fillStyle = VISUALIZE_COLORS.text_muted;
      const target_text = fit_text_ellipsis(
        ctx,
        data.target,
        meta_layout.target_value_width,
      );
      ctx.fillText(target_text, meta_layout.target_value_x, cy);
    }
    ctx.restore();
  }

  // Right metadata row 1: 累计模拟次数：<runs> 次
  const meta1 = progress.metadata(1);
  if (meta1.opacity > 0) {
    const row = geo.meta_rows[1];
    const cy = row.y + row.height / 2;
    ctx.save();
    ctx.globalAlpha *= meta1.opacity;
    ctx.translate(meta1.translate_x, 0);

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const runs_label = "累计模拟次数：";
    ctx.fillText(runs_label, row.x, cy);
    const label_w = ctx.measureText(runs_label).width;
    const suffix_w = ctx.measureText(" 次").width;
    const max_runs_w = Math.max(80, row.width - label_w - suffix_w);

    const runs_font_size = fit_number_font_size(
      ctx,
      data.runs_text,
      VISUALIZE_FONT_SIZES.content,
      max_runs_w,
      (sz) => make_font(400, sz, "mono"),
      22,
    );
    ctx.font = make_font(400, runs_font_size, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    const num_w = draw_grouped_number(
      ctx,
      data.runs_text,
      row.x + label_w,
      cy,
      runs_font_size,
      "left",
    );

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
    const unit_x = row.x + label_w + num_w;
    const avail_unit = row.x + row.width - unit_x;
    if (avail_unit > 0) {
      ctx.fillText(fit_text_ellipsis(ctx, " 次", avail_unit), unit_x, cy);
    }
    ctx.restore();
  }

  // Right metadata row 2:
  // - summary / cdf / pmf: 累计<result_item_name>：<total_result> <unit>
  // - hazard: 分析指标：<result_item_name> (omits total_result and result_item_unit)
  const meta2 = progress.metadata(2);
  if (meta2.opacity > 0) {
    const row = geo.meta_rows[2];
    const cy = row.y + row.height / 2;
    ctx.save();
    ctx.globalAlpha *= meta2.opacity;
    ctx.translate(meta2.translate_x, 0);

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    if (meta_layout.is_indicator_only) {
      ctx.fillText("分析指标：", row.x, cy);
      if (!hidden_fields?.has("result_item_name")) {
        ctx.fillStyle = VISUALIZE_COLORS.text_muted;
        const name_text = fit_text_ellipsis(
          ctx,
          data.result_item.name,
          meta_layout.result_name_width,
        );
        ctx.fillText(name_text, meta_layout.result_name_x, cy);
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
      const value_x = colon_x + meta_layout.result_colon_width;

      // Total result number (never truncated)
      ctx.font = make_font(400, meta_layout.result_number_font_size, "mono");
      ctx.fillStyle = VISUALIZE_COLORS.text_muted;
      draw_grouped_number(
        ctx,
        data.total_result_text,
        value_x,
        cy,
        meta_layout.result_number_font_size,
        "left",
      );

      if (data.result_item_unit && meta_layout.result_unit_width > 0) {
        ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
        const avail_unit = Math.max(
          0,
          row.x + row.width - (value_x + meta_layout.result_number_width),
        );
        if (avail_unit > 0) {
          const unit_text = fit_text_ellipsis(
            ctx,
            ` ${data.result_item_unit}`,
            avail_unit,
          );
          ctx.fillText(
            unit_text,
            value_x + meta_layout.result_number_width,
            cy,
          );
        }
      }
    }
    ctx.restore();
  }

  // Full-width 2px hairline divider at the bottom of the top bar
  const divider_opacity = Math.max(
    title_prog.opacity,
    progress.chart_shell.opacity,
  );
  if (divider_opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= divider_opacity;
    ctx.fillStyle = VISUALIZE_COLORS.hairline;
    ctx.fillRect(
      geo.content_x,
      geo.top_bar.y + geo.top_bar.height - 20,
      geo.content_w,
      2,
    );
    ctx.restore();
  }
}

/**
 * Draws the slim curve-first right sidebar for CDF:
 * P50, MEAN (with <= MEAN percentage), P95, and compact MIN – MAX span.
 */
function draw_cdf_sidebar(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  range_model: CDFRangeModel,
  sidebar_rect: Rect,
  unit_rect: Rect | null,
  progress: AnimationProgress,
  hidden_fields?: ReadonlySet<DisplayField>,
): void {
  const unit_suffix = data.result_item_unit ? ` ${data.result_item_unit}` : "";

  if (progress.stat_surface.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.stat_surface.opacity;
    ctx.translate(0, progress.stat_surface.translate_y);
    ctx.fillStyle = VISUALIZE_COLORS.hairline_strong;
    ctx.fillRect(sidebar_rect.x, sidebar_rect.y, sidebar_rect.width, 2);
    ctx.restore();
  }

  const heading_y = sidebar_rect.y + SCENE_GEOMETRY.stat_pad_top;
  const heading_anim = progress.stat_content(0);
  if (heading_anim.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= heading_anim.opacity;
    ctx.translate(heading_anim.translate_x, 0);
    draw_section_label(
      ctx,
      "核心指标",
      VISUALIZE_COLORS.section_accent,
      sidebar_rect.x,
      heading_y + SCENE_GEOMETRY.stat_heading_h / 2,
    );
    ctx.restore();
    if (unit_rect) {
      draw_unit_slot(
        ctx,
        data.result_item_unit,
        unit_rect,
        heading_anim.opacity,
        hidden_fields,
      );
    }
  }

  const footer_h = 200;
  const cards_top = heading_y + SCENE_GEOMETRY.stat_heading_h + 12;
  const cards_h = sidebar_rect.y + sidebar_rect.height - cards_top - footer_h;
  const block_h = cards_h / CDF_SIDEBAR_KEYS.length;

  for (let i = 0; i < CDF_SIDEBAR_KEYS.length; i += 1) {
    const key = CDF_SIDEBAR_KEYS[i];
    const reading = data.statistic[key];
    const row_anim = progress.stat_content(i + 1, key);
    if (row_anim.opacity <= 0) continue;

    const row_y = cards_top + i * block_h;
    const color = VISUALIZE_MARKER_COLORS[key];
    const description = get_statistic_description(key);
    const base_font_size =
      key === "P50" ? VISUALIZE_FONT_SIZES.hero : VISUALIZE_FONT_SIZES.reading;

    ctx.save();
    ctx.globalAlpha *= row_anim.opacity;
    ctx.translate(row_anim.translate_x, 0);

    // Bottom hairline
    ctx.fillStyle = VISUALIZE_COLORS.hairline;
    ctx.fillRect(sidebar_rect.x, row_y + block_h - 2, sidebar_rect.width, 2);

    // Label + description
    const title_y = row_y + 72;
    ctx.font = make_font(600, VISUALIZE_FONT_SIZES.body, "mono");
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(key, sidebar_rect.x, title_y);
    const label_w = ctx.measureText(key).width;

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.fillText(description, sidebar_rect.x + label_w + 16, title_y);

    // Large SemiBold grouped value + unit
    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
    const desired_unit_w = unit_suffix
      ? Math.min(sidebar_rect.width * 0.24, ctx.measureText(unit_suffix).width)
      : 0;
    const max_num_w =
      sidebar_rect.width - (desired_unit_w > 0 ? desired_unit_w + 8 : 0);
    const final_num_size = fit_number_font_size(
      ctx,
      reading.text,
      base_font_size,
      max_num_w,
      (sz) => make_font(600, sz, "mono"),
      32,
    );

    const value_baseline =
      row_y +
      (key === "MEAN" ? block_h * 0.56 : block_h * 0.62) +
      final_num_size * 0.26;
    ctx.font = make_font(600, final_num_size, "mono");
    ctx.fillStyle = color;
    const num_w = draw_grouped_number(
      ctx,
      reading.text,
      sidebar_rect.x,
      value_baseline,
      final_num_size,
      "left",
    );

    if (unit_suffix) {
      const ux = sidebar_rect.x + num_w + 8;
      const avail_u = sidebar_rect.x + sidebar_rect.width - ux;
      if (avail_u > 0) {
        ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
        ctx.fillStyle = VISUALIZE_COLORS.text_muted;
        ctx.fillText(
          fit_text_ellipsis(ctx, unit_suffix, avail_u),
          ux,
          value_baseline,
        );
      }
    }

    if (key === "MEAN") {
      const sub_y = row_y + block_h - 42;
      ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
      ctx.fillStyle = VISUALIZE_COLORS.text_faint;
      ctx.textBaseline = "middle";
      const prefix = "≤ 均值占比 ";
      ctx.fillText(prefix, sidebar_rect.x, sub_y);
      const pw = ctx.measureText(prefix).width;

      ctx.font = make_font(600, VISUALIZE_FONT_SIZES.content, "mono");
      ctx.fillStyle = VISUALIZE_COLORS.rarity_purple;
      ctx.fillText(
        format_rate_percent(data.statistic.MEAN_LEVEL),
        sidebar_rect.x + pw + 4,
        sub_y,
      );
    }

    ctx.restore();
  }

  // Compact bottom MIN – MAX span block
  const span_anim = progress.stat_content(4);
  if (span_anim.opacity > 0) {
    const foot_y = sidebar_rect.y + sidebar_rect.height - footer_h + 24;
    ctx.save();
    ctx.globalAlpha *= span_anim.opacity;
    ctx.translate(span_anim.translate_x, 0);

    ctx.font = make_font(600, VISUALIZE_FONT_SIZES.meta, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_faint;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("MIN – MAX", sidebar_rect.x, foot_y);
    const label_w = ctx.measureText("MIN – MAX").width;

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
    ctx.fillText("观测跨度", sidebar_rect.x + label_w + 16, foot_y);

    const min_val = data.statistic.MIN.value;
    const max_val = data.statistic.MAX.value;
    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
    const desired_unit_w = unit_suffix
      ? Math.min(sidebar_rect.width * 0.22, ctx.measureText(unit_suffix).width)
      : 0;
    const max_span_w =
      sidebar_rect.width - (desired_unit_w > 0 ? desired_unit_w + 8 : 0);
    const span_size = fit_interval_font_size(
      ctx,
      min_val,
      max_val,
      62,
      max_span_w,
      (sz) => make_font(600, sz, "mono"),
      16,
    );

    const val_baseline = foot_y + 52 + span_size * 0.85;
    ctx.font = make_font(600, span_size, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_primary;
    ctx.textBaseline = "alphabetic";
    const drawn_w = draw_grouped_interval(
      ctx,
      min_val,
      max_val,
      sidebar_rect.x,
      val_baseline,
      span_size,
      "left",
    );

    if (unit_suffix) {
      const ux = sidebar_rect.x + drawn_w + 8;
      const avail_u = sidebar_rect.x + sidebar_rect.width - ux;
      if (avail_u > 0) {
        ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
        ctx.fillStyle = VISUALIZE_COLORS.text_muted;
        ctx.fillText(
          fit_text_ellipsis(ctx, unit_suffix, avail_u),
          ux,
          val_baseline,
        );
      }
    }

    if (range_model.is_truncated) {
      ctx.font = make_font(400, VISUALIZE_FONT_SIZES.meta, "ui");
      ctx.fillStyle = VISUALIZE_COLORS.text_faint;
      ctx.textBaseline = "top";
      ctx.fillText(
        fit_text_ellipsis(
          ctx,
          `完整统计 · 横轴截断至 ${format_x_range_label(range_model.x_range)}`,
          sidebar_rect.width,
        ),
        sidebar_rect.x,
        val_baseline + 14,
      );
    }

    ctx.restore();
  }
}

function draw_page_note(
  ctx: Canvas2DContext,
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
  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
  ctx.fillStyle = VISUALIZE_COLORS.text_muted;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const fitted = fit_text_ellipsis(ctx, note_text, note_rect.width);
  ctx.fillText(fitted, note_rect.x, note_rect.y + note_rect.height / 2);
  ctx.restore();
}

/**
 * Renders the full 3840x2160 visualization scene onto `ctx` at the requested
 * chart type and animation timestamp (`elapsed_ms`). Used identically by
 * interactive full-scene preview, edit mode backdrop, and 4K PNG/MP4 export.
 */
export function render_visualize_scene(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  options: RenderVisualizeSceneOptions = {},
): RenderVisualizeSceneResult {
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

  // Solid dark canvas background + 2px hairline inner border (zero gradients)
  ctx.fillStyle = VISUALIZE_COLORS.canvas;
  ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  ctx.strokeStyle = VISUALIZE_COLORS.hairline;
  ctx.lineWidth = SCENE_GEOMETRY.border;
  ctx.strokeRect(
    SCENE_GEOMETRY.border / 2,
    SCENE_GEOMETRY.border / 2,
    CANVAS_WIDTH - SCENE_GEOMETRY.border,
    CANVAS_HEIGHT - SCENE_GEOMETRY.border,
  );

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

  draw_top_bar(ctx, data, progress, meta_layout, options.hidden_fields);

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
    );
  }

  draw_page_note(
    ctx,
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
  } else if (chart_type === "cdf") {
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
