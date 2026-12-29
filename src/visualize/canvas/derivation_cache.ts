import type { ExactCDFPoint } from "../data/curve_model";
import {
  derive_cdf_range_model,
  type CDFRangeModel,
  type ChartXRange,
  type DistributionSourceData,
} from "../data/distribution";
import {
  derive_hazard_model,
  type HazardModel,
  type HazardModelOptions,
} from "../data/hazard";
import {
  derive_pmf_model,
  type PMFModel,
  type PMFModelOptions,
} from "../data/pmf";

const CDF_RANGE_CACHE = new WeakMap<
  readonly ExactCDFPoint[],
  Map<string, CDFRangeModel>
>();

const PMF_MODEL_CACHE = new WeakMap<
  readonly ExactCDFPoint[],
  Map<string, PMFModel>
>();

const HAZARD_MODEL_CACHE = new WeakMap<
  readonly ExactCDFPoint[],
  Map<string, HazardModel>
>();

function source_key_prefix(source: DistributionSourceData): string {
  return `${source.runs.toString()}:${source.x_domain_max.toString()}:${source.markers.length}`;
}

export function get_cached_cdf_range_model(
  source: DistributionSourceData,
  x_range: ChartXRange,
): CDFRangeModel {
  const key = `${source_key_prefix(source)}:${x_range}`;
  let by_key = CDF_RANGE_CACHE.get(source.chart_points);
  const cached = by_key?.get(key);
  if (cached) return cached;

  const model = derive_cdf_range_model(source, x_range);
  if (!by_key) {
    by_key = new Map();
    CDF_RANGE_CACHE.set(source.chart_points, by_key);
  }
  by_key.set(key, model);
  return model;
}

export function get_cached_pmf_model(
  source: DistributionSourceData,
  options: PMFModelOptions,
): PMFModel {
  const bin_key =
    options.bin_width === null ? "auto" : String(options.bin_width);
  const key = `${source_key_prefix(source)}:${options.x_range}:${bin_key}`;
  let by_key = PMF_MODEL_CACHE.get(source.chart_points);
  const cached = by_key?.get(key);
  if (cached) return cached;

  const model = derive_pmf_model(source, options);
  if (!by_key) {
    by_key = new Map();
    PMF_MODEL_CACHE.set(source.chart_points, by_key);
  }
  by_key.set(key, model);
  return model;
}

export function get_cached_hazard_model(
  source: DistributionSourceData,
  options: HazardModelOptions,
): HazardModel {
  const bin_key =
    options.bin_width === null ? "auto" : String(options.bin_width);
  const key = `${source_key_prefix(source)}:${bin_key}`;
  let by_key = HAZARD_MODEL_CACHE.get(source.chart_points);
  const cached = by_key?.get(key);
  if (cached) return cached;

  const model = derive_hazard_model(source, options);
  if (!by_key) {
    by_key = new Map();
    HAZARD_MODEL_CACHE.set(source.chart_points, by_key);
  }
  by_key.set(key, model);
  return model;
}
