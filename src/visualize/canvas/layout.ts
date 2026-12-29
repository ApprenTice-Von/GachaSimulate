import { CANVAS_HEIGHT, CANVAS_WIDTH } from "../constants";
import type { CurveViewModel } from "../data/curve_model";
import type { ChartType, DisplayField } from "../types/display_config";
import { ANIMATION_TIMELINE, type QuantileFrames } from "../animation/timeline";
import { CDF_MARKER_VIEW_CONFIG } from "../view/cdf_view_config";
import {
  CDF_CHART_MARGIN,
  CDF_CHART_SIZE,
  CDF_MARKER_LABEL_TOP,
  CDF_PLOT_SIZE,
  CDF_X_AXIS_HEIGHT,
  CDF_Y_AXIS_WIDTH,
} from "../view/scene_layout";
import { measure_grouped_number_width } from "./text";
import {
  make_font,
  VISUALIZE_COLORS,
  VISUALIZE_FONT_FAMILIES,
  VISUALIZE_FONT_SIZES,
  type Canvas2DContext,
} from "./theme";

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface EditableFieldRect extends Rect {
  readonly field: DisplayField;
  readonly font_size: number;
  readonly font_weight: number;
  readonly font_family: string;
  readonly line_height: number;
  readonly color: string;
  readonly text_align: "left" | "right";
}

export type EditableFieldRectMap = Readonly<
  Partial<Record<DisplayField, EditableFieldRect>>
>;

export const CHART_PREVIEW_SIZE = CDF_CHART_SIZE;

export function get_chart_preview_size(chart_type: ChartType): {
  readonly width: number;
  readonly height: number;
} {
  void chart_type;
  return CHART_PREVIEW_SIZE;
}

export function is_static_chart(chart_type: ChartType): boolean {
  return chart_type === "summary";
}

/**
 * Exact 3840x2160 design coordinates matching src/visualize/view/scene_layout.ts.
 */
export const SCENE_GEOMETRY = (() => {
  const border = 2;
  const pad_top = 80 + border;
  const pad_x = 128 + border;
  const pad_bottom = 56 + border;
  const content_x = pad_x;
  const content_w = CANVAS_WIDTH - pad_x * 2;
  const col_gap = 64;
  const left_x = content_x;
  const left_w = CDF_CHART_SIZE.width;
  const right_x = left_x + left_w + col_gap;
  const right_w = content_w - left_w - col_gap;

  const top_bar_y = pad_top;
  const top_bar_h = 240;
  const title_h = Math.round(VISUALIZE_FONT_SIZES.display * 1.2); // 115
  const subtitle_h = Math.round(VISUALIZE_FONT_SIZES.body * 1.2); // 48
  const title_gap = 10;
  const top_inner_h = title_h + title_gap + subtitle_h; // 173
  const meta_row_h = Math.round(VISUALIZE_FONT_SIZES.content * 1.2); // 43
  const meta_row_step = (top_inner_h - meta_row_h) / 2;

  const main_y = top_bar_y + top_bar_h; // 322
  const chart_h = CDF_CHART_SIZE.height; // 1400
  const primary_gap = 40;
  const footer_h = 280;
  const main_h = chart_h + primary_gap + footer_h; // 1720

  const stat_pad_top = 32;
  const stat_group_gap = 48;
  const stat_group_h = (main_h - stat_pad_top - stat_group_gap) / 2; // 820
  const stat_heading_h = 64;

  const note_y = main_y + main_h + 28; // 2070
  const note_h = Math.round(VISUALIZE_FONT_SIZES.content * 1.45); // 52

  return {
    canvas: { x: 0, y: 0, width: CANVAS_WIDTH, height: CANVAS_HEIGHT } as Rect,
    border,
    pad_top,
    pad_x,
    pad_bottom,
    content_x,
    content_w,
    left_x,
    left_w,
    right_x,
    right_w,
    col_gap,
    top_bar: {
      x: content_x,
      y: top_bar_y,
      width: content_w,
      height: top_bar_h,
    } as Rect,
    top_inner_h,
    title_accent_w: 8,
    title_text_pad_left: 24,
    title_rect: {
      x: left_x + 24,
      y: top_bar_y,
      width: left_w - 24,
      height: title_h,
    } as Rect,
    subtitle_rect: {
      x: left_x + 24,
      y: top_bar_y + title_h + title_gap,
      width: left_w - 24,
      height: subtitle_h,
    } as Rect,
    meta_rows: [
      {
        x: right_x,
        y: top_bar_y,
        width: right_w,
        height: meta_row_h,
      } as Rect,
      {
        x: right_x,
        y: top_bar_y + meta_row_step,
        width: right_w,
        height: meta_row_h,
      } as Rect,
      {
        x: right_x,
        y: top_bar_y + meta_row_step * 2,
        width: right_w,
        height: meta_row_h,
      } as Rect,
    ] as readonly [Rect, Rect, Rect],
    chart: {
      x: left_x,
      y: main_y,
      width: left_w,
      height: chart_h,
    } as Rect,
    termination: {
      x: left_x,
      y: main_y + chart_h + primary_gap,
      width: left_w,
      height: footer_h,
    } as Rect,
    statistic: {
      x: right_x,
      y: main_y,
      width: right_w,
      height: main_h,
    } as Rect,
    stat_pad_top,
    stat_group_gap,
    stat_group_h,
    stat_heading_h,
    key_metrics_group: {
      x: right_x,
      y: main_y + stat_pad_top,
      width: right_w,
      height: stat_group_h,
    } as Rect,
    index_metrics_group: {
      x: right_x,
      y: main_y + stat_pad_top + stat_group_h + stat_group_gap,
      width: right_w,
      height: stat_group_h,
    } as Rect,
    note: {
      x: content_x,
      y: note_y,
      width: content_w,
      height: note_h,
    } as Rect,
  } as const;
})();

