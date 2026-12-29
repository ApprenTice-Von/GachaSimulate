import { compute_x_domain_max, draw_to_plot_ratio } from "./curve_model";
import {
  compute_bin_anchor,
  compute_draw_gcd,
  compute_nice_bigint_bin_width,
  recover_discrete_distribution,
  resolve_statistic_reading,
  validate_bin_width,
  type DiscreteDistributionPoint,
  type DistributionSourceData,
} from "./distribution";

export const WILSON_Z_95 = 1.959963984540054;
export const MAX_CONTIGUOUS_HAZARD_BINS = 5000n;

const AUTO_STEP_MAX_POINTS = 120n;
const AUTO_HISTOGRAM_TARGET_BINS = 48;
const SMALL_SAMPLE_RUNS_THRESHOLD = 200n;
const SMALL_SAMPLE_MIN_SURVIVORS = 20;
const STANDARD_MIN_SURVIVORS = 200;
const MIN_RELIABLE_SURV_RATIO = 0.005;

const DEGENERATE_HAZARD_REASON =
  "所有模拟结果均集中于同一数值，不存在随过程变化的条件达成率。";

const NICE_HAZARD_CEILINGS = [
  0.01, 0.02, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.75, 0.8, 1.0,
] as const;

const SUB_PERCENT_MULTIPLIERS = [1, 2, 5, 10] as const;

export type HazardBinningMode = "step" | "binned";

export interface WilsonConfidenceInterval {
  readonly ci_low: number;
  readonly ci_high: number;
}

export interface HazardModelOptions {
  readonly bin_width: number | null;
}

export interface HazardPoint {
  readonly draw: bigint;
  readonly bin_start: bigint;
  readonly bin_end: bigint;
  readonly label: string;
  readonly hit_count: number | null;
  readonly surv_count: number | null;
  readonly surv_ratio: number;
  readonly rate: number;
  readonly ci_low: number;
  readonly ci_high: number;
  readonly is_reliable: boolean;
  readonly x_ratio: number;
  readonly x0_ratio: number;
  readonly x1_ratio: number;
  readonly x_ratio_reliable: number;
  readonly x0_ratio_reliable: number;
  readonly x1_ratio_reliable: number;
}

export interface HazardModel {
  readonly is_degenerate: boolean;
  readonly degenerate_reason: string | null;
  readonly mode: HazardBinningMode;
  readonly effective_bin_width: bigint;
  readonly is_manual_bin_width: boolean;
  /** True when a tiny manual `bin_width` on an enormous span exceeds `MAX_CONTIGUOUS_HAZARD_BINS` and falls back to materializing observed bins only. */
  readonly is_sparse_fallback: boolean;
  readonly exact_counts: boolean;
  readonly runs: bigint;
  readonly is_small_sample: boolean;
  readonly min_reliable_survivors: number | null;
  readonly min_reliable_surv_ratio: number;
  readonly x_domain_min: bigint;
  /** Alias for `full_x_domain_max` (plotting domain including low-sample tail). */
  readonly x_domain_max: bigint;
  readonly full_x_domain_max: bigint;
  /** Plotting domain cropped to `reliable_cutoff_draw` when hiding the low-sample tail. */
  readonly reliable_x_domain_max: bigint;
  /** Adaptive Y-axis ceiling computed strictly from `reliable_points` so a single survivor at `MAX` never squashes the main curve. */
  readonly y_axis_max: number;
  /** Adaptive Y-axis ceiling computed across all points including the low-sample tail. */
  readonly y_axis_max_with_tail: number;
  readonly points: readonly HazardPoint[];
  readonly reliable_points: readonly HazardPoint[];
  readonly tail_points: readonly HazardPoint[];
  readonly reliable_cutoff_draw: bigint | null;
  readonly reliable_cutoff_x_ratio: number | null;
  readonly has_low_sample_tail: boolean;
  readonly baseline_rate: number | null;
  readonly reliable_peak: HazardPoint | null;
}

interface RawHazardEntry {
  readonly draw: bigint;
  readonly bin_start: bigint;
  readonly bin_end: bigint;
  readonly label: string;
  readonly hit_count: number | null;
  readonly surv_count: number | null;
  readonly surv_ratio: number;
  readonly rate: number;
  readonly ci_low: number;
  readonly ci_high: number;
  readonly is_reliable: boolean;
}

