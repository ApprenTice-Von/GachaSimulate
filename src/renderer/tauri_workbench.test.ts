import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  DESKTOP_GSR_DRAG_EVENT_NAME,
  DESKTOP_OPEN_GSR_EVENT_NAME,
  DISPLAY_CONFIG_JSON_BYTE_LIMIT,
  DISPLAY_CONFIG_MAX_BIN_WIDTH,
  DISPLAY_CONFIG_VERSION,
  SIMULATION_EVENT_NAME,
  type DesktopCommand,
  type DesktopGsrDragState,
  type DisplayConfig,
  type DisplayTheme,
  type ResultCandidateSession,
  type SimulationCommandRequest,
  type SimulationTaskEvent,
  type SimulationTaskSnapshot,
} from "../shared/tauri_desktop_contract";
import { EXPORT_EVENT_NAME } from "../shared/tauri_export_contract";
import {
  clone_chart_display_configs,
  create_default_display_config,
} from "../visualize/types/display_config";
import {
  DesktopCommandError,
  createTauriDesktopClient,
  type TauriTransport,
} from "./desktop_client";
import { TauriSimulationController } from "./tauri_simulation_controller";
import {
  count_dirty_display_fields,
  display_fields_equal,
  TauriResultSessionController,
} from "./tauri_result_session_controller";
import { resolve_workbench_theme, watch_theme } from "./theme";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) {
      return { format: "commonjs", source: "", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const CONTRACT_FIXTURES = resolve(
  __dirname,
  "../../crates/gachasimulate-desktop-contract/fixtures",
);

function load_fixture<T>(name: string): T {
  return JSON.parse(
    readFileSync(resolve(CONTRACT_FIXTURES, name), "utf8"),
  ) as T;
}

function create_mock_transport(
  handlers: Partial<
    Record<DesktopCommand, (args?: Record<string, unknown>) => unknown>
  >,
) {
  const calls: Array<{
    command: DesktopCommand;
    args?: Record<string, unknown>;
  }> = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();

  const transport: TauriTransport = {
    async invoke<T>(command: DesktopCommand, args?: Record<string, unknown>) {
      calls.push({ command, args });
      const handler = handlers[command];
      if (!handler) throw { code: "notImplemented", message: command };
      return (await handler(args)) as T;
    },
    async listen<T>(event: string, handler: (payload: T) => void) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      const wrapped = handler as (payload: unknown) => void;
      set.add(wrapped);
      return () => {
        set?.delete(wrapped);
      };
    },
  };

  return {
    transport,
    calls,
    emit(event: string, payload: unknown) {
      for (const listener of listeners.get(event) ?? []) {
        listener(payload);
      }
    },
  };
}

function make_display_config(
  result_item_name: string,
  fields?: Partial<ResultCandidateSession["fields"]>,
): DisplayConfig {
  const base = create_default_display_config(result_item_name);
  return {
    ...base,
    ...fields,
    display_version: DISPLAY_CONFIG_VERSION,
    charts: clone_chart_display_configs(fields?.charts ?? base.charts),
  };
}

const SAMPLE_REQUEST: SimulationCommandRequest = {
  configSource: "local",
  configId: "example",
  termination: "termination.yaml",
  resultItem: "score",
  totalRuns: 2,
  seed: 123,
  threads: 2,
};

test("TauriDesktopClient maps commands to named Tauri arguments and normalizes DesktopError", async () => {
  const repoState = load_fixture("config-repository-state.json");
  const candidate = load_fixture<ResultCandidateSession>(
    "result-candidate-large-total.json",
  );
  const mock = create_mock_transport({
    list_configs: () => [],
    get_config_repository_state: () => repoState,
    refresh_config_repository: () => repoState,
    install_config: () => repoState,
    get_logical_cpu_count: () => 8,
    open_app_link: () => undefined,
    open_simulation_result: () => candidate,
    confirm_result_session: () => ({
      confirmed: true,
      activeSessionId: candidate.sessionId,
    }),
    uninstall_config: () => {
      throw { code: "conflict", message: "simulation is active" };
    },
  });
  const client = createTauriDesktopClient(mock.transport);

  assert.deepEqual(await client.listConfigs(), []);
  assert.equal(await client.getLogicalCpuCount(), 8);
  await client.refreshConfigRepository(true);
  await client.installConfig("example");
  await client.openAppLink("project");
  const opened = await client.openSimulationResult();
  assert.equal(opened.analysis.totals.result, "9007199254740993");

  assert.deepEqual(mock.calls[2], {
    command: "refresh_config_repository",
    args: { force: true },
  });
  assert.deepEqual(mock.calls[3], {
    command: "install_config",
    args: { id: "example" },
  });
  assert.deepEqual(mock.calls[4], {
    command: "open_app_link",
    args: { link: "project" },
  });

  await assert.rejects(
    () => client.uninstallConfig("example"),
    (error: unknown) =>
      error instanceof DesktopCommandError &&
      error.code === "conflict" &&
      error.message === "simulation is active",
  );
});

test("TauriSimulationController freezes readings on cancel and suppresses late completion", async () => {
  const events = load_fixture<{
    cancelRace: {
      beforeCancel: SimulationTaskEvent[];
      lateEvents: SimulationTaskEvent[];
      cancellationEvents: SimulationTaskEvent[];
    };
  }>("simulation-events.json");

  let resolveCancel!: (snapshot: SimulationTaskSnapshot) => void;
  const idle: SimulationTaskSnapshot = {
    taskId: null,
    seq: 0,
    status: "idle",
    stage: null,
    completedRuns: 0,
    totalRuns: 0,
    totalResult: null,
    resultFilename: null,
    message: null,
  };

  const mock = create_mock_transport({
    get_simulation_state: () => idle,
    start_simulation: () => events.cancelRace.beforeCancel[0].snapshot,
    cancel_simulation: () =>
      new Promise<SimulationTaskSnapshot>((resolvePromise) => {
        resolveCancel = resolvePromise;
      }),
  });
  const controller = new TauriSimulationController(
    createTauriDesktopClient(mock.transport),
  );
  await controller.connect();

  assert.equal(await controller.start(SAMPLE_REQUEST, 8), true);
  mock.emit(SIMULATION_EVENT_NAME, events.cancelRace.beforeCancel[1]);
  mock.emit(SIMULATION_EVENT_NAME, events.cancelRace.beforeCancel[2]);
  assert.equal(controller.get_snapshot().snapshot.completedRuns, 1);

  const cancelPromise = controller.cancel();
  assert.equal(controller.get_snapshot().cancellingLocally, true);

  // Late progress and late completion arrive simultaneously with cancel.
  mock.emit(SIMULATION_EVENT_NAME, events.cancelRace.lateEvents[0]);
  mock.emit(SIMULATION_EVENT_NAME, events.cancelRace.lateEvents[1]);
  assert.equal(controller.get_snapshot().snapshot.completedRuns, 1);
  assert.equal(controller.get_snapshot().snapshot.status, "running");

  // Host accepts cancellation; late completion must stay suppressed.
  resolveCancel(events.cancelRace.cancellationEvents[0].snapshot);
  await cancelPromise;
  assert.equal(controller.get_snapshot().cancellingLocally, false);
  assert.equal(controller.get_snapshot().snapshot.status, "cancelling");
  assert.equal(controller.get_snapshot().snapshot.completedRuns, 1);

  // Worker finishes cancellation -> cancelled.
  mock.emit(SIMULATION_EVENT_NAME, events.cancelRace.cancellationEvents[1]);
  assert.equal(controller.get_snapshot().snapshot.status, "cancelled");
  assert.equal(controller.get_snapshot().snapshot.completedRuns, 1);
  controller.disconnect();
});

test("TauriSimulationController ignores stale previous-task progress after remount", async () => {
  const events = load_fixture<{
    pageSwitch: {
      snapshot: SimulationTaskSnapshot;
      deliveries: Array<{ event: SimulationTaskEvent; applied: boolean }>;
    };
  }>("simulation-events.json");

  const mock = create_mock_transport({
    get_simulation_state: () => events.pageSwitch.snapshot,
  });
  const controller = new TauriSimulationController(
    createTauriDesktopClient(mock.transport),
  );
  await controller.connect();

  assert.equal(controller.get_snapshot().snapshot.taskId, 42);
  for (const delivery of events.pageSwitch.deliveries) {
    mock.emit(SIMULATION_EVENT_NAME, delivery.event);
  }
  const final = controller.get_snapshot().snapshot;
  assert.equal(final.taskId, 42);
  assert.equal(final.status, "completed");
  assert.equal(final.totalResult, "9007199254740993");
  controller.disconnect();
});

test("TauriSimulationController recovers to failed outcome when cancel fails or cleanup retries", async () => {
  const events = load_fixture<{
    cancelRace: { beforeCancel: SimulationTaskEvent[] };
  }>("simulation-events.json");
  const running = events.cancelRace.beforeCancel[2].snapshot;
  const failed: SimulationTaskSnapshot = {
    ...running,
    seq: 4,
    status: "failed",
    message: "disk full",
  };
  let stateCalls = 0;
  const mock = create_mock_transport({
    get_simulation_state: () => {
      stateCalls += 1;
      return stateCalls === 1 ? running : failed;
    },
    cancel_simulation: () => {
      throw { code: "conflict", message: "task already failed" };
    },
  });
  const controller = new TauriSimulationController(
    createTauriDesktopClient(mock.transport),
  );
  await controller.connect();
  await controller.cancel();
  assert.equal(controller.get_snapshot().snapshot.status, "failed");
  assert.equal(controller.get_snapshot().error, "disk full");
  controller.disconnect();
});

test("TauriSimulationController restores cancellation after double failure, supports Strict Mode reconnect, keeps cancellingLocally across refresh, and guards in-flight start", async () => {
  const events = load_fixture<{
    cancelRace: {
      beforeCancel: SimulationTaskEvent[];
      cancellationEvents: SimulationTaskEvent[];
    };
  }>("simulation-events.json");
  const running = events.cancelRace.beforeCancel[2].snapshot;

  let failState = false;
  let cancelCalls = 0;
  let resolveCancel!: (snapshot: SimulationTaskSnapshot) => void;
  let resolveStart!: (snapshot: SimulationTaskSnapshot) => void;
  let startCalls = 0;

  const mock = create_mock_transport({
    get_simulation_state: () => {
      if (failState) throw { code: "io", message: "ipc lost" };
      return running;
    },
    start_simulation: () => {
      startCalls += 1;
      return new Promise<SimulationTaskSnapshot>((r) => {
        resolveStart = r;
      });
    },
    cancel_simulation: () => {
      cancelCalls += 1;
      if (cancelCalls === 1)
        throw { code: "io", message: "cancel transport error" };
      return new Promise<SimulationTaskSnapshot>((r) => {
        resolveCancel = r;
      });
    },
  });
  const controller = new TauriSimulationController(
    createTauriDesktopClient(mock.transport),
  );

  // Strict Mode double-mount: connect -> disconnect -> connect still receives events.
  await controller.connect();
  controller.disconnect();
  await controller.connect();
  assert.equal(controller.get_snapshot().snapshot.taskId, 41);

  // Double failure on cancel + fallback state read must unlock retryable cancel.
  failState = true;
  await controller.cancel();
  assert.equal(cancelCalls, 1);
  assert.equal(controller.get_snapshot().cancellingLocally, false);
  assert.match(controller.get_snapshot().error ?? "", /cancel transport error/);

  // Second cancel succeeds; pre-cancel refresh_from_host must keep cancellingLocally true.
  failState = false;
  const secondCancel = controller.cancel();
  assert.equal(cancelCalls, 2);
  assert.equal(controller.get_snapshot().cancellingLocally, true);
  await controller.refresh_from_host();
  assert.equal(controller.get_snapshot().cancellingLocally, true);

  resolveCancel(events.cancelRace.cancellationEvents[0].snapshot);
  await secondCancel;
  assert.equal(controller.get_snapshot().cancellingLocally, false);
  assert.equal(controller.get_snapshot().snapshot.status, "cancelling");

  // Re-entrant start while first start is pending sends only one invoke, and
  // a new-task event arriving before the start reply unlocks cancellation immediately.
  const startController = new TauriSimulationController(
    createTauriDesktopClient(mock.transport),
  );
  await startController.connect();
  const firstStart = startController.start(SAMPLE_REQUEST, 8);
  assert.equal(startController.get_snapshot().startingLocally, true);
  assert.equal(await startController.start(SAMPLE_REQUEST, 8), false);
  assert.equal(startCalls, 1);
  // New task 42 starts before the start_simulation RPC returns.
  mock.emit(SIMULATION_EVENT_NAME, {
    taskId: 42,
    seq: 9,
    snapshot: { ...running, taskId: 42, seq: 9, status: "running" },
  });
  assert.equal(startController.get_snapshot().startingLocally, false);
  assert.equal(startController.get_snapshot().snapshot.taskId, 42);
  resolveStart({ ...running, taskId: 42, seq: 9, status: "running" });
  assert.equal(await firstStart, true);

  // Failed event subscription surfaces error and retries before starting a run.
  let listenAttempts = 0;
  let startedAfterReconnect = false;
  const flakyTransport: TauriTransport = {
    async invoke<T>(command: DesktopCommand) {
      if (command === "get_simulation_state") return running as T;
      if (command === "start_simulation") {
        startedAfterReconnect = true;
        return events.cancelRace.beforeCancel[0].snapshot as T;
      }
      throw { code: "notImplemented", message: command };
    },
    async listen() {
      listenAttempts += 1;
      if (listenAttempts === 1) {
        throw { code: "internal", message: "event bus unavailable" };
      }
      return () => undefined;
    },
  };
  const flakyController = new TauriSimulationController(
    createTauriDesktopClient(flakyTransport),
  );
  await assert.rejects(
    () => flakyController.connect(),
    /event bus unavailable/,
  );
  assert.equal(flakyController.get_snapshot().eventsConnected, false);
  assert.match(
    flakyController.get_snapshot().error ?? "",
    /event bus unavailable/,
  );
  assert.equal(await flakyController.start(SAMPLE_REQUEST, 8), true);
  assert.equal(listenAttempts, 2);
  assert.equal(startedAfterReconnect, true);
  assert.equal(flakyController.get_snapshot().eventsConnected, true);

  controller.disconnect();
  startController.disconnect();
  flakyController.disconnect();
});

test("TauriSimulationController preserves pending cancel across late start reply, replays deferred reconnect completion, and locks concurrent starts during listener setup", async () => {
  const events = load_fixture<{
    cancelRace: { beforeCancel: SimulationTaskEvent[] };
  }>("simulation-events.json");
  const idle: SimulationTaskSnapshot = {
    taskId: null,
    seq: 0,
    status: "idle",
    stage: null,
    completedRuns: 0,
    totalRuns: 0,
    totalResult: null,
    resultFilename: null,
    message: null,
  };
  const running = events.cancelRace.beforeCancel[1].snapshot;

  // 1. Late start_simulation reply must not hide an in-flight cancel request.
  let resolveLateStart!: (snapshot: SimulationTaskSnapshot) => void;
  let resolveLateCancel!: (snapshot: SimulationTaskSnapshot) => void;
  const lateMock = create_mock_transport({
    get_simulation_state: () => idle,
    start_simulation: () =>
      new Promise<SimulationTaskSnapshot>((r) => {
        resolveLateStart = r;
      }),
    cancel_simulation: () =>
      new Promise<SimulationTaskSnapshot>((r) => {
        resolveLateCancel = r;
      }),
  });
  const lateCtrl = new TauriSimulationController(
    createTauriDesktopClient(lateMock.transport),
  );
  await lateCtrl.connect();
  const startPromise = lateCtrl.start(SAMPLE_REQUEST, 8);
  await Promise.resolve();
  lateMock.emit(SIMULATION_EVENT_NAME, {
    taskId: running.taskId!,
    seq: running.seq,
    snapshot: running,
  });
  const cancelPromise = lateCtrl.cancel();
  assert.equal(lateCtrl.get_snapshot().cancellingLocally, true);
  // Start reply arrives before cancel reply -> cancellingLocally must stay true!
  resolveLateStart(running);
  await startPromise;
  assert.equal(lateCtrl.get_snapshot().cancellingLocally, true);
  resolveLateCancel({
    ...running,
    seq: running.seq + 1,
    status: "cancelled",
  });
  await cancelPromise;
  assert.equal(lateCtrl.get_snapshot().cancellingLocally, false);
  assert.equal(lateCtrl.get_snapshot().snapshot.status, "cancelled");
  lateCtrl.disconnect();

  // 2. Reconnect read returning completed during pending cancel is buffered
  // and reconciled when cancel + fallback state read both reject.
  let hostState: SimulationTaskSnapshot = running;
  let failHostReads = false;
  let rejectCancel!: (reason: unknown) => void;
  const reconMock = create_mock_transport({
    get_simulation_state: () => {
      if (failHostReads) throw { code: "io", message: "fallback read failed" };
      return hostState;
    },
    cancel_simulation: () =>
      new Promise<SimulationTaskSnapshot>((_res, rej) => {
        rejectCancel = rej;
      }),
  });
  const reconCtrl = new TauriSimulationController(
    createTauriDesktopClient(reconMock.transport),
  );
  await reconCtrl.connect();
  const reconCancel = reconCtrl.cancel();
  // Host finishes while cancel is in-flight; reconnect observes completed snapshot.
  hostState = {
    ...running,
    seq: running.seq + 1,
    status: "completed",
    stage: null,
    completedRuns: running.totalRuns,
    totalResult: "1234",
    resultFilename: "done.gsr",
  };
  await reconCtrl.refresh_from_host();
  // Still frozen while cancel is pending.
  assert.equal(reconCtrl.get_snapshot().snapshot.status, "running");
  assert.equal(reconCtrl.get_snapshot().cancellingLocally, true);
  // Cancel rejects and fallback getSimulationState fails -> buffered completed reconciles!
  failHostReads = true;
  rejectCancel({ code: "conflict", message: "task already finished" });
  await reconCancel;
  assert.equal(reconCtrl.get_snapshot().cancellingLocally, false);
  assert.equal(reconCtrl.get_snapshot().snapshot.status, "completed");
  assert.equal(reconCtrl.get_snapshot().snapshot.resultFilename, "done.gsr");
  reconCtrl.disconnect();

  // 3. Two concurrent start() calls while listener subscription is still pending
  // must only invoke start_simulation once.
  let resolveListen!: (unlisten: () => void) => void;
  let startCount = 0;
  const raceTransport: TauriTransport = {
    async invoke<T>(command: DesktopCommand) {
      if (command === "get_simulation_state") return idle as T;
      if (command === "start_simulation") {
        startCount += 1;
        return running as T;
      }
      throw { code: "notImplemented", message: command };
    },
    listen() {
      return new Promise((r) => {
        resolveListen = r;
      });
    },
  };
  const raceCtrl = new TauriSimulationController(
    createTauriDesktopClient(raceTransport),
  );
  const first = raceCtrl.start(SAMPLE_REQUEST, 8);
  const second = raceCtrl.start(SAMPLE_REQUEST, 8);
  resolveListen(() => undefined);
  assert.deepEqual(await Promise.all([first, second]), [true, false]);
  assert.equal(startCount, 1);
  raceCtrl.disconnect();
});

test("TauriSimulationController replays pre-hydration events, reconciles cancel-vs-completion races, and replays buffered terminal failures", async () => {
  const events = load_fixture<{
    cancelRace: {
      beforeCancel: SimulationTaskEvent[];
      lateEvents: SimulationTaskEvent[];
    };
    pageSwitch: {
      deliveries: Array<{ event: SimulationTaskEvent; applied: boolean }>;
    };
  }>("simulation-events.json");

  // 1. Pre-hydration task 42 completion event replays over a stale task 41 snapshot.
  let resolveHydrate!: (snapshot: SimulationTaskSnapshot) => void;
  let signalHydrateStarted!: () => void;
  const hydrateStarted = new Promise<void>((r) => {
    signalHydrateStarted = r;
  });
  const staleTask41 = events.cancelRace.lateEvents.at(-1)!.snapshot;
  const task42Done = events.pageSwitch.deliveries.at(-1)!.event;
  const hydrateMock = create_mock_transport({
    get_simulation_state: () => {
      signalHydrateStarted();
      return new Promise<SimulationTaskSnapshot>((r) => {
        resolveHydrate = r;
      });
    },
  });
  const hydrateCtrl = new TauriSimulationController(
    createTauriDesktopClient(hydrateMock.transport),
  );
  const connectPromise = hydrateCtrl.connect();
  await hydrateStarted;
  hydrateMock.emit(SIMULATION_EVENT_NAME, task42Done);
  assert.equal(hydrateCtrl.get_snapshot().snapshot.status, "idle");
  resolveHydrate(staleTask41);
  await connectPromise;
  assert.deepEqual(hydrateCtrl.get_snapshot().snapshot, task42Done.snapshot);
  hydrateCtrl.disconnect();

  // 2. Cancel rejected after host completion reconciles to the committed result
  // even when recovery getSimulationState returns an older running snapshot.
  const running = events.cancelRace.beforeCancel[2].snapshot;
  const lateRunning = events.cancelRace.lateEvents[0].snapshot;
  const completedEvent = events.cancelRace.lateEvents[1];
  let stateReads = 0;
  let rejectCancel!: (reason: unknown) => void;
  const recoveryMock = create_mock_transport({
    get_simulation_state: () => {
      stateReads += 1;
      return stateReads === 1 ? running : lateRunning;
    },
    cancel_simulation: () =>
      new Promise<SimulationTaskSnapshot>((_res, rej) => {
        rejectCancel = rej;
      }),
  });
  const recoveryCtrl = new TauriSimulationController(
    createTauriDesktopClient(recoveryMock.transport),
  );
  await recoveryCtrl.connect();
  const cancelAttempt = recoveryCtrl.cancel();
  recoveryMock.emit(SIMULATION_EVENT_NAME, completedEvent);
  assert.equal(recoveryCtrl.get_snapshot().snapshot.status, "running");
  rejectCancel({ code: "conflict", message: "already finished" });
  await cancelAttempt;
  assert.equal(recoveryCtrl.get_snapshot().snapshot.status, "completed");
  assert.equal(recoveryCtrl.get_snapshot().snapshot.seq, completedEvent.seq);
  assert.equal(
    recoveryCtrl.get_snapshot().snapshot.totalResult,
    "9007199254740993",
  );
  recoveryCtrl.disconnect();

  // 3. Terminal failure event arriving before cancel acceptance replays after
  // either the cancel RPC reply or an earlier cancelling event, preserving frozen readings.
  const failureMessage = "Disk full while writing GSR chunk";
  const retryAccepted: SimulationTaskSnapshot = {
    ...running,
    seq: 10,
    status: "cancelling",
    message: null,
  };
  const failedAfterCleanup: SimulationTaskEvent = {
    taskId: 41,
    seq: 11,
    snapshot: {
      ...retryAccepted,
      seq: 11,
      status: "failed",
      completedRuns: 2,
      message: failureMessage,
    },
  };

  let resolveRpcCancel!: (snapshot: SimulationTaskSnapshot) => void;
  const rpcMock = create_mock_transport({
    get_simulation_state: () => running,
    cancel_simulation: () =>
      new Promise<SimulationTaskSnapshot>((r) => {
        resolveRpcCancel = r;
      }),
  });
  const rpcCtrl = new TauriSimulationController(
    createTauriDesktopClient(rpcMock.transport),
  );
  await rpcCtrl.connect();
  const rpcCancel = rpcCtrl.cancel();
  rpcMock.emit(SIMULATION_EVENT_NAME, failedAfterCleanup);
  assert.equal(rpcCtrl.get_snapshot().snapshot.status, "running");
  resolveRpcCancel(retryAccepted);
  await rpcCancel;
  assert.equal(rpcCtrl.get_snapshot().snapshot.status, "failed");
  assert.equal(rpcCtrl.get_snapshot().snapshot.seq, 11);
  assert.equal(rpcCtrl.get_snapshot().snapshot.completedRuns, 1);
  assert.equal(rpcCtrl.get_snapshot().snapshot.message, failureMessage);
  rpcCtrl.disconnect();

  let resolveEventCancel!: (snapshot: SimulationTaskSnapshot) => void;
  const eventMock = create_mock_transport({
    get_simulation_state: () => running,
    cancel_simulation: () =>
      new Promise<SimulationTaskSnapshot>((r) => {
        resolveEventCancel = r;
      }),
  });
  const eventCtrl = new TauriSimulationController(
    createTauriDesktopClient(eventMock.transport),
  );
  await eventCtrl.connect();
  const eventCancel = eventCtrl.cancel();
  eventMock.emit(SIMULATION_EVENT_NAME, failedAfterCleanup);
  eventMock.emit(SIMULATION_EVENT_NAME, {
    taskId: 41,
    seq: 10,
    snapshot: retryAccepted,
  });
  assert.equal(eventCtrl.get_snapshot().snapshot.status, "failed");
  assert.equal(eventCtrl.get_snapshot().snapshot.seq, 11);
  assert.equal(eventCtrl.get_snapshot().snapshot.completedRuns, 1);
  assert.equal(eventCtrl.get_snapshot().snapshot.message, failureMessage);
  resolveEventCancel(retryAccepted);
  await eventCancel;
  assert.equal(eventCtrl.get_snapshot().snapshot.status, "failed");
  assert.equal(eventCtrl.get_snapshot().snapshot.seq, 11);
  eventCtrl.disconnect();
});

test("TauriResultSessionController confirms valid big-integer candidates and keeps active session on failure or stale confirm", async () => {
  const largeCandidate = load_fixture<ResultCandidateSession>(
    "result-candidate-large-total.json",
  );
  const secondCandidate: ResultCandidateSession = {
    ...largeCandidate,
    sessionId: "session-43",
    filename: "second.gsr",
  };
  const badCandidate: ResultCandidateSession = {
    ...largeCandidate,
    sessionId: "session-bad",
    analysis: {
      ...largeCandidate.analysis,
      totals: { ...largeCandidate.analysis.totals, result: "not-a-number" },
    },
  };

  let nextSelect: ResultCandidateSession | null = largeCandidate;
  let confirmResponse = {
    confirmed: true,
    activeSessionId: largeCandidate.sessionId as string | null,
  };
  let saveShouldFail = false;

  const mock = create_mock_transport({
    select_gsr_result: () => nextSelect,
    confirm_result_session: () => confirmResponse,
    save_result_fields: (args) => {
      if (saveShouldFail) {
        throw { code: "io", message: "sidecar locked" };
      }
      const req = (
        args as {
          request: {
            sessionId: string;
            fields: ResultCandidateSession["fields"];
          };
        }
      ).request;
      return {
        sessionId: req.sessionId,
        display: make_display_config(req.fields.result_item_name, req.fields),
      };
    },
  });
  const client = createTauriDesktopClient(mock.transport);
  const controller = new TauriResultSessionController(client);

  // 1. Open valid 9007199254740993 candidate -> confirmed.
  assert.equal(await controller.select_result(), true);
  assert.equal(controller.get_snapshot().result?.sessionId, "session-42");
  assert.equal(
    controller.get_snapshot().model?.total_result_text,
    "9007199254740993",
  );
  assert.equal(
    controller.get_snapshot().model?.total_result_display,
    "9007199254740993",
  );

  // 2. Dialog cancel preserves active session.
  nextSelect = null;
  assert.equal(await controller.select_result(), false);
  assert.equal(controller.get_snapshot().result?.sessionId, "session-42");

  // 3. Stale confirmation preserves active session.
  nextSelect = secondCandidate;
  confirmResponse = { confirmed: false, activeSessionId: "session-42" };
  assert.equal(await controller.select_result(), false);
  assert.equal(controller.get_snapshot().result?.sessionId, "session-42");

  // 4. Malformed Analysis candidate fails before confirming and preserves active session.
  const confirmsBefore = mock.calls.filter(
    (c) => c.command === "confirm_result_session",
  ).length;
  nextSelect = badCandidate;
  confirmResponse = { confirmed: true, activeSessionId: "session-bad" };
  assert.equal(await controller.select_result(), false);
  assert.equal(controller.get_snapshot().result?.sessionId, "session-42");
  assert.equal(
    mock.calls.filter((c) => c.command === "confirm_result_session").length,
    confirmsBefore,
  );

  // 5. Explicit edit preview -> discard without save_error (no disk write) -> save failure -> retry -> discard flow.
  const savesBeforeEdit = mock.calls.filter(
    (c) => c.command === "save_result_fields",
  ).length;
  controller.change_field("title", "草稿实时预览");
  assert.equal(controller.get_snapshot().preview?.title, "草稿实时预览");
  assert.equal(
    controller.get_snapshot().model?.title,
    largeCandidate.display.title,
  );
  assert.equal(
    mock.calls.filter((c) => c.command === "save_result_fields").length,
    savesBeforeEdit,
  );
  assert.equal(await controller.discard_draft(), true);
  assert.equal(
    controller.get_snapshot().draft?.title,
    largeCandidate.fields.title,
  );
  assert.equal(
    controller.get_snapshot().preview?.title,
    largeCandidate.display.title,
  );

  saveShouldFail = true;
  controller.change_field("title", "新标题");
  await assert.rejects(() => controller.save(), /sidecar locked/);
  assert.equal(controller.get_snapshot().save_error, "sidecar locked");
  assert.equal(await controller.discard_draft(), true);
  assert.equal(controller.get_snapshot().save_error, null);
  assert.equal(
    controller.get_snapshot().draft?.title,
    largeCandidate.fields.title,
  );
});

test("TauriResultSessionController supports clearing result_item_name in edit mode and validates on save submission", async () => {
  const candidate = load_fixture<ResultCandidateSession>(
    "result-candidate-large-total.json",
  );
  const mock = create_mock_transport({
    select_gsr_result: () => candidate,
    confirm_result_session: () => ({
      confirmed: true,
      activeSessionId: candidate.sessionId,
    }),
    save_result_fields: (args) => {
      const req = (
        args as {
          request: {
            sessionId: string;
            fields: ResultCandidateSession["fields"];
          };
        }
      ).request;
      return {
        sessionId: req.sessionId,
        display: make_display_config(req.fields.result_item_name, req.fields),
      };
    },
  });
  const client = createTauriDesktopClient(mock.transport);
  const controller = new TauriResultSessionController(client);

  assert.equal(await controller.select_result(), true);
  const originalName = candidate.fields.result_item_name;

  // 1. Clearing result_item_name in edit mode updates draft & preview without throwing or desyncing.
  controller.change_field("result_item_name", "");
  assert.equal(controller.get_snapshot().draft?.result_item_name, "");
  assert.equal(controller.get_snapshot().preview?.result_item.name, "");
  assert.equal(controller.get_snapshot().model?.result_item.name, originalName);
  assert.equal(controller.get_snapshot().save_error, null);

  // 2. Saving while result_item_name is empty surfaces inline error without IPC or crashing.
  await assert.rejects(() => controller.save(), /统计物品名称不能为空/);
  assert.match(
    controller.get_snapshot().save_error ?? "",
    /统计物品名称不能为空/,
  );
  assert.equal(controller.get_snapshot().draft?.result_item_name, "");
  assert.equal(controller.get_snapshot().preview?.result_item.name, "");
  assert.equal(controller.get_snapshot().saving, false);
  assert.equal(
    mock.calls.filter((c) => c.command === "save_result_fields").length,
    0,
  );

  // 3. Re-typing result_item_name and saving succeeds and clears inline error.
  controller.change_field("result_item_name", "抽数");
  assert.equal(controller.get_snapshot().draft?.result_item_name, "抽数");
  assert.equal(controller.get_snapshot().preview?.result_item.name, "抽数");
  await controller.save();
  assert.equal(controller.get_snapshot().save_error, null);
  assert.equal(controller.get_snapshot().model?.result_item.name, "抽数");
  assert.equal(
    mock.calls.filter((c) => c.command === "save_result_fields").length,
    1,
  );

  // 4. Exceeding 16 MiB UTF-8 byte limit does not throw in change_chart_note, and fails at save submission without IPC.
  controller.change_chart_note(
    "summary",
    "a".repeat(DISPLAY_CONFIG_JSON_BYTE_LIMIT),
  );
  assert.equal(
    controller.get_snapshot().draft?.charts.summary.note.length,
    DISPLAY_CONFIG_JSON_BYTE_LIMIT,
  );
  await assert.rejects(() => controller.save(), /16 MiB/);
  assert.match(controller.get_snapshot().save_error ?? "", /16 MiB/);
  assert.equal(
    mock.calls.filter((c) => c.command === "save_result_fields").length,
    1,
  );
  assert.equal(await controller.discard_draft(), true);
  assert.equal(controller.get_snapshot().save_error, null);
});

test("TauriResultSessionController tracks deep v3 DisplayFields immutably and manages non-persistent active_chart lifecycle", async () => {
  const firstCandidate = load_fixture<ResultCandidateSession>(
    "result-candidate-large-total.json",
  );
  const secondCandidate: ResultCandidateSession = {
    ...firstCandidate,
    sessionId: "session-99",
    filename: "next.gsr",
  };

  let nextSelect: ResultCandidateSession | null = firstCandidate;
  let nextOpenSim: ResultCandidateSession = secondCandidate;
  let confirmResponse = {
    confirmed: true,
    activeSessionId: firstCandidate.sessionId as string | null,
  };
  const savedPayloads: ResultCandidateSession["fields"][] = [];

  const mock = create_mock_transport({
    select_gsr_result: () => nextSelect,
    open_simulation_result: () => nextOpenSim,
    confirm_result_session: () => confirmResponse,
    save_result_fields: (args) => {
      const req = (
        args as {
          request: {
            sessionId: string;
            fields: ResultCandidateSession["fields"];
          };
        }
      ).request;
      savedPayloads.push(req.fields);
      return {
        sessionId: req.sessionId,
        display: make_display_config(req.fields.result_item_name, req.fields),
      };
    },
  });
  const client = createTauriDesktopClient(mock.transport);
  const controller = new TauriResultSessionController(client);

  // Default active_chart before load is "summary"
  assert.equal(controller.get_snapshot().active_chart, "summary");

  assert.equal(await controller.select_result(), true);
  assert.equal(controller.get_snapshot().active_chart, "summary");

  // Switching active_chart never marks dirty and never triggers IPC
  const callsBeforeSwitch = mock.calls.length;
  controller.set_active_chart("pmf");
  assert.equal(controller.get_snapshot().active_chart, "pmf");
  assert.equal(mock.calls.length, callsBeforeSwitch);
  assert.equal(
    display_fields_equal(
      controller.get_snapshot().draft!,
      controller.get_snapshot().result!.fields,
    ),
    true,
  );

  // Nested chart config & note edits update preview immutably without mutating committed result.fields
  const committedBefore = controller.get_snapshot().result!.fields;
  controller.change_chart_config("pmf", {
    bin_width: 5,
    x_range: "p99",
    show_reference_lines: false,
  });
  controller.change_chart_note("hazard", "条件达成率自定义说明");
  const snapAfterEdit = controller.get_snapshot();
  assert.equal(
    display_fields_equal(snapAfterEdit.draft!, snapAfterEdit.result!.fields),
    false,
  );
  assert.equal(
    count_dirty_display_fields(
      snapAfterEdit.draft!,
      snapAfterEdit.result!.fields,
    ),
    4,
  );
  assert.equal(committedBefore.charts.pmf.bin_width, null);
  assert.equal(committedBefore.charts.pmf.x_range, "all");
  assert.equal(committedBefore.charts.pmf.show_reference_lines, true);
  assert.notEqual(committedBefore.charts.hazard.note, "条件达成率自定义说明");
  assert.equal(snapAfterEdit.preview?.charts.pmf.bin_width, 5);
  assert.equal(snapAfterEdit.preview?.charts.pmf.x_range, "p99");
  assert.equal(snapAfterEdit.preview?.charts.pmf.show_reference_lines, false);
  assert.equal(
    snapAfterEdit.preview?.charts.hazard.note,
    "条件达成率自定义说明",
  );
  // Committed model stays unchanged until save()
  assert.equal(snapAfterEdit.model?.charts.pmf.bin_width, null);

  // Save persists nested v3 fields and resets dirty count to 0
  await controller.save();
  assert.equal(savedPayloads.length, 1);
  assert.equal(savedPayloads[0].charts.pmf.bin_width, 5);
  assert.equal(savedPayloads[0].charts.pmf.x_range, "p99");
  assert.equal(savedPayloads[0].charts.hazard.note, "条件达成率自定义说明");
  assert.equal(
    count_dirty_display_fields(
      controller.get_snapshot().draft!,
      controller.get_snapshot().result!.fields,
    ),
    0,
  );
  assert.equal(controller.get_snapshot().model?.charts.pmf.bin_width, 5);

  // Cancelled / stale / failed candidate loads preserve active_chart ("pmf")
  nextSelect = null;
  assert.equal(await controller.select_result(), false);
  assert.equal(controller.get_snapshot().active_chart, "pmf");

  nextSelect = secondCandidate;
  confirmResponse = { confirmed: false, activeSessionId: "session-42" };
  assert.equal(await controller.select_result(), false);
  assert.equal(controller.get_snapshot().active_chart, "pmf");

  nextSelect = {
    ...secondCandidate,
    sessionId: "session-bad-analysis",
    analysis: {
      ...secondCandidate.analysis,
      totals: { ...secondCandidate.analysis.totals, runs: "invalid" },
    },
  };
  confirmResponse = {
    confirmed: true,
    activeSessionId: "session-bad-analysis",
  };
  assert.equal(await controller.select_result(), false);
  assert.equal(controller.get_snapshot().active_chart, "pmf");

  // Confirmed select_result resets active_chart to "summary"
  nextSelect = secondCandidate;
  confirmResponse = { confirmed: true, activeSessionId: "session-99" };
  assert.equal(await controller.select_result(), true);
  assert.equal(controller.get_snapshot().active_chart, "summary");

  // Confirmed open_simulation_result also resets active_chart to "summary"
  controller.set_active_chart("hazard");
  assert.equal(controller.get_snapshot().active_chart, "hazard");
  nextOpenSim = {
    ...firstCandidate,
    sessionId: "session-100",
    filename: "sim-open.gsr",
  };
  confirmResponse = { confirmed: true, activeSessionId: "session-100" };
  assert.equal(await controller.open_simulation_result(), true);
  assert.equal(controller.get_snapshot().active_chart, "summary");
});

test("TauriChartPreviewPage parses bin_width strictly and renders chart-specific controls and readings", async () => {
  const { parse_bin_width_input, TauriChartPreviewPage } =
    await import("./pages/TauriChartPreviewPage");

  assert.deepEqual(parse_bin_width_input(""), { ok: true, value: null });
  assert.deepEqual(parse_bin_width_input("   "), { ok: true, value: null });
  assert.deepEqual(parse_bin_width_input("1"), { ok: true, value: 1 });
  assert.deepEqual(parse_bin_width_input("10"), { ok: true, value: 10 });
  assert.deepEqual(
    parse_bin_width_input(String(DISPLAY_CONFIG_MAX_BIN_WIDTH)),
    { ok: true, value: DISPLAY_CONFIG_MAX_BIN_WIDTH },
  );
  assert.equal(parse_bin_width_input("0").ok, false);
  assert.equal(parse_bin_width_input("-3").ok, false);
  assert.equal(parse_bin_width_input("2.5").ok, false);
  assert.equal(parse_bin_width_input("abc").ok, false);
  assert.equal(
    parse_bin_width_input(
      (BigInt(DISPLAY_CONFIG_MAX_BIN_WIDTH) + 1n).toString(),
    ).ok,
    false,
  );

  const candidate = load_fixture<ResultCandidateSession>(
    "result-candidate-large-total.json",
  );
  const mock = create_mock_transport({
    select_gsr_result: () => candidate,
    confirm_result_session: () => ({
      confirmed: true,
      activeSessionId: candidate.sessionId,
    }),
  });
  const client = createTauriDesktopClient(mock.transport);
  const controller = new TauriResultSessionController(client);
  assert.equal(await controller.select_result(), true);
  const model = controller.get_snapshot().preview!;

  // Summary hides Chart Parameters section
  const summaryHtml = renderToStaticMarkup(
    createElement(TauriChartPreviewPage, {
      data: model,
      chart_type: "summary",
    }),
  );
  assert.match(summaryHtml, /preview-chart-summary/);
  assert.match(summaryHtml, /preview-chart-cdf/);
  assert.match(summaryHtml, /preview-chart-pmf/);
  assert.match(summaryHtml, /preview-chart-hazard/);
  assert.doesNotMatch(summaryHtml, /preview-chart-params/);
  assert.match(summaryHtml, /data-chart-type="summary"/);

  // CDF shows x_range + markers
  const cdfHtml = renderToStaticMarkup(
    createElement(TauriChartPreviewPage, {
      data: model,
      chart_type: "cdf",
    }),
  );
  assert.match(cdfHtml, /preview-chart-params/);
  assert.match(cdfHtml, /preview-cdf-xrange-p995/);
  assert.match(cdfHtml, /preview-cdf-markers-key/);
  assert.match(cdfHtml, /data-chart-type="cdf"/);

  // PMF shows bin_width presets/input + x_range + reference lines toggle + MODE/IQR readings
  const pmfHtml = renderToStaticMarkup(
    createElement(TauriChartPreviewPage, {
      data: model,
      chart_type: "pmf",
    }),
  );
  assert.match(pmfHtml, /preview-pmf-bin-preset-auto/);
  assert.match(pmfHtml, /preview-pmf-bin-input/);
  assert.match(pmfHtml, /preview-pmf-xrange-p99/);
  assert.match(pmfHtml, /preview-pmf-reference-lines/);
  assert.match(pmfHtml, /众数 \/ 峰值区间/);
  assert.match(pmfHtml, /data-chart-type="pmf"/);

  // Hazard shows bin_width + confidence band + low sample tail toggles
  const hazardHtml = renderToStaticMarkup(
    createElement(TauriChartPreviewPage, {
      data: model,
      chart_type: "hazard",
    }),
  );
  assert.match(hazardHtml, /preview-hazard-bin-input/);
  assert.match(hazardHtml, /preview-hazard-confidence-band/);
  assert.match(hazardHtml, /preview-hazard-low-sample-tail/);
  assert.match(hazardHtml, /前段基线率/);
  assert.match(hazardHtml, /data-chart-type="hazard"/);
});

test("Tauri shell exposes visualization navigation and ChartPreviewPage preserves 9007199254740993 reading", async () => {
  const candidate = load_fixture<ResultCandidateSession>(
    "result-candidate-large-total.json",
  );
  const mock = create_mock_transport({
    select_gsr_result: () => candidate,
    confirm_result_session: () => ({
      confirmed: true,
      activeSessionId: candidate.sessionId,
    }),
    open_results_directory: () => undefined,
  });
  const client = createTauriDesktopClient(mock.transport);
  const controller = new TauriResultSessionController(client);
  assert.equal(await controller.select_result(), true);

  const { TauriChartPreviewPage } =
    await import("./pages/TauriChartPreviewPage");
  const previewHtml = renderToStaticMarkup(
    createElement(TauriChartPreviewPage, {
      data: controller.get_snapshot().preview!,
      chart_type: "summary",
    }),
  );
  assert.match(previewHtml, /class="num-group"/);
  assert.match(previewHtml.replace(/<[^>]+>/g, ""), /9007199254740993/);
  assert.match(previewHtml, /图表预览/);
  assert.match(previewHtml, /cdf-preview-canvas/);

  const { TauriWorkbenchApp } = await import("./TauriWorkbenchApp");
  const shellHtml = renderToStaticMarkup(
    createElement(TauriWorkbenchApp, {
      client,
      initial_theme: "light",
    }),
  );
  assert.match(shellHtml, /运行模拟/);
  assert.match(shellHtml, /配置仓库/);
  assert.match(shellHtml, /结果可视化/);
  assert.match(shellHtml, /设置/);
  assert.match(shellHtml, /运行控制/);
});

test("TauriDesktopClient forwards wire events directly and propagates listener exceptions", async () => {
  const mock = create_mock_transport({});
  const client = createTauriDesktopClient(mock.transport);

  let simReceived = 0;
  const simError = new Error("simulation listener boom");
  await client.onSimulationEvent(() => {
    simReceived += 1;
    throw simError;
  });

  let exportReceived = 0;
  const exportError = new Error("export listener boom");
  await client.onExportEvent(() => {
    exportReceived += 1;
    throw exportError;
  });

  assert.throws(
    () =>
      mock.emit(SIMULATION_EVENT_NAME, {
        taskId: 1,
        seq: 1,
        snapshot: {
          taskId: 1,
          seq: 1,
          status: "starting",
          stage: "loadingConfig",
          completedRuns: 0,
          totalRuns: 10,
          totalResult: null,
          resultFilename: null,
          message: null,
        },
      }),
    (err) => err === simError,
  );
  assert.equal(simReceived, 1);

  assert.throws(
    () =>
      mock.emit(EXPORT_EVENT_NAME, {
        type: "cancelling",
        taskId: "task-1",
      }),
    (err) => err === exportError,
  );
  assert.equal(exportReceived, 1);
});

test("resolve_workbench_theme handles explicit themes, missing window/matchMedia, and watch_theme system changes", () => {
  assert.equal(resolve_workbench_theme("light"), "light");
  assert.equal(resolve_workbench_theme("dark"), "dark");

  const g = globalThis as Record<string, unknown>;
  const prev_window = g.window;
  const prev_document = g.document;
  try {
    // Missing window -> system cleanly falls back to "light"
    delete g.window;
    assert.equal(resolve_workbench_theme("system"), "light");

    // window without matchMedia -> system cleanly falls back to "light"
    g.window = {};
    assert.equal(resolve_workbench_theme("system"), "light");

    // window.matchMedia dark -> light live updates via watch_theme
    let matches = true;
    const change_listeners = new Set<() => void>();
    const body_dataset: Record<string, string> = {};
    g.document = { body: { dataset: body_dataset } };
    g.window = {
      matchMedia: () => ({
        get matches() {
          return matches;
        },
        addEventListener(event: string, listener: () => void) {
          if (event === "change") change_listeners.add(listener);
        },
        removeEventListener(event: string, listener: () => void) {
          if (event === "change") change_listeners.delete(listener);
        },
      }),
    };

    assert.equal(resolve_workbench_theme("system"), "dark");
    const observed: DisplayTheme[] = [];
    const stop = watch_theme("system", (resolved) => observed.push(resolved));
    assert.deepEqual(observed, ["dark"]);
    assert.equal(body_dataset.workbenchTheme, "dark");
    assert.equal(change_listeners.size, 1);

    matches = false;
    for (const listener of change_listeners) listener();
    assert.deepEqual(observed, ["dark", "light"]);
    assert.equal(body_dataset.workbenchTheme, "light");

    stop?.();
    assert.equal(change_listeners.size, 0);
  } finally {
    if (prev_window === undefined) delete g.window;
    else g.window = prev_window;
    if (prev_document === undefined) delete g.document;
    else g.document = prev_document;
  }
});

test("TauriDesktopClient forwards optional defaultTheme and TauriResultSessionController manages canvas theme dirty/save/discard lifecycle", async () => {
  const baseCandidate = load_fixture<ResultCandidateSession>(
    "result-candidate-large-total.json",
  );
  const makeCandidate = (
    sessionId: string,
    theme: DisplayTheme,
  ): ResultCandidateSession => {
    const display = make_display_config(baseCandidate.fields.result_item_name, {
      ...baseCandidate.fields,
      theme,
    });
    return {
      ...baseCandidate,
      sessionId,
      display,
      fields: {
        ...baseCandidate.fields,
        theme,
        charts: clone_chart_display_configs(baseCandidate.fields.charts),
      },
    };
  };

  let persistedSidecarTheme: DisplayTheme | null = null;
  let activeConfirmId = "session-fresh-light";
  const savedThemes: DisplayTheme[] = [];

  const mock = create_mock_transport({
    select_gsr_result: (args) => {
      const requested = args?.defaultTheme as DisplayTheme | undefined;
      const resolvedTheme: DisplayTheme =
        persistedSidecarTheme ?? requested ?? "dark";
      return makeCandidate(activeConfirmId, resolvedTheme);
    },
    open_simulation_result: (args) => {
      const requested = args?.defaultTheme as DisplayTheme | undefined;
      const resolvedTheme: DisplayTheme =
        persistedSidecarTheme ?? requested ?? "dark";
      return makeCandidate(activeConfirmId, resolvedTheme);
    },
    confirm_result_session: () => ({
      confirmed: true,
      activeSessionId: activeConfirmId,
    }),
    save_result_fields: (args) => {
      const req = (
        args as {
          request: {
            sessionId: string;
            fields: ResultCandidateSession["fields"];
          };
        }
      ).request;
      savedThemes.push(req.fields.theme);
      return {
        sessionId: req.sessionId,
        display: make_display_config(req.fields.result_item_name, req.fields),
      };
    },
  });
  const client = createTauriDesktopClient(mock.transport);

  // Direct client checks: undefined omits args, explicit theme passes { defaultTheme }
  await client.selectGsrResult();
  await client.selectGsrResult("light");
  await client.openSimulationResult();
  await client.openSimulationResult("dark");
  assert.deepEqual(mock.calls.slice(0, 4), [
    { command: "select_gsr_result", args: undefined },
    { command: "select_gsr_result", args: { defaultTheme: "light" } },
    { command: "open_simulation_result", args: undefined },
    { command: "open_simulation_result", args: { defaultTheme: "dark" } },
  ]);

  let currentWorkbenchTheme: DisplayTheme = "light";
  const controller = new TauriResultSessionController(
    client,
    () => currentWorkbenchTheme,
  );

  // 1. Fresh select_result without sidecar passes defaultTheme="light" and opens clean (dirty === 0)
  activeConfirmId = "session-fresh-light";
  persistedSidecarTheme = null;
  assert.equal(await controller.select_result(), true);
  assert.deepEqual(
    mock.calls.filter((c) => c.command === "select_gsr_result").at(-1)?.args,
    { defaultTheme: "light" },
  );
  assert.equal(controller.get_snapshot().draft?.theme, "light");
  assert.equal(controller.get_snapshot().preview?.theme, "light");
  assert.equal(controller.get_snapshot().model?.theme, "light");
  assert.equal(
    count_dirty_display_fields(
      controller.get_snapshot().draft!,
      controller.get_snapshot().result!.fields,
    ),
    0,
  );

  // Changing workbench theme later must NOT mutate already-open session
  currentWorkbenchTheme = "dark";
  assert.equal(controller.get_snapshot().draft?.theme, "light");
  assert.equal(controller.get_snapshot().preview?.theme, "light");
  assert.equal(
    count_dirty_display_fields(
      controller.get_snapshot().draft!,
      controller.get_snapshot().result!.fields,
    ),
    0,
  );

  // 2. change_theme updates draft & preview immutably, marks dirty === 1, and discard reverts without IPC
  const committedBefore = controller.get_snapshot().result!.fields;
  controller.change_theme("dark");
  assert.equal(committedBefore.theme, "light");
  assert.equal(controller.get_snapshot().draft?.theme, "dark");
  assert.equal(controller.get_snapshot().preview?.theme, "dark");
  assert.equal(controller.get_snapshot().model?.theme, "light");
  assert.equal(
    count_dirty_display_fields(
      controller.get_snapshot().draft!,
      controller.get_snapshot().result!.fields,
    ),
    1,
  );
  assert.equal(
    display_fields_equal(
      controller.get_snapshot().draft!,
      controller.get_snapshot().result!.fields,
    ),
    false,
  );

  assert.equal(controller.discard_draft(), true);
  assert.equal(savedThemes.length, 0);
  assert.equal(controller.get_snapshot().draft?.theme, "light");
  assert.equal(controller.get_snapshot().preview?.theme, "light");
  assert.equal(
    count_dirty_display_fields(
      controller.get_snapshot().draft!,
      controller.get_snapshot().result!.fields,
    ),
    0,
  );

  // 3. change_theme + save persists theme and resets dirty count to 0
  controller.change_theme("dark");
  await controller.save();
  assert.deepEqual(savedThemes, ["dark"]);
  assert.equal(controller.get_snapshot().model?.theme, "dark");
  assert.equal(controller.get_snapshot().result?.fields.theme, "dark");
  assert.equal(
    count_dirty_display_fields(
      controller.get_snapshot().draft!,
      controller.get_snapshot().result!.fields,
    ),
    0,
  );

  // 4. open_simulation_result passes latest get_default_theme() ("dark") and opens clean
  activeConfirmId = "session-sim-dark";
  persistedSidecarTheme = null;
  assert.equal(await controller.open_simulation_result(), true);
  assert.deepEqual(
    mock.calls.filter((c) => c.command === "open_simulation_result").at(-1)
      ?.args,
    { defaultTheme: "dark" },
  );
  assert.equal(controller.get_snapshot().preview?.theme, "dark");
  assert.equal(
    count_dirty_display_fields(
      controller.get_snapshot().draft!,
      controller.get_snapshot().result!.fields,
    ),
    0,
  );

  // 5. Existing sidecar keeps its persisted theme ("light") even when workbench theme is "dark"
  activeConfirmId = "session-existing-sidecar";
  persistedSidecarTheme = "light";
  assert.equal(await controller.select_result(), true);
  assert.equal(controller.get_snapshot().preview?.theme, "light");
  assert.equal(
    count_dirty_display_fields(
      controller.get_snapshot().draft!,
      controller.get_snapshot().result!.fields,
    ),
    0,
  );
});

test("TauriDesktopClient and TauriResultSessionController handle pending GSR, drag events, and local directory commands", async () => {
  const candidate = load_fixture<ResultCandidateSession>(
    "result-candidate-large-total.json",
  );
  let queued: ResultCandidateSession | null = null;
  const mock = create_mock_transport({
    open_data_directory: () => undefined,
    open_logs_directory: () => undefined,
    take_pending_gsr_result: () => {
      const next = queued;
      queued = null;
      return next;
    },
    confirm_result_session: () => ({
      confirmed: true,
      activeSessionId: candidate.sessionId,
    }),
  });
  const client = createTauriDesktopClient(mock.transport);

  await client.openDataDirectory();
  await client.openLogsDirectory();
  assert.deepEqual(mock.calls.slice(0, 2), [
    { command: "open_data_directory", args: undefined },
    { command: "open_logs_directory", args: undefined },
  ]);

  let openRequestedCount = 0;
  const dragStates: DesktopGsrDragState[] = [];
  const unlistenOpen = await client.onOpenGsrRequested(() => {
    openRequestedCount += 1;
  });
  const unlistenDrag = await client.onGsrDragState((state) => {
    dragStates.push(state);
  });
  mock.emit(DESKTOP_OPEN_GSR_EVENT_NAME, undefined);
  mock.emit(DESKTOP_GSR_DRAG_EVENT_NAME, { active: true, valid: true });
  mock.emit(DESKTOP_GSR_DRAG_EVENT_NAME, { active: false, valid: false });
  unlistenOpen();
  unlistenDrag();

  assert.equal(openRequestedCount, 1);
  assert.deepEqual(dragStates, [
    { active: true, valid: true },
    { active: false, valid: false },
  ]);

  const controller = new TauriResultSessionController(client, () => "dark");
  // Empty pending queue leaves status untouched and returns false
  assert.equal(await controller.open_pending_result(), false);
  assert.equal(controller.get_snapshot().result, null);
  assert.equal(controller.get_snapshot().load_error, null);
  assert.equal(controller.get_snapshot().status, undefined);

  // Queued pending GSR is confirmed via two-phase handshake
  queued = candidate;
  assert.equal(await controller.open_pending_result(), true);
  assert.equal(
    controller.get_snapshot().result?.sessionId,
    candidate.sessionId,
  );
  assert.deepEqual(
    mock.calls.filter((c) => c.command === "take_pending_gsr_result").at(-1)
      ?.args,
    { defaultTheme: "dark" },
  );

  const { TauriSettingsPage } = await import("./pages/TauriSettingsPage");
  const markup = renderToStaticMarkup(
    createElement(TauriSettingsPage, {
      client,
      theme: "system",
      on_theme: () => {},
      theme_error: null,
    }),
  );
  assert.match(markup, /数据与日志/);
  assert.match(markup, /打开数据目录/);
  assert.match(markup, /打开日志目录/);
});

test("TauriResultSessionController drains overlapping pending GSR opens once in-flight load finishes", async () => {
  const firstCandidate = load_fixture<ResultCandidateSession>(
    "result-candidate-large-total.json",
  );
  const secondCandidate: ResultCandidateSession = {
    ...firstCandidate,
    sessionId: "session-pending-second",
    filename: "second-dropped.gsr",
  };

  let releaseFirst!: (value: ResultCandidateSession) => void;
  const firstPromise = new Promise<ResultCandidateSession>((resolve) => {
    releaseFirst = resolve;
  });
  let queued: ResultCandidateSession | null = null;
  let takeCalls = 0;

  const mock = create_mock_transport({
    select_gsr_result: () => firstPromise,
    take_pending_gsr_result: () => {
      takeCalls += 1;
      const next = queued;
      queued = null;
      return next;
    },
    confirm_result_session: (args) => {
      const request = (args as { request: { sessionId: string } }).request;
      return {
        confirmed: true,
        activeSessionId: request.sessionId,
      };
    },
  });
  const client = createTauriDesktopClient(mock.transport);
  const controller = new TauriResultSessionController(client, () => "light");

  // Start an in-flight load, then trigger overlapping pending GSR activations.
  const firstLoad = controller.select_result();
  queued = secondCandidate;
  const pendingA = controller.open_pending_result();
  const pendingB = controller.open_pending_result();
  assert.equal(pendingA, pendingB);
  assert.equal(takeCalls, 0);

  releaseFirst(firstCandidate);
  assert.equal(await firstLoad, true);
  assert.equal(await pendingA, true);
  assert.equal(takeCalls, 1);
  assert.equal(
    controller.get_snapshot().result?.sessionId,
    secondCandidate.sessionId,
  );
  assert.equal(
    controller.get_snapshot().result?.filename,
    secondCandidate.filename,
  );
});
