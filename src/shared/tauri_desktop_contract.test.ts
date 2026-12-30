import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { prepare_curve_data } from "../visualize/data/curve_model";
import {
  DEFAULT_DISPLAY_THEME,
  DISPLAY_CONFIG_JSON_BYTE_LIMIT,
  DISPLAY_CONFIG_MAX_BIN_WIDTH,
  DISPLAY_CONFIG_VERSION,
  MAX_RUNS,
  SIMULATION_EVENT_NAME,
  validateDisplayConfig,
  validateSimulationCommandRequest,
  type ConfigRepositoryState,
  type DesktopArgs,
  type DesktopError,
  type DesktopEvents,
  type DesktopResponse,
  type DisplayTheme,
  type ResultCandidateSession,
  type SimulationTaskEvent,
  type SimulationTaskSnapshot,
} from "./tauri_desktop_contract";
import { clone_display_config } from "../visualize/types/display_config";

const fixtures = resolve(
  __dirname,
  "../../crates/gachasimulate-desktop-contract/fixtures",
);

function fixture<T = unknown>(filename: string): T {
  return JSON.parse(readFileSync(resolve(fixtures, filename), "utf8")) as T;
}

test("shared repository, simulation event, and error fixtures round-trip with TS contract types", () => {
  const repo: DesktopResponse<"get_config_repository_state"> =
    fixture<ConfigRepositoryState>("config-repository-state.json");
  assert.deepEqual(JSON.parse(JSON.stringify(repo)), repo);
  assert.equal(repo.official[0].id, repo.localConfigs[0].id);
  assert.equal(repo.official[0].status, "installed");
  assert.equal(repo.localConfigs[0].source, "local");
  assert.equal(repo.official[1].status, "updateAvailable");

  const events = fixture<{
    cancelRace: {
      beforeCancel: SimulationTaskEvent[];
      lateEvents: SimulationTaskEvent[];
      cancellationEvents: SimulationTaskEvent[];
    };
    pageSwitch: {
      newTaskStart: SimulationTaskEvent;
      snapshot: SimulationTaskSnapshot;
      deliveries: { event: SimulationTaskEvent; applied: boolean }[];
    };
  }>("simulation-events.json");
  assert.deepEqual(JSON.parse(JSON.stringify(events)), events);
  const sampleEvent: DesktopEvents[typeof SIMULATION_EVENT_NAME] =
    events.cancelRace.beforeCancel[0];
  assert.equal(sampleEvent.taskId, sampleEvent.snapshot.taskId);
  assert.equal(sampleEvent.seq, sampleEvent.snapshot.seq);

  const error = fixture<DesktopError>("desktop-error.json");
  assert.deepEqual(JSON.parse(JSON.stringify(error)), error);
  assert.equal(error.code, "simulation");
});

test("start request validates user-input limits and safe filenames", () => {
  const sample = fixture("simulation-request.json");
  const args: DesktopArgs<"start_simulation"> = {
    request: validateSimulationCommandRequest(sample, 2),
  };
  assert.deepEqual(args.request, sample);
  for (const invalid of [
    { configSource: "remote" },
    { configId: "../example" },
    { termination: "../termination.yaml" },
    { resultItem: "draw-count" },
    { totalRuns: 0 },
    { totalRuns: MAX_RUNS + 1 },
    { seed: Number.MAX_SAFE_INTEGER + 1 },
    { threads: 0 },
    { threads: 257 },
    { path: "C:\\example" },
  ]) {
    assert.throws(() =>
      validateSimulationCommandRequest({ ...args.request, ...invalid }, 512),
    );
  }
  assert.throws(() => validateSimulationCommandRequest(sample, 1));
  validateSimulationCommandRequest(
    { ...args.request, totalRuns: MAX_RUNS, threads: 256 },
    512,
  );
});

