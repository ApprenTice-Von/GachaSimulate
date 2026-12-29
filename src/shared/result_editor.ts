import {
  clone_chart_display_configs,
  type DisplayConfig,
} from "../visualize/types/display_config";

export const DISPLAY_FIELD_KEYS = [
  "title",
  "subtitle",
  "target",
  "result_item_name",
  "result_item_unit",
  "charts",
] as const satisfies readonly Exclude<keyof DisplayConfig, "display_version">[];

export type DisplayFields = Omit<DisplayConfig, "display_version">;

export function extract_display_fields(display: DisplayConfig): DisplayFields {
  return {
    title: display.title,
    subtitle: display.subtitle,
    target: display.target,
    result_item_name: display.result_item_name,
    result_item_unit: display.result_item_unit,
    charts: clone_chart_display_configs(display.charts),
  };
}

export function clone_display_fields(fields: DisplayFields): DisplayFields {
  return {
    title: fields.title,
    subtitle: fields.subtitle,
    target: fields.target,
    result_item_name: fields.result_item_name,
    result_item_unit: fields.result_item_unit,
    charts: clone_chart_display_configs(fields.charts),
  };
}
