import { compute_x_domain_max, draw_to_plot_ratio } from "./curve_model";
import {
  compute_bin_anchor,
  compute_draw_gcd,
  compute_nice_bigint_bin_width,
  recover_discrete_distribution,
  resolve_statistic_reading,
  resolve_x_range_clip,
  validate_bin_width,
  type ChartXRange,
  type DistributionSourceData,
} from "./distribution";

const AUTO_DISCRETE_MAX_STEPS = 120n;
const AUTO_HISTOGRAM_TARGET_BINS = 48;

const NICE_PROBABILITY_CEILINGS = [
  0.01, 0.015, 0.02, 0.025, 0.03, 0.04, 0.05, 0.06, 0.08, 0.1, 0.12, 0.15, 0.2,
  0.25, 0.3, 0.4, 0.5, 0.6, 0.75, 0.8, 1.0,
] as const;

const SUB_PERCENT_MULTIPLIERS = [
  1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10,
] as const;

const REFERENCE_LINE_KEYS = ["P50", "MEAN", "P95"] as const;

export type PMFBinningMode = "discrete" | "binned";
export type PMFReferenceLineKey = (typeof REFERENCE_LINE_KEYS)[number];

export interface PMFModelOptions {
  readonly bin_width: number | null;
  readonly x_range: ChartXRange;
}

export interface PMFBar {
  readonly start: bigint;
  readonly end: bigint;
  readonly center_draw: bigint;
  readonly label: string;
  readonly probability: number;
  readonly hit_count: number | null;
  readonly x0_ratio: number;
  readonly x1_ratio: number;
  readonly x_center_ratio: number;
}

export interface PMFIQR {
  readonly p25: bigint;
  readonly p75: bigint;
  readonly span: bigint;
}

export interface PMFReferenceLine {
  readonly key: PMFReferenceLineKey;
  readonly label: string;
  readonly draw: bigint;
  readonly draw_text: string;
  readonly x_ratio: number;
  readonly visible: boolean;
}

export interface PMFModel {
  readonly mode: PMFBinningMode;
  readonly effective_bin_width: bigint;
  readonly is_manual_bin_width: boolean;
  readonly step_width: bigint;
  readonly step_count: bigint;
  readonly slot_width_ratio: number;
  readonly x_range: ChartXRange;
  readonly is_truncated: boolean;
  readonly clip_max: bigint;
  readonly tail_ratio: number;
  readonly visible_mass: number;
  readonly exact_counts: boolean;
  readonly runs: bigint;
  readonly x_domain_min: bigint;
  readonly x_domain_max: bigint;
  readonly max_probability: number;
  readonly y_axis_max: number;
  readonly bars: readonly PMFBar[];
  readonly mode_bin: PMFBar | null;
  readonly iqr: PMFIQR;
  readonly reference_lines: readonly PMFReferenceLine[];
}

