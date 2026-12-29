import {
  compute_x_domain_max,
  draw_to_plot_ratio,
  type ExactCDFMarker,
  type ExactCDFPoint,
  type ExactStatisticMetric,
  type ExactStatisticReading,
  type ExactStatisticValues,
} from "./curve_model";
import type { MarkerKey, StatisticKey } from "../types/cdf";
import type { ChartXRange } from "../types/display_config";

export type { ChartXRange };

const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

const X_RANGE_THRESHOLDS: Readonly<Record<ChartXRange, number | null>> = {
  all: null,
  p995: 0.995,
  p99: 0.99,
};

/**
 * Narrow input contract satisfied by both `PreparedCurveData` and `CurveViewModel`.
 */
export interface DistributionSourceData {
  readonly runs: bigint;
  readonly chart_points: readonly ExactCDFPoint[];
  readonly markers: readonly ExactCDFMarker[];
  readonly x_domain_min: bigint;
  readonly x_domain_max: bigint;
  readonly statistic?: ExactStatisticValues;
  readonly metrics?: readonly ExactStatisticMetric[];
}

export interface DiscreteDistributionPoint {
  readonly draw: bigint;
  readonly draw_text: string;
  readonly cumulative: number;
  readonly probability: number;
  readonly surv_ratio: number;
  readonly hit_count: number | null;
  readonly surv_count: number | null;
  readonly cum_count: number | null;
}

export interface RecoveredDiscreteDistribution {
  readonly runs: bigint;
  readonly exact_counts: boolean;
  readonly points: readonly DiscreteDistributionPoint[];
}

export interface XRangeClipResult {
  readonly x_range: ChartXRange;
  readonly threshold: number | null;
  readonly clip_max: bigint;
  readonly max_draw: bigint;
  readonly is_truncated: boolean;
  readonly tail_ratio: number;
  readonly visible_count: number;
}

export interface CDFRangeModel {
  readonly x_range: ChartXRange;
  readonly is_truncated: boolean;
  readonly clip_max: bigint;
  readonly tail_ratio: number;
  readonly x_domain_min: bigint;
  readonly x_domain_max: bigint;
  readonly chart_points: readonly ExactCDFPoint[];
  readonly markers: readonly ExactCDFMarker[];
  readonly hidden_marker_keys: readonly MarkerKey[];
}

function pow10_bigint(exp: number): bigint {
  let result = 1n;
  for (let i = 0; i < exp; i += 1) {
    result *= 10n;
  }
  return result;
}

function assert_valid_x_range(x_range: ChartXRange): void {
  if (x_range !== "all" && x_range !== "p995" && x_range !== "p99") {
    throw new Error(
      `x_range must be one of "all", "p995", or "p99" (received ${String(x_range)})`,
    );
  }
}

export function bigint_gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const r = x % y;
    x = y;
    y = r;
  }
  return x;
}

/**
 * Computes a friendly `1 / 2 / 5 * 10^k` integer step (`>= 1n`) for binning a
 * positive BigInt span into at most ~`target_bins` equal-width intervals.
 * Exact up to `u64::MAX` and beyond without floating-point overflow.
 */
export function compute_nice_bigint_bin_width(
  span: bigint,
  target_bins: number,
): bigint {
  if (span <= 1n) return 1n;
  const safe_target = BigInt(
    Math.max(1, Number.isFinite(target_bins) ? Math.floor(target_bins) : 1),
  );
  if (span <= safe_target) return 1n;

  const raw_step = (span + safe_target - 1n) / safe_target;
  const digits = raw_step.toString().length;
  const exp = Math.max(0, digits - 1);
  const base = pow10_bigint(exp);
  const candidates: readonly bigint[] = [
    base,
    base * 2n,
    base * 5n,
    base * 10n,
  ];
  for (const candidate of candidates) {
    if (candidate >= raw_step && candidate >= 1n) {
      return candidate;
    }
  }
  return base * 10n;
}