/**
 * Closed-form Wilson score 95% confidence interval for a binomial proportion.
 */
export function compute_wilson_95_ci(
  rate: number,
  sample_size: number,
): WilsonConfidenceInterval {
  if (!Number.isFinite(sample_size) || sample_size <= 0) {
    return { ci_low: 0, ci_high: 1 };
  }
  const p = Math.min(1, Math.max(0, Number.isFinite(rate) ? rate : 0));
  const n = sample_size;
  const z = WILSON_Z_95;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const variance_term = (p * (1 - p) + z2 / (4 * n)) / n;
  const margin = (z / denom) * Math.sqrt(Math.max(0, variance_term));
  return {
    ci_low: p === 0 ? 0 : Math.max(0, center - margin),
    ci_high: p === 1 ? 1 : Math.min(1, center + margin),
  };
}

function compute_min_reliable_survivors(
  runs: bigint,
  exact_counts: boolean,
): {
  readonly is_small_sample: boolean;
  readonly min_reliable_survivors: number | null;
  readonly min_reliable_surv_ratio: number;
} {
  const is_small_sample = runs < SMALL_SAMPLE_RUNS_THRESHOLD;
  if (!exact_counts) {
    return {
      is_small_sample,
      min_reliable_survivors: null,
      min_reliable_surv_ratio: MIN_RELIABLE_SURV_RATIO,
    };
  }
  const runs_num = Number(runs);
  const min_survivors = is_small_sample
    ? Math.min(runs_num, SMALL_SAMPLE_MIN_SURVIVORS)
    : Math.max(
        STANDARD_MIN_SURVIVORS,
        Math.ceil(MIN_RELIABLE_SURV_RATIO * runs_num),
      );
  return {
    is_small_sample,
    min_reliable_survivors: min_survivors,
    min_reliable_surv_ratio: runs_num > 0 ? min_survivors / runs_num : 0,
  };
}

function compute_hazard_y_axis_max(
  points: readonly Pick<HazardPoint, "rate" | "ci_high">[],
): number {
  if (points.length === 0) return 1;
  let max_rate = 0;
  let max_ci_high = 0;
  for (const pt of points) {
    if (pt.rate > max_rate) max_rate = pt.rate;
    if (pt.ci_high > max_ci_high) max_ci_high = pt.ci_high;
  }
  if (max_rate >= 0.85) return 1;

  // Respect CI lightly so typical bands stay inside the plot without letting an
  // ultra-wide edge CI squash a low-rate main curve.
  const ci_guided =
    max_rate > 0
      ? Math.min(max_ci_high, max_rate * 1.5)
      : Math.min(max_ci_high, 0.05);
  const target = Math.max(max_rate * 1.18, ci_guided);

  if (!Number.isFinite(target) || target <= 0) return 0.01;
  if (target >= 1) return 1;

  if (target >= 0.005) {
    for (const ceiling of NICE_HAZARD_CEILINGS) {
      if (ceiling >= target) {
        return ceiling;
      }
    }
    return 1;
  }

  const exp = Math.floor(Math.log10(target));
  const base = 10 ** exp;
  for (const mult of SUB_PERCENT_MULTIPLIERS) {
    const candidate = Number((mult * base).toPrecision(6));
    if (candidate >= target) {
      return Math.min(1, candidate);
    }
  }
  return Math.min(1, Number((10 * base).toPrecision(6)));
}

