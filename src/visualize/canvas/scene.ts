import {
  build_animation_progress,
  type AnimationProgress,
} from "../animation/progress";
import { ANIMATION_TOTAL_MS } from "../animation/timeline";
import type { ChartType, DisplayField } from "../types/display_config";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "../constants";
import type { CurveViewModel, ExactStatisticMetric } from "../data/curve_model";
import {
  get_statistic_description,
  STATISTIC_VIEW_CONFIG,
} from "../view/statistic_view_config";
import { draw_cdf_chart, type CanvasMarkerView } from "./cdf_chart";
import {
  CDF_CHART_SIZE,
  compute_editable_field_rects,
  compute_top_meta_layout,
  is_static_chart,
  quantile_reveal_frames_curve,
  SCENE_GEOMETRY,
  type EditableFieldRectMap,
  type TopMetaRowLayout,
} from "./layout";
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

export interface RenderVisualizeSceneOptions {
  /** Chart scene to render. Defaults to "cdf" until multi-chart renderers land. */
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

const STATISTIC_GROUPS = [
  {
    id: "key-metrics",
    title: "关键指标",
    accent: VISUALIZE_COLORS.section_accent,
    emphasis: "primary" as const,
    keys: ["P50", "MEAN", "P95"] as const,
  },
  {
    id: "distribution-index",
    title: "分布索引",
    accent: VISUALIZE_COLORS.section_accent,
    emphasis: "secondary" as const,
    keys: ["MIN", "P5", "P25", "P75", "MAX"] as const,
  },
] as const;

function draw_section_label(
  ctx: Canvas2DContext,
  title: string,
  accent: string,
  x: number,
  center_y: number,
): void {
  ctx.fillStyle = accent;
  ctx.fillRect(x, center_y - 14, 8, 28);
  ctx.font = make_font(500, VISUALIZE_FONT_SIZES.body, "ui");
  ctx.fillStyle = VISUALIZE_COLORS.text_primary;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(title, x + 8 + 16, center_y);
}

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

  // Right metadata rows
  // Row 0: 模拟目标：<target>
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

  // Row 1: 累计模拟次数：<runs> 次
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

    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    const num_w = draw_grouped_number(
      ctx,
      data.runs_text,
      row.x + label_w,
      cy,
      VISUALIZE_FONT_SIZES.content,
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

  // Row 2: 累计<result_item_name>：<total_result> <unit>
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
        meta_layout.result_name_x + Math.ceil(ctx.measureText(name_text).width);
    }

    ctx.fillText("：", colon_x, cy);
    const value_x = colon_x + meta_layout.result_colon_width;

