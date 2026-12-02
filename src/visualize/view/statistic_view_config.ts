import type { StatisticKey } from "../types/cdf";

interface StatisticViewConfig {
  label: string;
  value_size: "value" | "reading" | "hero";
}

export const STATISTIC_VIEW_CONFIG: Record<StatisticKey, StatisticViewConfig> =
  {
    P5: {
      label: "P5",
      value_size: "value",
    },
    P25: {
      label: "P25",
      value_size: "value",
    },
    P50: {
      label: "P50",
      value_size: "hero",
    },
    P75: {
      label: "P75",
      value_size: "value",
    },
    P95: {
      label: "P95",
      value_size: "reading",
    },
    MEAN: {
      label: "MEAN",
      value_size: "reading",
    },
    MIN: {
      label: "MIN",
      value_size: "value",
    },
    MAX: {
      label: "MAX",
      value_size: "value",
    },
  };

const QUANTILE_PERCENTAGES: Partial<Record<StatisticKey, number>> = {
  P5: 5,
  P25: 25,
  P50: 50,
  P75: 75,
  P95: 95,
};

export function get_statistic_description(key: StatisticKey): string {
  const percentage = QUANTILE_PERCENTAGES[key];
  if (percentage !== undefined) {
    return `第 ${percentage} 百分位`;
  }
  if (key === "MEAN") {
    return "平均结果";
  }
  return key === "MIN" ? "最小结果" : "最大结果";
}

export const STATISTIC_VIEW_ORDER = [
  "P5",
  "P25",
  "P50",
  "P75",
  "P95",
  "MEAN",
  "MIN",
  "MAX",
] as const satisfies readonly StatisticKey[];
