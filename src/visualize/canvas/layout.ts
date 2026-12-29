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
import { fit_number_font_size, measure_grouped_number_width } from "./text";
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
 * Exact 3840x2160 design coordinates shared across all four full-scene charts.
 */
export const SCENE_GEOMETRY = (() => {
  const border = 2;
  const pad_top = 80 + border;
  const pad_x = 128 + border;
  const pad_bottom = 56 + border;
  const content_x = pad_x;
  const content_w = CANVAS_WIDTH - pad_x * 2; // 3580

  // Analysis chart wide main plot + slim right sidebar; aligned with top-bar metadata column.
  const col_gap = 56;
  const left_x = content_x;
  const left_w = 2860;
  const right_x = left_x + left_w + col_gap; // 3046
  const right_w = content_w - left_w - col_gap; // 664

  const top_bar_y = pad_top; // 82
  const top_bar_h = 240;
  const title_h = Math.round(VISUALIZE_FONT_SIZES.display * 1.2); // 115
  const subtitle_h = Math.round(VISUALIZE_FONT_SIZES.body * 1.2); // 50
  const title_gap = 10;
  const top_inner_h = title_h + title_gap + subtitle_h; // 175
  const meta_row_h = Math.round(VISUALIZE_FONT_SIZES.content * 1.2); // 46
  const meta_row_step = (top_inner_h - meta_row_h) / 2;

  const main_y = top_bar_y + top_bar_h; // 322
  const main_h_with_note = 1720; // bottom = 2042
  const main_h_expanded = CANVAS_HEIGHT - pad_bottom - main_y; // 1780 (bottom = 2102)

  const stat_pad_top = 28;
  const stat_heading_h = 64;
  const summary_heading_pad_top = 18;
  const summary_heading_h = 56;

  const note_y = main_y + main_h_with_note + 28; // 2070 (center_y = 2097.5 > 2050)
  const note_h = Math.round(VISUALIZE_FONT_SIZES.content * 1.45); // 55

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
    main_y,
    main_h_with_note,
    main_h_expanded,
    chart: {
      x: left_x,
      y: main_y,
      width: left_w,
      height: main_h_with_note,
    } as Rect,
    chart_expanded: {
      x: left_x,
      y: main_y,
      width: left_w,
      height: main_h_expanded,
    } as Rect,
    statistic: {
      x: right_x,
      y: main_y,
      width: right_w,
      height: main_h_with_note,
    } as Rect,
    statistic_expanded: {
      x: right_x,
      y: main_y,
      width: right_w,
      height: main_h_expanded,
    } as Rect,
    summary_body: {
      x: content_x,
      y: main_y,
      width: content_w,
      height: main_h_with_note,
    } as Rect,
    summary_body_expanded: {
      x: content_x,
      y: main_y,
      width: content_w,
      height: main_h_expanded,
    } as Rect,
    stat_pad_top,
    stat_heading_h,
    summary_heading_pad_top,
    summary_heading_h,
    note: {
      x: content_x,
      y: note_y,
      width: content_w,
      height: note_h,
    } as Rect,
  } as const;
})();

export interface SceneBodyLayout {
  readonly has_note_slot: boolean;
  readonly body_rect: Rect;
  readonly chart_rect: Rect;
  readonly sidebar_rect: Rect;
  readonly unit_rect: Rect | null;
  readonly note_rect: Rect;
}

/**
 * Resolves exact body, chart, sidebar, and unit-slot coordinates for a given
 * chart type and bottom-note reservation state.
 */
