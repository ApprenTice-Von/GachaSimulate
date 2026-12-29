import type {
  ExactCDFMarker,
  ExactCDFPoint,
  ExactStatisticMetric,
  ExactStatisticValues,
} from "../data/curve_model";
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

interface CachedDerivation<T> {
  readonly model: T;
  readonly markers: readonly ExactCDFMarker[];
  readonly statistic: ExactStatisticValues | undefined;
  readonly metrics: readonly ExactStatisticMetric[] | undefined;
}

const CDF_RANGE_CACHE = new WeakMap<
  readonly ExactCDFPoint[],
  Map<string, CachedDerivation<CDFRangeModel>>
>();

const PMF_MODEL_CACHE = new WeakMap<
  readonly ExactCDFPoint[],
  Map<string, CachedDerivation<PMFModel>>
>();

const HAZARD_MODEL_CACHE = new WeakMap<
  readonly ExactCDFPoint[],
  Map<string, CachedDerivation<HazardModel>>
>();

function source_key_prefix(source: DistributionSourceData): string {
  return `${source.runs.toString()}:${source.x_domain_min.toString()}:${source.x_domain_max.toString()}:${source.markers.length}`;
}

function matches_source_refs<T>(
  entry: CachedDerivation<T> | undefined,
  source: DistributionSourceData,
): entry is CachedDerivation<T> {
  return (
    entry !== undefined &&
    entry.markers === source.markers &&
    entry.statistic === source.statistic &&
    entry.metrics === source.metrics
  );
}

export function get_cached_cdf_range_model(
  source: DistributionSourceData,
  x_range: ChartXRange,
): CDFRangeModel {
  const key = `${source_key_prefix(source)}:${x_range}`;
  let by_key = CDF_RANGE_CACHE.get(source.chart_points);
  const cached = by_key?.get(key);
  if (matches_source_refs(cached, source)) {
    return cached.model;
  }

  const model = derive_cdf_range_model(source, x_range);
  if (!by_key) {
    by_key = new Map();
    CDF_RANGE_CACHE.set(source.chart_points, by_key);
  }
  by_key.set(key, {
    model,
    markers: source.markers,
    statistic: source.statistic,
    metrics: source.metrics,
  });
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
  if (matches_source_refs(cached, source)) {
    return cached.model;
  }

  const model = derive_pmf_model(source, options);
  if (!by_key) {
    by_key = new Map();
    PMF_MODEL_CACHE.set(source.chart_points, by_key);
  }
  by_key.set(key, {
    model,
    markers: source.markers,
    statistic: source.statistic,
    metrics: source.metrics,
  });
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
  if (matches_source_refs(cached, source)) {
    return cached.model;
  }

  const model = derive_hazard_model(source, options);
  if (!by_key) {
    by_key = new Map();
    HAZARD_MODEL_CACHE.set(source.chart_points, by_key);
  }
  by_key.set(key, {
    model,
    markers: source.markers,
    statistic: source.statistic,
    metrics: source.metrics,
  });
  return model;
}
