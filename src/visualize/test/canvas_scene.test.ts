import assert from "node:assert/strict";
import test from "node:test";
import example_analysis from "../fixtures/example_analysis.json";
import example_display from "../fixtures/example_display.json";
import { ANIMATION_TIMELINE, ANIMATION_TOTAL_MS } from "../animation/timeline";
import { build_animation_progress } from "../animation/progress";
import { resolve_export_frame_state } from "../animation/export_frame";
import { CANVAS_HEIGHT, CANVAS_WIDTH, VIDEO_FPS } from "../constants";
import {
  build_curve_view_model,
  type ExactCDFPoint,
} from "../data/curve_model";
import type { Analysis } from "../types/analysis";
import {
  clone_display_config,
  create_default_display_config,
  type ChartType,
  type DisplayConfig,
  type DisplayField,
  type DisplayTheme,
} from "../types/display_config";
import {
  CDF_CHART_SIZE,
  CHART_PREVIEW_SIZE,
  compute_bigint_x_ticks,
  compute_canvas_marker_views,
  compute_editable_field_rects,
  compute_motif_reveal,
  DARK_VISUALIZE_PALETTE,
  MOTIF_ENTRANCE_END_FRAME,
  MOTIF_ENTRANCE_START_FRAME,
  draw_cdf_chart,
  fit_text_ellipsis,
  get_cached_cdf_range_model,
  get_cached_hazard_model,
  get_cached_pmf_model,
  get_chart_plot_box,
  get_chart_preview_size,
  get_scene_body_layout,
  get_staircase_geometry,
  get_visualize_palette,
  is_static_chart,
  LIGHT_VISUALIZE_PALETTE,
  measure_grouped_number_width,
  NUMBER_GROUP_GAP_EM,
  quantile_reveal_frames_curve,
  render_cdf_preview,
  render_chart_preview,
  render_visualize_scene,
  SCENE_GEOMETRY,
  split_integer_groups,
  type Canvas2DContext,
  type EditableFieldRectMap,
  type Rect,
} from "../canvas";

interface DrawnTextCall {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly alpha: number;
  readonly textAlign: CanvasTextAlign;
  readonly fillStyle: string;
}

interface FillRectCall {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: string;
  readonly alpha: number;
}

interface StrokeCall {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly lineDash: readonly number[];
  readonly alpha: number;
}

interface FillCall {
  readonly fillStyle: string;
  readonly alpha: number;
}

interface ReconstructedGroupedNumber {
  readonly value: string;
  readonly groups: readonly string[];
  readonly left: number;
  readonly right: number;
  readonly y: number;
  readonly font: string;
}

const ALL_CHART_TYPES: readonly ChartType[] = [
  "summary",
  "cdf",
  "pmf",
  "hazard",
];

function parse_mock_font_size(font: string): number {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  return match ? Number(match[1]) : 36;
}

function reconstruct_grouped_numbers(
  ctx: Canvas2DContext,
  calls: readonly DrawnTextCall[],
): ReconstructedGroupedNumber[] {
  const result: ReconstructedGroupedNumber[] = [];
  let i = 0;
  while (i < calls.length) {
    const first = calls[i];
    if (!/^\d+$/.test(first.text)) {
      i += 1;
      continue;
    }
    const font_size = parse_mock_font_size(first.font);
    const expected_gap = font_size * NUMBER_GROUP_GAP_EM;
    ctx.font = first.font;
    const groups: string[] = [first.text];
    const left = first.x;
    let right = first.x + ctx.measureText(first.text).width;
    let j = i + 1;
    while (j < calls.length) {
      const next = calls[j];
      if (
        !/^\d+$/.test(next.text) ||
        next.font !== first.font ||
        Math.abs(next.y - first.y) > 0.5
      ) {
        break;
      }
      const gap = next.x - right;
      if (Math.abs(gap - expected_gap) > 1.0) {
        break;
      }
      groups.push(next.text);
      right = next.x + ctx.measureText(next.text).width;
      j += 1;
    }
    result.push({
      value: groups.join(""),
      groups,
      left,
      right,
      y: first.y,
      font: first.font,
    });
    i = j;
  }
  return result;
}

function create_mock_canvas_context() {
  const texts: DrawnTextCall[] = [];
  const ops: string[] = [];
  const measured: string[] = [];
  const fill_rects: FillRectCall[] = [];
  const strokes: StrokeCall[] = [];
  const fills: FillCall[] = [];
  let gradient_calls = 0;
  let line_dash: number[] = [];

  const state_stack: Array<{
    font: string;
    globalAlpha: number;
    textAlign: CanvasTextAlign;
    textBaseline: CanvasTextBaseline;
    lineDash: number[];
  }> = [];

  const parse_font_size = (font: string): number => {
    const match = /(\d+(?:\.\d+)?)px/.exec(font);
    return match ? Number(match[1]) : 36;
  };

  const measure_width = (text: string, font: string): number => {
    const size = parse_font_size(font);
    let total = 0;
    for (const ch of text) {
      total += ch.charCodeAt(0) > 0x7f ? size * 0.95 : size * 0.58;
    }
    return total;
  };

  const ctx: Canvas2DContext = {
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 10,
    globalAlpha: 1,
    font: '400 36px "IBM Plex Sans SC"',
    textAlign: "left",
    textBaseline: "alphabetic",
    save() {
      state_stack.push({
        font: this.font,
        globalAlpha: this.globalAlpha,
        textAlign: this.textAlign,
        textBaseline: this.textBaseline,
        lineDash: [...line_dash],
      });
    },
    restore() {
      const prev = state_stack.pop();
      if (prev) {
        this.font = prev.font;
        this.globalAlpha = prev.globalAlpha;
        this.textAlign = prev.textAlign;
        this.textBaseline = prev.textBaseline;
        line_dash = prev.lineDash;
      }
    },
    scale() {},
    translate() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo(x, y) {
      ops.push(`moveTo:${x.toFixed(2)},${y.toFixed(2)}`);
    },
    lineTo(x, y) {
      ops.push(`lineTo:${x.toFixed(2)},${y.toFixed(2)}`);
    },
    arc(x, y, r) {
      ops.push(`arc:${x.toFixed(2)},${y.toFixed(2)},${r}`);
    },
    rect(x, y, w, h) {
      ops.push(
        `rect:${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)}`,
      );
    },
    clip() {},
    fill() {
      fills.push({
        fillStyle: String(this.fillStyle),
        alpha: this.globalAlpha,
      });
      ops.push(`fill:${String(this.fillStyle)}:${this.globalAlpha.toFixed(3)}`);
    },
    stroke() {
      strokes.push({
        strokeStyle: String(this.strokeStyle),
        lineWidth: this.lineWidth,
        lineDash: [...line_dash],
        alpha: this.globalAlpha,
      });
      ops.push(
        `stroke:${String(this.strokeStyle)}:${this.lineWidth}:${line_dash.join(",")}:${this.globalAlpha.toFixed(3)}`,
      );
    },
    fillRect(x, y, w, h) {
      fill_rects.push({
        x,
        y,
        w,
        h,
        fillStyle: String(this.fillStyle),
        alpha: this.globalAlpha,
      });
      ops.push(
        `fillRect:${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)}:${String(this.fillStyle)}:${this.globalAlpha.toFixed(3)}`,
      );
    },
    strokeRect(x, y, w, h) {
      ops.push(
        `strokeRect:${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)}:${String(this.strokeStyle)}:${this.globalAlpha.toFixed(3)}`,
      );
    },
    clearRect(x, y, w, h) {
      ops.push(`clearRect:${x},${y},${w},${h}`);
    },
    setLineDash(segments) {
      line_dash = [...segments];
    },
    createLinearGradient() {
      gradient_calls += 1;
      return { addColorStop() {} };
    },
    fillText(text, x, y) {
      texts.push({
        text,
        x,
        y,
        font: this.font,
        alpha: this.globalAlpha,
        textAlign: this.textAlign,
        fillStyle: String(this.fillStyle),
      });
      ops.push(
        `fillText:${text}@${x.toFixed(2)},${y.toFixed(2)}:${this.font}:${this.globalAlpha.toFixed(3)}`,
      );
    },
    strokeText() {},
    measureText(text) {
      measured.push(text);
      const size = parse_font_size(this.font);
      const width = measure_width(text, this.font);
      return {
        width,
        actualBoundingBoxAscent: size * 0.78,
        actualBoundingBoxDescent: size * 0.22,
      };
    },
  };

  return {
    ctx,
    texts,
    ops,
    measured,
    fill_rects,
    strokes,
    fills,
    get gradient_calls() {
      return gradient_calls;
    },
  };
}

function rects_overlap_strict(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function assert_valid_non_overlapping_editable_rects(
  rects: EditableFieldRectMap | null,
  expected_keys: readonly DisplayField[],
): void {
  assert.ok(rects !== null, "editable_rects should not be null");
  assert.deepEqual(Object.keys(rects).sort(), [...expected_keys].sort());
  const list = Object.values(rects).filter((r): r is NonNullable<typeof r> =>
    Boolean(r),
  );
  for (const rect of list) {
    assert.ok(rect.x >= 0 && rect.y >= 0, `${rect.field} out of top-left`);
    assert.ok(
      rect.width > 0 && rect.height > 0,
      `${rect.field} non-positive size`,
    );
    assert.ok(
      rect.x + rect.width <= CANVAS_WIDTH,
      `${rect.field} exceeded CANVAS_WIDTH`,
    );
    assert.ok(
      rect.y + rect.height <= CANVAS_HEIGHT,
      `${rect.field} exceeded CANVAS_HEIGHT`,
    );
  }
  assert.ok(
    rects.result_item_name && rects.result_item_name.width >= 120,
    "result_item_name rect must be >= 120px",
  );
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      assert.equal(
        rects_overlap_strict(list[i], list[j]),
        false,
        `Editable rects ${list[i].field} and ${list[j].field} overlapped`,
      );
    }
  }
}