function build_raw_entry(
  params: {
    readonly draw: bigint;
    readonly bin_start: bigint;
    readonly bin_end: bigint;
    readonly label: string;
    readonly hit_count: number | null;
    readonly surv_count: number | null;
    readonly hit_prob: number;
    readonly surv_ratio: number;
  },
  context: {
    readonly exact_counts: boolean;
    readonly approx_runs: number;
    readonly min_reliable_survivors: number | null;
  },
): RawHazardEntry {
  let rate: number;
  let ci: WilsonConfidenceInterval;
  let is_reliable: boolean;

  if (context.exact_counts) {
    const hits = params.hit_count ?? 0;
    const surv = params.surv_count ?? 0;
    rate = surv > 0 ? Math.min(1, Math.max(0, hits / surv)) : 0;
    ci = compute_wilson_95_ci(rate, surv);
    is_reliable =
      surv >= (context.min_reliable_survivors ?? STANDARD_MIN_SURVIVORS);
  } else {
    rate =
      params.surv_ratio > 0
        ? Math.min(1, Math.max(0, params.hit_prob / params.surv_ratio))
        : 0;
    const effective_n =
      params.surv_ratio > 0 &&
      Number.isFinite(context.approx_runs) &&
      context.approx_runs > 0
        ? Math.max(1, params.surv_ratio * context.approx_runs)
        : 0;
    ci = compute_wilson_95_ci(rate, effective_n);
    is_reliable = params.surv_ratio >= MIN_RELIABLE_SURV_RATIO;
  }

  return {
    draw: params.draw,
    bin_start: params.bin_start,
    bin_end: params.bin_end,
    label: params.label,
    hit_count: params.hit_count,
    surv_count: params.surv_count,
    surv_ratio: params.surv_ratio,
    rate,
    ci_low: ci.ci_low,
    ci_high: ci.ci_high,
    is_reliable,
  };
}

function map_entry_x_ratios(
  entry: RawHazardEntry,
  mode: HazardBinningMode,
  step: bigint,
  anchor: bigint,
  x_domain_max: bigint,
): {
  readonly x_ratio: number;
  readonly x0_ratio: number;
  readonly x1_ratio: number;
} {
  const domain_2 = x_domain_max * 2n;
  if (mode === "step") {
    const draw_2 = entry.draw * 2n;
    const start_2 = draw_2 >= step ? draw_2 - step : 0n;
    const end_2 = draw_2 + step;
    return {
      x_ratio: draw_to_plot_ratio(entry.draw, x_domain_max),
      x0_ratio: draw_to_plot_ratio(start_2, domain_2),
      x1_ratio: draw_to_plot_ratio(end_2, domain_2),
    };
  }

  const x0_draw = anchor === 0n ? entry.bin_start : entry.bin_start - 1n;
  const x1_draw = x0_draw + step;
  return {
    x_ratio: draw_to_plot_ratio(x0_draw * 2n + step, domain_2),
    x0_ratio: draw_to_plot_ratio(x0_draw, x_domain_max),
    x1_ratio: draw_to_plot_ratio(x1_draw, x_domain_max),
  };
}

function build_contiguous_step_entries(
  points: readonly DiscreteDistributionPoint[],
  min_draw: bigint,
  step: bigint,
  step_count: bigint,
  exact_counts: boolean,
  runs_num: number,
  context: {
    readonly exact_counts: boolean;
    readonly approx_runs: number;
    readonly min_reliable_survivors: number | null;
  },
): RawHazardEntry[] {
  const entries: RawHazardEntry[] = [];
  let point_idx = 0;
  let prev_cum_count = 0;
  let prev_cum_ratio = 0;

  for (let k = 0n; k < step_count; k += 1n) {
    const draw = min_draw + k * step;
    const surv_count = exact_counts ? runs_num - prev_cum_count : null;
    const surv_ratio = exact_counts
      ? (runs_num - prev_cum_count) / runs_num
      : Math.max(0, 1 - prev_cum_ratio);

    let hit_count: number | null = exact_counts ? 0 : null;
    let hit_prob = 0;

    if (point_idx < points.length && points[point_idx].draw === draw) {
      const pt = points[point_idx];
      hit_count = pt.hit_count;
      hit_prob = pt.probability;
      prev_cum_count = pt.cum_count ?? prev_cum_count;
      prev_cum_ratio = Math.min(1, Math.max(prev_cum_ratio, pt.cumulative));
      point_idx += 1;
    }

    entries.push(
      build_raw_entry(
        {
          draw,
          bin_start: draw,
          bin_end: draw,
          label: draw.toString(),
          hit_count,
          surv_count,
          hit_prob,
          surv_ratio,
        },
        context,
      ),
    );
  }

  return entries;
}

