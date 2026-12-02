import type { MarkerKey, MarkerWeight } from "../types/cdf";

interface CDFMarkerViewConfig {
  label: string;
  weight: MarkerWeight;
  quantile_level?: number;
}

export const CDF_MARKER_VIEW_CONFIG: Record<MarkerKey, CDFMarkerViewConfig> = {
  MIN: {
    label: "MIN",
    weight: "faint",
  },
  P5: {
    label: "P5",
    weight: "faint",
    quantile_level: 0.05,
  },
  P25: {
    label: "P25",
    weight: "normal",
    quantile_level: 0.25,
  },
  P50: {
    label: "P50",
    weight: "primary",
    quantile_level: 0.5,
  },
  MEAN: {
    label: "MEAN",
    weight: "strong",
  },
  P75: {
    label: "P75",
    weight: "normal",
    quantile_level: 0.75,
  },
  P95: {
    label: "P95",
    weight: "strong",
    quantile_level: 0.95,
  },
  MAX: {
    label: "MAX",
    weight: "faint",
  },
};