function compute_pmf_y_axis_max(max_probability: number): number {
  if (!Number.isFinite(max_probability) || max_probability <= 0) {
    return 1;
  }
  const target = max_probability * 1.15;
  if (target >= 1) return 1;

  if (target >= NICE_PROBABILITY_CEILINGS[0]) {
    for (const ceiling of NICE_PROBABILITY_CEILINGS) {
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

function build_iqr(source: DistributionSourceData): PMFIQR {
  const fallback = source.chart_points[0]?.draw ?? 0n;
  const p25 = resolve_statistic_reading(source, "P25")?.value ?? fallback;
  const p75 = resolve_statistic_reading(source, "P75")?.value ?? p25;
  return {
    p25,
    p75,
    span: p75 >= p25 ? p75 - p25 : 0n,
  };
}

function build_reference_lines(
  source: DistributionSourceData,
  clip_max: bigint,
  x_domain_max: bigint,
): PMFReferenceLine[] {
  const lines: PMFReferenceLine[] = [];
  for (const key of REFERENCE_LINE_KEYS) {
    const reading = resolve_statistic_reading(source, key);
    if (!reading) continue;
    lines.push({
      key,
      label: key,
      draw: reading.value,
      draw_text: reading.text,
      x_ratio: draw_to_plot_ratio(reading.value, x_domain_max),
      visible: reading.value <= clip_max,
    });
  }
  return lines;
}

/**
 * Derives an exact discrete PMF or equal-width BigInt histogram from full-run
 * `DistributionSourceData`. When `x_range` clips the tail, bar probabilities
 * strictly keep the full `runs` denominator (never re-normalized to 100%) and
 * expose exact `tail_ratio` and `visible_mass`.
 */
export function derive_pmf_model(
  source: DistributionSourceData,
  options: PMFModelOptions = { bin_width: null, x_range: "all" },
): PMFModel {
  const manual_step = validate_bin_width(options.bin_width);
  const recovered = recover_discrete_distribution(source);
  const clip = resolve_x_range_clip(source, options.x_range, recovered);
  const visible_points = recovered.points.slice(0, clip.visible_count);
  const iqr = build_iqr(source);

  if (visible_points.length === 0) {
    const x_domain_max = compute_x_domain_max(0n);
    return {
      mode: manual_step !== null && manual_step > 1n ? "binned" : "discrete",
      effective_bin_width: manual_step ?? 1n,
      is_manual_bin_width: manual_step !== null,
      step_width: manual_step ?? 1n,
      step_count: 0n,
      slot_width_ratio: 0,
      x_range: clip.x_range,
      is_truncated: clip.is_truncated,
      clip_max: clip.clip_max,
      tail_ratio: clip.tail_ratio,
      visible_mass: 0,
      exact_counts: recovered.exact_counts,
      runs: source.runs,
      x_domain_min: 0n,
      x_domain_max,
      max_probability: 0,
      y_axis_max: 1,
      bars: [],
      mode_bin: null,
      iqr,
      reference_lines: build_reference_lines(
        source,
        clip.clip_max,
        x_domain_max,
      ),
    };
  }

  const min_visible = visible_points[0].draw;
  const max_visible = visible_points[visible_points.length - 1].draw;
  const span = max_visible - min_visible + 1n;
  const runs_num = recovered.exact_counts ? Number(recovered.runs) : 0;

  let mode: PMFBinningMode;
  let effective_bin_width: bigint;
  let step_width: bigint;
  let step_count: bigint;
  const is_manual_bin_width = manual_step !== null;

  if (manual_step === null) {
    const gcd = compute_draw_gcd(visible_points);
    const discrete_steps = (max_visible - min_visible) / gcd + 1n;
    if (discrete_steps <= AUTO_DISCRETE_MAX_STEPS) {
      mode = "discrete";
      effective_bin_width = gcd;
      step_width = gcd;
      step_count = discrete_steps;
    } else {
      const auto_step = compute_nice_bigint_bin_width(
        span,
        AUTO_HISTOGRAM_TARGET_BINS,
      );
      mode = "binned";
      effective_bin_width = auto_step;
      step_width = auto_step;
      step_count = 0n; // finalized once bin anchor bounds are computed
    }
  } else if (manual_step === 1n) {
    mode = "discrete";
    effective_bin_width = 1n;
    step_width = 1n;
    step_count = span;
  } else {
    mode = "binned";
    effective_bin_width = manual_step;
    step_width = manual_step;
    step_count = 0n;
  }

  let bars: PMFBar[];
  let x_domain_max: bigint;
  let visible_mass: number;

  if (mode === "discrete") {
    const max_visual_edge = max_visible + (step_width + 1n) / 2n;
    x_domain_max = compute_x_domain_max(max_visual_edge);
    const domain_2 = x_domain_max * 2n;
    bars = new Array<PMFBar>(visible_points.length);

    let visible_hits = 0;
    let prob_sum = 0;
    for (let i = 0; i < visible_points.length; i += 1) {
      const pt = visible_points[i];
      const draw_2 = pt.draw * 2n;
      const start_2 = draw_2 >= step_width ? draw_2 - step_width : 0n;
      const end_2 = draw_2 + step_width;

      if (pt.hit_count !== null) {
        visible_hits += pt.hit_count;
      }
      prob_sum += pt.probability;

      bars[i] = {
        start: pt.draw,
        end: pt.draw,
        center_draw: pt.draw,
        label: pt.draw_text,
        probability: pt.probability,
        hit_count: pt.hit_count,
        x0_ratio: draw_to_plot_ratio(start_2, domain_2),
        x1_ratio: draw_to_plot_ratio(end_2, domain_2),
        x_center_ratio: draw_to_plot_ratio(pt.draw, x_domain_max),
      };
    }

    visible_mass = recovered.exact_counts
      ? visible_hits / runs_num
      : Math.min(1, Math.max(0, prob_sum));
  } else {
    const anchor = compute_bin_anchor(min_visible, effective_bin_width);
    const first_bin_idx = (min_visible - anchor) / effective_bin_width;
    const last_bin_idx = (max_visible - anchor) / effective_bin_width;
    const max_bin_end =
      anchor + last_bin_idx * effective_bin_width + effective_bin_width - 1n;
    step_count = last_bin_idx - first_bin_idx + 1n;

    // For 0-aligned bins [k*step, (k+1)*step - 1], the visual interval spans
    // [k*step, (k+1)*step] so adjacent bins meet cleanly without gaps; for
    // 1-aligned bins [1 + k*step, (k+1)*step], it spans [k*step, (k+1)*step].
    const max_visual_edge = anchor === 0n ? max_bin_end + 1n : max_bin_end;
    x_domain_max = compute_x_domain_max(max_visual_edge);
    const domain_2 = x_domain_max * 2n;

    // Group strictly sorted visible points into their exact bin in O(n) without
    // allocating empty bins across sparse u64::MAX spans.
    interface RawBin {
      readonly start: bigint;
      readonly end: bigint;
      hit_count: number;
      probability: number;
    }

    const raw_bins: RawBin[] = [];
    let current_bin_idx = -1n;
    let visible_hits = 0;
    let prob_sum = 0;

    for (let i = 0; i < visible_points.length; i += 1) {
      const pt = visible_points[i];
      const bin_idx = (pt.draw - anchor) / effective_bin_width;
      if (bin_idx !== current_bin_idx) {
        const start = anchor + bin_idx * effective_bin_width;
        const end = start + effective_bin_width - 1n;
        raw_bins.push({
          start,
          end,
          hit_count: 0,
          probability: 0,
        });
        current_bin_idx = bin_idx;
      }
      const bucket = raw_bins[raw_bins.length - 1];
      if (pt.hit_count !== null) {
        bucket.hit_count += pt.hit_count;
        visible_hits += pt.hit_count;
      }
      bucket.probability += pt.probability;
      prob_sum += pt.probability;
    }

    bars = raw_bins.map((bucket) => {
      const x0_draw = anchor === 0n ? bucket.start : bucket.start - 1n;
      const x1_draw = x0_draw + effective_bin_width;
      const probability = recovered.exact_counts
        ? bucket.hit_count / runs_num
        : Math.min(1, Math.max(0, bucket.probability));

      return {
        start: bucket.start,
        end: bucket.end,
        center_draw: (bucket.start + bucket.end) / 2n,
        label: `${bucket.start.toString()}–${bucket.end.toString()}`,
        probability,
        hit_count: recovered.exact_counts ? bucket.hit_count : null,
        x0_ratio: draw_to_plot_ratio(x0_draw, x_domain_max),
        x1_ratio: draw_to_plot_ratio(x1_draw, x_domain_max),
        x_center_ratio: draw_to_plot_ratio(
          x0_draw * 2n + effective_bin_width,
          domain_2,
        ),
      };
    });

    visible_mass = recovered.exact_counts
      ? visible_hits / runs_num
      : Math.min(1, Math.max(0, prob_sum));
  }

  let mode_bin: PMFBar | null = null;
  for (const bar of bars) {
    if (mode_bin === null || bar.probability > mode_bin.probability) {
      mode_bin = bar;
    }
  }

  const max_probability = mode_bin?.probability ?? 0;
  const y_axis_max = compute_pmf_y_axis_max(max_probability);
  const slot_width_ratio = draw_to_plot_ratio(step_width, x_domain_max);
  const reference_lines = build_reference_lines(
    source,
    clip.clip_max,
    x_domain_max,
  );

  return {
    mode,
    effective_bin_width,
    is_manual_bin_width,
    step_width,
    step_count,
    slot_width_ratio,
    x_range: clip.x_range,
    is_truncated: clip.is_truncated,
    clip_max: clip.clip_max,
    tail_ratio: clip.tail_ratio,
    visible_mass,
    exact_counts: recovered.exact_counts,
    runs: source.runs,
    x_domain_min: 0n,
    x_domain_max,
    max_probability,
    y_axis_max,
    bars,
    mode_bin,
    iqr,
    reference_lines,
  };
}