    // Total result number (never truncated)
    ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "mono");
    ctx.fillStyle = VISUALIZE_COLORS.text_muted;
    draw_grouped_number(
      ctx,
      data.total_result_text,
      value_x,
      cy,
      VISUALIZE_FONT_SIZES.content,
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
        ctx.fillText(unit_text, value_x + meta_layout.result_number_width, cy);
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

function draw_termination_region(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  progress: AnimationProgress,
): void {
  const region = SCENE_GEOMETRY.termination;

  // Top hairline surface (independent from content animations)
  if (progress.termination_surface.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.termination_surface.opacity;
    ctx.translate(0, progress.termination_surface.translate_y);
    ctx.fillStyle = VISUALIZE_COLORS.hairline_strong;
    ctx.fillRect(region.x, region.y, region.width, 2);
    ctx.restore();
  }

  // Heading ("达成路径分布")
  const heading_y = region.y + 32;
  if (progress.termination_title.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.termination_title.opacity;
    ctx.translate(0, progress.termination_title.translate_y);
    draw_section_label(
      ctx,
      "达成路径分布",
      VISUALIZE_COLORS.section_accent,
      region.x,
      heading_y + 20,
    );
    ctx.restore();
  }

  // PK segmented bar with slanted seams & 6px gap
  const bar_y = heading_y + 40 + 18;
  const bar_h = 52;
  const seg_gap = 6;
  const slant_s = 22;
  const min_slant_w = 2 * slant_s + 8;
  if (progress.pk_fill > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.pk_fill;
    ctx.fillStyle = VISUALIZE_COLORS.panel_soft;
    ctx.fillRect(region.x, bar_y, region.width, bar_h);

    ctx.beginPath();
    ctx.rect(region.x, bar_y, region.width * progress.pk_fill, bar_h);
    ctx.clip();

    // Collect positive-proportion segments with their raw geometry
    const segments: Array<{
      raw_left: number;
      raw_right: number;
      width: number;
      color: string;
    }> = [];
    let cumulative = 0;
    for (let i = 0; i < data.termination_reason.length; i += 1) {
      const item = data.termination_reason[i];
      const start_pct = cumulative;
      cumulative += item.proportion;
      if (item.proportion <= 0) continue;
      const raw_left = region.x + (start_pct / 100) * region.width;
      const raw_right = region.x + (cumulative / 100) * region.width;
      segments.push({
        raw_left,
        raw_right,
        width: raw_right - raw_left,
        color:
          VISUALIZE_COLORS.pk_segments[i % VISUALIZE_COLORS.pk_segments.length],
      });
    }

    const half_gap = seg_gap / 2;
    const half_slant = slant_s / 2;
    for (let idx = 0; idx < segments.length; idx += 1) {
      const seg = segments[idx];
      const has_left = idx > 0;
      const has_right = idx < segments.length - 1;
      const slant_left =
        has_left &&
        seg.width >= min_slant_w &&
        segments[idx - 1].width >= min_slant_w
          ? half_slant
          : 0;
      const slant_right =
        has_right &&
        seg.width >= min_slant_w &&
        segments[idx + 1].width >= min_slant_w
          ? half_slant
          : 0;

      const left_top = seg.raw_left + (has_left ? half_gap + slant_left : 0);
      const left_bot = seg.raw_left + (has_left ? half_gap - slant_left : 0);
      const right_top =
        seg.raw_right - (has_right ? half_gap - slant_right : 0);
      const right_bot =
        seg.raw_right - (has_right ? half_gap + slant_right : 0);

      if (right_top <= left_top && right_bot <= left_bot) continue;

      ctx.fillStyle = seg.color;
      ctx.beginPath();
      ctx.moveTo(left_top, bar_y);
      ctx.lineTo(right_top, bar_y);
      ctx.lineTo(right_bot, bar_y + bar_h);
      ctx.lineTo(left_bot, bar_y + bar_h);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // Reason legend list
  const legend_y = bar_y + bar_h + 24;
  if (progress.termination_detail.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.termination_detail.opacity;
    ctx.translate(0, progress.termination_detail.translate_y);

    let cursor_x = region.x;
    let cursor_y = legend_y + VISUALIZE_FONT_SIZES.content / 2;
    const line_step = VISUALIZE_FONT_SIZES.content + 14;
    const max_x = region.x + region.width;

    for (let i = 0; i < data.termination_reason.length; i += 1) {
      const item = data.termination_reason[i];
      const color =
        VISUALIZE_COLORS.pk_segments[i % VISUALIZE_COLORS.pk_segments.length];
      const pct_text = `${item.proportion}%`;

      ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
      const name_w = ctx.measureText(item.reason).width;
      ctx.font = make_font(600, VISUALIZE_FONT_SIZES.content, "mono");
      const pct_w = ctx.measureText(pct_text).width;
      const item_w = 20 + 16 + name_w + 16 + pct_w;

      if (cursor_x > region.x && cursor_x + item_w > max_x) {
        cursor_x = region.x;
        cursor_y += line_step;
      }

      // 20x20 crisp rectilinear swatch
      ctx.fillStyle = color;
      ctx.fillRect(cursor_x, cursor_y - 10, 20, 20);

      // Reason name
      ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
      ctx.fillStyle = VISUALIZE_COLORS.text_muted;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(item.reason, cursor_x + 20 + 16, cursor_y);

      // Percentage
      ctx.font = make_font(600, VISUALIZE_FONT_SIZES.content, "mono");
      ctx.fillStyle = VISUALIZE_COLORS.text_primary;
      ctx.fillText(pct_text, cursor_x + 20 + 16 + name_w + 16, cursor_y);

      cursor_x += item_w + 36;
    }

    ctx.restore();
  }
}

function draw_statistic_panel(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  progress: AnimationProgress,
): void {
  const panel = SCENE_GEOMETRY.statistic;
  const metrics_by_key = new Map<
    ExactStatisticMetric["key"],
    ExactStatisticMetric
  >(data.metrics.map((m) => [m.key, m]));

  // Top hairline surface (independent from content animations)
  if (progress.stat_surface.opacity > 0) {
    ctx.save();
    ctx.globalAlpha *= progress.stat_surface.opacity;
    ctx.translate(0, progress.stat_surface.translate_y);
    ctx.fillStyle = VISUALIZE_COLORS.hairline_strong;
    ctx.fillRect(panel.x, panel.y, panel.width, 2);
    ctx.restore();
  }

  let animation_index = 0;

  for (const group of STATISTIC_GROUPS) {
    const group_box =
      group.id === "key-metrics"
        ? SCENE_GEOMETRY.key_metrics_group
        : SCENE_GEOMETRY.index_metrics_group;
    const heading_anim = progress.stat_content(animation_index++);

    if (heading_anim.opacity > 0) {
      ctx.save();
      ctx.globalAlpha *= heading_anim.opacity;
      ctx.translate(heading_anim.translate_x, 0);
      draw_section_label(
        ctx,
        group.title,
        group.accent,
        group_box.x,
        group_box.y + SCENE_GEOMETRY.stat_heading_h / 2,
      );
      ctx.restore();
    }

    const rows_top = group_box.y + SCENE_GEOMETRY.stat_heading_h;
    const row_h =
      (group_box.height - SCENE_GEOMETRY.stat_heading_h) / group.keys.length;

    for (let i = 0; i < group.keys.length; i += 1) {
      const key = group.keys[i];
      const metric = metrics_by_key.get(key);
      const row_anim = progress.stat_content(animation_index++, key);
      if (!metric || row_anim.opacity <= 0) continue;

      const row_y = rows_top + i * row_h;
      const color = VISUALIZE_MARKER_COLORS[key];
      const description = get_statistic_description(key);
      const value_size_token = STATISTIC_VIEW_CONFIG[key].value_size;
      const base_font_size = VISUALIZE_FONT_SIZES[value_size_token];

      ctx.save();
      ctx.globalAlpha *= row_anim.opacity;
      ctx.translate(row_anim.translate_x, 0);

      // Bottom hairline
      ctx.fillStyle = VISUALIZE_COLORS.hairline;
      ctx.fillRect(group_box.x, row_y + row_h - 2, group_box.width, 2);

      if (group.emphasis === "primary") {
        // Vertical layout: label + description on top, large reading below
        const num_len = Math.max(1, metric.value_text.length);
        const css_cap = Math.min(base_font_size, 1000 / num_len);
        const unit_text = data.result_item_unit
          ? ` ${data.result_item_unit}`
          : "";
        ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
        const desired_unit_w = unit_text
          ? Math.min(group_box.width * 0.25, ctx.measureText(unit_text).width)
          : 0;
        const max_num_w =
          group_box.width - (desired_unit_w > 0 ? desired_unit_w + 8 : 0);
        const final_num_size = fit_number_font_size(
          ctx,
          metric.value_text,
          Math.floor(css_cap),
          max_num_w,
          (sz) => make_font(600, sz, "mono"),
          28,
        );

        const top_line_h = VISUALIZE_FONT_SIZES.body;
        const block_h = top_line_h + 16 + final_num_size;
        const block_y = row_y + (row_h - block_h) / 2;

        // Label + description side-by-side
        ctx.font = make_font(600, VISUALIZE_FONT_SIZES.body, "mono");
        ctx.fillStyle = color;
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        const top_baseline = block_y + top_line_h * 0.85;
        ctx.fillText(metric.label, group_box.x, top_baseline);
        const label_w = ctx.measureText(metric.label).width;

        ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
        ctx.fillStyle = VISUALIZE_COLORS.text_faint;
        ctx.fillText(description, group_box.x + label_w + 16, top_baseline);

        // Hero/reading value + unit (SemiBold 600 for crisp 1080p/mobile playback)
        const value_baseline =
          block_y + top_line_h + 16 + final_num_size * 0.86;
        ctx.font = make_font(600, final_num_size, "mono");
        ctx.fillStyle = color;
        const num_w = draw_grouped_number(
          ctx,
          metric.value_text,
          group_box.x,
          value_baseline,
          final_num_size,
          "left",
        );

        if (unit_text) {
          const unit_x = group_box.x + num_w + 8;
          const avail_unit = group_box.x + group_box.width - unit_x;
          if (avail_unit > 0) {
            ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
            ctx.fillStyle = VISUALIZE_COLORS.text_muted;
            ctx.fillText(
              fit_text_ellipsis(ctx, unit_text, avail_unit),
              unit_x,
              value_baseline,
            );
          }
        }
      } else {
        // Secondary index row: left label+desc, right value+unit
        const cy = row_y + row_h / 2;
        const left_col_w = Math.floor(group_box.width * 0.38);

        ctx.font = make_font(600, VISUALIZE_FONT_SIZES.body, "mono");
        ctx.fillStyle = color;
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(metric.label, group_box.x, cy - 3);

        ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
        ctx.fillStyle = VISUALIZE_COLORS.text_faint;
        ctx.textBaseline = "top";
        ctx.fillText(
          fit_text_ellipsis(ctx, description, left_col_w),
          group_box.x,
          cy + 7,
        );

        // Right-aligned value + unit within up to 60% width
        const num_len = Math.max(1, metric.value_text.length);
        const css_cap = Math.min(base_font_size, 520 / num_len);
        const unit_text = data.result_item_unit
          ? ` ${data.result_item_unit}`
          : "";
        ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
        const raw_unit_w = unit_text ? ctx.measureText(unit_text).width : 0;
        const max_right_w = Math.floor(group_box.width * 0.6);
        const capped_unit_w = unit_text
          ? Math.min(raw_unit_w, Math.floor(max_right_w * 0.28))
          : 0;
        const max_num_w =
          max_right_w - (capped_unit_w > 0 ? capped_unit_w + 8 : 0);

        const final_num_size = fit_number_font_size(
          ctx,
          metric.value_text,
          Math.floor(css_cap),
          max_num_w,
          (sz) => make_font(600, sz, "mono"),
          24,
        );

        ctx.font = make_font(600, final_num_size, "mono");
        const num_w = measure_grouped_number_width(
          ctx,
          metric.value_text,
          final_num_size,
        );
        const right_edge = group_box.x + group_box.width;
        const baseline_y = cy + final_num_size * 0.34;

        let drawn_unit = "";
        let drawn_unit_w = 0;
        if (unit_text && capped_unit_w > 0) {
          ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
          drawn_unit = fit_text_ellipsis(ctx, unit_text, capped_unit_w);
          drawn_unit_w = ctx.measureText(drawn_unit).width;
        }

        const num_x =
          right_edge - drawn_unit_w - (drawn_unit_w > 0 ? 8 : 0) - num_w;

        ctx.font = make_font(600, final_num_size, "mono");
        ctx.fillStyle = VISUALIZE_COLORS.text_primary;
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        draw_grouped_number(
          ctx,
          metric.value_text,
          num_x,
          baseline_y,
          final_num_size,
          "left",
        );

        if (drawn_unit) {
          ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
          ctx.fillStyle = VISUALIZE_COLORS.text_muted;
          ctx.fillText(drawn_unit, num_x + num_w + 8, baseline_y);
        }
      }

      ctx.restore();
    }
  }
}

function draw_page_note(
  ctx: Canvas2DContext,
  note_text: string,
  progress: AnimationProgress,
  hidden_fields?: ReadonlySet<DisplayField>,
): void {
  if (!note_text || hidden_fields?.has("note") || progress.note.opacity <= 0) {
    return;
  }
  const note = SCENE_GEOMETRY.note;
  ctx.save();
  ctx.globalAlpha *= progress.note.opacity;
  ctx.translate(0, progress.note.translate_y);
  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
  ctx.fillStyle = VISUALIZE_COLORS.text_muted;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const fitted = fit_text_ellipsis(ctx, note_text, note.width);
  ctx.fillText(fitted, note.x, note.y + note.height / 2);
  ctx.restore();
}

/**
 * Renders the full 3840x2160 visualization scene onto `ctx` at the requested
 * animation timestamp (`elapsed_ms`). Used identically by interactive full-scene
 * preview, edit mode backdrop, and 4K PNG/MP4 export.
 */
export function render_visualize_scene(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  options: RenderVisualizeSceneOptions = {},
): RenderVisualizeSceneResult {
  const chart_type = options.chart_type ?? "cdf";
  const elapsed_ms = is_static_chart(chart_type)
    ? ANIMATION_TOTAL_MS
    : (options.elapsed_ms ?? ANIMATION_TOTAL_MS);
  const scale = options.scale ?? 1;
  const quantiles = quantile_reveal_frames_curve(data);
  const progress = build_animation_progress(elapsed_ms, quantiles);

  ctx.save();
  if (scale !== 1) {
    ctx.scale(scale, scale);
  }

  // Solid dark canvas background + 2px hairline inner border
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

  const meta_layout = compute_top_meta_layout(ctx, data);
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
  const marker_views = draw_cdf_chart(
    ctx,
    data,
    progress,
    SCENE_GEOMETRY.chart.x,
    SCENE_GEOMETRY.chart.y,
  );
  draw_termination_region(ctx, data, progress);
  draw_statistic_panel(ctx, data, progress);
  draw_page_note(
    ctx,
    data.charts[chart_type].note,
    progress,
    options.hidden_fields,
  );

  ctx.restore();

  return { editable_rects, marker_views };
}

/**
 * Renders only the 2800x1400 CDF chart region for the standalone Chart Preview
 * workbench page.
 */
export function render_cdf_preview(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  options: RenderCDFPreviewOptions = {},
): readonly CanvasMarkerView[] {
  const elapsed_ms = options.elapsed_ms ?? ANIMATION_TOTAL_MS;
  const scale = options.scale ?? 1;
  const quantiles = quantile_reveal_frames_curve(data);
  const progress = build_animation_progress(elapsed_ms, quantiles);

  ctx.save();
  if (scale !== 1) {
    ctx.scale(scale, scale);
  }
  ctx.clearRect(0, 0, CDF_CHART_SIZE.width, CDF_CHART_SIZE.height);
  const marker_views = draw_cdf_chart(ctx, data, progress, 0, 0);
  ctx.restore();
  return marker_views;
}

/**
 * Renders the standalone preview canvas for the requested chart type.
 */
export function render_chart_preview(
  ctx: Canvas2DContext,
  data: CurveViewModel,
  options: RenderChartPreviewOptions = {},
): readonly CanvasMarkerView[] {
  const chart_type = options.chart_type ?? "cdf";
  const elapsed_ms = is_static_chart(chart_type)
    ? ANIMATION_TOTAL_MS
    : (options.elapsed_ms ?? ANIMATION_TOTAL_MS);
  return render_cdf_preview(ctx, data, {
    elapsed_ms,
    scale: options.scale,
  });
}