export interface ChartPlotBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly right: number;
  readonly bottom: number;
  readonly marker_label_top: number;
}

export function get_chart_plot_box(origin_x = 0, origin_y = 0): ChartPlotBox {
  const left = origin_x + CDF_CHART_MARGIN.left + CDF_Y_AXIS_WIDTH;
  const top = origin_y + CDF_CHART_MARGIN.top;
  const width = CDF_PLOT_SIZE.width;
  const height = CDF_PLOT_SIZE.height;
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    marker_label_top: origin_y + CDF_MARKER_LABEL_TOP,
  };
}

export {
  CDF_CHART_MARGIN,
  CDF_CHART_SIZE,
  CDF_X_AXIS_HEIGHT,
  CDF_Y_AXIS_WIDTH,
};

/**
 * Computes P50/P95 staircase reveal frames directly from `x_ratio` in [0, 1]
 * without converting BigInt draws to JS numbers.
 */
export function quantile_reveal_frames_curve(
  data: Pick<CurveViewModel, "chart_points">,
): QuantileFrames {
  const points = data.chart_points;
  if (points.length === 0) {
    return {
      P50: ANIMATION_TIMELINE.CURVE.start_frame,
      P95: ANIMATION_TIMELINE.CURVE.start_frame,
    };
  }
  const first = points[0];
  const last = points[points.length - 1];
  const x_distance = (ratio: number) =>
    (ratio - first.x_ratio) * CDF_PLOT_SIZE.width;
  const length =
    x_distance(last.x_ratio) +
    (last.cumulative - first.cumulative) * CDF_PLOT_SIZE.height;
  const { start_frame, completion_frame } = ANIMATION_TIMELINE.CURVE;

  function crossing(level: number) {
    let low = 0;
    let high = points.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (points[mid].cumulative < level) low = mid + 1;
      else high = mid;
    }
    const distance =
      x_distance(points[low].x_ratio) +
      Math.max(0, level - first.cumulative) * CDF_PLOT_SIZE.height;
    return {
      step: low,
      frame:
        start_frame +
        (length > 0 ? distance / length : 0) * (completion_frame - start_frame),
    };
  }

  const median = crossing(CDF_MARKER_VIEW_CONFIG.P50.quantile_level!);
  const upper = crossing(CDF_MARKER_VIEW_CONFIG.P95.quantile_level!);
  return {
    P50: median.step === upper.step ? upper.frame : median.frame,
    P95: upper.frame,
  };
}

