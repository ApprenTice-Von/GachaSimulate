import type { DisplayConfig } from "../visualize/types/display_config";

export const DISPLAY_FIELD_KEYS = [
  "title",
  "target",
  "result_item_name",
  "note",
  "subtitle",
  "result_item_unit",
] as const;

export type DisplayFields = Pick<
  DisplayConfig,
  (typeof DISPLAY_FIELD_KEYS)[number]
>;
