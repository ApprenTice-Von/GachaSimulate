import assert from "node:assert/strict";
import test from "node:test";
import { validate_and_parse_analysis } from "../data/analysis";
import { validate_display_config } from "../data/validate_display_config";
import analysis_fixture from "../fixtures/example_analysis.json";
import display_fixture from "../fixtures/example_display.json";
import {
  clone_display_config,
  create_default_display_config,
  DEFAULT_DISPLAY_THEME,
  DISPLAY_CONFIG_MAX_BIN_WIDTH,
  DISPLAY_CONFIG_VERSION,
  type DisplayConfig,
} from "../types/display_config";

const valid = {
  result_item: { id: "draw_count", name: "抽数" },
  totals: { runs: "2", result: "3" },
  values: ["1", "2"],
  cumulative: [0.5, 1],
  statistic: {
    P5: "1",
    P25: "1",
    P50: "1",
    P75: "2",
    P95: "2",
    MIN: "1",
    MEAN: "1",
    MEAN_LEVEL: 0.5,
    MAX: "2",
  },
  termination_reason: [{ reason: "done", proportion: 100 }],
};

test("validates and parses Analysis without display metadata", () => {
  const parsed = validate_and_parse_analysis(valid);
  assert.deepEqual(parsed.analysis, valid);
  assert.equal(parsed.runs, 2n);
  assert.equal(parsed.total_result, 3n);
  assert.throws(() =>
    validate_and_parse_analysis({ ...valid, unexpected: true }),
  );
  assert.throws(() =>
    validate_and_parse_analysis({ ...valid, values: ["2", "1"] }),
  );
});

test("shared fixtures satisfy Analysis and DisplayConfig v3 contracts", () => {
  assert.deepEqual(
    validate_and_parse_analysis(analysis_fixture).analysis,
    analysis_fixture,
  );
  assert.deepEqual(validate_display_config(display_fixture), display_fixture);
  const default_display = create_default_display_config("抽数");
  assert.equal(default_display.theme, DEFAULT_DISPLAY_THEME);
  assert.deepEqual(validate_display_config(default_display), default_display);
  const light_display = create_default_display_config("抽数", "light");
  assert.equal(light_display.theme, "light");
  assert.deepEqual(validate_display_config(light_display), light_display);
  assert.deepEqual(clone_display_config(light_display), light_display);
});

test("DisplayConfig v3 accepts all valid enums, empty non-required strings, and boundary bin_width values", () => {
  const base = create_default_display_config("抽数");
  base.title = "";
  base.subtitle = "";
  base.target = "";
  base.result_item_unit = "";
  base.charts.summary.note = "";
  base.charts.cdf.note = "";
  base.charts.pmf.note = "";
  base.charts.hazard.note = "";

  for (const theme of ["dark", "light"] as const) {
    for (const x_range of ["all", "p995", "p99"] as const) {
      for (const markers of ["all", "key", "none"] as const) {
        for (const bin_width of [null, 1, 10, DISPLAY_CONFIG_MAX_BIN_WIDTH]) {
          const candidate = clone_display_config(base);
          candidate.theme = theme;
          candidate.charts.cdf.x_range = x_range;
          candidate.charts.cdf.markers = markers;
          candidate.charts.pmf.x_range = x_range;
          candidate.charts.pmf.bin_width = bin_width;
          candidate.charts.pmf.show_reference_lines = bin_width === null;
          candidate.charts.hazard.bin_width = bin_width;
          candidate.charts.hazard.show_confidence_band = x_range === "all";
          candidate.charts.hazard.show_low_sample_tail = markers === "none";
          assert.deepEqual(validate_display_config(candidate), candidate);
        }
      }
    }
  }
});

