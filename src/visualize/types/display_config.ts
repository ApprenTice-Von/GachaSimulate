export const DISPLAY_CONFIG_VERSION = 3 as const;
export const DISPLAY_CONFIG_MAX_BIN_WIDTH = Number.MAX_SAFE_INTEGER;

export const DEFAULT_SUMMARY_NOTE =
  "MEAN 受极端值影响，P50 表示一半结果不超过该值，P95 表示 95% 结果不超过该值。MIN、MAX 受模拟次数影响，不代表理论极限。";
export const DEFAULT_HAZARD_NOTE =
  "条件达成率表示此前未达成时在当次或当前区间达成的概率；低幸存样本尾部波动较大。";

export type DisplayTheme = "dark" | "light";
export const DEFAULT_DISPLAY_THEME: DisplayTheme = "dark";

export type ChartType = "summary" | "cdf" | "pmf" | "hazard";
export type ChartXRange = "all" | "p995" | "p99";
export type CdfMarkerMode = "all" | "key" | "none";

export interface SummaryChartDisplayConfig {
  note: string;
}

export interface CdfChartDisplayConfig {
  note: string;
  x_range: ChartXRange;
  markers: CdfMarkerMode;
}

export interface PmfChartDisplayConfig {
  note: string;
  bin_width: number | null;
  x_range: ChartXRange;
  show_reference_lines: boolean;
}

export interface HazardChartDisplayConfig {
  note: string;
  bin_width: number | null;
  show_confidence_band: boolean;
  show_low_sample_tail: boolean;
}

export interface ChartDisplayConfigs {
  summary: SummaryChartDisplayConfig;
  cdf: CdfChartDisplayConfig;
  pmf: PmfChartDisplayConfig;
  hazard: HazardChartDisplayConfig;
}

export interface DisplayConfig {
  display_version: typeof DISPLAY_CONFIG_VERSION;
  theme: DisplayTheme;
  title: string;
  subtitle: string;
  target: string;
  result_item_name: string;
  result_item_unit: string;
  charts: ChartDisplayConfigs;
}

export type DisplayField =
  | "title"
  | "subtitle"
  | "target"
  | "result_item_name"
  | "result_item_unit"
  | "note";

export function create_default_chart_display_configs(): ChartDisplayConfigs {
  return {
    summary: {
      note: DEFAULT_SUMMARY_NOTE,
    },
    cdf: {
      note: "",
      x_range: "all",
      markers: "all",
    },
    pmf: {
      note: "",
      bin_width: null,
      x_range: "all",
      show_reference_lines: true,
    },
    hazard: {
      note: DEFAULT_HAZARD_NOTE,
      bin_width: null,
      show_confidence_band: true,
      show_low_sample_tail: false,
    },
  };
}

export function create_default_display_config(
  result_item_name: string,
  theme: DisplayTheme = DEFAULT_DISPLAY_THEME,
): DisplayConfig {
  return {
    display_version: DISPLAY_CONFIG_VERSION,
    theme,
    title: "标题待填写",
    subtitle: "副标题待填写",
    target: "目标待填写",
    result_item_name,
    result_item_unit: "",
    charts: create_default_chart_display_configs(),
  };
}

export function clone_chart_display_configs(
  charts: ChartDisplayConfigs,
): ChartDisplayConfigs {
  return {
    summary: { ...charts.summary },
    cdf: { ...charts.cdf },
    pmf: { ...charts.pmf },
    hazard: { ...charts.hazard },
  };
}

export function clone_display_config(display: DisplayConfig): DisplayConfig {
  return {
    display_version: display.display_version,
    theme: display.theme,
    title: display.title,
    subtitle: display.subtitle,
    target: display.target,
    result_item_name: display.result_item_name,
    result_item_unit: display.result_item_unit,
    charts: clone_chart_display_configs(display.charts),
  };
}