function build_analysis_from_counts(
  entries: ReadonlyArray<readonly [bigint, number]>,
): Analysis {
  const sorted = [...entries].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  );
  const runs = sorted.reduce((acc, [, count]) => acc + count, 0);
  const values: string[] = [];
  const cumulative: number[] = [];
  let cum = 0;
  let total_result = 0n;
  for (const [draw, count] of sorted) {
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

function build_soft_pity_analysis(total_runs = 100_000): Analysis {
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
  return build_analysis_from_counts(entries);
}

function build_heavy_tail_analysis(): Analysis {
  const entries: Array<[bigint, number]> = [];
  for (let d = 1; d <= 198; d += 1) {
    entries.push([BigInt(d), 500]); // 99,000 hits -> cum = 0.99 at 198
  }
  entries.push([300n, 500]); // cum = 0.995
  entries.push([800n, 300]); // cum = 0.998
  entries.push([2000n, 200]); // cum = 1.000
  return build_analysis_from_counts(entries);
}

test("Summary (default) scene renders static 3-tier overview with zero gradients and identical frames 0/30/57/59", () => {
  const model = build_curve_view_model(
    example_analysis as Analysis,
    example_display as DisplayConfig,
  );
  const rec = create_mock_canvas_context();
  const result = render_visualize_scene(rec.ctx, model);

  assert.equal(rec.gradient_calls, 0);
  assert.equal(result.marker_views.length, 0);
  assert_valid_non_overlapping_editable_rects(result.editable_rects, [
    "title",
    "subtitle",
    "target",
    "result_item_name",
    "result_item_unit",
    "note",
  ]);

  const drawn = rec.texts.map((t) => t.text);
  const grouped = reconstruct_grouped_numbers(rec.ctx, rec.texts);
  assert.ok(drawn.includes("核心模拟结果"));
  assert.ok(drawn.includes("核心指标"));
  assert.ok(drawn.includes("分布跨度与分位索引"));
  assert.ok(drawn.includes("达成路径分布"));
  assert.ok(drawn.includes("P50"));
  assert.ok(drawn.includes("MEAN"));
  assert.ok(drawn.includes("P95"));
  assert.ok(drawn.includes("至少 50% 结果不超过该值"));
  assert.ok(drawn.includes("至少 95% 结果不超过该值"));
  assert.ok(drawn.includes("≤ 均值占比 "));
  assert.ok(drawn.includes("MIN"));
  assert.ok(drawn.includes("MAX"));
  assert.ok(
    grouped.some(
      (n) => n.value === "1000000" && n.groups.join(" ") === "1 000 000",
    ),
  );
  assert.ok(
    grouped.some(
      (n) => n.value === "100000001" && n.groups.join(" ") === "100 000 001",
    ),
  );
  assert.ok(!drawn.some((s) => s.includes(",")));

  // Static invariant: frames 0, 30, 57, 59 produce identical draw ops
  const frame_ops = [0, 30, 57, 59].map((frame) => {
    const state = resolve_export_frame_state(frame);
    const frame_rec = create_mock_canvas_context();
    render_visualize_scene(frame_rec.ctx, model, {
      chart_type: "summary",
      elapsed_ms: state.elapsed_ms,
    });
    assert.equal(frame_rec.gradient_calls, 0);
    return JSON.stringify(frame_rec.ops);
  });
  assert.equal(frame_ops[0], frame_ops[1]);
  assert.equal(frame_ops[1], frame_ops[2]);
  assert.equal(frame_ops[2], frame_ops[3]);

  // Preview 2800x1400 renders compact 3-tier summary without top-bar title or page note
  const prev0 = create_mock_canvas_context();
  const prev57 = create_mock_canvas_context();
  const prev_markers = render_chart_preview(prev0.ctx, model, {
    chart_type: "summary",
    elapsed_ms: 0,
  });
  render_chart_preview(prev57.ctx, model, {
    chart_type: "summary",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(prev_markers.length, 0);
  assert.equal(prev0.gradient_calls, 0);
  assert.deepEqual(prev0.ops, prev57.ops);
  assert.ok(
    prev0.ops[0] ===
      `clearRect:0,0,${CHART_PREVIEW_SIZE.width},${CHART_PREVIEW_SIZE.height}`,
  );
  assert.ok(!prev0.texts.some((t) => t.text === "核心模拟结果"));
  assert.ok(prev0.texts.some((t) => t.text === "达成路径分布"));
});

test("Refactored CDF scene removes termination/index table, supports x_range and markers modes, and finishes at frame 57", () => {
  const heavy_analysis = build_heavy_tail_analysis();

  // 1. Default all markers, untruncated
  const base_display = clone_display_config(example_display as DisplayConfig);
  const base_model = build_curve_view_model(
    example_analysis as Analysis,
    base_display,
  );
  const rec_all = create_mock_canvas_context();
  const res_all = render_visualize_scene(rec_all.ctx, base_model, {
    chart_type: "cdf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });

  assert.equal(rec_all.gradient_calls, 0);
  assert_valid_non_overlapping_editable_rects(res_all.editable_rects, [
    "title",
    "subtitle",
    "target",
    "result_item_name",
    "result_item_unit",
    "note",
  ]);
  assert.equal(res_all.marker_views.length, 8);
  const drawn_all = rec_all.texts.map((t) => t.text);
  assert.ok(drawn_all.includes("模拟结果分布"));
  assert.ok(drawn_all.includes("核心指标"));
  assert.ok(drawn_all.includes("MIN – MAX"));
  assert.ok(drawn_all.includes("≤ 均值占比 "));
  // Refactored curve-first CDF removes bottom termination bar & 8-row distribution index
  assert.ok(!drawn_all.includes("达成路径分布"));
  assert.ok(!drawn_all.includes("分布索引"));

  // Check marker bounds inside refactored expanded plot box (empty cdf.note => expanded height)
  const cdf_layout = get_scene_body_layout("cdf", false);
  const cdf_plot = get_chart_plot_box(
    cdf_layout.chart_rect.x,
    cdf_layout.chart_rect.y,
    cdf_layout.chart_rect.width,
    cdf_layout.chart_rect.height,
  );
  for (const view of res_all.marker_views) {
    assert.ok(view.label_rect.top >= cdf_plot.marker_label_top - 0.5);
    assert.ok(view.label_rect.bottom <= cdf_plot.bottom - 15.5);
    assert.ok(view.label_rect.left >= cdf_plot.left + 7.5);
    assert.ok(view.label_rect.right <= cdf_plot.right - 7.5);
  }

  // 2. markers: "key" -> only P50 / MEAN / P95
  const key_display = clone_display_config(base_display);
  key_display.charts.cdf.markers = "key";
  const key_model = build_curve_view_model(
    example_analysis as Analysis,
    key_display,
  );
  const rec_key = create_mock_canvas_context();
  const res_key = render_visualize_scene(rec_key.ctx, key_model, {
    chart_type: "cdf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.deepEqual(res_key.marker_views.map((v) => v.marker.key).sort(), [
    "MEAN",
    "P50",
    "P95",
  ]);

  // 3. markers: "none" -> pure staircase curve (0 markers)
  const none_display = clone_display_config(base_display);
  none_display.charts.cdf.markers = "none";
  const none_model = build_curve_view_model(
    example_analysis as Analysis,
    none_display,
  );
  const rec_none = create_mock_canvas_context();
  const res_none = render_visualize_scene(rec_none.ctx, none_model, {
    chart_type: "cdf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(res_none.marker_views.length, 0);

  // 4. x_range: "p99" on heavy-tail clips MAX marker and renders truncation badge
  const p99_display = clone_display_config(base_display);
  p99_display.charts.cdf.x_range = "p99";
  const p99_model = build_curve_view_model(heavy_analysis, p99_display);
  const rec_p99 = create_mock_canvas_context();
  const res_p99 = render_visualize_scene(rec_p99.ctx, p99_model, {
    chart_type: "cdf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(
    res_p99.marker_views.some((v) => v.marker.key === "MAX"),
    false,
  );
  assert.ok(
    rec_p99.texts.some(
      (t) => t.text.includes("横轴至 P99") && t.text.includes("尾外 1%"),
    ),
  );

  // 5. Animation progression 0 / 30 / 57 / 59
  const ops_by_frame = [0, 30, 57, 58, 59].map((frame) => {
    const state = resolve_export_frame_state(frame);
    const frame_rec = create_mock_canvas_context();
    render_visualize_scene(frame_rec.ctx, base_model, {
      chart_type: "cdf",
      elapsed_ms: state.elapsed_ms,
    });
    assert.equal(frame_rec.gradient_calls, 0);
    return JSON.stringify(frame_rec.ops);
  });
  assert.notEqual(ops_by_frame[0], ops_by_frame[1]);
  assert.notEqual(ops_by_frame[1], ops_by_frame[2]);
  assert.equal(ops_by_frame[2], ops_by_frame[3]);
  assert.equal(ops_by_frame[3], ops_by_frame[4]);
});

test("PMF scene supports discrete/binned modes, x_range truncation without renormalizing, reference lines toggle, and wave animation", () => {
  const heavy_analysis = build_heavy_tail_analysis();

  // 1. Discrete mode on example fixture with reference lines enabled
  const disc_display = clone_display_config(example_display as DisplayConfig);
  const disc_model = build_curve_view_model(
    example_analysis as Analysis,
    disc_display,
  );
  const rec_disc = create_mock_canvas_context();
  const res_disc = render_visualize_scene(rec_disc.ctx, disc_model, {
    chart_type: "pmf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });

  assert.equal(rec_disc.gradient_calls, 0);
  assert_valid_non_overlapping_editable_rects(res_disc.editable_rects, [
    "title",
    "subtitle",
    "target",
    "result_item_name",
    "result_item_unit",
    "note",
  ]);
  const disc_texts = rec_disc.texts.map((t) => t.text);
  assert.ok(disc_texts.includes("概率分布"));
  assert.ok(disc_texts.includes("分布形态"));
  assert.ok(disc_texts.includes("MODE"));
  assert.ok(disc_texts.includes("IQR"));
  assert.ok(disc_texts.includes("STD"));
  assert.ok(disc_texts.includes("标准差"));
  assert.ok(disc_texts.includes("相对波动 CV"));
  assert.equal(disc_texts.includes("MEAN / P50"), false);
  assert.equal(
    disc_texts.some((t) => t.includes("PEAK 10")),
    false,
  );
  assert.ok(disc_texts.some((t) => t.includes("精确离散")));
  // Regression: full-range PMF footer must NOT truncate with ellipsis
  const disc_footer = disc_texts.find((t) => t.startsWith("100% 完整样本"));
  assert.ok(disc_footer, "PMF full-range footer line should render");
  assert.equal(
    disc_footer.includes("…"),
    false,
    `PMF full-range footer truncated: "${disc_footer}"`,
  );

  // 2. Manual bin_width = 10 + x_range = "p99" + show_reference_lines toggle
  const bin_on_display = clone_display_config(disc_display);
  bin_on_display.charts.pmf.bin_width = 10;
  bin_on_display.charts.pmf.x_range = "p99";
  bin_on_display.charts.pmf.show_reference_lines = true;
  const bin_on_model = build_curve_view_model(heavy_analysis, bin_on_display);
  const rec_bin_on = create_mock_canvas_context();
  render_visualize_scene(rec_bin_on.ctx, bin_on_model, {
    chart_type: "pmf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(rec_bin_on.gradient_calls, 0);
  assert.ok(rec_bin_on.texts.some((t) => t.text.includes("箱宽 = 10")));
  assert.ok(
    rec_bin_on.texts.some(
      (t) => t.text.includes("显示至 P99") && t.text.includes("尾外 1%"),
    ),
  );
  // Regression: truncated PMF footer disclaimer must NOT truncate with ellipsis
  const p99_footer = rec_bin_on.texts.find((t) => t.text.startsWith("至 P99"));
  assert.ok(p99_footer, "PMF truncated footer line should render");
  assert.ok(
    p99_footer.text.includes("（未重归一化）") &&
      !p99_footer.text.includes("…"),
    `PMF truncated footer clipped disclaimer: "${p99_footer.text}"`,
  );
  // Reference lines draw P50/MEAN/P95 top pills inside plot when enabled
  const bin_off_display = clone_display_config(bin_on_display);
  bin_off_display.charts.pmf.show_reference_lines = false;
  const bin_off_model = build_curve_view_model(heavy_analysis, bin_off_display);
  const rec_bin_off = create_mock_canvas_context();
  render_visualize_scene(rec_bin_off.ctx, bin_off_model, {
    chart_type: "pmf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  const count_p95_on = rec_bin_on.texts.filter((t) => t.text === "P95").length;
  const count_p95_off = rec_bin_off.texts.filter(
    (t) => t.text === "P95",
  ).length;
  assert.ok(
    count_p95_on > count_p95_off,
    "show_reference_lines should toggle P95 reference pill",
  );

  // 3. 60-frame animation: 0 != 30 != 57, and 57 === 58 === 59
  const pmf_frames = [0, 30, 57, 58, 59].map((frame) => {
    const state = resolve_export_frame_state(frame);
    const frame_rec = create_mock_canvas_context();
    render_visualize_scene(frame_rec.ctx, bin_on_model, {
      chart_type: "pmf",
      elapsed_ms: state.elapsed_ms,
    });
    assert.equal(frame_rec.gradient_calls, 0);
    return JSON.stringify(frame_rec.ops);
  });
  assert.notEqual(pmf_frames[0], pmf_frames[1]);
  assert.notEqual(pmf_frames[1], pmf_frames[2]);
  assert.equal(pmf_frames[2], pmf_frames[3]);
  assert.equal(pmf_frames[3], pmf_frames[4]);

  // 4. Standalone PMF preview 2800x1400
  const prev_rec = create_mock_canvas_context();
  render_chart_preview(prev_rec.ctx, bin_on_model, {
    chart_type: "pmf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(prev_rec.gradient_calls, 0);
  assert.ok(prev_rec.texts.some((t) => t.text === "概率分布"));
});

test("Hazard scene omits unit/total_result, supports CI & tail toggles, enforces frame 48-54 CI reveal, and guards degenerate distributions", () => {
  const soft_pity = build_soft_pity_analysis(100_000);
  const display = clone_display_config(example_display as DisplayConfig);
  display.result_item_unit = "抽";
  display.charts.hazard.show_confidence_band = true;
  display.charts.hazard.show_low_sample_tail = false;

  const model_hidden_tail = build_curve_view_model(soft_pity, display);
  const rec_hidden = create_mock_canvas_context();
  const res_hidden = render_visualize_scene(rec_hidden.ctx, model_hidden_tail, {
    chart_type: "hazard",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });

  assert.equal(rec_hidden.gradient_calls, 0);
  // 5 editable fields ONLY — result_item_unit is omitted!
  assert_valid_non_overlapping_editable_rects(res_hidden.editable_rects, [
    "title",
    "subtitle",
    "target",
    "result_item_name",
    "note",
  ]);
  assert.equal(res_hidden.editable_rects?.result_item_unit, undefined);

  const hidden_texts = rec_hidden.texts.map((t) => t.text);
  assert.ok(hidden_texts.includes("分析指标："));
  assert.ok(!hidden_texts.includes("累计"));
  assert.ok(!hidden_texts.some((t) => t.includes("单位：")));
  assert.ok(hidden_texts.includes("条件达成率"));
  assert.ok(hidden_texts.includes("条件概率摘要"));
  assert.ok(hidden_texts.includes("前段基线率"));
  assert.ok(hidden_texts.includes("可靠段峰值"));
  assert.ok(hidden_texts.includes("可靠分析上限"));
  assert.ok(hidden_texts.includes("低样本尾部已隐藏"));
  assert.ok(hidden_texts.includes("PEAK"));
  assert.ok(hidden_texts.includes("幸存样本"));
  // Override #2: Hazard has a SINGLE plot area ONLY (no upper-left local zoom inset)
  assert.equal(hidden_texts.includes("前段细节放大"), false);
  // total_result must NOT appear on hazard header
  const hidden_nums = reconstruct_grouped_numbers(
    rec_hidden.ctx,
    rec_hidden.texts,
  );
  assert.equal(
    hidden_nums.some((n) => n.value === model_hidden_tail.total_result_text),
    false,
  );

  // Show low-sample tail + manual bin_width = 5
  const tail_display = clone_display_config(display);
  tail_display.charts.hazard.show_low_sample_tail = true;
  tail_display.charts.hazard.bin_width = 5;
  const model_show_tail = build_curve_view_model(soft_pity, tail_display);
  const rec_tail = create_mock_canvas_context();
  render_visualize_scene(rec_tail.ctx, model_show_tail, {
    chart_type: "hazard",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(rec_tail.gradient_calls, 0);
  assert.ok(rec_tail.texts.some((t) => t.text.includes("箱宽 = 5")));
  assert.ok(rec_tail.texts.some((t) => t.text === "低样本尾部起点"));

  // Regression: when cutoff is near plot.right (e.g. 90-draw soft-pity step mode),
  // the "低样本尾部起点" badge flips cleanly left of cutoff_x and never straddles it
  const step_tail_display = clone_display_config(display);
  step_tail_display.charts.hazard.show_low_sample_tail = true;
  step_tail_display.charts.hazard.bin_width = null;
  const step_tail_model = build_curve_view_model(soft_pity, step_tail_display);
  const step_tail_preview = create_mock_canvas_context();
  render_chart_preview(step_tail_preview.ctx, step_tail_model, {
    chart_type: "hazard",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  const hazard_data = get_cached_hazard_model(step_tail_model, {
    bin_width: null,
  });
  const preview_plot = get_chart_plot_box(
    0,
    0,
    CHART_PREVIEW_SIZE.width,
    CHART_PREVIEW_SIZE.height,
    86,
  );
  const cutoff_x =
    preview_plot.left +
    (hazard_data.reliable_cutoff_x_ratio ?? 0) * preview_plot.width;
  const tail_badge_text = step_tail_preview.texts.find(
    (t) => t.text === "低样本尾部起点",
  );
  assert.ok(tail_badge_text, "tail start badge should render");
  step_tail_preview.ctx.font = tail_badge_text.font;
  const badge_half_w =
    (step_tail_preview.ctx.measureText(tail_badge_text.text).width + 28) / 2;
  const badge_left = tail_badge_text.x - badge_half_w;
  const badge_right = tail_badge_text.x + badge_half_w;
  assert.ok(
    badge_right <= cutoff_x - 10 || badge_left >= cutoff_x + 10,
    `Hazard tail badge [${badge_left.toFixed(1)}, ${badge_right.toFixed(1)}] straddled cutoff_x=${cutoff_x.toFixed(1)}`,
  );

  // Toggle show_confidence_band off removes Wilson CI polygon fill
  const no_ci_display = clone_display_config(tail_display);
  no_ci_display.charts.hazard.show_confidence_band = false;
  const model_no_ci = build_curve_view_model(soft_pity, no_ci_display);
  const rec_no_ci = create_mock_canvas_context();
  render_visualize_scene(rec_no_ci.ctx, model_no_ci, {
    chart_type: "hazard",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  const has_ci_fill = (r: ReturnType<typeof create_mock_canvas_context>) =>
    r.fills.some(
      (f) => f.fillStyle === DARK_VISUALIZE_PALETTE.colors.hazard_ci_fill,
    );
  assert.equal(has_ci_fill(rec_tail), true);
  assert.equal(has_ci_fill(rec_no_ci), false);

  // STRICT animation ordering: Wilson CI band & dashed tail MUST NOT appear at frame 30 or 48,
  // MUST fade in between 48 and 54 (e.g. frame 51), and frames 57 === 58 === 59!
  const render_hazard_frame = (frame: number) => {
    const state = resolve_export_frame_state(frame);
    const frame_rec = create_mock_canvas_context();
    render_visualize_scene(frame_rec.ctx, model_show_tail, {
      chart_type: "hazard",
      elapsed_ms: state.elapsed_ms,
    });
    assert.equal(frame_rec.gradient_calls, 0);
    return frame_rec;
  };
  const has_tail_stroke = (r: ReturnType<typeof create_mock_canvas_context>) =>
    r.strokes.some(
      (s) => s.strokeStyle === DARK_VISUALIZE_PALETTE.colors.hazard_tail_line,
    );

  const f30 = render_hazard_frame(30);
  const f48 = render_hazard_frame(48);
  const f51 = render_hazard_frame(51);
  const f57 = render_hazard_frame(57);
  const f58 = render_hazard_frame(58);
  const f59 = render_hazard_frame(59);

  assert.equal(has_ci_fill(f30), false);
  assert.equal(has_tail_stroke(f30), false);
  assert.equal(has_ci_fill(f48), false);
  assert.equal(has_tail_stroke(f48), false);
  assert.equal(has_ci_fill(f51), true);
  assert.equal(has_tail_stroke(f51), true);
  assert.deepEqual(f57.ops, f58.ops);
  assert.deepEqual(f58.ops, f59.ops);

  // Degenerate single-point distribution renders centered neutral callout and "—" sidebar values
  const degen_analysis = build_analysis_from_counts([[90n, 10_000]]);
  const degen_model = build_curve_view_model(degen_analysis, display);
  const rec_degen = create_mock_canvas_context();
  render_visualize_scene(rec_degen.ctx, degen_model, {
    chart_type: "hazard",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(rec_degen.gradient_calls, 0);
  assert.ok(rec_degen.texts.some((t) => t.text === "条件达成率不适用"));
  assert.ok(
    rec_degen.texts.some((t) =>
      t.text.includes("所有模拟结果均集中于同一数值"),
    ),
  );
  assert.ok(rec_degen.texts.filter((t) => t.text === "—").length >= 3);

  // Standalone hazard preview 2800x1400
  const prev_rec = create_mock_canvas_context();
  render_chart_preview(prev_rec.ctx, model_show_tail, {
    chart_type: "hazard",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(prev_rec.gradient_calls, 0);
  assert.ok(prev_rec.texts.some((t) => t.text === "条件达成率"));
});

test("single-pass compute_top_meta_layout, include_editable_rects parity, and reserve_note_slot expansion hold across all 4 charts", () => {
  const display = clone_display_config(example_display as DisplayConfig);
  // Clear notes on all 4 charts to test empty-note expansion and reserve_note_slot
  display.charts.summary.note = "";
  display.charts.cdf.note = "";
  display.charts.pmf.note = "";
  display.charts.hazard.note = "";
  const model = build_curve_view_model(example_analysis as Analysis, display);

  for (const chart_type of ALL_CHART_TYPES) {
    // 1. include_editable_rects: true vs false emit identical draw ops (normal/export mode)
    const with_rects = create_mock_canvas_context();
    const res_with = render_visualize_scene(with_rects.ctx, model, {
      chart_type,
      elapsed_ms: ANIMATION_TOTAL_MS,
      include_editable_rects: true,
    });

    const without_rects = create_mock_canvas_context();
    const res_without = render_visualize_scene(without_rects.ctx, model, {
      chart_type,
      elapsed_ms: ANIMATION_TOTAL_MS,
      include_editable_rects: false,
    });

    assert.ok(res_with.editable_rects);
    assert.equal(res_without.editable_rects, null);
    assert.equal(with_rects.gradient_calls, 0);
    assert.equal(without_rects.gradient_calls, 0);
    assert.deepEqual(without_rects.ops, with_rects.ops);
    assert.deepEqual(without_rects.texts, with_rects.texts);

    // Single-pass top-meta measurement: "模拟目标：" measured exactly once per frame
    assert.equal(
      with_rects.measured.filter((t) => t === "模拟目标：").length,
      1,
      `${chart_type} should measure "模拟目标：" once`,
    );
    assert.equal(
      without_rects.measured.filter((t) => t === "模拟目标：").length,
      1,
    );
    if (chart_type === "hazard") {
      assert.equal(
        with_rects.measured.filter((t) => t === "分析指标：").length,
        1,
      );
      assert.equal(with_rects.measured.filter((t) => t === "累计").length, 0);
    } else {
      assert.equal(with_rects.measured.filter((t) => t === "累计").length, 1);
    }

    // 2. Empty note expands chart body when reserve_note_slot !== true,
    //    and reserves the bottom slot when reserve_note_slot === true
    const reserved = create_mock_canvas_context();
    const res_reserved = render_visualize_scene(reserved.ctx, model, {
      chart_type,
      elapsed_ms: ANIMATION_TOTAL_MS,
      include_editable_rects: true,
      reserve_note_slot: true,
    });
    assert.notDeepEqual(
      reserved.ops,
      with_rects.ops,
      `${chart_type}: reserve_note_slot=true with empty note must reserve space instead of expanding`,
    );

    if (chart_type !== "summary") {
      const expanded_shell = with_rects.fill_rects.find(
        (r) =>
          r.x === SCENE_GEOMETRY.chart_expanded.x &&
          r.y === SCENE_GEOMETRY.chart_expanded.y &&
          r.w === SCENE_GEOMETRY.chart_expanded.width,
      );
      const reserved_shell = reserved.fill_rects.find(
        (r) =>
          r.x === SCENE_GEOMETRY.chart.x &&
          r.y === SCENE_GEOMETRY.chart.y &&
          r.w === SCENE_GEOMETRY.chart.width,
      );
      assert.equal(expanded_shell?.h, SCENE_GEOMETRY.main_h_expanded);
      assert.equal(reserved_shell?.h, SCENE_GEOMETRY.main_h_with_note);
      assert.ok(
        res_reserved.editable_rects?.note &&
          res_reserved.editable_rects.note.y >
            SCENE_GEOMETRY.chart.y + SCENE_GEOMETRY.chart.height,
      );
    }
  }
});

test("WeakMap derivation caches reuse models across frames and invalidate on option or data changes", () => {
  const model = build_curve_view_model(
    example_analysis as Analysis,
    example_display as DisplayConfig,
  );

  const cdf_a = get_cached_cdf_range_model(model, "all");
  const cdf_b = get_cached_cdf_range_model(model, "all");
  const cdf_p99 = get_cached_cdf_range_model(model, "p99");
  assert.equal(cdf_a, cdf_b);
  assert.notEqual(cdf_a, cdf_p99);

  const pmf_a = get_cached_pmf_model(model, {
    bin_width: null,
    x_range: "all",
  });
  const pmf_b = get_cached_pmf_model(model, {
    bin_width: null,
    x_range: "all",
  });
  const pmf_w5 = get_cached_pmf_model(model, { bin_width: 5, x_range: "all" });
  assert.equal(pmf_a, pmf_b);
  assert.notEqual(pmf_a, pmf_w5);

  const haz_a = get_cached_hazard_model(model, { bin_width: null });
  const haz_b = get_cached_hazard_model(model, { bin_width: null });
  const haz_w10 = get_cached_hazard_model(model, { bin_width: 10 });
  assert.equal(haz_a, haz_b);
  assert.notEqual(haz_a, haz_w10);

  const cloned = { ...model, chart_points: [...model.chart_points] };
  assert.notEqual(
    get_cached_pmf_model(cloned, { bin_width: null, x_range: "all" }),
    pmf_a,
  );

  // Reusing the SAME chart_points array with modified statistic, markers, metrics, or x_domain_min
  // MUST NOT return a stale cached model
  const updated_statistic = {
    ...model.statistic,
    P75: { value: 60n, text: "60" },
  };
  const same_pts_new_stat = { ...model, statistic: updated_statistic };
  const pmf_new_stat = get_cached_pmf_model(same_pts_new_stat, {
    bin_width: null,
    x_range: "all",
  });
  assert.notEqual(pmf_new_stat, pmf_a);
  assert.equal(pmf_new_stat.iqr.p75, 60n);

  const same_pts_new_markers = { ...model, markers: [...model.markers] };
  const cdf_new_markers = get_cached_cdf_range_model(
    same_pts_new_markers,
    "all",
  );
  assert.notEqual(cdf_new_markers, cdf_a);

  const same_pts_new_min = { ...model, x_domain_min: 1n };
  const haz_new_min = get_cached_hazard_model(same_pts_new_min, {
    bin_width: null,
  });
  assert.notEqual(haz_new_min, haz_a);
});

test("Single-point CDF, long Chinese text, and 9007199254740993 exact total render cleanly across all 4 charts", () => {
  const single_point_analysis: Analysis = {
    result_item: { id: "item_b", name: "超长名称测试物品" },
    totals: { runs: "3", result: "9007199254740993" },
    values: ["3002399751580331"],
    cumulative: [1],
    statistic: {
      P5: "3002399751580331",
      P25: "3002399751580331",
      P50: "3002399751580331",
      P75: "3002399751580331",
      P95: "3002399751580331",
      MIN: "3002399751580331",
      MEAN_LEVEL: 1,
      MEAN: "3002399751580331",
      MAX: "3002399751580331",
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };
  const long_display: DisplayConfig = {
    ...create_default_display_config(
      "这是一个很长的统计物品名称用于测试累计数值不被挤占",
    ),
    title: "这是一个非常非常非常长的中文标题用于测试单行省略号截断行为".repeat(
      4,
    ),
    subtitle: "这是一个非常长的副标题用于测试省略号".repeat(5),
    target: "这是一个超级长的模拟目标说明文案用于验证右栏压缩".repeat(3),
    result_item_unit: "个超级长单位",
  };
  long_display.charts.summary.note =
    "这是一段非常长的底部说明文字，应当在单行可用宽度内优雅截断并以省略号收尾。".repeat(
      5,
    );
  long_display.charts.cdf.note = long_display.charts.summary.note;

  const model = build_curve_view_model(single_point_analysis, long_display);

  for (const chart_type of ALL_CHART_TYPES) {
    const rec = create_mock_canvas_context();
    const res = render_visualize_scene(rec.ctx, model, {
      chart_type,
      elapsed_ms: ANIMATION_TOTAL_MS,
    });
    assert.equal(rec.gradient_calls, 0);
    assert_valid_non_overlapping_editable_rects(
      res.editable_rects,
      chart_type === "hazard"
        ? ["title", "subtitle", "target", "result_item_name", "note"]
        : [
            "title",
            "subtitle",
            "target",
            "result_item_name",
            "result_item_unit",
            "note",
          ],
    );
  }

  // Verify exact BigInt readings & ellipsized long text on CDF
  const cdf_rec = create_mock_canvas_context();
  const cdf_res = render_visualize_scene(cdf_rec.ctx, model, {
    chart_type: "cdf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  const drawn = cdf_rec.texts.map((t) => t.text);
  const grouped_numbers = reconstruct_grouped_numbers(
    cdf_rec.ctx,
    cdf_rec.texts,
  );
  assert.ok(
    grouped_numbers.some(
      (n) =>
        n.value === "9007199254740993" &&
        n.groups.join(" ") === "9 007 199 254 740 993",
    ),
  );
  assert.ok(
    grouped_numbers.some(
      (n) =>
        n.value === "3002399751580331" &&
        n.groups.join(" ") === "3 002 399 751 580 331",
    ),
  );
  assert.ok(drawn.some((s) => s.startsWith("这是一个非常") && s.endsWith("…")));
  assert.ok(
    drawn.some((s) => s.startsWith("这是一段非常长") && s.endsWith("…")),
  );

  const plot = get_chart_plot_box(
    SCENE_GEOMETRY.chart.x,
    SCENE_GEOMETRY.chart.y,
    SCENE_GEOMETRY.chart.width,
    SCENE_GEOMETRY.chart.height,
  );
  for (const view of cdf_res.marker_views) {
    assert.ok(Number.isFinite(view.x) && Number.isFinite(view.y));
    assert.ok(view.label_rect.top >= plot.marker_label_top - 0.5);
    assert.ok(view.label_rect.bottom <= plot.bottom - 15.5);
    assert.ok(view.label_rect.left >= plot.left + 7.5);
    assert.ok(view.label_rect.right <= plot.right - 7.5);
  }

  // BigInt ticks work for u64::MAX without overflow or scientific notation
  const u64_ticks = compute_bigint_x_ticks(18446744073709551615n);
  assert.ok(u64_ticks.length >= 2);
  assert.equal(u64_ticks[0].label, "0");
  assert.ok(u64_ticks.every((t) => /^\d+$/.test(t.label)));
});

test("large exact X-axis ticks stay within plot and canvas bounds in preview and full scene", () => {
  const huge_analysis: Analysis = {
    result_item: { id: "draw_count", name: "抽数" },
    totals: { runs: "1", result: "9615384615384615384" },
    values: ["9615384615384615384"],
    cumulative: [1],
    statistic: {
      P5: "9615384615384615384",
      P25: "9615384615384615384",
      P50: "9615384615384615384",
      P75: "9615384615384615384",
      P95: "9615384615384615384",
      MIN: "9615384615384615384",
      MEAN_LEVEL: 1,
      MEAN: "9615384615384615384",
      MAX: "9615384615384615384",
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };
  const model = build_curve_view_model(
    huge_analysis,
    example_display as DisplayConfig,
  );
  assert.equal(model.x_domain_max, 10000000000000000000n);

  // Check standalone 2800x1400 CDF preview
  const preview = create_mock_canvas_context();
  render_cdf_preview(preview.ctx, model);
  assert.equal(preview.gradient_calls, 0);
  const preview_plot = get_chart_plot_box(0, 0);
  const preview_tick_calls = preview.texts.filter(
    (t) =>
      /^\d+$/.test(t.text) && Math.abs(t.y - (preview_plot.bottom + 20)) < 1,
  );
  const preview_ticks = reconstruct_grouped_numbers(
    preview.ctx,
    preview_tick_calls,
  );
  assert.ok(preview_ticks.length >= 2);
  assert.ok(preview_ticks.some((t) => t.groups.length > 1));
  let prev_right = -Infinity;
  for (const t of preview_ticks) {
    preview.ctx.font = t.font;
    const width = measure_grouped_number_width(
      preview.ctx,
      t.value,
      parse_mock_font_size(t.font),
    );
    const left = t.groups.length === 1 ? t.left - width / 2 : t.left;
    const right = t.groups.length === 1 ? t.left + width / 2 : t.right;
    assert.ok(left >= preview_plot.left - 0.5 && left >= 0);
    assert.ok(right <= preview_plot.right + 0.5 && right <= 2800);
    assert.ok(left >= prev_right + 27.5);
    prev_right = right;
  }

  // Check full 3840x2160 CDF scene
  const scene = create_mock_canvas_context();
  render_visualize_scene(scene.ctx, model, {
    chart_type: "cdf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  const cdf_layout = get_scene_body_layout("cdf", false);
  const scene_plot = get_chart_plot_box(
    cdf_layout.chart_rect.x,
    cdf_layout.chart_rect.y,
    cdf_layout.chart_rect.width,
    cdf_layout.chart_rect.height,
  );
  const scene_tick_calls = scene.texts.filter(
    (t) => /^\d+$/.test(t.text) && Math.abs(t.y - (scene_plot.bottom + 20)) < 1,
  );
  const scene_ticks = reconstruct_grouped_numbers(scene.ctx, scene_tick_calls);
  assert.ok(scene_ticks.length >= 2);
  for (const t of scene_ticks) {
    scene.ctx.font = t.font;
    const width = measure_grouped_number_width(
      scene.ctx,
      t.value,
      parse_mock_font_size(t.font),
    );
    const left = t.groups.length === 1 ? t.left - width / 2 : t.left;
    const right = t.groups.length === 1 ? t.left + width / 2 : t.right;
    assert.ok(left >= scene_plot.left - 0.5);
    assert.ok(right <= scene_plot.right + 0.5);
  }
});

test("hidden_fields suppresses only edited text while editable rects stay stable", () => {
  const display = clone_display_config(example_display as DisplayConfig);
  display.charts.summary.note = "用于验证编辑态隐藏的底部说明";
  const model = build_curve_view_model(example_analysis as Analysis, display);
  const { ctx, texts } = create_mock_canvas_context();
  const hidden = new Set<DisplayField>([
    "title",
    "subtitle",
    "target",
    "result_item_name",
    "result_item_unit",
    "note",
  ]);

  const rects_before = compute_editable_field_rects(
    ctx,
    model,
    undefined,
    "summary",
    true,
  );
  const res = render_visualize_scene(ctx, model, {
    chart_type: "summary",
    elapsed_ms: ANIMATION_TOTAL_MS,
    hidden_fields: hidden,
    reserve_note_slot: true,
  });

  assert.deepEqual(res.editable_rects, rects_before);
  const drawn = texts.map((t) => t.text);
  assert.ok(!drawn.includes(model.title));
  assert.ok(!drawn.includes(model.subtitle));
  assert.ok(!drawn.includes(model.target));
  assert.ok(!drawn.includes(display.charts.summary.note));
  assert.ok(!drawn.some((t) => t.startsWith("单位：")));
  // Numeric totals and summary body still render in edit mode
  const grouped_numbers = reconstruct_grouped_numbers(ctx, texts);
  assert.ok(grouped_numbers.some((n) => n.value === "100000001"));
  assert.ok(drawn.includes("核心指标"));
});

test("compute_canvas_marker_views preserves MIN right-prefer, MAX left-prefer, and Y-axis separates 5%/95% labels", () => {
  const model = build_curve_view_model(
    example_analysis as Analysis,
    example_display as DisplayConfig,
  );
  const { ctx } = create_mock_canvas_context();
  const plot = get_chart_plot_box(0, 0);
  const views = compute_canvas_marker_views(ctx, model.markers, plot);
  const min_view = views.find((v) => v.marker.key === "MIN")!;
  const max_view = views.find((v) => v.marker.key === "MAX")!;
  assert.equal(min_view.text_align, "left");
  assert.ok(min_view.label_x >= min_view.x);
  assert.equal(max_view.text_align, "right");
  assert.ok(max_view.label_x <= max_view.x);

  const preview = create_mock_canvas_context();
  const preview_markers = render_cdf_preview(preview.ctx, model);
  assert.equal(preview_markers.length, 8);
  for (const view of preview_markers) {
    assert.ok(view.label_rect.right <= CDF_CHART_SIZE.width);
    assert.ok(view.label_rect.bottom <= CDF_CHART_SIZE.height);
  }
  const label_95 = preview.texts.find((t) => t.text === "95%");
  const label_5 = preview.texts.find((t) => t.text === "5%");
  const y_title = preview.texts.find((t) => t.text === "累计占比");
  assert.ok(
    label_95 && label_95.x > plot.right && label_95.x < CDF_CHART_SIZE.width,
  );
  assert.ok(
    label_5 && label_5.x > plot.right && label_5.x < CDF_CHART_SIZE.width,
  );
  assert.ok(y_title && y_title.y < plot.top && y_title.y > 70);

  // Ellipsis helper never splits surrogate pairs
  const emoji_fit = fit_text_ellipsis(preview.ctx, "🎯抽卡记录🎉", 100);
  assert.ok(
    !/[\uD800-\uDFFF]/.test(
      emoji_fit.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""),
    ),
  );

  // Thin-gap integer grouping splits >= 5-digit numbers into 3-digit groups while keeping <= 4 digits compact
  assert.deepEqual(split_integer_groups("0"), ["0"]);
  assert.deepEqual(split_integer_groups("9999"), ["9999"]);
  assert.deepEqual(split_integer_groups("10000"), ["10", "000"]);
  assert.deepEqual(split_integer_groups("1000000"), ["1", "000", "000"]);
  assert.deepEqual(split_integer_groups("9007199254740993"), [
    "9",
    "007",
    "199",
    "254",
    "740",
    "993",
  ]);
});

test("staircase geometry caches per (points, plot), skips hidden curve frames, and preserves path-length reveal", () => {
  const model = build_curve_view_model(
    example_analysis as Analysis,
    example_display as DisplayConfig,
  );
  const scene_plot = get_chart_plot_box(
    SCENE_GEOMETRY.chart.x,
    SCENE_GEOMETRY.chart.y,
    SCENE_GEOMETRY.chart.width,
    SCENE_GEOMETRY.chart.height,
  );
  const preview_plot = get_chart_plot_box(0, 0);

  const cached_a = get_staircase_geometry(model.chart_points, scene_plot);
  const cached_b = get_staircase_geometry(model.chart_points, scene_plot);
  const cached_preview = get_staircase_geometry(
    model.chart_points,
    preview_plot,
  );
  const cloned_points = [...model.chart_points];
  const cached_cloned = get_staircase_geometry(cloned_points, scene_plot);

  assert.equal(cached_a, cached_b);
  assert.notEqual(cached_a, cached_preview);
  assert.notEqual(cached_a, cached_cloned);

  let summed_length = 0;
  for (let i = 1; i < cached_a.vertices.length; i += 1) {
    summed_length +=
      Math.abs(cached_a.vertices[i].x - cached_a.vertices[i - 1].x) +
      Math.abs(cached_a.vertices[i].y - cached_a.vertices[i - 1].y);
  }
  assert.ok(Math.abs(cached_a.total_length - summed_length) < 1e-9);

  const record_curve_path = (curve_fraction: number, curve_area: number) => {
    const { ctx } = create_mock_canvas_context();
    const strokes: Array<Array<{ x: number; y: number }>> = [];
    let current_path: Array<{ x: number; y: number }> = [];
    ctx.beginPath = () => {
      current_path = [];
    };
    ctx.moveTo = (x, y) => {
      current_path.push({ x, y });
    };
    ctx.lineTo = (x, y) => {
      current_path.push({ x, y });
    };
    ctx.stroke = () => {
      if (ctx.lineWidth === 7.5) {
        strokes.push(current_path);
      }
    };
    const base_progress = build_animation_progress(
      0,
      quantile_reveal_frames_curve(model, scene_plot),
    );
    draw_cdf_chart(
      ctx,
      model,
      {
        ...base_progress,
        curve: curve_fraction,
        curve_area,
      },
      SCENE_GEOMETRY.chart.x,
      SCENE_GEOMETRY.chart.y,
      SCENE_GEOMETRY.chart.width,
      SCENE_GEOMETRY.chart.height,
    );
    return strokes;
  };

  assert.equal(record_curve_path(0, 0).length, 0);

  const half_strokes = record_curve_path(0.5, 0);
  assert.equal(half_strokes.length, 1);
  let half_walked = 0;
  for (let i = 1; i < half_strokes[0].length; i += 1) {
    half_walked +=
      Math.abs(half_strokes[0][i].x - half_strokes[0][i - 1].x) +
      Math.abs(half_strokes[0][i].y - half_strokes[0][i - 1].y);
  }
  assert.ok(Math.abs(half_walked - cached_a.total_length * 0.5) < 1e-6);

  const full_strokes = record_curve_path(1, 1);
  assert.equal(full_strokes.length, 1);
  assert.deepEqual(full_strokes[0], cached_a.vertices);
});

test("high-cardinality CDF (60,000 distinct values) decimates per 0.5px column and aligns quantile reveal with parameterized plot", () => {
  const count = 60_000;
  const values = new Array<string>(count);
  const cumulative = new Array<number>(count);
  let total_sum = 0n;

  let raw_total = 0;
  const weights = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    const bell = Math.exp(-Math.pow((t - 0.55) / 0.16, 2));
    const w = 0.05 + bell;
    weights[i] = w;
    raw_total += w;
  }
  let acc = 0;
  let weighted_draw_sum = 0;
  for (let i = 0; i < count; i += 1) {
    const draw = i + 1;
    values[i] = String(draw);
    acc += weights[i];
    cumulative[i] = i === count - 1 ? 1 : acc / raw_total;
    total_sum += BigInt(draw);
    weighted_draw_sum += draw * (weights[i] / raw_total);
  }

  const quantile_draw = (level: number): string => {
    let low = 0;
    let high = count - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (cumulative[mid] < level) low = mid + 1;
      else high = mid;
    }
    return values[low];
  };
  const mean_draw = Math.round(weighted_draw_sum);
  const mean_level = cumulative[mean_draw - 1];

  const high_card_analysis: Analysis = {
    result_item: { id: "draw_count", name: "抽数" },
    totals: { runs: String(count), result: total_sum.toString() },
    values,
    cumulative,
    statistic: {
      P5: quantile_draw(0.05),
      P25: quantile_draw(0.25),
      P50: quantile_draw(0.5),
      P75: quantile_draw(0.75),
      P95: quantile_draw(0.95),
      MIN: values[0],
      MEAN_LEVEL: mean_level,
      MEAN: String(mean_draw),
      MAX: values[count - 1],
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };

  const model = build_curve_view_model(
    high_card_analysis,
    example_display as DisplayConfig,
  );
  assert.equal(model.chart_points.length, count);

  const cdf_layout = get_scene_body_layout("cdf", false);
  const scene_plot = get_chart_plot_box(
    cdf_layout.chart_rect.x,
    cdf_layout.chart_rect.y,
    cdf_layout.chart_rect.width,
    cdf_layout.chart_rect.height,
  );
  const max_expected_vertices = (Math.floor(scene_plot.width * 2) + 1) * 2;
  const geometry = get_staircase_geometry(model.chart_points, scene_plot);

  assert.ok(geometry.vertices.length <= max_expected_vertices);
  assert.ok(geometry.vertices.length >= 2);
  assert.ok(Number.isFinite(geometry.total_length));

  let decimated_manhattan = 0;
  for (let i = 0; i < geometry.vertices.length; i += 1) {
    const v = geometry.vertices[i];
    assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y));
    assert.ok(v.x >= scene_plot.left - 1e-9 && v.x <= scene_plot.right + 1e-9);
    assert.ok(v.y >= scene_plot.top - 1e-9 && v.y <= scene_plot.bottom + 1e-9);
    if (i > 0) {
      const prev = geometry.vertices[i - 1];
      assert.ok(v.x >= prev.x);
      assert.ok(v.y <= prev.y);
      assert.ok(v.x === prev.x || v.y === prev.y);
      decimated_manhattan += Math.abs(v.x - prev.x) + Math.abs(v.y - prev.y);
    }
  }

  const first_pt = model.chart_points[0];
  const last_pt = model.chart_points[count - 1];
  const expected_first_x =
    scene_plot.left + first_pt.x_ratio * scene_plot.width;
  const expected_first_y =
    scene_plot.bottom - first_pt.cumulative * scene_plot.height;
  const expected_last_x = scene_plot.left + last_pt.x_ratio * scene_plot.width;
  const expected_last_y =
    scene_plot.bottom - last_pt.cumulative * scene_plot.height;

  assert.equal(geometry.vertices[0].x, expected_first_x);
  assert.equal(geometry.vertices[0].y, expected_first_y);
  assert.equal(
    geometry.vertices[geometry.vertices.length - 1].x,
    expected_last_x,
  );
  assert.equal(
    geometry.vertices[geometry.vertices.length - 1].y,
    expected_last_y,
  );

  let undecimated_manhattan = 0;
  let prev_x = expected_first_x;
  let prev_y = expected_first_y;
  for (let i = 1; i < count; i += 1) {
    const pt = model.chart_points[i];
    const x = scene_plot.left + pt.x_ratio * scene_plot.width;
    const y = scene_plot.bottom - pt.cumulative * scene_plot.height;
    undecimated_manhattan += Math.abs(x - prev_x) + Math.abs(y - prev_y);
    prev_x = x;
    prev_y = y;
  }
  assert.ok(Math.abs(geometry.total_length - undecimated_manhattan) < 1e-6);
  assert.ok(Math.abs(decimated_manhattan - undecimated_manhattan) < 1e-6);

  const quantiles = quantile_reveal_frames_curve(model, scene_plot);
  const p50_marker = model.markers.find((m) => m.key === "P50")!;
  const p95_marker = model.markers.find((m) => m.key === "P95")!;
  const { start_frame, completion_frame } = ANIMATION_TIMELINE.CURVE;

  const expected_frame_for = (x_ratio: number, level: number) => {
    const dist =
      (x_ratio - first_pt.x_ratio) * scene_plot.width +
      Math.max(0, level - first_pt.cumulative) * scene_plot.height;
    return (
      start_frame +
      (dist / undecimated_manhattan) * (completion_frame - start_frame)
    );
  };
  assert.ok(
    Math.abs(quantiles.P50 - expected_frame_for(p50_marker.x_ratio, 0.5)) <
      1e-9,
  );
  assert.ok(
    Math.abs(quantiles.P95 - expected_frame_for(p95_marker.x_ratio, 0.95)) <
      1e-9,
  );

  const capture_curve_tip_at_frame = (frame: number) => {
    const { ctx } = create_mock_canvas_context();
    const strokes: Array<Array<{ x: number; y: number }>> = [];
    let current_path: Array<{ x: number; y: number }> = [];
    ctx.beginPath = () => {
      current_path = [];
    };
    ctx.moveTo = (x, y) => {
      assert.ok(Number.isFinite(x) && Number.isFinite(y));
      current_path.push({ x, y });
    };
    ctx.lineTo = (x, y) => {
      assert.ok(Number.isFinite(x) && Number.isFinite(y));
      current_path.push({ x, y });
    };
    ctx.stroke = () => {
      if (ctx.lineWidth === 7.5) {
        strokes.push(current_path);
      }
    };
    const elapsed_ms = (frame / VIDEO_FPS) * 1000;
    const res = render_visualize_scene(ctx, model, {
      chart_type: "cdf",
      elapsed_ms,
      include_editable_rects: false,
    });
    assert.equal(strokes.length, 1);
    assert.ok(strokes[0].length <= max_expected_vertices);
    return { tip: strokes[0][strokes[0].length - 1], res };
  };

  for (const [key, frame, level] of [
    ["P50", quantiles.P50, 0.5],
    ["P95", quantiles.P95, 0.95],
  ] as const) {
    const { tip, res } = capture_curve_tip_at_frame(frame);
    const marker_view = res.marker_views.find((v) => v.marker.key === key)!;
    const expected_y = scene_plot.bottom - level * scene_plot.height;
    assert.ok(Math.abs(tip.x - marker_view.x) <= 0.5);
    assert.ok(Math.abs(tip.y - expected_y) <= 0.5);
  }

  const terminal = capture_curve_tip_at_frame(
    (ANIMATION_TOTAL_MS / 1000) * VIDEO_FPS,
  );
  assert.equal(terminal.tip.x, expected_last_x);
  assert.equal(terminal.tip.y, expected_last_y);
  assert.equal(terminal.res.marker_views.length, 8);
});

test("staircase decimation edge cases: full [0,1] span worst-case bound and single-column datasets", () => {
  const plot = get_chart_plot_box(0, 0);
  const max_vertices = (Math.floor(plot.width * 2) + 1) * 2;
  assert.equal(max_vertices, 9826);

  const dense_count = 50_000;
  const dense_points: ExactCDFPoint[] = new Array(dense_count);
  for (let i = 0; i < dense_count; i += 1) {
    const ratio = i / (dense_count - 1);
    dense_points[i] = {
      draw: BigInt(i),
      draw_text: String(i),
      x_ratio: ratio,
      cumulative: ratio,
    };
  }
  const dense_geo = get_staircase_geometry(dense_points, plot);
  assert.ok(dense_geo.vertices.length <= max_vertices);
  assert.equal(dense_geo.vertices[0].x, plot.left);
  assert.equal(dense_geo.vertices[0].y, plot.bottom);
  assert.equal(dense_geo.vertices[dense_geo.vertices.length - 1].x, plot.right);
  assert.equal(dense_geo.vertices[dense_geo.vertices.length - 1].y, plot.top);
  assert.ok(
    Math.abs(dense_geo.total_length - (plot.width + plot.height)) < 1e-9,
  );

  const single_col_points: ExactCDFPoint[] = [
    { draw: 1n, draw_text: "1", x_ratio: 0.00001, cumulative: 0.1 },
    { draw: 2n, draw_text: "2", x_ratio: 0.00005, cumulative: 0.5 },
    { draw: 3n, draw_text: "3", x_ratio: 0.0001, cumulative: 1.0 },
  ];
  const single_col_geo = get_staircase_geometry(single_col_points, plot);
  assert.equal(single_col_geo.vertices.length, 3);
  assert.equal(single_col_geo.vertices[0].x, plot.left + 0.00001 * plot.width);
  assert.equal(single_col_geo.vertices[0].y, plot.bottom - 0.1 * plot.height);
  assert.equal(single_col_geo.vertices[2].x, plot.left + 0.0001 * plot.width);
  assert.equal(single_col_geo.vertices[2].y, plot.bottom - 1.0 * plot.height);

  const low_card_model = build_curve_view_model(
    example_analysis as Analysis,
    example_display as DisplayConfig,
  );
  const low_card_geo = get_staircase_geometry(
    low_card_model.chart_points,
    plot,
  );
  assert.equal(
    low_card_geo.vertices.length,
    low_card_model.chart_points.length * 2 - 1,
  );
});

test("multi-chart canvas interface helpers expose static summary check and consistent 2800x1400 preview sizing", () => {
  assert.equal(is_static_chart("summary"), true);
  assert.equal(is_static_chart("cdf"), false);
  assert.equal(is_static_chart("pmf"), false);
  assert.equal(is_static_chart("hazard"), false);

  for (const chart_type of ALL_CHART_TYPES) {
    assert.deepEqual(get_chart_preview_size(chart_type), CHART_PREVIEW_SIZE);
    assert.deepEqual(get_chart_preview_size(chart_type), CDF_CHART_SIZE);
  }
});

test("all 4 charts emit only bundled font weights, grow result_item_name edit rect, and handle extreme edge cases", () => {
  const assert_bundled_fonts = (
    texts: readonly DrawnTextCall[],
    label: string,
  ) => {
    for (const call of texts) {
      const m = /^(\d+)\s+\d+(?:\.\d+)?px\s+(.+)$/.exec(call.font);
      assert.ok(m, `${label}: malformed font "${call.font}"`);
      const weight = Number(m[1]);
      const family = m[2];
      if (family.includes("JetBrains Mono")) {
        assert.ok(
          weight === 400 || weight === 600,
          `${label}: unbundled mono weight ${weight} in "${call.font}"`,
        );
      } else {
        assert.ok(
          weight === 400 || weight === 500 || weight === 600,
          `${label}: unbundled ui weight ${weight} in "${call.font}"`,
        );
      }
    }
  };

  // 1. Verify bundled font weights + result_item_name width growth across all 4 charts
  const short_display = clone_display_config(example_display as DisplayConfig);
  short_display.result_item_name = "抽数";
  const long_display = clone_display_config(short_display);
  long_display.result_item_name = "这是一个更长的统计物品名称";
  const short_model = build_curve_view_model(
    example_analysis as Analysis,
    short_display,
  );
  const long_model = build_curve_view_model(
    example_analysis as Analysis,
    long_display,
  );

  for (const chart_type of ALL_CHART_TYPES) {
    const s_rec = create_mock_canvas_context();
    const l_rec = create_mock_canvas_context();
    const s_res = render_visualize_scene(s_rec.ctx, short_model, {
      chart_type,
      elapsed_ms: ANIMATION_TOTAL_MS,
    });
    const l_res = render_visualize_scene(l_rec.ctx, long_model, {
      chart_type,
      elapsed_ms: ANIMATION_TOTAL_MS,
    });
    assert_bundled_fonts(s_rec.texts, `scene:${chart_type}`);
    assert_bundled_fonts(l_rec.texts, `scene-long:${chart_type}`);
    assert.ok(
      l_res.editable_rects!.result_item_name!.width >
        s_res.editable_rects!.result_item_name!.width,
      `${chart_type}: result_item_name edit rect should widen for longer name`,
    );

    const p_rec = create_mock_canvas_context();
    render_chart_preview(p_rec.ctx, short_model, {
      chart_type,
      elapsed_ms: ANIMATION_TOTAL_MS,
    });
    assert_bundled_fonts(p_rec.texts, `preview:${chart_type}`);
    assert.equal(p_rec.gradient_calls, 0);
  }

  // 2. CDF x_range="p99" aligns curve tip with clipped P50 & P95 marker positions
  const heavy_analysis = build_heavy_tail_analysis();
  const p99_display = clone_display_config(short_display);
  p99_display.charts.cdf.x_range = "p99";
  const p99_model = build_curve_view_model(heavy_analysis, p99_display);
  const cdf_range = get_cached_cdf_range_model(p99_model, "p99");
  const cdf_layout = get_scene_body_layout("cdf", false);
  const cdf_plot = get_chart_plot_box(
    cdf_layout.chart_rect.x,
    cdf_layout.chart_rect.y,
    cdf_layout.chart_rect.width,
    cdf_layout.chart_rect.height,
  );
  const p99_quantiles = quantile_reveal_frames_curve(cdf_range, cdf_plot);
  assert.ok(p99_quantiles.P50 >= 16 && p99_quantiles.P50 <= 48);
  assert.ok(p99_quantiles.P95 >= p99_quantiles.P50 && p99_quantiles.P95 <= 48);

  // 3. PMF GCD step 160 discrete mode & manual bin_width=1 high-bar-count guard
  const gcd_analysis = build_analysis_from_counts([
    [160n, 1_000],
    [320n, 2_500],
    [480n, 4_000],
    [800n, 2_500],
  ]);
  const gcd_model = build_curve_view_model(gcd_analysis, short_display);
  const gcd_rec = create_mock_canvas_context();
  render_visualize_scene(gcd_rec.ctx, gcd_model, {
    chart_type: "pmf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(gcd_rec.gradient_calls, 0);
  assert.ok(gcd_rec.texts.some((t) => t.text.includes("步长 = 160")));

  // 4. Hazard small-sample (runs = 100) with hidden low-sample tail MUST show BOTH warnings
  const small_analysis = build_analysis_from_counts(
    Array.from({ length: 10 }, (_, i) => [BigInt(i + 1), 10] as const),
  );
  const small_model = build_curve_view_model(small_analysis, short_display);
  const small_rec = create_mock_canvas_context();
  render_visualize_scene(small_rec.ctx, small_model, {
    chart_type: "hazard",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(small_rec.gradient_calls, 0);
  const small_pill_text = small_rec.texts.find((t) =>
    t.text.includes("小样本参考"),
  );
  const hidden_tail_pill_text = small_rec.texts.find((t) =>
    t.text.includes("低样本尾部已隐藏"),
  );
  assert.ok(small_pill_text, "expected small-sample warning pill in scene");
  assert.ok(
    hidden_tail_pill_text,
    "expected hidden-tail warning pill alongside small-sample pill in scene",
  );
  // Both pills sit cleanly side-by-side without overlapping
  small_rec.ctx.font = small_pill_text.font;
  const small_pill_half_w =
    small_rec.ctx.measureText(small_pill_text.text).width / 2 + 17;
  small_rec.ctx.font = hidden_tail_pill_text.font;
  const tail_pill_half_w =
    small_rec.ctx.measureText(hidden_tail_pill_text.text).width / 2 + 17;
  assert.ok(
    small_pill_text.x + small_pill_half_w <
      hidden_tail_pill_text.x - tail_pill_half_w,
    "small-sample and hidden-tail header pills must not overlap",
  );

  // Standalone chart preview (no sidebar!) must also display BOTH warnings
  const small_prev_rec = create_mock_canvas_context();
  render_chart_preview(small_prev_rec.ctx, small_model, {
    chart_type: "hazard",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.ok(
    small_prev_rec.texts.some((t) => t.text.includes("小样本参考")),
    "expected small-sample warning pill in chart preview",
  );
  assert.ok(
    small_prev_rec.texts.some((t) => t.text.includes("低样本尾部已隐藏")),
    "expected hidden-tail warning pill in chart preview",
  );

  // Enabling show_low_sample_tail retains small-sample warning and removes hidden-tail pill
  const small_tail_shown_display = clone_display_config(short_display);
  small_tail_shown_display.charts.hazard.show_low_sample_tail = true;
  const small_tail_shown_rec = create_mock_canvas_context();
  render_chart_preview(
    small_tail_shown_rec.ctx,
    build_curve_view_model(small_analysis, small_tail_shown_display),
    { chart_type: "hazard", elapsed_ms: ANIMATION_TOTAL_MS },
  );
  assert.ok(
    small_tail_shown_rec.texts.some((t) => t.text.includes("小样本参考")),
  );
  assert.equal(
    small_tail_shown_rec.texts.some((t) => t.text.includes("低样本尾部已隐藏")),
    false,
  );

  const u64_sparse_analysis: Analysis = {
    result_item: { id: "score", name: "积分" },
    totals: { runs: "1000", result: "18446744073709551615" },
    values: ["1", "9223372036854775807", "18446744073709551615"],
    cumulative: [0.5, 0.9, 1],
    statistic: {
      P5: "1",
      P25: "1",
      P50: "1",
      P75: "9223372036854775807",
      P95: "18446744073709551615",
      MIN: "1",
      MEAN: "5534023222112865484",
      MEAN_LEVEL: 0.5,
      MAX: "18446744073709551615",
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };
  const sparse_display = clone_display_config(short_display);
  sparse_display.charts.hazard.bin_width = 1;
  sparse_display.charts.hazard.show_low_sample_tail = true;
  const sparse_model = build_curve_view_model(
    u64_sparse_analysis,
    sparse_display,
  );
  const sparse_rec = create_mock_canvas_context();
  render_visualize_scene(sparse_rec.ctx, sparse_model, {
    chart_type: "hazard",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(sparse_rec.gradient_calls, 0);
  assert.ok(sparse_rec.texts.some((t) => t.text.includes("稀疏观测点")));
});

test("u64::MAX (20-digit) sidebar values and dual-endpoint intervals fit strictly inside sidebar width without collision on PMF and CDF", () => {
  const min_20 = "10000000000000000000";
  const mid_20 = "14223372036854775807";
  const max_20 = "18446744073709551615";
  const span_20 = (BigInt(max_20) - BigInt(min_20)).toString();
  const analysis: Analysis = {
    result_item: { id: "score", name: "积分" },
    totals: { runs: "1000", result: max_20 },
    values: [min_20, mid_20, max_20],
    cumulative: [0.25, 0.5, 1],
    statistic: {
      P5: min_20,
      P25: min_20,
      P50: mid_20,
      P75: max_20,
      P95: max_20,
      MIN: min_20,
      MEAN: "15223372036854775808",
      MEAN_LEVEL: 0.5,
      MAX: max_20,
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };
  const display = clone_display_config(example_display as DisplayConfig);
  display.result_item_unit = "分";
  const model = build_curve_view_model(analysis, display);

  const sidebar_left = SCENE_GEOMETRY.statistic.x;
  const sidebar_right = sidebar_left + SCENE_GEOMETRY.statistic.width;

  const assert_sidebar_bounds = (
    chart_type: "cdf" | "pmf" | "hazard",
    rec: ReturnType<typeof create_mock_canvas_context>,
  ) => {
    const sidebar_calls = rec.texts.filter(
      (t) => t.x >= sidebar_left - 1 && t.y >= SCENE_GEOMETRY.main_y,
    );
    assert.ok(sidebar_calls.length > 0);
    for (const call of sidebar_calls) {
      rec.ctx.font = call.font;
      const w = rec.ctx.measureText(call.text).width;
      const left =
        call.textAlign === "right"
          ? call.x - w
          : call.textAlign === "center"
            ? call.x - w / 2
            : call.x;
      const right =
        call.textAlign === "right"
          ? call.x
          : call.textAlign === "center"
            ? call.x + w / 2
            : call.x + w;
      assert.ok(
        left >= sidebar_left - 2,
        `${chart_type} sidebar text "${call.text}" (${call.font}, align=${call.textAlign}) left=${left.toFixed(1)} fell below sidebar_left=${sidebar_left}`,
      );
      assert.ok(
        right <= sidebar_right + 2,
        `${chart_type} sidebar text "${call.text}" (${call.font}, align=${call.textAlign}) right=${right.toFixed(1)} exceeded sidebar_right=${sidebar_right}`,
      );
      assert.equal(
        call.text.includes("NaN") || call.text.includes("Infinity"),
        false,
        `${chart_type} sidebar emitted invalid numeric text "${call.text}"`,
      );
    }
    return sidebar_calls;
  };

  // PMF sidebar: MODE, IQR interval, 20-digit IQR span, and 19-digit STD (relocating compact crystal safely!)
  const pmf_rec = create_mock_canvas_context();
  render_visualize_scene(pmf_rec.ctx, model, {
    chart_type: "pmf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  const pmf_sidebar_calls = assert_sidebar_bounds("pmf", pmf_rec);
  const pmf_nums = reconstruct_grouped_numbers(pmf_rec.ctx, pmf_sidebar_calls);
  assert.ok(pmf_nums.some((n) => n.value === span_20));
  assert.ok(pmf_sidebar_calls.some((t) => t.text === "STD"));
  assert.ok(pmf_sidebar_calls.some((t) => t.text === "标准差"));

  // CDF sidebar: MIN–MAX dual 20-digit interval + P50/MEAN/P95
  const cdf_rec = create_mock_canvas_context();
  render_visualize_scene(cdf_rec.ctx, model, {
    chart_type: "cdf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert_sidebar_bounds("cdf", cdf_rec);

  // Hazard sidebar: 可靠段峰值 / 前段基线率 / 20-digit 可靠分析上限
  const haz_rec = create_mock_canvas_context();
  render_visualize_scene(haz_rec.ctx, model, {
    chart_type: "hazard",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert_sidebar_bounds("hazard", haz_rec);
});

test("v3 Light and Dark dual themes render deterministically across all 4 scenes and previews with zero gradients and distinct theme palettes", () => {
  const soft_pity = build_soft_pity_analysis(100_000);
  const themes: readonly DisplayTheme[] = ["dark", "light"];

  // 1. 3D semantic monolith reveal helper animates smoothly across frames 30-48 and locks identically at 1.0 for 48-59
  assert.equal(compute_motif_reveal(0), 0);
  assert.equal(compute_motif_reveal(MOTIF_ENTRANCE_START_FRAME), 0);
  assert.ok(compute_motif_reveal(39) > 0 && compute_motif_reveal(39) < 1);
  assert.equal(compute_motif_reveal(MOTIF_ENTRANCE_END_FRAME), 1);
  assert.equal(compute_motif_reveal(57), 1);
  assert.equal(compute_motif_reveal(58), 1);
  assert.equal(compute_motif_reveal(59), 1);

  // 2. Flush-left title & subtitle geometry and note center_y > 2050
  assert.equal(SCENE_GEOMETRY.title_rect.x, SCENE_GEOMETRY.left_x);
  assert.equal(SCENE_GEOMETRY.subtitle_rect.x, SCENE_GEOMETRY.left_x);
  assert.ok(SCENE_GEOMETRY.note.y + SCENE_GEOMETRY.note.height / 2 > 2050);

  for (const chart_type of ALL_CHART_TYPES) {
    const by_theme: Record<
      DisplayTheme,
      {
        readonly rec: ReturnType<typeof create_mock_canvas_context>;
        readonly res: ReturnType<typeof render_visualize_scene>;
      }
    > = {} as Record<
      DisplayTheme,
      {
        readonly rec: ReturnType<typeof create_mock_canvas_context>;
        readonly res: ReturnType<typeof render_visualize_scene>;
      }
    >;

    for (const theme of themes) {
      const palette = get_visualize_palette(theme);
      const display = clone_display_config(example_display as DisplayConfig);
      display.theme = theme;
      display.charts.hazard.show_low_sample_tail = true;
      const model = build_curve_view_model(soft_pity, display);

      // Full scene across frames 0, 30, 57, 58, 59: zero gradients & exact 57 === 58 === 59 determinism
      const frame_ops = [0, 30, 57, 58, 59].map((frame) => {
        const state = resolve_export_frame_state(frame);
        const rec = create_mock_canvas_context();
        const res = render_visualize_scene(rec.ctx, model, {
          chart_type,
          elapsed_ms: state.elapsed_ms,
        });
        assert.equal(
          rec.gradient_calls,
          0,
          `${theme}:${chart_type}:f${frame} must emit zero gradients`,
        );
        if (frame === 57) {
          by_theme[theme] = { rec, res };
        }
        return JSON.stringify(rec.ops);
      });
      assert.equal(
        frame_ops[2],
        frame_ops[3],
        `${theme}:${chart_type} frame 57 !== 58`,
      );
      assert.equal(
        frame_ops[3],
        frame_ops[4],
        `${theme}:${chart_type} frame 58 !== 59`,
      );
      if (chart_type === "summary") {
        assert.equal(frame_ops[0], frame_ops[2]);
      } else {
        assert.notEqual(frame_ops[0], frame_ops[1]);
        assert.notEqual(frame_ops[1], frame_ops[2]);
      }

      // Canvas backdrop uses exact palette canvas hex and panel uses exact palette panel hex
      const backdrop = by_theme[theme].rec.fill_rects[0];
      assert.equal(backdrop.fillStyle, palette.colors.canvas);
      assert.ok(
        by_theme[theme].rec.fill_rects.some(
          (r) => r.fillStyle === palette.colors.panel,
        ),
        `${theme}:${chart_type} should render panel fill ${palette.colors.panel}`,
      );
      assert.ok(
        by_theme[theme].rec.texts.some(
          (t) => t.fillStyle === palette.colors.text_primary,
        ),
        `${theme}:${chart_type} should render primary text ink ${palette.colors.text_primary}`,
      );

      // Theme-aware editable_rects resolve ink colors from active palette
      const rects = by_theme[theme].res.editable_rects!;
      assert.equal(rects.title?.color, palette.colors.text_primary);
      assert.equal(rects.subtitle?.color, palette.colors.text_secondary);
      assert.equal(rects.note?.color, palette.colors.text_secondary);
      assert.equal(rects.title?.x, SCENE_GEOMETRY.left_x);
      assert.equal(rects.subtitle?.x, SCENE_GEOMETRY.left_x);
      assert_valid_non_overlapping_editable_rects(
        rects,
        chart_type === "hazard"
          ? ["title", "subtitle", "target", "result_item_name", "note"]
          : [
              "title",
              "subtitle",
              "target",
              "result_item_name",
              "result_item_unit",
              "note",
            ],
      );

      // Standalone 2800x1400 preview in both themes: zero gradients & exact palette canvas backdrop
      const prev_rec = create_mock_canvas_context();
      render_chart_preview(prev_rec.ctx, model, {
        chart_type,
        elapsed_ms: ANIMATION_TOTAL_MS,
      });
      assert.equal(
        prev_rec.gradient_calls,
        0,
        `preview ${theme}:${chart_type} must emit zero gradients`,
      );
      assert.equal(prev_rec.fill_rects[0].fillStyle, palette.colors.canvas);
    }

    // Dark and Light palettes must produce clearly distinct canvas, panel, and ink colors
    assert.notEqual(
      by_theme.dark.rec.fill_rects[0].fillStyle,
      by_theme.light.rec.fill_rects[0].fillStyle,
    );
    assert.notEqual(
      by_theme.dark.res.editable_rects!.title!.color,
      by_theme.light.res.editable_rects!.title!.color,
    );
    assert.equal(
      by_theme.dark.res.editable_rects!.title!.color,
      DARK_VISUALIZE_PALETTE.colors.text_primary,
    );
    assert.equal(
      by_theme.light.res.editable_rects!.title!.color,
      LIGHT_VISUALIZE_PALETTE.colors.text_primary,
    );
  }

  // Light theme Hazard verifies frame 48-54 CI & tail reveal with Light palette tokens
  const light_haz_display = clone_display_config(
    example_display as DisplayConfig,
  );
  light_haz_display.theme = "light";
  light_haz_display.charts.hazard.show_confidence_band = true;
  light_haz_display.charts.hazard.show_low_sample_tail = true;
  const light_haz_model = build_curve_view_model(soft_pity, light_haz_display);

  const haz_f48 = create_mock_canvas_context();
  render_visualize_scene(haz_f48.ctx, light_haz_model, {
    chart_type: "hazard",
    elapsed_ms: resolve_export_frame_state(48).elapsed_ms,
  });
  const haz_f51 = create_mock_canvas_context();
  render_visualize_scene(haz_f51.ctx, light_haz_model, {
    chart_type: "hazard",
    elapsed_ms: resolve_export_frame_state(51).elapsed_ms,
  });
  assert.equal(
    haz_f48.fills.some(
      (f) => f.fillStyle === LIGHT_VISUALIZE_PALETTE.colors.hazard_ci_fill,
    ),
    false,
  );
  assert.equal(
    haz_f51.fills.some(
      (f) => f.fillStyle === LIGHT_VISUALIZE_PALETTE.colors.hazard_ci_fill,
    ),
    true,
  );
  assert.equal(
    haz_f51.strokes.some(
      (s) => s.strokeStyle === LIGHT_VISUALIZE_PALETTE.colors.hazard_tail_line,
    ),
    true,
  );

  // PMF zero-mean degenerate distribution renders "分布无波动" when cv === null
  const zero_analysis = build_analysis_from_counts([[0n, 1_000]]);
  const zero_display = clone_display_config(example_display as DisplayConfig);
  zero_display.theme = "light";
  const zero_model = build_curve_view_model(zero_analysis, zero_display);
  const zero_rec = create_mock_canvas_context();
  render_visualize_scene(zero_rec.ctx, zero_model, {
    chart_type: "pmf",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.equal(zero_rec.gradient_calls, 0);
  assert.ok(zero_rec.texts.some((t) => t.text === "STD"));
  assert.ok(zero_rec.texts.some((t) => t.text === "分布无波动"));
});

test("manually binned u64::MAX 20-digit peak intervals fit strictly inside Hazard PEAK and PMF MODE hero callout cards", () => {
  // Cluster observations near u64::MAX with bin_width = 100 so both endpoints of the
  // winning peak interval are 20-digit integers (18446744073709551500–18446744073709551599).
  const base = 18_446_744_073_709_551_200n;
  const v0 = (base + 10n).toString();
  const v1 = (base + 110n).toString();
  const v2 = (base + 210n).toString();
  const v3 = (base + 320n).toString();
  const v4 = (base + 410n).toString();
  const analysis: Analysis = {
    result_item: { id: "score", name: "积分" },
    totals: { runs: "10000", result: "18446744073709551615" },
    values: [v0, v1, v2, v3, v4],
    cumulative: [0.1, 0.25, 0.45, 0.9, 1],
    statistic: {
      P5: v0,
      P25: v1,
      P50: v3,
      P75: v3,
      P95: v4,
      MIN: v0,
      MEAN: (base + 250n).toString(),
      MEAN_LEVEL: 0.45,
      MAX: v4,
    },
    termination_reason: [{ reason: "done", proportion: 100 }],
  };
  const display = clone_display_config(example_display as DisplayConfig);
  display.result_item_unit = "分";
  display.charts.hazard.bin_width = 100;
  display.charts.pmf.bin_width = 100;
  const model = build_curve_view_model(analysis, display);

  const gold_main = DARK_VISUALIZE_PALETTE.rarity.gold.main;

  const assert_callout_bounds = (
    chart_type: "hazard" | "pmf",
    hero_key: "PEAK" | "MODE",
  ) => {
    const rec = create_mock_canvas_context();
    render_visualize_scene(rec.ctx, model, {
      chart_type,
      elapsed_ms: ANIMATION_TOTAL_MS,
    });
    assert.equal(rec.gradient_calls, 0);

    // Identify the hero callout bounding box via its 2.5px top gold lip (`w - 18`)
    const top_lip = rec.fill_rects.find(
      (r) =>
        r.fillStyle === gold_main && Math.abs(r.h - 2.5) < 0.01 && r.w > 200,
    );
    assert.ok(
      top_lip,
      `expected ${chart_type} ${hero_key} callout top accent lip`,
    );
    const call_left = top_lip.x;
    const call_right = top_lip.x + top_lip.w + 18;
    const call_top = top_lip.y;
    const call_bottom = top_lip.y + 124;

    const plot = get_chart_plot_box(
      SCENE_GEOMETRY.chart.x,
      SCENE_GEOMETRY.chart.y,
      SCENE_GEOMETRY.chart.width,
      SCENE_GEOMETRY.chart.height,
      chart_type === "hazard" ? 86 : 64,
    );
    assert.ok(
      call_left >= plot.left && call_right <= plot.right,
      `${chart_type} callout [${call_left.toFixed(1)}, ${call_right.toFixed(1)}] escaped plot [${plot.left}, ${plot.right}]`,
    );

    const chart_right_edge =
      SCENE_GEOMETRY.chart.x + SCENE_GEOMETRY.chart.width;
    const callout_texts = rec.texts.filter(
      (t) =>
        t.y >= call_top &&
        t.y <= call_bottom &&
        t.x >= call_left &&
        t.x < chart_right_edge,
    );
    assert.ok(
      callout_texts.some((t) => t.text === hero_key),
      `expected ${hero_key} label inside ${chart_type} callout`,
    );
    assert.ok(
      callout_texts.some((t) => t.text === "–"),
      `expected dual-endpoint interval separator inside ${chart_type} callout`,
    );
    for (const call of callout_texts) {
      rec.ctx.font = call.font;
      const w = rec.ctx.measureText(call.text).width;
      const right = call.x + w;
      assert.ok(
        right <= call_right - 10,
        `${chart_type} callout text "${call.text}" (${call.font}) right=${right.toFixed(1)} overflowed callout right=${call_right.toFixed(1)}`,
      );
    }
  };

  assert_callout_bounds("hazard", "PEAK");
  assert_callout_bounds("pmf", "MODE");
});