export function validate_bin_width(bin_width: number | null): bigint | null {
  if (bin_width === null) return null;
  if (
    typeof bin_width !== "number" ||
    !Number.isSafeInteger(bin_width) ||
    bin_width < 1
  ) {
    throw new Error(
      `bin_width must be null or a safe positive integer (>= 1), received ${String(bin_width)}`,
    );
  }
  return BigInt(bin_width);
}

export function compute_draw_gcd(
  points: readonly Pick<ExactCDFPoint, "draw">[],
): bigint {
  if (points.length <= 1) return 1n;
  let g = 0n;
  for (let i = 1; i < points.length; i += 1) {
    const diff = points[i].draw - points[i - 1].draw;
    if (diff > 0n) {
      g = bigint_gcd(g, diff);
      if (g === 1n) return 1n;
    }
  }
  return g > 0n ? g : 1n;
}

/**
 * Anchors integer histogram bins `[start, start + step - 1]`:
 * - `0`-aligned when `min_draw === 0n` or `min_draw % step === 0n` (`[0, step - 1]`, ...)
 * - `1`-aligned otherwise (`[1, step]`, `[step + 1, 2 * step]`, ...) so 1-indexed
 *   draws (e.g. `1..90` with `step = 10`) group cleanly into `1–10`, `11–20`, ..., `81–90`.
 */
export function compute_bin_anchor(min_draw: bigint, step: bigint): bigint {
  if (step <= 1n || min_draw <= 0n || min_draw % step === 0n) {
    return 0n;
  }
  return 1n;
}

export function resolve_statistic_reading(
  source: DistributionSourceData,
  key: StatisticKey,
): ExactStatisticReading | null {
  if (source.statistic) {
    return source.statistic[key];
  }
  if (source.metrics) {
    const metric = source.metrics.find((entry) => entry.key === key);
    if (metric) {
      return { value: metric.value, text: metric.value_text };
    }
  }
  const marker = source.markers.find((entry) => entry.key === key);
  if (marker) {
    return { value: marker.draw, text: marker.draw_text };
  }
  return null;
}

/**
 * Recovers exact integer hit/survivor counts from monotonic CDF values when
 * `runs <= Number.MAX_SAFE_INTEGER` (GSR caps `MAX_RUNS = 1_000_000_007`),
 * falling back cleanly to floating-point differences for larger synthetic runs.
 */
export function recover_discrete_distribution(
  source: Pick<DistributionSourceData, "runs" | "chart_points">,
): RecoveredDiscreteDistribution {
  const { runs, chart_points } = source;
  const exact_counts = runs > 0n && runs <= MAX_SAFE_INTEGER_BIGINT;

  if (exact_counts) {
    const runs_num = Number(runs);
    const points = new Array<DiscreteDistributionPoint>(chart_points.length);
    let prev_cum_count = 0;

    for (let i = 0; i < chart_points.length; i += 1) {
      const pt = chart_points[i];
      const rounded = Math.round(pt.cumulative * runs_num);
      const cum_count = Math.min(runs_num, Math.max(prev_cum_count, rounded));
      const hit_count = cum_count - prev_cum_count;
      const surv_count = runs_num - prev_cum_count;

      points[i] = {
        draw: pt.draw,
        draw_text: pt.draw_text,
        cumulative: pt.cumulative,
        probability: hit_count / runs_num,
        surv_ratio: surv_count / runs_num,
        hit_count,
        surv_count,
        cum_count,
      };
      prev_cum_count = cum_count;
    }

    return {
      runs,
      exact_counts: true,
      points,
    };
  }

  const points = new Array<DiscreteDistributionPoint>(chart_points.length);
  let prev_cum = 0;

  for (let i = 0; i < chart_points.length; i += 1) {
    const pt = chart_points[i];
    const cum = Math.min(1, Math.max(prev_cum, pt.cumulative));
    const probability = Math.max(0, cum - prev_cum);
    const surv_ratio = Math.max(0, 1 - prev_cum);

    points[i] = {
      draw: pt.draw,
      draw_text: pt.draw_text,
      cumulative: pt.cumulative,
      probability,
      surv_ratio,
      hit_count: null,
      surv_count: null,
      cum_count: null,
    };
    prev_cum = cum;
  }

  return {
    runs,
    exact_counts: false,
    points,
  };
}

