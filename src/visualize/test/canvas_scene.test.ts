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
  type DisplayConfig,
} from "../types/display_config";
import {
  CDF_CHART_SIZE,
  CHART_PREVIEW_SIZE,
  compute_bigint_x_ticks,
  compute_canvas_marker_views,
  compute_editable_field_rects,
  draw_cdf_chart,
  fit_text_ellipsis,
  get_chart_plot_box,
  get_chart_preview_size,
  get_staircase_geometry,
  is_static_chart,
  measure_grouped_number_width,
  NUMBER_GROUP_GAP_EM,
  quantile_reveal_frames_curve,
  render_cdf_preview,
  render_chart_preview,
  render_visualize_scene,
  SCENE_GEOMETRY,
  split_integer_groups,
  type Canvas2DContext,
} from "../canvas";

interface DrawnTextCall {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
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

function parse_mock_font_size(font: string): number {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  return match ? Number(match[1]) : 36;
}

/**
 * Reconstructs thin-gap grouped integers emitted by `draw_grouped_number` from
 * contiguous digit `fillText` calls sharing the same baseline and font.
 */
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

function create_mock_canvas_context(): {
  ctx: Canvas2DContext;
  texts: DrawnTextCall[];
} {
  const texts: DrawnTextCall[] = [];
  const state_stack: Array<{
    font: string;
    globalAlpha: number;
    textAlign: CanvasTextAlign;
    textBaseline: CanvasTextBaseline;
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
    font: "400 36px SourceHanSansSC",
    textAlign: "left",
    textBaseline: "alphabetic",
    save() {
      state_stack.push({
        font: this.font,
        globalAlpha: this.globalAlpha,
        textAlign: this.textAlign,
        textBaseline: this.textBaseline,
      });
    },
    restore() {
      const prev = state_stack.pop();
      if (prev) {
        this.font = prev.font;
        this.globalAlpha = prev.globalAlpha;
        this.textAlign = prev.textAlign;
        this.textBaseline = prev.textBaseline;
      }
    },
    scale() {},
    translate() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    setLineDash() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    fillText(text, x, y) {
      texts.push({
        text,
        x,
        y,
        font: this.font,
        alpha: this.globalAlpha,
      });
    },
    strokeText() {},
    measureText(text) {
      const size = parse_font_size(this.font);
      const width = measure_width(text, this.font);
      return {
        width,
        actualBoundingBoxAscent: size * 0.78,
        actualBoundingBoxDescent: size * 0.22,
      };
    },
  };

  return { ctx, texts };
}

test("Canvas scene renders full 3840x2160 fixture with exact editable field rects and constrained markers", () => {
  const model = build_curve_view_model(
    example_analysis as Analysis,
    example_display as DisplayConfig,
  );
  const { ctx, texts } = create_mock_canvas_context();

  const result = render_visualize_scene(ctx, model, {
    elapsed_ms: ANIMATION_TOTAL_MS,
  });

  // Editable field rects cover all 6 DisplayConfig fields inside the 3840x2160 canvas
  assert.ok(result.editable_rects);
  const field_keys = Object.keys(result.editable_rects).sort();
  assert.deepEqual(field_keys, [
    "note",
    "result_item_name",
    "result_item_unit",
    "subtitle",
    "target",
    "title",
  ]);
  for (const rect of Object.values(result.editable_rects)) {
    assert.ok(rect);
    assert.ok(rect.x >= 0 && rect.y >= 0);
    assert.ok(rect.width > 0 && rect.height > 0);
    assert.ok(rect.x + rect.width <= CANVAS_WIDTH);
    assert.ok(rect.y + rect.height <= CANVAS_HEIGHT);
  }

  // All 8 markers are placed and strictly constrained below the chart header and inside the plot box
  assert.equal(result.marker_views.length, 8);
  const plot = get_chart_plot_box(
    SCENE_GEOMETRY.chart.x,
    SCENE_GEOMETRY.chart.y,
  );
  for (const view of result.marker_views) {
    assert.ok(
      view.label_rect.top >= plot.marker_label_top - 0.5,
      `${view.marker.key} label intruded above marker_label_top`,
    );
    assert.ok(
      view.label_rect.bottom <= plot.bottom - 15.5,
      `${view.marker.key} label fell below plot bottom`,
    );
    assert.ok(
      view.label_rect.left >= plot.left + 7.5,
      `${view.marker.key} label clipped left edge`,
    );
    assert.ok(
      view.label_rect.right <= plot.right - 7.5,
      `${view.marker.key} label clipped right edge`,
    );
  }

  // Key texts drawn in terminal frame (large integers use thin-gap 3-digit grouping without commas)
  const drawn_strings = texts.map((t) => t.text);
  const grouped_numbers = reconstruct_grouped_numbers(ctx, texts);
  assert.ok(drawn_strings.includes("核心模拟结果"));
  assert.ok(
    grouped_numbers.some(
      (n) => n.value === "1000000" && n.groups.join(" ") === "1 000 000",
    ),
  );
  assert.ok(
    grouped_numbers.some(
      (n) => n.value === "100000001" && n.groups.join(" ") === "100 000 001",
    ),
  );
  assert.ok(!drawn_strings.some((s) => s.includes(",")));
  assert.ok(drawn_strings.includes("模拟结果分布"));
  assert.ok(drawn_strings.includes("达成路径分布"));
  assert.ok(drawn_strings.includes("关键指标"));
  assert.ok(drawn_strings.includes("分布索引"));
});

test("Canvas scene handles single-point CDF, overlapping markers, long Chinese text, and 9007199254740993 exact total", () => {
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
  long_display.charts.cdf.note =
    "这是一段非常长的底部说明文字，应当在单行可用宽度内优雅截断并以省略号收尾。".repeat(
      5,
    );

  const model = build_curve_view_model(single_point_analysis, long_display);
  const { ctx, texts } = create_mock_canvas_context();
  const result = render_visualize_scene(ctx, model, {
    elapsed_ms: ANIMATION_TOTAL_MS,
  });

  // Exact BigInt total and statistic reading are preserved verbatim with thin-gap grouping (no JS rounding to ...992)
  const drawn = texts.map((t) => t.text);
  const grouped_numbers = reconstruct_grouped_numbers(ctx, texts);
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

  // Long title & note were ellipsized
  assert.ok(
    drawn.some((s) => s.startsWith("这是一个非常") && s.endsWith("…")),
    "Long title should truncate with ellipsis",
  );
  assert.ok(
    drawn.some((s) => s.startsWith("这是一段非常长") && s.endsWith("…")),
    "Long note should truncate with ellipsis",
  );

  // Every marker on a single-point CDF stays strictly within bounds without NaN
  const plot = get_chart_plot_box(
    SCENE_GEOMETRY.chart.x,
    SCENE_GEOMETRY.chart.y,
  );
  for (const view of result.marker_views) {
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

  // Check standalone 2800x1400 preview
  const preview = create_mock_canvas_context();
  render_cdf_preview(preview.ctx, model);
  const preview_plot = get_chart_plot_box(0, 0);
  const preview_tick_calls = preview.texts.filter(
    (t) =>
      /^\d+$/.test(t.text) && Math.abs(t.y - (preview_plot.bottom + 14)) < 1,
  );
  const preview_ticks = reconstruct_grouped_numbers(
    preview.ctx,
    preview_tick_calls,
  );
  assert.ok(preview_ticks.length >= 2);
  assert.ok(preview_ticks.some((t) => t.groups.length > 1));
  let prev_right = -Infinity;
  for (const t of preview_ticks) {
    // Note: single-group "0" uses center align so x is center; multi-group draws left-aligned from left edge
    preview.ctx.font = t.font;
    const width = measure_grouped_number_width(
      preview.ctx,
      t.value,
      parse_mock_font_size(t.font),
    );
    const left = t.groups.length === 1 ? t.left - width / 2 : t.left;
    const right = t.groups.length === 1 ? t.left + width / 2 : t.right;
    assert.ok(
      left >= preview_plot.left - 0.5 && left >= 0,
      `Preview tick "${t.value}" left ${left} crossed plot left ${preview_plot.left}`,
    );
    assert.ok(
      right <= preview_plot.right + 0.5 && right <= 2800,
      `Preview tick "${t.value}" right ${right} crossed plot right ${preview_plot.right}`,
    );
    assert.ok(
      left >= prev_right + 27.5,
      `Preview tick "${t.value}" overlapped previous tick right ${prev_right}`,
    );
    prev_right = right;
  }

  // Check full 3840x2160 scene
  const scene = create_mock_canvas_context();
  render_visualize_scene(scene.ctx, model, { elapsed_ms: ANIMATION_TOTAL_MS });
  const scene_plot = get_chart_plot_box(
    SCENE_GEOMETRY.chart.x,
    SCENE_GEOMETRY.chart.y,
  );
  const scene_tick_calls = scene.texts.filter(
    (t) => /^\d+$/.test(t.text) && Math.abs(t.y - (scene_plot.bottom + 14)) < 1,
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
  display.charts.cdf.note = "用于验证编辑态隐藏的底部说明";
  const model = build_curve_view_model(example_analysis as Analysis, display);
  const { ctx, texts } = create_mock_canvas_context();
  const hidden = new Set<
    | "title"
    | "subtitle"
    | "target"
    | "result_item_name"
    | "result_item_unit"
    | "note"
  >([
    "title",
    "subtitle",
    "target",
    "result_item_name",
    "result_item_unit",
    "note",
  ]);

  const rects_before = compute_editable_field_rects(ctx, model);
  const res = render_visualize_scene(ctx, model, {
    elapsed_ms: ANIMATION_TOTAL_MS,
    hidden_fields: hidden,
  });

  assert.deepEqual(res.editable_rects, rects_before);
  const drawn = texts.map((t) => t.text);
  assert.ok(!drawn.includes(model.title));
  assert.ok(!drawn.includes(model.subtitle));
  assert.ok(!drawn.includes(model.target));
  assert.ok(!drawn.includes(model.note));
  // Numeric totals and chart still render in edit mode
  const grouped_numbers = reconstruct_grouped_numbers(ctx, texts);
  assert.ok(grouped_numbers.some((n) => n.value === "100000001"));
  assert.ok(drawn.includes("模拟结果分布"));
});

test("terminal frames 57, 58, 59 produce identical draw commands and CDF preview uses 2800x1400", () => {
  const model = build_curve_view_model(
    example_analysis as Analysis,
    example_display as DisplayConfig,
  );
  const snapshots = [57, 58, 59].map((frame) => {
    const state = resolve_export_frame_state(frame);
    const { ctx, texts } = create_mock_canvas_context();
    render_visualize_scene(ctx, model, { elapsed_ms: state.elapsed_ms });
    return JSON.stringify(texts);
  });
  assert.equal(snapshots[0], snapshots[1]);
  assert.equal(snapshots[1], snapshots[2]);

  // Quantile reveal frames stay monotonic and within curve window [16, 48]
  const quantiles = quantile_reveal_frames_curve(model);
  assert.ok(quantiles.P50 >= 16 && quantiles.P50 <= 48);
  assert.ok(quantiles.P95 >= quantiles.P50 && quantiles.P95 <= 48);

  // Standalone CDF preview renders within 2800x1400 coordinates
  const preview_mock = create_mock_canvas_context();
  const preview_markers = render_cdf_preview(preview_mock.ctx, model);
  assert.equal(preview_markers.length, 8);
  for (const view of preview_markers) {
    assert.ok(view.label_rect.right <= CDF_CHART_SIZE.width);
    assert.ok(view.label_rect.bottom <= CDF_CHART_SIZE.height);
  }

  // Ellipsis helper never splits surrogate pairs
  const emoji_fit = fit_text_ellipsis(preview_mock.ctx, "🎯抽卡记录🎉", 100);
  assert.ok(
    !/[\uD800-\uDFFF]/.test(
      emoji_fit.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""),
    ),
  );
});

test("compute_canvas_marker_views preserves MIN right-prefer and MAX left-prefer", () => {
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
});

test("result_item_name edit rect stays >= 120px and Y-axis separates 5%/95% right labels cleanly", () => {
  const model = build_curve_view_model(
    example_analysis as Analysis,
    example_display as DisplayConfig,
  );
  const { ctx, texts } = create_mock_canvas_context();
  const res = render_visualize_scene(ctx, model, {
    elapsed_ms: ANIMATION_TOTAL_MS,
  });

  // result_item_name rect has generous width (>= 120 design px) for edit overlay
  assert.ok(res.editable_rects);
  assert.ok(
    res.editable_rects.result_item_name &&
      res.editable_rects.result_item_name.width >= 120,
  );

  // Check standalone preview Y-axis labels
  const preview = create_mock_canvas_context();
  render_cdf_preview(preview.ctx, model);
  const preview_plot = get_chart_plot_box(0, 0);
  const label_95 = preview.texts.find((t) => t.text === "95%");
  const label_5 = preview.texts.find((t) => t.text === "5%");
  const y_title = preview.texts.find((t) => t.text === "累计占比");

  assert.ok(label_95 && label_95.x > preview_plot.right);
  assert.ok(label_95.x < CDF_CHART_SIZE.width);
  assert.ok(label_5 && label_5.x > preview_plot.right);
  assert.ok(label_5.x < CDF_CHART_SIZE.width);
  assert.ok(y_title && y_title.y < preview_plot.top && y_title.y > 70);

  // Key metric values are rendered with SemiBold (600) mono weight
  const key_p50_text = texts.find(
    (t) => t.text === model.metrics.find((m) => m.key === "P50")?.value_text,
  );
  assert.ok(key_p50_text && key_p50_text.font.startsWith("600 "));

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

  // Total length computed from endpoints matches sum of Manhattan segment lengths
  let summed_length = 0;
  for (let i = 1; i < cached_a.vertices.length; i += 1) {
    summed_length +=
      Math.abs(cached_a.vertices[i].x - cached_a.vertices[i - 1].x) +
      Math.abs(cached_a.vertices[i].y - cached_a.vertices[i - 1].y);
  }
  assert.ok(Math.abs(cached_a.total_length - summed_length) < 1e-9);

  // Track polyline segments emitted when stroking the CDF curve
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
      if (ctx.lineWidth === 7) {
        strokes.push(current_path);
      }
    };
    const base_progress = build_animation_progress(
      0,
      quantile_reveal_frames_curve(model),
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

test("render_visualize_scene computes top-meta layout once per frame and supports skipping editable_rects", () => {
  const model = build_curve_view_model(
    example_analysis as Analysis,
    example_display as DisplayConfig,
  );

  const create_recording_ctx = () => {
    const base = create_mock_canvas_context();
    const ops: string[] = [];
    const measured: string[] = [];
    const orig_fill_rect = base.ctx.fillRect.bind(base.ctx);
    const orig_stroke_rect = base.ctx.strokeRect.bind(base.ctx);
    const orig_fill_text = base.ctx.fillText.bind(base.ctx);
    const orig_move_to = base.ctx.moveTo.bind(base.ctx);
    const orig_line_to = base.ctx.lineTo.bind(base.ctx);
    const orig_arc = base.ctx.arc.bind(base.ctx);
    const orig_measure = base.ctx.measureText.bind(base.ctx);

    base.ctx.fillRect = (x, y, w, h) => {
      ops.push(`fillRect:${x},${y},${w},${h}:${String(base.ctx.fillStyle)}`);
      orig_fill_rect(x, y, w, h);
    };
    base.ctx.strokeRect = (x, y, w, h) => {
      ops.push(
        `strokeRect:${x},${y},${w},${h}:${String(base.ctx.strokeStyle)}`,
      );
      orig_stroke_rect(x, y, w, h);
    };
    base.ctx.fillText = (text, x, y, max_w) => {
      ops.push(
        `fillText:${text}@${x.toFixed(2)},${y.toFixed(2)}:${base.ctx.font}:${base.ctx.globalAlpha.toFixed(3)}`,
      );
      orig_fill_text(text, x, y, max_w);
    };
    base.ctx.moveTo = (x, y) => {
      ops.push(`moveTo:${x.toFixed(2)},${y.toFixed(2)}`);
      orig_move_to(x, y);
    };
    base.ctx.lineTo = (x, y) => {
      ops.push(`lineTo:${x.toFixed(2)},${y.toFixed(2)}`);
      orig_line_to(x, y);
    };
    base.ctx.arc = (x, y, r, s, e) => {
      ops.push(`arc:${x.toFixed(2)},${y.toFixed(2)},${r}`);
      orig_arc(x, y, r, s, e);
    };
    base.ctx.measureText = (text) => {
      measured.push(text);
      return orig_measure(text);
    };
    return { ...base, ops, measured };
  };

  const with_rects = create_recording_ctx();
  const res_with = render_visualize_scene(with_rects.ctx, model, {
    elapsed_ms: ANIMATION_TOTAL_MS,
    include_editable_rects: true,
  });

  const without_rects = create_recording_ctx();
  const res_without = render_visualize_scene(without_rects.ctx, model, {
    elapsed_ms: ANIMATION_TOTAL_MS,
    include_editable_rects: false,
  });

  assert.ok(res_with.editable_rects);
  assert.equal(res_without.editable_rects, null);
  assert.deepEqual(res_without.marker_views, res_with.marker_views);
  assert.deepEqual(without_rects.ops, with_rects.ops);
  assert.deepEqual(without_rects.texts, with_rects.texts);

  // compute_top_meta_layout measures "模拟目标：" and "累计" exactly once per frame
  assert.equal(with_rects.measured.filter((t) => t === "模拟目标：").length, 1);
  assert.equal(with_rects.measured.filter((t) => t === "累计").length, 1);
  assert.equal(
    without_rects.measured.filter((t) => t === "模拟目标：").length,
    1,
  );
  assert.equal(without_rects.measured.filter((t) => t === "累计").length, 1);
});

test("high-cardinality CDF (60,000 distinct values) decimates per 0.5px column while preserving geometry, Manhattan length, and quantile reveal alignment", () => {
  const count = 60_000;
  const values = new Array<string>(count);
  const cumulative = new Array<number>(count);
  let total_sum = 0n;

  // Build a realistic smooth-plus-steep monotonic CDF across 60,000 distinct draws.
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

  const scene_plot = get_chart_plot_box(
    SCENE_GEOMETRY.chart.x,
    SCENE_GEOMETRY.chart.y,
  );
  assert.equal(scene_plot.width, 2488);
  const max_expected_vertices = (Math.floor(scene_plot.width * 2) + 1) * 2;
  assert.equal(max_expected_vertices, 9954);

  const geometry = get_staircase_geometry(model.chart_points, scene_plot);

  // 1. Vertex count is strictly bounded by the 0.5px column grid (<= 9,954)
  assert.ok(
    geometry.vertices.length <= max_expected_vertices,
    `Expected <= ${max_expected_vertices} vertices, got ${geometry.vertices.length}`,
  );
  assert.ok(geometry.vertices.length >= 2);

  // 2. Zero NaN / non-finite coordinates, within plot bounds, monotonic & rectilinear
  assert.ok(Number.isFinite(geometry.total_length));
  let decimated_manhattan = 0;
  for (let i = 0; i < geometry.vertices.length; i += 1) {
    const v = geometry.vertices[i];
    assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y));
    assert.ok(v.x >= scene_plot.left - 1e-9 && v.x <= scene_plot.right + 1e-9);
    assert.ok(v.y >= scene_plot.top - 1e-9 && v.y <= scene_plot.bottom + 1e-9);
    if (i > 0) {
      const prev = geometry.vertices[i - 1];
      assert.ok(v.x >= prev.x, `Non-monotonic x at vertex ${i}`);
      assert.ok(v.y <= prev.y, `Non-monotonic y at vertex ${i}`);
      assert.ok(
        v.x === prev.x || v.y === prev.y,
        `Non-rectilinear diagonal segment at vertex ${i}`,
      );
      decimated_manhattan += Math.abs(v.x - prev.x) + Math.abs(v.y - prev.y);
    }
  }

  // 3. Exact start and end anchors preserved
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

  // 4. Total Manhattan length matches the undecimated staircase identically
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

  // 5. Quantile reveal frames stay computed on raw ExactCDFPoint and align with
  //    the decimated polyline tip at the exact P50 and P95 reveal frames
  const quantiles = quantile_reveal_frames_curve(model);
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
      if (ctx.lineWidth === 7) {
        strokes.push(current_path);
      }
    };
    const elapsed_ms = (frame / VIDEO_FPS) * 1000;
    const res = render_visualize_scene(ctx, model, {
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
    assert.ok(
      Math.abs(tip.x - marker_view.x) <= 0.5,
      `${key} tip.x (${tip.x}) drifted from marker.x (${marker_view.x})`,
    );
    assert.ok(
      Math.abs(tip.y - expected_y) <= 0.5,
      `${key} tip.y (${tip.y}) drifted from expected_y (${expected_y})`,
    );
  }

  // 6. Full 4K terminal render produces finite coordinates and bounded curve path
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
  assert.equal(max_vertices, 9954);

  // Worst-case dense points spanning [0, 1] hitting every 0.5px column (0..4976)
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

  // All points falling within a single 0.5px column with distinct x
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
  assert.ok(
    Math.abs(
      single_col_geo.total_length -
        ((0.0001 - 0.00001) * plot.width + 0.9 * plot.height),
    ) < 1e-9,
  );

  // Low-cardinality example_analysis retains exact undecimated 2*N - 1 vertices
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

test("multi-chart canvas interface exposes static summary check, preview sizing, and hazard partial editable rects", () => {
  const model = build_curve_view_model(
    example_analysis as Analysis,
    example_display as DisplayConfig,
  );
  assert.equal(is_static_chart("summary"), true);
  assert.equal(is_static_chart("cdf"), false);
  assert.equal(is_static_chart("pmf"), false);
  assert.equal(is_static_chart("hazard"), false);

  for (const chart_type of ["summary", "cdf", "pmf", "hazard"] as const) {
    assert.deepEqual(get_chart_preview_size(chart_type), CHART_PREVIEW_SIZE);
  }

  const hazard_ctx = create_mock_canvas_context();
  const hazard_res = render_visualize_scene(hazard_ctx.ctx, model, {
    chart_type: "hazard",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.ok(hazard_res.editable_rects);
  assert.equal(hazard_res.editable_rects.result_item_unit, undefined);
  assert.deepEqual(Object.keys(hazard_res.editable_rects).sort(), [
    "note",
    "result_item_name",
    "subtitle",
    "target",
    "title",
  ]);

  const summary_start = create_mock_canvas_context();
  const summary_end = create_mock_canvas_context();
  render_visualize_scene(summary_start.ctx, model, {
    chart_type: "summary",
    elapsed_ms: 0,
  });
  render_visualize_scene(summary_end.ctx, model, {
    chart_type: "summary",
    elapsed_ms: ANIMATION_TOTAL_MS,
  });
  assert.deepEqual(summary_start.texts, summary_end.texts);

  const preview_ctx = create_mock_canvas_context();
  const preview_markers = render_chart_preview(preview_ctx.ctx, model, {
    chart_type: "summary",
    elapsed_ms: 0,
  });
  assert.equal(preview_markers.length, 8);
});
