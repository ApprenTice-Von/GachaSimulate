import assert from "node:assert/strict";
import test from "node:test";
import {
  apply_curve_display,
  prepare_curve_data,
  type PreparedCurveData,
} from "../data/curve_model";
import {
  bigint_gcd,
  compute_nice_bigint_bin_width,
  derive_cdf_range_model,
  recover_discrete_distribution,
  resolve_x_range_clip,
} from "../data/distribution";
import {
  compute_wilson_95_ci,
  derive_hazard_model,
  MAX_CONTIGUOUS_HAZARD_BINS,
} from "../data/hazard";
import { derive_pmf_model } from "../data/pmf";
import analysis_fixture from "../fixtures/example_analysis.json";
import display_fixture from "../fixtures/example_display.json";
import type { Analysis } from "../types/analysis";
import type { DisplayConfig } from "../types/display_config";

function build_analysis_from_counts(
  entries: ReadonlyArray<readonly [bigint, number]>,
): Analysis {
  assert.ok(entries.length > 0, "entries must be non-empty");
  const sorted = [...entries].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  );
  const runs = sorted.reduce((acc, [, count]) => acc + count, 0);
  assert.ok(runs > 0, "runs must be positive");

  const values: string[] = [];
  const cumulative: number[] = [];
  let cum = 0;
  let total_result = 0n;
  for (const [draw, count] of sorted) {
    assert.ok(count > 0, "each entry count must be positive");
    cum += count;
    total_result += draw * BigInt(count);
    values.push(draw.toString());
    cumulative.push(cum === runs ? 1 : cum / runs);
  }

  const quantile = (q: number): bigint => {
    const target = Math.ceil(q * runs);
    let seen = 0;
    for (const [draw, count] of sorted) {
      seen += count;
      if (seen >= target) return draw;
    }
    return sorted[sorted.length - 1][0];
  };

  const mean = total_result / BigInt(runs);
  let mean_cum = 0;
  for (const [draw, count] of sorted) {
    if (draw <= mean) mean_cum += count;
  }

  return {
    result_item: { id: "draw_count", name: "抽数" },
    totals: { runs: String(runs), result: total_result.toString() },
    values,
    cumulative,
    statistic: {
      P5: quantile(0.05).toString(),
      P25: quantile(0.25).toString(),
      P50: quantile(0.5).toString(),
      P75: quantile(0.75).toString(),
      P95: quantile(0.95).toString(),
      MIN: sorted[0][0].toString(),
      MEAN: mean.toString(),
      MEAN_LEVEL: mean_cum / runs,
      MAX: sorted[sorted.length - 1][0].toString(),
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };
}

function build_prepared_from_counts(
  entries: ReadonlyArray<readonly [bigint, number]>,
): PreparedCurveData {
  return prepare_curve_data(build_analysis_from_counts(entries));
}

function build_soft_pity_counts(total_runs: number): Array<[bigint, number]> {
  let remaining = total_runs;
  const entries: Array<[bigint, number]> = [];
  for (let draw = 1; draw <= 90 && remaining > 0; draw += 1) {
    const rate =
      draw <= 73
        ? 0.006
        : draw < 90
          ? Math.min(1, 0.006 + (draw - 73) * 0.06)
          : 1;
    const hits = draw === 90 ? remaining : Math.round(remaining * rate);
    if (hits > 0) {
      entries.push([BigInt(draw), hits]);
      remaining -= hits;
    }
  }
  return entries;
}

function is_nice_1_2_5_step(step: bigint): boolean {
  if (step < 1n) return false;
  let value = step;
  while (value >= 10n && value % 10n === 0n) {
    value /= 10n;
  }
  return value === 1n || value === 2n || value === 5n;
}

test("bigint_gcd and compute_nice_bigint_bin_width handle edge cases up to u64::MAX", () => {
  assert.equal(bigint_gcd(0n, 0n), 0n);
  assert.equal(bigint_gcd(160n, 0n), 160n);
  assert.equal(bigint_gcd(160n, 480n), 160n);
  assert.equal(bigint_gcd(-320n, 480n), 160n);
  assert.equal(bigint_gcd(18446744073709551615n, 15n), 15n);

  const spans = [
    1n,
    48n,
    121n,
    500n,
    900n,
    1000n,
    100_000n,
    9_007_199_254_740_993n,
    18_446_744_073_709_551_615n,
  ];
  for (const span of spans) {
    const step = compute_nice_bigint_bin_width(span, 48);
    assert.ok(step >= 1n);
    assert.ok(
      is_nice_1_2_5_step(step),
      `expected 1/2/5 * 10^k for span=${span}, got ${step}`,
    );
    const bin_count = (span + step - 1n) / step;
    assert.ok(
      bin_count <= 80n,
      `expected readable bin_count <= 80 for span=${span}, got ${bin_count}`,
    );
  }
});

