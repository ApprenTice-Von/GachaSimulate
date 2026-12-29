export {
  CANVAS_MARKER_VISUALS,
  make_font,
  VISUALIZE_COLORS,
  VISUALIZE_FONT_FAMILIES,
  VISUALIZE_FONT_SIZES,
  VISUALIZE_MARKER_COLORS,
  wait_for_canvas_fonts,
  type Canvas2DContext,
  type Canvas2DGradient,
  type Canvas2DTextMetrics,
  type CanvasMarkerVisual,
} from "./theme";
export {
  draw_grouped_number,
  fit_number_font_size,
  fit_text_ellipsis,
  measure_grouped_number_width,
  measure_text_box,
  NUMBER_GROUP_GAP_EM,
  NUMBER_GROUP_MIN_DIGITS,
  split_integer_groups,
  type MeasuredTextBox,
} from "./text";
export {
  compute_bigint_x_ticks,
  thin_x_ticks_for_width,
  type ExactAxisTick,
  type PositionedAxisTick,
} from "./ticks";
export {
  get_cached_cdf_range_model,
  get_cached_hazard_model,
  get_cached_pmf_model,
} from "./derivation_cache";
export {
  CDF_CHART_MARGIN,
  CDF_CHART_SIZE,
  CDF_X_AXIS_HEIGHT,
  CDF_Y_AXIS_WIDTH,
  CHART_PREVIEW_SIZE,
  compute_editable_field_rects,
  compute_top_meta_layout,
  get_chart_plot_box,
  get_chart_preview_size,
  get_scene_body_layout,
  is_static_chart,
  quantile_reveal_frames_curve,
  SCENE_GEOMETRY,
  type ChartPlotBox,
  type EditableFieldRect,
  type EditableFieldRectMap,
  type Rect,
  type SceneBodyLayout,
  type TopMetaRowLayout,
} from "./layout";
export {
  compute_canvas_marker_views,
  draw_cdf_chart,
  filter_cdf_markers,
  get_staircase_geometry,
  type CanvasMarkerLabelRect,
  type CanvasMarkerView,
  type StaircaseGeometry,
  type StairVertex,
} from "./cdf_chart";
export { draw_summary_body, draw_summary_preview } from "./summary_chart";
export { draw_pmf_chart, draw_pmf_sidebar } from "./pmf_chart";
export { draw_hazard_chart, draw_hazard_sidebar } from "./hazard_chart";
export {
  render_cdf_preview,
  render_chart_preview,
  render_visualize_scene,
  type RenderCDFPreviewOptions,
  type RenderChartPreviewOptions,
  type RenderVisualizeSceneOptions,
  type RenderVisualizeSceneResult,
} from "./scene";