export interface TopMetaRowLayout {
  readonly target_label_width: number;
  readonly target_value_x: number;
  readonly target_value_width: number;
  readonly result_prefix_width: number;
  readonly result_name_x: number;
  readonly result_name_width: number;
  readonly result_colon_x: number;
  readonly result_value_x: number;
  readonly result_number_width: number;
  readonly result_unit_width: number;
  readonly result_colon_width: number;
}

/**
 * Computes exact horizontal allocation for the top-right metadata rows so
 * cumulative totals (runs and total result) are always preserved while editable
 * text fields (target and result_item_name) compress first when tight.
 */
export function compute_top_meta_layout(
  ctx: Pick<Canvas2DContext, "font" | "measureText">,
  data: Pick<
    CurveViewModel,
    "result_item" | "total_result_text" | "result_item_unit"
  >,
): TopMetaRowLayout {
  const meta_row = SCENE_GEOMETRY.meta_rows[0];
  const row_x = meta_row.x;
  const row_w = meta_row.width;

  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
  const target_label_width = Math.ceil(ctx.measureText("模拟目标：").width);
  const target_value_x = row_x + target_label_width;
  const target_value_width = Math.max(80, row_w - target_label_width);

  const result_prefix_width = Math.ceil(ctx.measureText("累计").width);
  const result_colon_width = Math.ceil(ctx.measureText("：").width);
  const unit_suffix = data.result_item_unit ? ` ${data.result_item_unit}` : "";
  const raw_unit_width = unit_suffix
    ? Math.ceil(ctx.measureText(unit_suffix).width)
    : 0;

  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "mono");
  const result_number_width = Math.ceil(
    measure_grouped_number_width(
      ctx,
      data.total_result_text,
      VISUALIZE_FONT_SIZES.content,
    ),
  );

  // Preserve the cumulative total number; allocate up to 50% of row width for
  // the label ("累计<name>："), shrinking further if the total number is huge,
  // while keeping at least 120 design px so edit-mode input never cramps or overlaps.
  const min_name_width = 120;
  const max_label_cap = Math.floor(row_w * 0.5);
  const available_before_number = Math.max(
    result_prefix_width + result_colon_width + min_name_width,
    row_w - result_number_width - Math.min(raw_unit_width, 96) - 8,
  );
  const max_label_width = Math.min(max_label_cap, available_before_number);
  const max_name_width = Math.max(
    min_name_width,
    max_label_width - result_prefix_width - result_colon_width,
  );

  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
  const desired_name_width = Math.ceil(
    ctx.measureText(data.result_item.name).width,
  );
  // In edit mode, give the input generous room (>= 120 design px) capped cleanly
  // by max_name_width so it never collides with "累计" or "：".
  const result_name_width = Math.min(
    max_name_width,
    Math.max(min_name_width, desired_name_width + 24),
  );
  const result_name_x = row_x + result_prefix_width + 6;
  const result_colon_x = result_name_x + result_name_width + 4;
  const result_value_x = result_colon_x + result_colon_width;
  const remaining_for_unit = Math.max(
    0,
    row_x + row_w - result_value_x - result_number_width,
  );
  const result_unit_width = Math.min(raw_unit_width, remaining_for_unit);

  return {
    target_label_width,
    target_value_x,
    target_value_width,
    result_prefix_width,
    result_name_x,
    result_name_width,
    result_colon_x,
    result_value_x,
    result_number_width,
    result_unit_width,
    result_colon_width,
  };
}