test("single-point constant distribution (MIN === MAX) produces 100% PMF bar and degenerate Hazard", () => {
  const prepared = build_prepared_from_counts([[90n, 10_000]]);

  const cdf_p99 = derive_cdf_range_model(prepared, "p99");
  assert.equal(cdf_p99.is_truncated, false);
  assert.equal(cdf_p99.tail_ratio, 0);
  assert.equal(cdf_p99.clip_max, 90n);
  assert.equal(cdf_p99.hidden_marker_keys.length, 0);

  const pmf = derive_pmf_model(prepared, { bin_width: null, x_range: "all" });
  assert.equal(pmf.mode, "discrete");
  assert.equal(pmf.effective_bin_width, 1n);
  assert.equal(pmf.bars.length, 1);
  assert.equal(pmf.bars[0].start, 90n);
  assert.equal(pmf.bars[0].end, 90n);
  assert.equal(pmf.bars[0].probability, 1);
  assert.equal(pmf.bars[0].hit_count, 10_000);
  assert.equal(pmf.mode_bin?.start, 90n);
  assert.equal(pmf.y_axis_max, 1);
  assert.equal(pmf.visible_mass, 1);
  assert.equal(pmf.tail_ratio, 0);
  assert.deepEqual(pmf.iqr, { p25: 90n, p75: 90n, span: 0n });

  const hazard = derive_hazard_model(prepared, { bin_width: null });
  assert.equal(hazard.is_degenerate, true);
  assert.equal(
    hazard.degenerate_reason,
    "所有模拟结果均集中于同一数值，不存在随过程变化的条件达成率。",
  );
  assert.deepEqual(hazard.points, []);
  assert.equal(hazard.reliable_cutoff_draw, null);
  assert.equal(hazard.baseline_rate, null);
  assert.equal(hazard.reliable_peak, null);
  assert.equal(hazard.has_low_sample_tail, false);
  assert.equal(hazard.y_axis_max, 1);
});

test("equal GCD step distribution (multiples of 160 with gap) uses exact discrete mode and zero-hit hazard step", () => {
  // Gap at 640 (0 hits) tests both PMF discrete slot metadata and Hazard zero-hit carry-forward.
  const prepared = build_prepared_from_counts([
    [160n, 1_000],
    [320n, 2_500],
    [480n, 4_000],
    [800n, 2_500],
  ]);

  const pmf = derive_pmf_model(prepared, { bin_width: null, x_range: "all" });
  assert.equal(pmf.mode, "discrete");
  assert.equal(pmf.effective_bin_width, 160n);
  assert.equal(pmf.is_manual_bin_width, false);
  assert.equal(pmf.step_width, 160n);
  assert.equal(pmf.step_count, 5n);
  assert.equal(pmf.bars.length, 4);
  assert.deepEqual(
    pmf.bars.map((b) => b.start),
    [160n, 320n, 480n, 800n],
  );
  assert.equal(pmf.mode_bin?.start, 480n);
  assert.equal(pmf.mode_bin?.probability, 0.4);
  assert.equal(pmf.mode_bin?.hit_count, 4_000);
  for (const bar of pmf.bars) {
    assert.ok(bar.x1_ratio < 1, `expected x1_ratio < 1 for bar ${bar.label}`);
    assert.ok(
      Math.abs(bar.x1_ratio - bar.x0_ratio - pmf.slot_width_ratio) < 1e-9,
      `expected uniform bar width for bar ${bar.label}`,
    );
    assert.ok(
      Math.abs(bar.x_center_ratio - (bar.x0_ratio + bar.x1_ratio) / 2) < 1e-9,
      `expected centered x_center_ratio for bar ${bar.label}`,
    );
  }

  const hazard = derive_hazard_model(prepared, { bin_width: null });
  assert.equal(hazard.is_degenerate, false);
  assert.equal(hazard.mode, "step");
  assert.equal(hazard.effective_bin_width, 160n);
  assert.equal(hazard.points.length, 5);
  assert.deepEqual(
    hazard.points.map((p) => p.draw),
    [160n, 320n, 480n, 640n, 800n],
  );
  const last_hazard = hazard.points[hazard.points.length - 1];
  const first_hazard = hazard.points[0];
  assert.ok(last_hazard.x1_ratio < 1);
  assert.ok(last_hazard.x1_ratio_reliable < 1);
  assert.ok(
    Math.abs(
      last_hazard.x1_ratio -
        last_hazard.x0_ratio -
        (first_hazard.x1_ratio - first_hazard.x0_ratio),
    ) < 1e-9,
  );
  assert.ok(
    Math.abs(
      last_hazard.x_ratio - (last_hazard.x0_ratio + last_hazard.x1_ratio) / 2,
    ) < 1e-9,
  );
  assert.ok(
    Math.abs(
      last_hazard.x_ratio_reliable -
        (last_hazard.x0_ratio_reliable + last_hazard.x1_ratio_reliable) / 2,
    ) < 1e-9,
  );

  // Verify exact conditional rates including the zero-hit gap at 640.
  assert.equal(hazard.points[0].surv_count, 10_000);
  assert.equal(hazard.points[0].rate, 1_000 / 10_000);
  assert.equal(hazard.points[1].surv_count, 9_000);
  assert.equal(hazard.points[1].rate, 2_500 / 9_000);
  assert.equal(hazard.points[2].surv_count, 6_500);
  assert.equal(hazard.points[2].rate, 4_000 / 6_500);
  assert.equal(hazard.points[3].draw, 640n);
  assert.equal(hazard.points[3].hit_count, 0);
  assert.equal(hazard.points[3].surv_count, 2_500);
  assert.equal(hazard.points[3].rate, 0);
  assert.equal(hazard.points[4].surv_count, 2_500);
  assert.equal(hazard.points[4].rate, 1);
  assert.equal(hazard.has_low_sample_tail, false);
  assert.equal(hazard.reliable_peak?.draw, 800n);
  assert.equal(hazard.y_axis_max, 1);
});

