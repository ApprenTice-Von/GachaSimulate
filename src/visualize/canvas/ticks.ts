import { draw_to_plot_ratio } from "../data/curve_model";
import { measure_grouped_number_width } from "./text";
import { VISUALIZE_FONT_SIZES, type Canvas2DContext } from "./theme";

export interface ExactAxisTick {
  readonly value: bigint;
  readonly label: string;
  readonly ratio: number;
}

export interface PositionedAxisTick extends ExactAxisTick {
  readonly tick_x: number;
  readonly label_x: number;
  readonly left: number;
  readonly right: number;
}

function pow10_bigint(exp: number): bigint {
  let result = 1n;
  for (let i = 0; i < exp; i += 1) {
    result *= 10n;
  }
  return result;
}

/**
 * Generates clean, exact integer BigInt ticks spanning [0, x_domain_max] without
 * floating-point precision loss for values up to u64::MAX.
 */
export function compute_bigint_x_ticks(
  x_domain_max: bigint,
  target_ticks = 6,
): ExactAxisTick[] {
  const max = x_domain_max > 0n ? x_domain_max : 1n;
  const intervals = BigInt(Math.max(2, target_ticks - 1));

  if (max <= intervals) {
    const ticks: ExactAxisTick[] = [];
    for (let v = 0n; v <= max; v += 1n) {
      ticks.push({
        value: v,
        label: v.toString(),
        ratio: draw_to_plot_ratio(v, max),
      });
    }
    return ticks;
  }

  // Raw step = ceil(max / intervals)
  const raw_step = (max + intervals - 1n) / intervals;
  const digits = raw_step.toString().length;
  const exp = Math.max(0, digits - 1);
  const base = pow10_bigint(exp);

  // Pick the smallest nice multiplier in {1, 2, 2.5, 5, 10} >= raw_step
  const candidates: bigint[] = [base, base * 2n];
  if (exp >= 1) {
    candidates.push((base / 10n) * 25n);
  }
  candidates.push(base * 5n, base * 10n);

  let step = candidates[candidates.length - 1];
  for (const candidate of candidates) {
    if (candidate >= raw_step && candidate > 0n) {
      step = candidate;
      break;
    }
  }

  const ticks: ExactAxisTick[] = [];
  for (let v = 0n; v <= max; v += step) {
    ticks.push({
      value: v,
      label: v.toString(),
      ratio: draw_to_plot_ratio(v, max),
    });
    if (ticks.length > 20) break;
  }
  return ticks;
}

/**
 * Measures X-axis tick labels, clamps each label's horizontal bounds inside
 * `[0, plot_width]` so long exact BigInt ticks never clip past the chart edge,
 * and filters overlapping intermediate ticks using those exact clamped bounds.
 */
export function thin_x_ticks_for_width(
  ctx: Pick<Canvas2DContext, "measureText">,
  ticks: readonly ExactAxisTick[],
  plot_width: number,
  min_gap_px = 28,
  font_size: number = VISUALIZE_FONT_SIZES.content,
): PositionedAxisTick[] {
  if (ticks.length === 0) {
    return [];
  }
  const safe_width = Math.max(0, plot_width);
  const position_tick = (tick: ExactAxisTick): PositionedAxisTick => {
    const tick_x = tick.ratio * safe_width;
    const width = measure_grouped_number_width(ctx, tick.label, font_size);
    const half_w = width / 2;
    const label_x =
      safe_width <= 0
        ? tick_x
        : width >= safe_width
          ? safe_width / 2
          : Math.min(Math.max(tick_x, half_w), safe_width - half_w);
    return {
      ...tick,
      tick_x,
      label_x,
      left: label_x - half_w,
      right: label_x + half_w,
    };
  };

  if (ticks.length === 1 || safe_width <= 0) {
    return ticks.map(position_tick);
  }

  const kept: PositionedAxisTick[] = [];
  let last_right = -Infinity;
  for (const tick of ticks) {
    const positioned = position_tick(tick);
    if (kept.length === 0 || positioned.left >= last_right + min_gap_px) {
      kept.push(positioned);
      last_right = positioned.right;
    }
  }
  return kept;
}