/**
 * Returns exact design-coordinate (3840x2160) rectangles for editable text
 * fields visible on the active chart scene so React can overlay native
 * `<input>` elements in edit mode with accurate IME, focus, and keyboard
 * handling.
 */
export function compute_editable_field_rects(
  ctx: Pick<Canvas2DContext, "font" | "measureText">,
  data: Pick<
    CurveViewModel,
    "result_item" | "total_result_text" | "result_item_unit"
  >,
  precomputed_meta?: TopMetaRowLayout,
  chart_type: ChartType = "summary",
  reserve_note_slot?: boolean,
): EditableFieldRectMap {
  void reserve_note_slot;
  const meta = precomputed_meta ?? compute_top_meta_layout(ctx, data);
  const meta_row_0 = SCENE_GEOMETRY.meta_rows[0];
  const meta_row_2 = SCENE_GEOMETRY.meta_rows[2];

  // Unit input sits on the right side of the "关键指标" heading row.
  const key_heading = SCENE_GEOMETRY.key_metrics_group;
  const unit_max_w = Math.floor(key_heading.width * 0.55) - 4;
  const unit_x = key_heading.x + key_heading.width - unit_max_w - 4;
  const unit_h = Math.round(VISUALIZE_FONT_SIZES.content * 1.25);
  const unit_y =
    key_heading.y + Math.round((SCENE_GEOMETRY.stat_heading_h - unit_h) / 2);

  const rects: Partial<Record<DisplayField, EditableFieldRect>> = {
    title: {
      field: "title",
      ...SCENE_GEOMETRY.title_rect,
      font_size: VISUALIZE_FONT_SIZES.display,
      font_weight: 500,
      font_family: VISUALIZE_FONT_FAMILIES.ui,
      line_height: 1.2,
      color: VISUALIZE_COLORS.text_primary,
      text_align: "left",
    },
    subtitle: {
      field: "subtitle",
      ...SCENE_GEOMETRY.subtitle_rect,
      font_size: VISUALIZE_FONT_SIZES.body,
      font_weight: 400,
      font_family: VISUALIZE_FONT_FAMILIES.ui,
      line_height: 1.2,
      color: VISUALIZE_COLORS.text_muted,
      text_align: "left",
    },
    target: {
      field: "target",
      x: meta.target_value_x,
      y: meta_row_0.y,
      width: meta.target_value_width,
      height: meta_row_0.height,
      font_size: VISUALIZE_FONT_SIZES.content,
      font_weight: 400,
      font_family: VISUALIZE_FONT_FAMILIES.ui,
      line_height: 1.2,
      color: VISUALIZE_COLORS.text_muted,
      text_align: "left",
    },
    result_item_name: {
      field: "result_item_name",
      x: meta.result_name_x,
      y: meta_row_2.y,
      width: meta.result_name_width,
      height: meta_row_2.height,
      font_size: VISUALIZE_FONT_SIZES.content,
      font_weight: 400,
      font_family: VISUALIZE_FONT_FAMILIES.ui,
      line_height: 1.2,
      color: VISUALIZE_COLORS.text_faint,
      text_align: "left",
    },
    note: {
      field: "note",
      ...SCENE_GEOMETRY.note,
      font_size: VISUALIZE_FONT_SIZES.content,
      font_weight: 400,
      font_family: VISUALIZE_FONT_FAMILIES.ui,
      line_height: 1.45,
      color: VISUALIZE_COLORS.text_muted,
      text_align: "left",
    },
  };

  if (chart_type !== "hazard") {
    rects.result_item_unit = {
      field: "result_item_unit",
      x: unit_x,
      y: unit_y,
      width: unit_max_w,
      height: unit_h,
      font_size: VISUALIZE_FONT_SIZES.content,
      font_weight: 400,
      font_family: VISUALIZE_FONT_FAMILIES.ui,
      line_height: 1.2,
      color: VISUALIZE_COLORS.text_muted,
      text_align: "right",
    };
  }

  return rects;
}