test("soft-pity and hard-pity gacha curves produce accurate baseline, peak, CI, and PMF MODE", () => {
  // 1. Soft-pity ramp (0.6% for 1..73, +6%/draw for 74..89, 100% at 90)
  const soft_prepared = build_prepared_from_counts(
    build_soft_pity_counts(1_000_000),
  );
  const soft_pmf = derive_pmf_model(soft_prepared, {
    bin_width: null,
    x_range: "all",
  });
  assert.equal(soft_pmf.mode, "discrete");
  assert.equal(soft_pmf.effective_bin_width, 1n);
  assert.ok(soft_pmf.mode_bin !== null);
  assert.ok(
    soft_pmf.mode_bin.start >= 75n && soft_pmf.mode_bin.start <= 79n,
    `expected soft-pity PMF MODE near ~77, got ${soft_pmf.mode_bin.start}`,
  );
  assert.ok(soft_pmf.y_axis_max > soft_pmf.max_probability);
  assert.ok(soft_pmf.y_axis_max <= 0.15);

  const soft_hazard = derive_hazard_model(soft_prepared, { bin_width: null });
  assert.equal(soft_hazard.is_degenerate, false);
  assert.equal(soft_hazard.mode, "step");
  assert.equal(soft_hazard.is_small_sample, false);
  assert.equal(soft_hazard.min_reliable_survivors, 5_000);
  assert.ok(soft_hazard.baseline_rate !== null);
  assert.ok(
    Math.abs(soft_hazard.baseline_rate - 0.006) < 0.0002,
    `expected ~0.6% baseline, got ${soft_hazard.baseline_rate}`,
  );
  assert.equal(soft_hazard.has_low_sample_tail, true);
  assert.ok(soft_hazard.reliable_cutoff_draw !== null);
  assert.ok(soft_hazard.reliable_peak !== null);
  assert.equal(
    soft_hazard.reliable_peak.bin_end,
    soft_hazard.reliable_cutoff_draw,
  );
  assert.ok(soft_hazard.reliable_peak.rate > 0.55);
  assert.ok(soft_hazard.reliable_x_domain_max < soft_hazard.full_x_domain_max);
  for (const pt of soft_hazard.points) {
    assert.ok(pt.ci_low >= 0 && pt.ci_low <= pt.rate + 1e-12);
    assert.ok(pt.ci_high <= 1 && pt.ci_high >= pt.rate - 1e-12);
  }

  // 2. Flat 0.6% for 1..89 with 100% hard pity at 90 -> draw 90 is solidly reliable
  let remaining = 100_000;
  const hard_entries: Array<[bigint, number]> = [];
  for (let draw = 1; draw <= 90; draw += 1) {
    const hits = draw === 90 ? remaining : Math.round(remaining * 0.006);
    hard_entries.push([BigInt(draw), hits]);
    remaining -= hits;
  }
  const hard_prepared = build_prepared_from_counts(hard_entries);
  const hard_hazard = derive_hazard_model(hard_prepared, { bin_width: null });
  assert.equal(hard_hazard.has_low_sample_tail, false);
  assert.equal(hard_hazard.reliable_peak?.draw, 90n);
  assert.equal(hard_hazard.reliable_peak?.rate, 1);
  assert.equal(hard_hazard.y_axis_max, 1);
  assert.ok(
    hard_hazard.baseline_rate !== null &&
      Math.abs(hard_hazard.baseline_rate - 0.006) < 0.0002,
  );
});

test("bimodal distribution captures both peaks and tie-breaks MODE to lower start", () => {
  const entries: Array<[bigint, number]> = [
    [10n, 400],
    [11n, 1_800], // Peak 1 (lower)
    [12n, 500],
    [25n, 300],
    [40n, 600],
    [41n, 2_400], // Peak 2 (higher)
    [42n, 500],
  ];
  const pmf = derive_pmf_model(build_prepared_from_counts(entries), {
    bin_width: null,
    x_range: "all",
  });
  assert.equal(pmf.mode, "discrete");
  assert.equal(pmf.bars.length, 7);
  const peak1 = pmf.bars.find((b) => b.start === 11n);
  const peak2 = pmf.bars.find((b) => b.start === 41n);
  assert.ok(peak1 && peak2);
  assert.ok(peak1.probability > 0.25 && peak2.probability > 0.35);
  assert.equal(pmf.mode_bin?.start, 41n);

  // Tie-break to lower start when two modes have equal probability
  const tied_pmf = derive_pmf_model(
    build_prepared_from_counts([
      [15n, 500],
      [45n, 500],
    ]),
    { bin_width: null, x_range: "all" },
  );
  assert.equal(tied_pmf.mode_bin?.start, 15n);
});