test("DisplayConfig v3 rejects v1, v2, legacy fields, unknown/missing fields, invalid enums, and invalid bin_width", () => {
  const valid_v3 = display_fixture as DisplayConfig;

  // Reject v1 & v2 legacy shapes and wrong display_version values
  assert.throws(() =>
    validate_display_config({
      display_version: 1,
      title: valid_v3.title,
      target: valid_v3.target,
      result_item_name: valid_v3.result_item_name,
      note: "",
      price: "旧副标题",
      unit: "旧单位",
    }),
  );
  assert.throws(() =>
    validate_display_config({
      display_version: 2,
      title: valid_v3.title,
      subtitle: valid_v3.subtitle,
      target: valid_v3.target,
      result_item_name: valid_v3.result_item_name,
      result_item_unit: valid_v3.result_item_unit,
      note: "旧说明",
    }),
  );
  for (const bad_version of [1, 2, 4, 3.5, "3", null, undefined]) {
    assert.throws(() =>
      validate_display_config({
        ...clone_display_config(valid_v3),
        display_version: bad_version,
      }),
    );
  }
  assert.equal(valid_v3.display_version, DISPLAY_CONFIG_VERSION);

  // Reject empty result_item_name and non-string top-level fields
  assert.throws(
    () =>
      validate_display_config({
        ...clone_display_config(valid_v3),
        result_item_name: "",
      }),
    /result_item_name/,
  );
  assert.throws(() => validate_display_config(null));
  assert.throws(() => validate_display_config([]));

  // Reject unknown fields at every nesting level
  assert.throws(() =>
    validate_display_config({
      ...clone_display_config(valid_v3),
      note: "legacy",
    }),
  );
  assert.throws(() =>
    validate_display_config({
      ...clone_display_config(valid_v3),
      charts: {
        ...clone_display_config(valid_v3).charts,
        extra: {},
      },
    }),
  );
  assert.throws(() =>
    validate_display_config({
      ...clone_display_config(valid_v3),
      charts: {
        ...clone_display_config(valid_v3).charts,
        summary: { note: "", extra: true },
      },
    }),
  );
  assert.throws(() =>
    validate_display_config({
      ...clone_display_config(valid_v3),
      charts: {
        ...clone_display_config(valid_v3).charts,
        cdf: { ...valid_v3.charts.cdf, bin_width: null },
      },
    }),
  );
  assert.throws(() =>
    validate_display_config({
      ...clone_display_config(valid_v3),
      charts: {
        ...clone_display_config(valid_v3).charts,
        pmf: { ...valid_v3.charts.pmf, markers: "all" },
      },
    }),
  );
  assert.throws(() =>
    validate_display_config({
      ...clone_display_config(valid_v3),
      charts: {
        ...clone_display_config(valid_v3).charts,
        hazard: { ...valid_v3.charts.hazard, x_range: "all" },
      },
    }),
  );

  // Reject missing required fields (including missing bin_width / missing chart section)
  const without_charts = {
    ...(clone_display_config(valid_v3) as unknown as Record<string, unknown>),
  };
  delete without_charts.charts;
  assert.throws(() => validate_display_config(without_charts));

  const without_theme = {
    ...(clone_display_config(valid_v3) as unknown as Record<string, unknown>),
  };
  delete without_theme.theme;
  assert.throws(() => validate_display_config(without_theme));

  for (const bad_theme of [
    "system",
    "DARK",
    "LIGHT",
    "",
    null,
    undefined,
    0,
    1,
    true,
    {},
  ]) {
    assert.throws(
      () =>
        validate_display_config({
          ...clone_display_config(valid_v3),
          theme: bad_theme,
        }),
      /theme/,
    );
  }

  const without_pmf_bw = clone_display_config(valid_v3);
  delete (without_pmf_bw.charts.pmf as unknown as Record<string, unknown>)
    .bin_width;
  assert.throws(() => validate_display_config(without_pmf_bw));

  const without_hazard = clone_display_config(valid_v3);
  delete (without_hazard.charts as unknown as Record<string, unknown>).hazard;
  assert.throws(() => validate_display_config(without_hazard));

  // Reject invalid enums
  for (const bad_enum of ["p95", "ALL", "", null, 99]) {
    assert.throws(() =>
      validate_display_config({
        ...clone_display_config(valid_v3),
        charts: {
          ...clone_display_config(valid_v3).charts,
          cdf: { ...valid_v3.charts.cdf, x_range: bad_enum },
        },
      }),
    );
    assert.throws(() =>
      validate_display_config({
        ...clone_display_config(valid_v3),
        charts: {
          ...clone_display_config(valid_v3).charts,
          cdf: { ...valid_v3.charts.cdf, markers: bad_enum },
        },
      }),
    );
    assert.throws(() =>
      validate_display_config({
        ...clone_display_config(valid_v3),
        charts: {
          ...clone_display_config(valid_v3).charts,
          pmf: { ...valid_v3.charts.pmf, x_range: bad_enum },
        },
      }),
    );
  }

  // Reject invalid bin_width values
  for (const bad_bin_width of [
    0,
    -1,
    -50,
    0.5,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    "10",
    true,
    undefined,
    {},
  ]) {
    assert.throws(() =>
      validate_display_config({
        ...clone_display_config(valid_v3),
        charts: {
          ...clone_display_config(valid_v3).charts,
          pmf: { ...valid_v3.charts.pmf, bin_width: bad_bin_width },
        },
      }),
    );
    assert.throws(() =>
      validate_display_config({
        ...clone_display_config(valid_v3),
        charts: {
          ...clone_display_config(valid_v3).charts,
          hazard: { ...valid_v3.charts.hazard, bin_width: bad_bin_width },
        },
      }),
    );
  }

  // Reject non-boolean flags
  for (const bad_bool of [1, 0, "true", null, undefined]) {
    assert.throws(() =>
      validate_display_config({
        ...clone_display_config(valid_v3),
        charts: {
          ...clone_display_config(valid_v3).charts,
          pmf: { ...valid_v3.charts.pmf, show_reference_lines: bad_bool },
        },
      }),
    );
    assert.throws(() =>
      validate_display_config({
        ...clone_display_config(valid_v3),
        charts: {
          ...clone_display_config(valid_v3).charts,
          hazard: { ...valid_v3.charts.hazard, show_confidence_band: bad_bool },
        },
      }),
    );
    assert.throws(() =>
      validate_display_config({
        ...clone_display_config(valid_v3),
        charts: {
          ...clone_display_config(valid_v3).charts,
          hazard: { ...valid_v3.charts.hazard, show_low_sample_tail: bad_bool },
        },
      }),
    );
  }
});