export function get_scene_body_layout(
  chart_type: ChartType,
  has_note_slot: boolean,
): SceneBodyLayout {
  const geo = SCENE_GEOMETRY;
  const body_rect = has_note_slot
    ? geo.summary_body
    : geo.summary_body_expanded;
  const chart_rect = has_note_slot ? geo.chart : geo.chart_expanded;
  const sidebar_rect = has_note_slot ? geo.statistic : geo.statistic_expanded;

  const unit_h = Math.round(VISUALIZE_FONT_SIZES.content * 1.25); // 48
  let unit_rect: Rect | null = null;
  if (chart_type === "summary") {
    const unit_w = 340;
    unit_rect = {
      x: body_rect.x + body_rect.width - unit_w - 4,
      y:
        body_rect.y +
        geo.summary_heading_pad_top +
        Math.round((geo.summary_heading_h - unit_h) / 2),
      width: unit_w,
      height: unit_h,
    };
  } else if (chart_type === "cdf" || chart_type === "pmf") {
    const unit_w = Math.floor(sidebar_rect.width * 0.48) - 4;
    unit_rect = {
      x: sidebar_rect.x + sidebar_rect.width - unit_w - 4,
      y:
        sidebar_rect.y +
        geo.stat_pad_top +
        Math.round((geo.stat_heading_h - unit_h) / 2),
      width: unit_w,
      height: unit_h,
    };
  }

  return {
    has_note_slot,
    body_rect,
    chart_rect,
    sidebar_rect,
    unit_rect,
    note_rect: geo.note,
  };
}

export interface ChartPlotBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly right: number;
  readonly bottom: number;
  readonly marker_label_top: number;
}

/**
 * Computes the inner Cartesian plot box for a chart shell of size
 * `(width, height)` anchored at `(origin_x, origin_y)`. Defaults to
 * `CDF_CHART_SIZE` (2800x1400) for standalone chart preview parity.
 */