test("heavy-tail x_range p99 and p995 clip CDF markers and keep PMF un-renormalized with exact tail_ratio", () => {
  // Geometric-like heavy tail: 99% within 1..200, plus rare tail up to 2000
  const entries: Array<[bigint, number]> = [];
  for (let d = 1; d <= 198; d += 1) {
    entries.push([BigInt(d), 500]); // 99,000 hits -> cum = 0.99 at draw 198
  }
  entries.push([300n, 500]); // cum = 0.995 at draw 300
  entries.push([800n, 300]); // cum = 0.998
  entries.push([2000n, 200]); // cum = 1.000 (total runs = 100,000)

  const prepared = build_prepared_from_counts(entries);

  // p99 clipping
  const cdf_p99 = derive_cdf_range_model(prepared, "p99");
  assert.equal(cdf_p99.is_truncated, true);
  assert.equal(cdf_p99.clip_max, 198n);
  assert.equal(cdf_p99.tail_ratio, 0.01);
  assert.ok(cdf_p99.x_domain_max < prepared.x_domain_max);
  assert.ok(cdf_p99.hidden_marker_keys.includes("MAX"));
  assert.equal(
    cdf_p99.markers.some((m) => m.key === "MAX"),
    false,
  );
  assert.equal(
    cdf_p99.chart_points[cdf_p99.chart_points.length - 1].draw,
    198n,
  );
  const p50_all = prepared.markers.find((m) => m.key === "P50")!;
  const p50_p99 = cdf_p99.markers.find((m) => m.key === "P50")!;
  assert.equal(p50_p99.draw, p50_all.draw);
  assert.ok(p50_p99.x_ratio > p50_all.x_ratio);

  const pmf_p99 = derive_pmf_model(prepared, {
    bin_width: null,
    x_range: "p99",
  });
  assert.equal(pmf_p99.is_truncated, true);
  assert.equal(pmf_p99.clip_max, 198n);
  assert.equal(pmf_p99.tail_ratio, 0.01);
  assert.equal(pmf_p99.visible_mass, 0.99);
  const sum_prob_p99 = pmf_p99.bars.reduce((s, b) => s + b.probability, 0);
  // CRITICAL INVARIANT: never re-normalized to 1.0!
  assert.ok(Math.abs(sum_prob_p99 - 0.99) < 1e-12);
  assert.ok(Math.abs(sum_prob_p99 + pmf_p99.tail_ratio - 1) < 1e-12);
  assert.equal(pmf_p99.mode, "binned"); // 198 > 120 auto-switches to histogram

  // p995 clipping
  const clip_p995 = resolve_x_range_clip(prepared, "p995");
  assert.equal(clip_p995.is_truncated, true);
  assert.equal(clip_p995.clip_max, 300n);
  assert.equal(clip_p995.tail_ratio, 0.005);

  const pmf_p995 = derive_pmf_model(prepared, {
    bin_width: 10,
    x_range: "p995",
  });
  assert.equal(pmf_p995.visible_mass, 0.995);
  assert.equal(pmf_p995.tail_ratio, 0.005);
  const sum_prob_p995 = pmf_p995.bars.reduce((s, b) => s + b.probability, 0);
  assert.ok(Math.abs(sum_prob_p995 - 0.995) < 1e-12);

  // "all" has no truncation
  const cdf_all = derive_cdf_range_model(prepared, "all");
  assert.equal(cdf_all.is_truncated, false);
  assert.equal(cdf_all.tail_ratio, 0);
  assert.equal(cdf_all.hidden_marker_keys.length, 0);
  assert.equal(cdf_all.x_domain_max, prepared.x_domain_max);

  // Ultra-heavy-tail where even MEAN exceeds P99 -> MEAN reference line marked not visible
  const extreme_tail = build_prepared_from_counts([
    [1n, 9_900],
    [100_000n, 100],
  ]);
  const extreme_pmf = derive_pmf_model(extreme_tail, {
    bin_width: null,
    x_range: "p99",
  });
  const mean_line = extreme_pmf.reference_lines.find((l) => l.key === "MEAN");
  assert.ok(mean_line !== undefined);
  assert.equal(mean_line.visible, false);
});

test("manual bin_width supports 1/5/10 with clean 1-aligned and 0-aligned anchoring and rejects invalid values", () => {
  // 1-indexed draws 1..90
  const one_indexed = build_prepared_from_counts(
    Array.from({ length: 90 }, (_, i) => [BigInt(i + 1), 100] as const),
  );

  const pmf_w1 = derive_pmf_model(one_indexed, {
    bin_width: 1,
    x_range: "all",
  });
  assert.equal(pmf_w1.is_manual_bin_width, true);
  assert.equal(pmf_w1.effective_bin_width, 1n);
  assert.equal(pmf_w1.bars.length, 90);
  assert.equal(pmf_w1.bars[0].start, 1n);
  assert.equal(pmf_w1.bars[0].end, 1n);

  const pmf_w5 = derive_pmf_model(one_indexed, {
    bin_width: 5,
    x_range: "all",
  });
  assert.equal(pmf_w5.mode, "binned");
  assert.equal(pmf_w5.is_manual_bin_width, true);
  assert.equal(pmf_w5.effective_bin_width, 5n);
  assert.equal(pmf_w5.bars.length, 18);
  assert.equal(pmf_w5.bars[0].start, 1n);
  assert.equal(pmf_w5.bars[0].end, 5n);
  assert.equal(pmf_w5.bars[17].start, 86n);
  assert.equal(pmf_w5.bars[17].end, 90n);

  const pmf_w10 = derive_pmf_model(one_indexed, {
    bin_width: 10,
    x_range: "all",
  });
  assert.equal(pmf_w10.bars.length, 9);
  assert.deepEqual(
    pmf_w10.bars.map((b) => b.label),
    [
      "1–10",
      "11–20",
      "21–30",
      "31–40",
      "41–50",
      "51–60",
      "61–70",
      "71–80",
      "81–90",
    ],
  );
  // Adjacent bins meet seamlessly with equal width
  const width0 = pmf_w10.bars[0].x1_ratio - pmf_w10.bars[0].x0_ratio;
  for (let i = 1; i < pmf_w10.bars.length; i += 1) {
    assert.ok(
      Math.abs(pmf_w10.bars[i].x0_ratio - pmf_w10.bars[i - 1].x1_ratio) < 1e-12,
    );
    const w = pmf_w10.bars[i].x1_ratio - pmf_w10.bars[i].x0_ratio;
    assert.ok(Math.abs(w - width0) < 1e-9);
  }

  const hazard_w10 = derive_hazard_model(one_indexed, { bin_width: 10 });
  assert.equal(hazard_w10.mode, "binned");
  assert.equal(hazard_w10.is_manual_bin_width, true);
  assert.equal(hazard_w10.effective_bin_width, 10n);
  assert.equal(hazard_w10.points.length, 9);
  assert.equal(hazard_w10.points[0].bin_start, 1n);
  assert.equal(hazard_w10.points[0].bin_end, 10n);
  assert.equal(hazard_w10.points[8].bin_start, 81n);
  assert.equal(hazard_w10.points[8].bin_end, 90n);
  assert.equal(hazard_w10.points[8].rate, 1);

  // 0-indexed draws 0..29 -> 0-aligned bins 0–9, 10–19, 20–29
  const zero_indexed = build_prepared_from_counts(
    Array.from({ length: 30 }, (_, i) => [BigInt(i), 100] as const),
  );
  const pmf_zero = derive_pmf_model(zero_indexed, {
    bin_width: 10,
    x_range: "all",
  });
  assert.deepEqual(
    pmf_zero.bars.map((b) => b.label),
    ["0–9", "10–19", "20–29"],
  );

  // Reject invalid bin_width values
  const invalid_widths = [
    0,
    -1,
    -100,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ];
  for (const bad of invalid_widths) {
    assert.throws(
      () => derive_pmf_model(one_indexed, { bin_width: bad, x_range: "all" }),
      /bin_width/,
    );
    assert.throws(
      () => derive_hazard_model(one_indexed, { bin_width: bad }),
      /bin_width/,
    );
  }
});