function build_contiguous_binned_entries(
  points: readonly DiscreteDistributionPoint[],
  anchor: bigint,
  step: bigint,
  first_bin_idx: bigint,
  last_bin_idx: bigint,
  exact_counts: boolean,
  runs_num: number,
  context: {
    readonly exact_counts: boolean;
    readonly approx_runs: number;
    readonly min_reliable_survivors: number | null;
  },
): RawHazardEntry[] {
  const entries: RawHazardEntry[] = [];
  let point_idx = 0;
  let prev_cum_count = 0;
  let prev_cum_ratio = 0;

  for (let bin_idx = first_bin_idx; bin_idx <= last_bin_idx; bin_idx += 1n) {
    const bin_start = anchor + bin_idx * step;
    const bin_end = bin_start + step - 1n;
    const surv_count = exact_counts ? runs_num - prev_cum_count : null;
    const surv_ratio = exact_counts
      ? (runs_num - prev_cum_count) / runs_num
      : Math.max(0, 1 - prev_cum_ratio);

    let next_cum_count = prev_cum_count;
    let next_cum_ratio = prev_cum_ratio;
    while (point_idx < points.length && points[point_idx].draw <= bin_end) {
      const pt = points[point_idx];
      next_cum_count = pt.cum_count ?? next_cum_count;
      next_cum_ratio = Math.min(1, Math.max(next_cum_ratio, pt.cumulative));
      point_idx += 1;
    }

    const hit_count = exact_counts ? next_cum_count - prev_cum_count : null;
    const hit_prob = exact_counts
      ? (next_cum_count - prev_cum_count) / runs_num
      : Math.max(0, next_cum_ratio - prev_cum_ratio);

    prev_cum_count = next_cum_count;
    prev_cum_ratio = next_cum_ratio;

    const is_single = step === 1n;
    entries.push(
      build_raw_entry(
        {
          draw: is_single ? bin_start : (bin_start + bin_end) / 2n,
          bin_start,
          bin_end,
          label: is_single
            ? bin_start.toString()
            : `${bin_start.toString()}–${bin_end.toString()}`,
          hit_count,
          surv_count,
          hit_prob,
          surv_ratio,
        },
        context,
      ),
    );
  }

  return entries;
}

function build_sparse_observed_entries(
  points: readonly DiscreteDistributionPoint[],
  anchor: bigint,
  step: bigint,
  exact_counts: boolean,
  runs_num: number,
  context: {
    readonly exact_counts: boolean;
    readonly approx_runs: number;
    readonly min_reliable_survivors: number | null;
  },
): RawHazardEntry[] {
  const entries: RawHazardEntry[] = [];
  const is_single = step === 1n;

  let i = 0;
  let prev_cum_count = 0;
  let prev_cum_ratio = 0;

  while (i < points.length) {
    const bin_idx = (points[i].draw - anchor) / step;
    const bin_start = anchor + bin_idx * step;
    const bin_end = bin_start + step - 1n;

    const surv_count = exact_counts ? runs_num - prev_cum_count : null;
    const surv_ratio = exact_counts
      ? (runs_num - prev_cum_count) / runs_num
      : Math.max(0, 1 - prev_cum_ratio);

    let next_cum_count = prev_cum_count;
    let next_cum_ratio = prev_cum_ratio;
    while (i < points.length && (points[i].draw - anchor) / step === bin_idx) {
      next_cum_count = points[i].cum_count ?? next_cum_count;
      next_cum_ratio = Math.min(
        1,
        Math.max(next_cum_ratio, points[i].cumulative),
      );
      i += 1;
    }

    const hit_count = exact_counts ? next_cum_count - prev_cum_count : null;
    const hit_prob = exact_counts
      ? (next_cum_count - prev_cum_count) / runs_num
      : Math.max(0, next_cum_ratio - prev_cum_ratio);

    prev_cum_count = next_cum_count;
    prev_cum_ratio = next_cum_ratio;

    entries.push(
      build_raw_entry(
        {
          draw: is_single ? bin_start : (bin_start + bin_end) / 2n,
          bin_start,
          bin_end,
          label: is_single
            ? bin_start.toString()
            : `${bin_start.toString()}–${bin_end.toString()}`,
          hit_count,
          surv_count,
          hit_prob,
          surv_ratio,
        },
        context,
      ),
    );
  }

  return entries;
}

/**
 * Derives conditional completion rates `H(b) = P(X in b | X >= b_start)` with
 * closed-form Wilson 95% confidence intervals, high-confidence survivor cutoff,
 * baseline/peak readings, and adaptive Y-axis scaling.
 */
