import {
  DISPLAY_CONFIG_MAX_BIN_WIDTH,
  DISPLAY_CONFIG_VERSION,
  type CdfMarkerMode,
  type ChartXRange,
  type DisplayConfig,
} from "../types/display_config";

const DISPLAY_CONFIG_KEYS = [
  "display_version",
  "theme",
  "title",
  "subtitle",
  "target",
  "result_item_name",
  "result_item_unit",
  "charts",
] as const;

const CHARTS_KEYS = ["summary", "cdf", "pmf", "hazard"] as const;
const SUMMARY_CHART_KEYS = ["note"] as const;
const CDF_CHART_KEYS = ["note", "x_range", "markers"] as const;
const PMF_CHART_KEYS = [
  "note",
  "bin_width",
  "x_range",
  "show_reference_lines",
] as const;
const HAZARD_CHART_KEYS = [
  "note",
  "bin_width",
  "show_confidence_band",
  "show_low_sample_tail",
] as const;

const CHART_X_RANGES: readonly ChartXRange[] = ["all", "p995", "p99"];
const CDF_MARKER_MODES: readonly CdfMarkerMode[] = ["all", "key", "none"];

function assert_exact_object(
  value: unknown,
  expected_keys: readonly string[],
  path: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path} must be object`);
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== expected_keys.length) {
    throw new Error(`${path} must contain exact DisplayConfig v3 fields`);
  }
  for (const key of expected_keys) {
    if (!keys.includes(key)) {
      throw new Error(`${path} must have required property '${key}'`);
    }
  }
  return record;
}

function assert_string(value: unknown, path: string): void {
  if (typeof value !== "string") {
    throw new Error(`${path} must be string`);
  }
}

function assert_boolean(value: unknown, path: string): void {
  if (typeof value !== "boolean") {
    throw new Error(`${path} must be boolean`);
  }
}

function assert_theme(value: unknown, path: string): void {
  if (value !== "dark" && value !== "light") {
    throw new Error(`${path} must be one of "dark", "light"`);
  }
}

function assert_x_range(value: unknown, path: string): void {
  if (
    typeof value !== "string" ||
    !CHART_X_RANGES.includes(value as ChartXRange)
  ) {
    throw new Error(`${path} must be one of "all", "p995", "p99"`);
  }
}

function assert_cdf_markers(value: unknown, path: string): void {
  if (
    typeof value !== "string" ||
    !CDF_MARKER_MODES.includes(value as CdfMarkerMode)
  ) {
    throw new Error(`${path} must be one of "all", "key", "none"`);
  }
}

function assert_optional_bin_width(value: unknown, path: string): void {
  if (value === null) return;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > DISPLAY_CONFIG_MAX_BIN_WIDTH
  ) {
    throw new Error(
      `${path} must be null or a safe positive integer in 1..=${DISPLAY_CONFIG_MAX_BIN_WIDTH}`,
    );
  }
}

export function validate_display_config(value: unknown): DisplayConfig {
  const record = assert_exact_object(value, DISPLAY_CONFIG_KEYS, "/");
  if (record.display_version !== DISPLAY_CONFIG_VERSION) {
    throw new Error(
      `/display_version must be equal to constant ${DISPLAY_CONFIG_VERSION}`,
    );
  }
  assert_theme(record.theme, "/theme");
  assert_string(record.title, "/title");
  assert_string(record.subtitle, "/subtitle");
  assert_string(record.target, "/target");
  if (
    typeof record.result_item_name !== "string" ||
    record.result_item_name.length < 1
  ) {
    throw new Error("/result_item_name must be a non-empty string");
  }
  assert_string(record.result_item_unit, "/result_item_unit");

  const charts = assert_exact_object(record.charts, CHARTS_KEYS, "/charts");

  const summary = assert_exact_object(
    charts.summary,
    SUMMARY_CHART_KEYS,
    "/charts/summary",
  );
  assert_string(summary.note, "/charts/summary/note");

  const cdf = assert_exact_object(charts.cdf, CDF_CHART_KEYS, "/charts/cdf");
  assert_string(cdf.note, "/charts/cdf/note");
  assert_x_range(cdf.x_range, "/charts/cdf/x_range");
  assert_cdf_markers(cdf.markers, "/charts/cdf/markers");

  const pmf = assert_exact_object(charts.pmf, PMF_CHART_KEYS, "/charts/pmf");
  assert_string(pmf.note, "/charts/pmf/note");
  assert_optional_bin_width(pmf.bin_width, "/charts/pmf/bin_width");
  assert_x_range(pmf.x_range, "/charts/pmf/x_range");
  assert_boolean(pmf.show_reference_lines, "/charts/pmf/show_reference_lines");

  const hazard = assert_exact_object(
    charts.hazard,
    HAZARD_CHART_KEYS,
    "/charts/hazard",
  );
  assert_string(hazard.note, "/charts/hazard/note");
  assert_optional_bin_width(hazard.bin_width, "/charts/hazard/bin_width");
  assert_boolean(
    hazard.show_confidence_band,
    "/charts/hazard/show_confidence_band",
  );
  assert_boolean(
    hazard.show_low_sample_tail,
    "/charts/hazard/show_low_sample_tail",
  );

  return record as unknown as DisplayConfig;
}