test("u64::MAX values produce finite coordinates with no overflow or OOM even under tiny manual bin_width", () => {
  const u64_max_text = "18446744073709551615";
  const half_max_text = "9223372036854775807";
  const analysis: Analysis = {
    result_item: { id: "score", name: "积分" },
    totals: { runs: "1000", result: u64_max_text },
    values: ["1", half_max_text, u64_max_text],
    cumulative: [0.5, 0.9, 1],
    statistic: {
      P5: "1",
      P25: "1",
      P50: "1",
      P75: half_max_text,
      P95: u64_max_text,
      MIN: "1",
      MEAN: "5534023222112865484",
      MEAN_LEVEL: 0.5,
      MAX: u64_max_text,
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };
  const prepared = prepare_curve_data(analysis);

  // Auto binning across u64::MAX span
  const pmf_auto = derive_pmf_model(prepared, {
    bin_width: null,
    x_range: "all",
  });
  assert.equal(pmf_auto.mode, "binned");
  assert.ok(is_nice_1_2_5_step(pmf_auto.effective_bin_width));
  assert.equal(pmf_auto.bars.length, 3);
  for (const bar of pmf_auto.bars) {
    assert.ok(
      Number.isFinite(bar.x0_ratio) && bar.x0_ratio >= 0 && bar.x0_ratio <= 1,
    );
    assert.ok(
      Number.isFinite(bar.x1_ratio) && bar.x1_ratio >= 0 && bar.x1_ratio <= 1,
    );
    assert.ok(
      Number.isFinite(bar.x_center_ratio) &&
        bar.x_center_ratio >= 0 &&
        bar.x_center_ratio <= 1,
    );
  }

  // Tiny manual bin_width = 1 and 10 on u64::MAX span -> instant, no OOM!
  const pmf_manual_10 = derive_pmf_model(prepared, {
    bin_width: 10,
    x_range: "all",
  });
  assert.equal(pmf_manual_10.bars.length, 3);
  assert.equal(pmf_manual_10.visible_mass, 1);

  const hazard_auto = derive_hazard_model(prepared, { bin_width: null });
  assert.equal(hazard_auto.is_degenerate, false);
  assert.equal(hazard_auto.mode, "binned");
  assert.equal(hazard_auto.is_sparse_fallback, false);
  assert.ok(hazard_auto.points.length <= 80);

  const hazard_manual_1 = derive_hazard_model(prepared, { bin_width: 1 });
  assert.equal(hazard_manual_1.is_sparse_fallback, true);
  assert.equal(hazard_manual_1.points.length, 3);
  assert.equal(hazard_manual_1.points[0].rate, 0.5);
  assert.equal(hazard_manual_1.points[1].rate, 400 / 500);
  assert.equal(hazard_manual_1.points[2].rate, 1);
  for (const pt of hazard_manual_1.points) {
    assert.ok(
      Number.isFinite(pt.x_ratio) && pt.x_ratio >= 0 && pt.x_ratio <= 1,
    );
    assert.ok(Number.isFinite(pt.ci_low) && Number.isFinite(pt.ci_high));
  }

  // Also test boundary right above MAX_CONTIGUOUS_HAZARD_BINS
  const just_over_cap = build_prepared_from_counts([
    [1n, 500],
    [1n + MAX_CONTIGUOUS_HAZARD_BINS + 5n, 500],
  ]);
  const hazard_sparse = derive_hazard_model(just_over_cap, { bin_width: 1 });
  assert.equal(hazard_sparse.is_sparse_fallback, true);
  assert.equal(hazard_sparse.points.length, 2);
});

test("small sample (runs = 100 and tiny runs = 5) relaxes survivor threshold safely", () => {
  // 100 runs spread evenly over draws 1..10 (10 hits each)
  const sample100 = build_prepared_from_counts(
    Array.from({ length: 10 }, (_, i) => [BigInt(i + 1), 10] as const),
  );
  const hazard100 = derive_hazard_model(sample100, { bin_width: null });
  assert.equal(hazard100.is_small_sample, true);
  assert.equal(hazard100.min_reliable_survivors, 20);
  // Survivors entering draw d are 100, 90, ..., 20 (draw 9), 10 (draw 10)
  assert.equal(hazard100.reliable_points.length, 9);
  assert.equal(hazard100.tail_points.length, 1);
  assert.equal(hazard100.reliable_cutoff_draw, 9n);
  assert.equal(hazard100.has_low_sample_tail, true);
  // At draw 10, rate is 100%, but y_axis_max stays based on reliable points (max rate = 0.5 at draw 9)
  assert.equal(hazard100.reliable_peak?.draw, 9n);
  assert.equal(hazard100.reliable_peak?.rate, 0.5);
  assert.ok(hazard100.y_axis_max < 1);
  assert.equal(hazard100.y_axis_max_with_tail, 1);

  // Tiny sample runs = 5 (< 20): never crashes and keeps first point reliable
  const sample5 = build_prepared_from_counts([
    [1n, 2],
    [2n, 3],
  ]);
  const hazard5 = derive_hazard_model(sample5, { bin_width: null });
  assert.equal(hazard5.is_small_sample, true);
  assert.equal(hazard5.min_reliable_survivors, 5);
  assert.equal(hazard5.reliable_points.length, 1);
  assert.equal(hazard5.reliable_cutoff_draw, 1n);
});

test("large synthetic runs > Number.MAX_SAFE_INTEGER falls back gracefully with exact_counts = false", () => {
  const huge_runs = "10000000000000000"; // 1e16 > Number.MAX_SAFE_INTEGER
  const analysis: Analysis = {
    result_item: { id: "draw_count", name: "抽数" },
    totals: { runs: huge_runs, result: "150000000000000000" },
    values: ["10", "20", "30"],
    cumulative: [0.5, 0.996, 1],
    statistic: {
      P5: "10",
      P25: "10",
      P50: "10",
      P75: "20",
      P95: "20",
      MIN: "10",
      MEAN: "15",
      MEAN_LEVEL: 0.5,
      MAX: "30",
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };
  const prepared = prepare_curve_data(analysis);

  const recovered = recover_discrete_distribution(prepared);
  assert.equal(recovered.exact_counts, false);
  for (const pt of recovered.points) {
    assert.equal(pt.hit_count, null);
    assert.equal(pt.surv_count, null);
    assert.equal(pt.cum_count, null);
  }
  assert.ok(Math.abs(recovered.points[0].probability - 0.5) < 1e-12);
  assert.ok(Math.abs(recovered.points[1].probability - 0.496) < 1e-12);
  assert.ok(Math.abs(recovered.points[2].probability - 0.004) < 1e-12);

  const pmf = derive_pmf_model(prepared, { bin_width: null, x_range: "p995" });
  assert.equal(pmf.exact_counts, false);
  assert.equal(pmf.is_truncated, true);
  assert.equal(pmf.clip_max, 20n);
  assert.ok(Math.abs(pmf.tail_ratio - 0.004) < 1e-12);
  assert.equal(pmf.bars[0].hit_count, null);

  const hazard = derive_hazard_model(prepared, { bin_width: null });
  assert.equal(hazard.exact_counts, false);
  assert.equal(hazard.min_reliable_survivors, null);
  assert.equal(hazard.points[0].is_reliable, true); // surv_ratio = 1
  assert.equal(hazard.points[1].is_reliable, true); // surv_ratio = 0.5
  assert.equal(hazard.points[2].is_reliable, false); // surv_ratio = 0.004 < 0.005
  assert.equal(hazard.has_low_sample_tail, true);
  for (const pt of hazard.points) {
    assert.ok(Number.isFinite(pt.rate) && pt.rate >= 0 && pt.rate <= 1);
    assert.ok(Number.isFinite(pt.ci_low) && Number.isFinite(pt.ci_high));
  }
});

test("exact count recovery avoids floating-point cancellation drift at MAX_RUNS = 1_000_000_007", () => {
  const max_runs = 1_000_000_007;
  const counts = [1, 1, 999_999_998, 5, 1, 1];
  assert.equal(
    counts.reduce((a, b) => a + b, 0),
    max_runs,
  );
  const prepared = build_prepared_from_counts(
    counts.map((c, i) => [BigInt(i + 1), c] as const),
  );
  const recovered = recover_discrete_distribution(prepared);
  assert.equal(recovered.exact_counts, true);
  assert.deepEqual(
    recovered.points.map((p) => p.hit_count),
    counts,
  );
  assert.equal(
    recovered.points.reduce((sum, p) => sum + (p.hit_count ?? 0), 0),
    max_runs,
  );
  assert.equal(recovered.points[0].surv_count, max_runs);
  assert.equal(recovered.points[5].surv_count, 1);
  assert.equal(recovered.points[5].probability, 1 / max_runs);
});

test("Wilson 95% CI satisfies analytical bounds across extreme proportions and sample sizes", () => {
  const zero_ci = compute_wilson_95_ci(0, 1000);
  assert.equal(zero_ci.ci_low, 0);
  assert.ok(zero_ci.ci_high > 0.003 && zero_ci.ci_high < 0.005);

  const one_ci = compute_wilson_95_ci(1, 1000);
  assert.equal(one_ci.ci_high, 1);
  assert.ok(one_ci.ci_low > 0.995 && one_ci.ci_low < 0.997);

  const single_ci = compute_wilson_95_ci(1, 1);
  assert.ok(single_ci.ci_low > 0.2 && single_ci.ci_low < 0.22);
  assert.equal(single_ci.ci_high, 1);

  const empty_ci = compute_wilson_95_ci(0.5, 0);
  assert.deepEqual(empty_ci, { ci_low: 0, ci_high: 1 });
});

test("PreparedCurveData and CurveViewModel produce identical distribution models on repo fixture", () => {
  const prepared = prepare_curve_data(analysis_fixture as Analysis);
  const view_model = apply_curve_display(
    prepared,
    display_fixture as DisplayConfig,
  );

  assert.deepEqual(
    derive_cdf_range_model(prepared, "p99"),
    derive_cdf_range_model(view_model, "p99"),
  );
  assert.deepEqual(
    derive_pmf_model(prepared, { bin_width: null, x_range: "all" }),
    derive_pmf_model(view_model, { bin_width: null, x_range: "all" }),
  );
  assert.deepEqual(
    derive_hazard_model(prepared, { bin_width: null }),
    derive_hazard_model(view_model, { bin_width: null }),
  );
});

test("PMF exact_mean, std_dev, and cv match analytical population formulas and stay invariant under x_range clipping and bin_width", () => {
  // 1. Exact analytical discrete distribution: values [10, 20, 30, 50] with weights [0.1, 0.4, 0.3, 0.2]
  // μ = 1 + 8 + 9 + 10 = 28
  // Var = 0.1*(18^2) + 0.4*(8^2) + 0.3*(2^2) + 0.2*(22^2) = 32.4 + 25.6 + 1.2 + 96.8 = 156
  // σ = sqrt(156), CV = sqrt(156) / 28
  const exact_entries: Array<[bigint, number]> = [
    [10n, 1_000],
    [20n, 4_000],
    [30n, 3_000],
    [50n, 2_000],
  ];
  const exact_prepared = build_prepared_from_counts(exact_entries);
  const exact_pmf = derive_pmf_model(exact_prepared, {
    bin_width: null,
    x_range: "all",
  });
  const expected_std = Math.sqrt(156);
  assert.ok(Math.abs(exact_pmf.exact_mean - 28) < 1e-12);
  assert.ok(Math.abs(exact_pmf.std_dev - expected_std) < 1e-12);
  assert.ok(
    exact_pmf.cv !== null && Math.abs(exact_pmf.cv - expected_std / 28) < 1e-12,
  );

  // 2. Degenerate single-point (> 0): std_dev === 0, cv === 0
  const single_pos = derive_pmf_model(
    build_prepared_from_counts([[90n, 5_000]]),
    { bin_width: null, x_range: "all" },
  );
  assert.equal(single_pos.exact_mean, 90);
  assert.equal(single_pos.std_dev, 0);
  assert.equal(single_pos.cv, 0);

  // 3. Degenerate single-point at 0: exact_mean === 0, std_dev === 0, cv === null
  const single_zero = derive_pmf_model(
    build_prepared_from_counts([[0n, 5_000]]),
    { bin_width: null, x_range: "all" },
  );
  assert.equal(single_zero.exact_mean, 0);
  assert.equal(single_zero.std_dev, 0);
  assert.equal(single_zero.cv, null);

  // 4. Heavy-tail distribution: exact_mean, std_dev, and cv MUST remain identical
  //    under x_range = "all" / "p995" / "p99" and manual bin_width = null / 1 / 5 / 10!
  const heavy_entries: Array<[bigint, number]> = [];
  for (let d = 1; d <= 198; d += 1) {
    heavy_entries.push([BigInt(d), 500]);
  }
  heavy_entries.push([300n, 500], [800n, 300], [2000n, 200]);
  const heavy_prepared = build_prepared_from_counts(heavy_entries);

  const baseline = derive_pmf_model(heavy_prepared, {
    bin_width: null,
    x_range: "all",
  });
  const variants = [
    derive_pmf_model(heavy_prepared, { bin_width: null, x_range: "p995" }),
    derive_pmf_model(heavy_prepared, { bin_width: null, x_range: "p99" }),
    derive_pmf_model(heavy_prepared, { bin_width: 1, x_range: "p99" }),
    derive_pmf_model(heavy_prepared, { bin_width: 5, x_range: "p995" }),
    derive_pmf_model(heavy_prepared, { bin_width: 10, x_range: "all" }),
  ];
  assert.ok(baseline.std_dev > 0 && Number.isFinite(baseline.std_dev));
  assert.ok(baseline.cv !== null && baseline.cv > 0);
  for (const v of variants) {
    assert.equal(v.exact_mean, baseline.exact_mean);
    assert.equal(v.std_dev, baseline.std_dev);
    assert.equal(v.cv, baseline.cv);
  }
});

test("PMF shift-invariant BigInt dispersion handles u64::MAX-shifted and full u64::MAX spans without cancellation or overflow", () => {
  // 1. Tiny span shifted right next to u64::MAX: naive float arithmetic would suffer
  //    total catastrophic cancellation (ULP at 1.84e19 is 2048), whereas anchored BigInt
  //    offset arithmetic computes the exact σ = 5!
  const base_near_max = 18_446_744_073_709_551_600n;
  const shifted_analysis: Analysis = {
    result_item: { id: "score", name: "积分" },
    totals: { runs: "1000", result: "18446744073709551615" },
    values: [base_near_max.toString(), (base_near_max + 10n).toString()],
    cumulative: [0.5, 1],
    statistic: {
      P5: base_near_max.toString(),
      P25: base_near_max.toString(),
      P50: base_near_max.toString(),
      P75: (base_near_max + 10n).toString(),
      P95: (base_near_max + 10n).toString(),
      MIN: base_near_max.toString(),
      MEAN: (base_near_max + 5n).toString(),
      MEAN_LEVEL: 0.5,
      MAX: (base_near_max + 10n).toString(),
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };
  const shifted_pmf = derive_pmf_model(prepare_curve_data(shifted_analysis), {
    bin_width: null,
    x_range: "all",
  });
  assert.equal(shifted_pmf.std_dev, 5);
  assert.ok(
    Number.isFinite(shifted_pmf.exact_mean) && shifted_pmf.exact_mean > 0,
  );
  assert.ok(
    shifted_pmf.cv !== null &&
      Number.isFinite(shifted_pmf.cv) &&
      shifted_pmf.cv > 0,
  );

  // 2. Full u64::MAX span [0, u64::MAX] with 50/50 weights -> σ = u64::MAX / 2, CV = 1.0
  const u64_max = "18446744073709551615";
  const half_u64 = "9223372036854775807";
  const full_span_analysis: Analysis = {
    result_item: { id: "score", name: "积分" },
    totals: { runs: "1000", result: u64_max },
    values: ["0", u64_max],
    cumulative: [0.5, 1],
    statistic: {
      P5: "0",
      P25: "0",
      P50: "0",
      P75: u64_max,
      P95: u64_max,
      MIN: "0",
      MEAN: half_u64,
      MEAN_LEVEL: 0.5,
      MAX: u64_max,
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };
  const full_pmf = derive_pmf_model(prepare_curve_data(full_span_analysis), {
    bin_width: null,
    x_range: "all",
  });
  const expected_half = Number(BigInt(u64_max)) / 2;
  assert.ok(Number.isFinite(full_pmf.std_dev));
  assert.ok(Math.abs(full_pmf.std_dev - expected_half) / expected_half < 1e-14);
  assert.ok(
    full_pmf.cv !== null &&
      Number.isFinite(full_pmf.cv) &&
      Math.abs(full_pmf.cv - 1) < 1e-14,
  );

  // 3. Non-trivial huge span [0, 10^18, 3*10^18] with equal weights:
  //    exact μ = (4/3)*10^18, σ = (sqrt(14)/3)*10^18, CV = sqrt(14)/4.
  //    Verify full f64 precision (< 1e-14 relative error) in BOTH exact-count
  //    BigInt mode and non-exact fallback mode (runs > Number.MAX_SAFE_INTEGER),
  //    ruling out fixed-point truncation error.
  const expected_mean_3pt = (4 / 3) * 1e18;
  const expected_std_3pt = (Math.sqrt(14) / 3) * 1e18;
  const expected_cv_3pt = Math.sqrt(14) / 4;

  const exact_3pt_prepared = build_prepared_from_counts([
    [0n, 1],
    [1_000_000_000_000_000_000n, 1],
    [3_000_000_000_000_000_000n, 1],
  ]);
  const exact_3pt_pmf = derive_pmf_model(exact_3pt_prepared, {
    bin_width: null,
    x_range: "all",
  });
  assert.equal(exact_3pt_pmf.exact_counts, true);
  assert.ok(
    Math.abs(exact_3pt_pmf.exact_mean - expected_mean_3pt) / expected_mean_3pt <
      1e-14,
    `exact-count exact_mean drifted: ${exact_3pt_pmf.exact_mean}`,
  );
  assert.ok(
    Math.abs(exact_3pt_pmf.std_dev - expected_std_3pt) / expected_std_3pt <
      1e-14,
    `exact-count std_dev drifted: ${exact_3pt_pmf.std_dev}`,
  );
  assert.ok(
    exact_3pt_pmf.cv !== null &&
      Math.abs(exact_3pt_pmf.cv - expected_cv_3pt) / expected_cv_3pt < 1e-14,
    `exact-count cv drifted: ${exact_3pt_pmf.cv}`,
  );

  const fallback_3pt_analysis: Analysis = {
    result_item: { id: "score", name: "积分" },
    totals: { runs: u64_max, result: u64_max },
    values: ["0", "1000000000000000000", "3000000000000000000"],
    cumulative: [1 / 3, 2 / 3, 1],
    statistic: {
      P5: "0",
      P25: "0",
      P50: "1000000000000000000",
      P75: "3000000000000000000",
      P95: "3000000000000000000",
      MIN: "0",
      MEAN: "1333333333333333333",
      MEAN_LEVEL: 2 / 3,
      MAX: "3000000000000000000",
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };
  const fallback_3pt_pmf = derive_pmf_model(
    prepare_curve_data(fallback_3pt_analysis),
    { bin_width: null, x_range: "all" },
  );
  assert.equal(fallback_3pt_pmf.exact_counts, false);
  assert.ok(
    Math.abs(fallback_3pt_pmf.exact_mean - expected_mean_3pt) /
      expected_mean_3pt <
      1e-14,
    `fallback exact_mean drifted: ${fallback_3pt_pmf.exact_mean}`,
  );
  assert.ok(
    Math.abs(fallback_3pt_pmf.std_dev - expected_std_3pt) / expected_std_3pt <
      1e-14,
    `fallback std_dev drifted: ${fallback_3pt_pmf.std_dev}`,
  );
  assert.ok(
    fallback_3pt_pmf.cv !== null &&
      Math.abs(fallback_3pt_pmf.cv - expected_cv_3pt) / expected_cv_3pt < 1e-14,
    `fallback cv drifted: ${fallback_3pt_pmf.cv}`,
  );
});