export function derive_hazard_model(
  source: DistributionSourceData,
  options: HazardModelOptions = { bin_width: null },
): HazardModel {
  const manual_step = validate_bin_width(options.bin_width);
  const recovered = recover_discrete_distribution(source);
  const reliability_meta = compute_min_reliable_survivors(
    source.runs,
    recovered.exact_counts,
  );

  if (recovered.points.length < 2) {
    return {
      is_degenerate: true,
      degenerate_reason: DEGENERATE_HAZARD_REASON,
      mode: manual_step !== null && manual_step > 1n ? "binned" : "step",
      effective_bin_width: manual_step ?? 1n,
      is_manual_bin_width: manual_step !== null,
      is_sparse_fallback: false,
      exact_counts: recovered.exact_counts,
      runs: source.runs,
      is_small_sample: reliability_meta.is_small_sample,
      min_reliable_survivors: reliability_meta.min_reliable_survivors,
      min_reliable_surv_ratio: reliability_meta.min_reliable_surv_ratio,
      x_domain_min: 0n,
      x_domain_max: source.x_domain_max,
      full_x_domain_max: source.x_domain_max,
      reliable_x_domain_max: source.x_domain_max,
      y_axis_max: 1,
      y_axis_max_with_tail: 1,
      points: [],
      reliable_points: [],
      tail_points: [],
      reliable_cutoff_draw: null,
      reliable_cutoff_x_ratio: null,
      has_low_sample_tail: false,
      baseline_rate: null,
      reliable_peak: null,
    };
  }

  const points = recovered.points;
  const min_draw = points[0].draw;
  const max_draw = points[points.length - 1].draw;
  const span = max_draw - min_draw + 1n;
  const runs_num = recovered.exact_counts ? Number(recovered.runs) : 0;
  const entry_context = {
    exact_counts: recovered.exact_counts,
    approx_runs: Number(source.runs),
    min_reliable_survivors: reliability_meta.min_reliable_survivors,
  };

  let mode: HazardBinningMode;
  let effective_bin_width: bigint;
  let anchor: bigint;
  let is_sparse_fallback = false;
  let raw_entries: RawHazardEntry[];

  if (manual_step === null) {
    const gcd = compute_draw_gcd(points);
    const step_count = (max_draw - min_draw) / gcd + 1n;
    if (step_count <= AUTO_STEP_MAX_POINTS) {
      mode = "step";
      effective_bin_width = gcd;
      anchor = 0n;
      raw_entries = build_contiguous_step_entries(
        points,
        min_draw,
        gcd,
        step_count,
        recovered.exact_counts,
        runs_num,
        entry_context,
      );
    } else {
      const auto_step = compute_nice_bigint_bin_width(
        span,
        AUTO_HISTOGRAM_TARGET_BINS,
      );
      mode = "binned";
      effective_bin_width = auto_step;
      anchor = compute_bin_anchor(min_draw, auto_step);
      const first_bin_idx = (min_draw - anchor) / auto_step;
      const last_bin_idx = (max_draw - anchor) / auto_step;
      raw_entries = build_contiguous_binned_entries(
        points,
        anchor,
        auto_step,
        first_bin_idx,
        last_bin_idx,
        recovered.exact_counts,
        runs_num,
        entry_context,
      );
    }
  } else {
    effective_bin_width = manual_step;
    mode = manual_step === 1n ? "step" : "binned";
    anchor =
      manual_step === 1n ? 0n : compute_bin_anchor(min_draw, manual_step);
    const first_bin_idx = (min_draw - anchor) / manual_step;
    const last_bin_idx = (max_draw - anchor) / manual_step;
    const total_bin_span = last_bin_idx - first_bin_idx + 1n;

    if (total_bin_span > MAX_CONTIGUOUS_HAZARD_BINS) {
      is_sparse_fallback = true;
      raw_entries = build_sparse_observed_entries(
        points,
        anchor,
        manual_step,
        recovered.exact_counts,
        runs_num,
        entry_context,
      );
    } else if (manual_step === 1n) {
      raw_entries = build_contiguous_step_entries(
        points,
        min_draw,
        1n,
        total_bin_span,
        recovered.exact_counts,
        runs_num,
        entry_context,
      );
    } else {
      raw_entries = build_contiguous_binned_entries(
        points,
        anchor,
        manual_step,
        first_bin_idx,
        last_bin_idx,
        recovered.exact_counts,
        runs_num,
        entry_context,
      );
    }
  }

  const last_entry = raw_entries[raw_entries.length - 1];
  const half_step = mode === "step" ? (effective_bin_width + 1n) / 2n : 0n;
  const full_edge =
    mode === "binned" && anchor === 0n
      ? last_entry.bin_end + 1n
      : last_entry.bin_end + half_step;
  const full_x_domain_max = compute_x_domain_max(full_edge);

  let last_reliable_entry: RawHazardEntry | null = null;
  for (const entry of raw_entries) {
    if (entry.is_reliable) {
      last_reliable_entry = entry;
    }
  }

  const reliable_cutoff_draw = last_reliable_entry?.bin_end ?? null;
  const reliable_edge =
    last_reliable_entry === null
      ? full_edge
      : mode === "binned" && anchor === 0n
        ? last_reliable_entry.bin_end + 1n
        : last_reliable_entry.bin_end + half_step;
  const reliable_x_domain_max = compute_x_domain_max(reliable_edge);

  const mapped_points: HazardPoint[] = raw_entries.map((entry) => {
    const full_x = map_entry_x_ratios(
      entry,
      mode,
      effective_bin_width,
      anchor,
      full_x_domain_max,
    );
    const reliable_x = map_entry_x_ratios(
      entry,
      mode,
      effective_bin_width,
      anchor,
      reliable_x_domain_max,
    );
    return {
      ...entry,
      x_ratio: full_x.x_ratio,
      x0_ratio: full_x.x0_ratio,
      x1_ratio: full_x.x1_ratio,
      x_ratio_reliable: reliable_x.x_ratio,
      x0_ratio_reliable: reliable_x.x0_ratio,
      x1_ratio_reliable: reliable_x.x1_ratio,
    };
  });

  const reliable_points: HazardPoint[] = [];
  const tail_points: HazardPoint[] = [];
  for (const pt of mapped_points) {
    if (pt.is_reliable) {
      reliable_points.push(pt);
    } else {
      tail_points.push(pt);
    }
  }

  const p25_draw = resolve_statistic_reading(source, "P25")?.value ?? null;
  let baseline_rate: number | null = null;
  if (reliable_points.length > 0) {
    let early_sum = 0;
    let early_count = 0;
    if (p25_draw !== null) {
      for (const pt of reliable_points) {
        if (pt.bin_end <= p25_draw) {
          early_sum += pt.rate;
          early_count += 1;
        }
      }
    }
    baseline_rate =
      early_count > 0 ? early_sum / early_count : reliable_points[0].rate;
  }

  let reliable_peak: HazardPoint | null = null;
  for (const pt of reliable_points) {
    if (reliable_peak === null || pt.rate > reliable_peak.rate) {
      reliable_peak = pt;
    }
  }

  const y_axis_max = compute_hazard_y_axis_max(reliable_points);
  const y_axis_max_with_tail = compute_hazard_y_axis_max(mapped_points);
  const reliable_cutoff_x_ratio =
    reliable_cutoff_draw !== null
      ? draw_to_plot_ratio(reliable_cutoff_draw, full_x_domain_max)
      : null;

  return {
    is_degenerate: false,
    degenerate_reason: null,
    mode,
    effective_bin_width,
    is_manual_bin_width: manual_step !== null,
    is_sparse_fallback,
    exact_counts: recovered.exact_counts,
    runs: source.runs,
    is_small_sample: reliability_meta.is_small_sample,
    min_reliable_survivors: reliability_meta.min_reliable_survivors,
    min_reliable_surv_ratio: reliability_meta.min_reliable_surv_ratio,
    x_domain_min: 0n,
    x_domain_max: full_x_domain_max,
    full_x_domain_max,
    reliable_x_domain_max,
    y_axis_max,
    y_axis_max_with_tail,
    points: mapped_points,
    reliable_points,
    tail_points,
    reliable_cutoff_draw,
    reliable_cutoff_x_ratio,
    has_low_sample_tail: tail_points.length > 0,
    baseline_rate,
    reliable_peak,
  };
}