export function resolve_x_range_clip(
  source: DistributionSourceData,
  x_range: ChartXRange,
  recovered?: RecoveredDiscreteDistribution,
): XRangeClipResult {
  assert_valid_x_range(x_range);

  const points = source.chart_points;
  const threshold = X_RANGE_THRESHOLDS[x_range];
  if (points.length === 0) {
    return {
      x_range,
      threshold,
      clip_max: 0n,
      max_draw: 0n,
      is_truncated: false,
      tail_ratio: 0,
      visible_count: 0,
    };
  }

  const max_observed = points[points.length - 1].draw;
  const stat_max = resolve_statistic_reading(source, "MAX")?.value;
  const max_draw =
    stat_max !== undefined && stat_max > max_observed ? stat_max : max_observed;

  if (threshold === null) {
    return {
      x_range: "all",
      threshold: null,
      clip_max: max_draw,
      max_draw,
      is_truncated: false,
      tail_ratio: 0,
      visible_count: points.length,
    };
  }

  let clip_index = points.length - 1;
  for (let i = 0; i < points.length; i += 1) {
    if (points[i].cumulative >= threshold) {
      clip_index = i;
      break;
    }
  }

  const clip_max = points[clip_index].draw;
  if (clip_max >= max_draw) {
    return {
      x_range,
      threshold,
      clip_max: max_draw,
      max_draw,
      is_truncated: false,
      tail_ratio: 0,
      visible_count: points.length,
    };
  }

  const dist = recovered ?? recover_discrete_distribution(source);
  let tail_ratio: number;
  if (dist.exact_counts) {
    const runs_num = Number(dist.runs);
    const cum_at_clip = dist.points[clip_index].cum_count ?? runs_num;
    tail_ratio = Math.max(0, (runs_num - cum_at_clip) / runs_num);
  } else {
    tail_ratio = Math.max(0, 1 - points[clip_index].cumulative);
  }

  return {
    x_range,
    threshold,
    clip_max,
    max_draw,
    is_truncated: true,
    tail_ratio,
    visible_count: clip_index + 1,
  };
}

export function derive_cdf_range_model(
  source: DistributionSourceData,
  x_range: ChartXRange,
): CDFRangeModel {
  const clip = resolve_x_range_clip(source, x_range);
  const x_domain_max = compute_x_domain_max(clip.clip_max);

  const visible_points = new Array<ExactCDFPoint>(clip.visible_count);
  for (let i = 0; i < clip.visible_count; i += 1) {
    const pt = source.chart_points[i];
    visible_points[i] = {
      ...pt,
      x_ratio: draw_to_plot_ratio(pt.draw, x_domain_max),
    };
  }

  const visible_markers: ExactCDFMarker[] = [];
  const hidden_marker_keys: MarkerKey[] = [];
  for (const marker of source.markers) {
    if (marker.draw <= clip.clip_max) {
      visible_markers.push({
        ...marker,
        x_ratio: draw_to_plot_ratio(marker.draw, x_domain_max),
      });
    } else {
      hidden_marker_keys.push(marker.key);
    }
  }

  return {
    x_range: clip.x_range,
    is_truncated: clip.is_truncated,
    clip_max: clip.clip_max,
    tail_ratio: clip.tail_ratio,
    x_domain_min: 0n,
    x_domain_max,
    chart_points: visible_points,
    markers: visible_markers,
    hidden_marker_keys,
  };
}