test("result candidate and display save fixtures preserve BigInt totals and enforce v3 / 16 MiB save rules", () => {
  const default_theme: DisplayTheme = DEFAULT_DISPLAY_THEME;
  assert.equal(default_theme, "dark");
  const select_args_default: DesktopArgs<"select_gsr_result"> = undefined;
  const select_args_light: DesktopArgs<"select_gsr_result"> = {
    defaultTheme: "light",
  };
  const open_sim_args_dark: DesktopArgs<"open_simulation_result"> = {
    defaultTheme: "dark",
  };
  assert.equal(select_args_default, undefined);
  assert.equal(select_args_light.defaultTheme, "light");
  assert.equal(open_sim_args_dark.defaultTheme, "dark");

  const candidate: DesktopResponse<"open_simulation_result"> =
    fixture<ResultCandidateSession>("result-candidate-large-total.json");
  assert.deepEqual(JSON.parse(JSON.stringify(candidate)), candidate);
  assert.equal(candidate.fields.theme, "dark");
  assert.equal(candidate.display.theme, "dark");
  const prepared = prepare_curve_data(candidate.analysis);
  assert.equal(prepared.total_result, 9007199254740993n);
  assert.equal(prepared.total_result_text, "9007199254740993");

  const confirm: DesktopArgs<"confirm_result_session"> = {
    request: { sessionId: candidate.sessionId },
  };
  const request = fixture<DesktopArgs<"save_result_fields">["request"]>(
    "save-result-fields-request.json",
  );
  const saved = fixture<DesktopResponse<"save_result_fields">>(
    "saved-result-fields.json",
  );
  assert.equal(request.sessionId, confirm.request.sessionId);
  assert.equal(saved.sessionId, request.sessionId);
  assert.deepEqual(validateDisplayConfig(saved.display), {
    display_version: DISPLAY_CONFIG_VERSION,
    ...request.fields,
  });

  const display = clone_display_config(candidate.display);
  for (const theme of ["dark", "light"] as const) {
    const themed = { ...clone_display_config(display), theme };
    assert.deepEqual(validateDisplayConfig(themed), themed);
  }
  const missing_theme = {
    ...(clone_display_config(display) as unknown as Record<string, unknown>),
  };
  delete missing_theme.theme;
  assert.throws(() => validateDisplayConfig(missing_theme));
  for (const bad_theme of ["system", "DARK", "", null, 1]) {
    assert.throws(() =>
      validateDisplayConfig({
        ...clone_display_config(display),
        theme: bad_theme,
      }),
    );
  }
  assert.throws(() =>
    validateDisplayConfig({
      ...clone_display_config(display),
      display_version: 1,
    }),
  );
  assert.throws(() =>
    validateDisplayConfig({
      ...clone_display_config(display),
      display_version: 2,
    }),
  );
  assert.throws(() =>
    validateDisplayConfig({
      display_version: 2,
      title: display.title,
      subtitle: display.subtitle,
      target: display.target,
      result_item_name: display.result_item_name,
      result_item_unit: display.result_item_unit,
      note: "",
    }),
  );
  assert.throws(() =>
    validateDisplayConfig({
      ...clone_display_config(display),
      result_item_name: "",
    }),
  );
  assert.throws(() =>
    validateDisplayConfig({ ...clone_display_config(display), analysis: {} }),
  );
  assert.throws(() => {
    const invalid = clone_display_config(display);
    invalid.charts.pmf.bin_width = 0;
    validateDisplayConfig(invalid);
  });
  assert.throws(() => {
    const invalid = clone_display_config(display);
    invalid.charts.hazard.bin_width = DISPLAY_CONFIG_MAX_BIN_WIDTH + 1;
    validateDisplayConfig(invalid);
  });
  assert.throws(() => {
    const invalid = clone_display_config(display);
    (invalid.charts.cdf as unknown as Record<string, unknown>).x_range = "p95";
    validateDisplayConfig(invalid);
  });
  assert.throws(() => {
    const invalid = clone_display_config(display);
    (invalid.charts.cdf as unknown as Record<string, unknown>).markers = "bad";
    validateDisplayConfig(invalid);
  });

  display.charts.summary.note = "";
  const available =
    DISPLAY_CONFIG_JSON_BYTE_LIMIT - Buffer.byteLength(JSON.stringify(display));
  display.charts.summary.note =
    "字".repeat(Math.floor(available / 3)) + " ".repeat(available % 3);
  assert.equal(
    Buffer.byteLength(JSON.stringify(display)),
    DISPLAY_CONFIG_JSON_BYTE_LIMIT,
  );
  validateDisplayConfig(display);
  display.charts.summary.note += "字";
  assert.throws(() => validateDisplayConfig(display), /16 MiB/);
});