export function get_chart_plot_box(
  origin_x = 0,
  origin_y = 0,
  width: number = CDF_CHART_SIZE.width,
  height: number = CDF_CHART_SIZE.height,
  right_margin: number = CDF_CHART_MARGIN.right,
): ChartPlotBox {
  const left = origin_x + CDF_CHART_MARGIN.left + CDF_Y_AXIS_WIDTH;
  const top = origin_y + CDF_CHART_MARGIN.top;
  const plot_width = Math.max(
    1,
    width - CDF_CHART_MARGIN.left - right_margin - CDF_Y_AXIS_WIDTH,
  );
  const plot_height = Math.max(
    1,
    height - CDF_CHART_MARGIN.top - CDF_CHART_MARGIN.bottom - CDF_X_AXIS_HEIGHT,
  );
  return {
    left,
    top,
    width: plot_width,
    height: plot_height,
    right: left + plot_width,
    bottom: top + plot_height,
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
 * and the parameterized plot dimensions without converting BigInt draws to JS
 * numbers.
 */
export function quantile_reveal_frames_curve(
  data: Pick<CurveViewModel, "chart_points">,
  plot_size: {
    readonly width: number;
    readonly height: number;
  } = CDF_PLOT_SIZE,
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
    (ratio - first.x_ratio) * plot_size.width;
  const length =
    x_distance(last.x_ratio) +
    (last.cumulative - first.cumulative) * plot_size.height;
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
      Math.max(0, level - first.cumulative) * plot_size.height;
    const ratio = length > 0 ? Math.min(1, Math.max(0, distance / length)) : 0;
    return {
      step: low,
      frame: start_frame + ratio * (completion_frame - start_frame),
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
  readonly is_indicator_only: boolean;
  readonly target_label_width: number;
  readonly target_value_x: number;
  readonly target_value_width: number;
  readonly indicator_label_width: number;
  readonly result_prefix_width: number;
  readonly result_name_x: number;
  readonly result_name_width: number;
  readonly result_colon_x: number;
  readonly result_value_x: number;
  readonly result_number_font_size: number;
  readonly result_number_width: number;
  readonly result_unit_width: number;
  readonly result_colon_width: number;
}

/**
 * Computes exact horizontal allocation for the top-right metadata rows in a
 * single pass so cumulative totals (runs and total result) are preserved while
 * editable text fields (`target` and `result_item_name`) compress first when
 * tight. On `hazard`, row 2 switches to an indicator-only row (`分析指标：<name>`)
 * omitting cumulative total and unit while keeping `result_item_name.width >= 120`.
 */
export function compute_top_meta_layout(
  ctx: Pick<Canvas2DContext, "font" | "measureText">,
  data: Pick<
    CurveViewModel,
    "result_item" | "total_result_text" | "result_item_unit"
  >,
  chart_type: ChartType = "summary",
): TopMetaRowLayout {
  const meta_row = SCENE_GEOMETRY.meta_rows[0];
  const row_x = meta_row.x;
  const row_w = meta_row.width;
  const min_name_width = 120;

  ctx.font = make_font(400, VISUALIZE_FONT_SIZES.content, "ui");
  const target_label_width = Math.ceil(ctx.measureText("模拟目标：").width);
  const target_value_x = row_x + target_label_width;
  const target_value_width = Math.max(80, row_w - target_label_width);
  const desired_name_width = Math.ceil(
    ctx.measureText(data.result_item.name).width,
  );

  if (chart_type === "hazard") {
    const indicator_label_width = Math.ceil(
      ctx.measureText("分析指标：").width,
    );
    const max_name_width = Math.max(
      min_name_width,
      row_w - indicator_label_width,
    );
    const result_name_width = Math.min(
      max_name_width,
      Math.max(min_name_width, desired_name_width + 24),
    );
    const result_name_x = row_x + indicator_label_width;

    return {
      is_indicator_only: true,
      target_label_width,
      target_value_x,
      target_value_width,
      indicator_label_width,
      result_prefix_width: 0,
      result_name_x,
      result_name_width,
      result_colon_x: result_name_x + result_name_width,
      result_value_x: result_name_x + result_name_width,
      result_number_font_size: VISUALIZE_FONT_SIZES.content,
      result_number_width: 0,
      result_unit_width: 0,
      result_colon_width: 0,
    };
  }

  const result_prefix_width = Math.ceil(ctx.measureText("累计").width);
  const result_colon_width = Math.ceil(ctx.measureText("：").width);
  const unit_suffix = data.result_item_unit ? ` ${data.result_item_unit}` : "";
  const raw_unit_width = unit_suffix
    ? Math.ceil(ctx.measureText(unit_suffix).width)
    : 0;

  // Ensure even extreme 20-digit u64::MAX totals stay inside row_w alongside min_name_width.
  const max_num_budget = Math.max(
    120,
    row_w - result_prefix_width - 6 - min_name_width - 4 - result_colon_width,
  );
  const result_number_font_size = fit_number_font_size(
    ctx,
    data.total_result_text,
    VISUALIZE_FONT_SIZES.content,
    max_num_budget,
    (sz) => make_font(400, sz, "mono"),
    22,
  );
  ctx.font = make_font(400, result_number_font_size, "mono");
  const result_number_width = Math.ceil(
    measure_grouped_number_width(
      ctx,
      data.total_result_text,
      result_number_font_size,
    ),
  );

  // Preserve the cumulative total number; allocate up to 50% of row width for
  // the label ("累计<name>："), shrinking further if the total number is huge,
  // while keeping at least 120 design px so edit-mode input never cramps or overlaps.
  const max_label_cap = Math.floor(row_w * 0.5);
  const available_before_number = Math.max(
    result_prefix_width + result_colon_width + min_name_width,
    row_w - result_number_width - Math.min(raw_unit_width, 96) - 10,
  );
  const max_label_width = Math.min(max_label_cap, available_before_number);
  const max_name_width = Math.max(
    min_name_width,
    max_label_width - result_prefix_width - result_colon_width - 10,
  );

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
    is_indicator_only: false,
    target_label_width,
    target_value_x,
    target_value_width,
    indicator_label_width: 0,
    result_prefix_width,
    result_name_x,
    result_name_width,
    result_colon_x,
    result_value_x,
    result_number_font_size,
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
  const meta =
    precomputed_meta ?? compute_top_meta_layout(ctx, data, chart_type);
  const meta_row_0 = SCENE_GEOMETRY.meta_rows[0];
  const meta_row_2 = SCENE_GEOMETRY.meta_rows[2];
  const body_layout = get_scene_body_layout(
    chart_type,
    Boolean(reserve_note_slot),
  );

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
      color: meta.is_indicator_only
        ? VISUALIZE_COLORS.text_muted
        : VISUALIZE_COLORS.text_faint,
      text_align: "left",
    },
    note: {
      field: "note",
      ...body_layout.note_rect,
      font_size: VISUALIZE_FONT_SIZES.content,
      font_weight: 400,
      font_family: VISUALIZE_FONT_FAMILIES.ui,
      line_height: 1.45,
      color: VISUALIZE_COLORS.text_muted,
      text_align: "left",
    },
  };

  if (body_layout.unit_rect) {
    rects.result_item_unit = {
      field: "result_item_unit",
      ...body_layout.unit_rect,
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
