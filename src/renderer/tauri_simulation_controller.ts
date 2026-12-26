import {
  validateSimulationCommandRequest,
  type SimulationCommandRequest,
  type SimulationStatus,
  type SimulationTaskEvent,
  type SimulationTaskSnapshot,
} from "../shared/tauri_desktop_contract";
import {
  toDesktopError,
  type TauriDesktopClient,
  type TauriUnlisten,
} from "./desktop_client";

export type TauriSimulationState = Readonly<{
  snapshot: Readonly<SimulationTaskSnapshot>;
  startingLocally: boolean;
  startBusy: boolean;
  cancellingLocally: boolean;
  eventsConnected: boolean;
  error: string | null;
}>;

const INITIAL_SNAPSHOT: Readonly<SimulationTaskSnapshot> = {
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

type PendingCancel = { taskId: number; baselineSeq: number };

function isCancelling(status: SimulationStatus): boolean {
  return status === "cancelling" || status === "cancelled";
}

function isCancelSettledForPending(
  snapshot: Readonly<SimulationTaskSnapshot>,
  pending: PendingCancel,
): boolean {
  if (snapshot.taskId !== pending.taskId) return true;
  if (snapshot.seq <= pending.baselineSeq) return false;
  return (
    snapshot.status === "cancelled" ||
    snapshot.status === "failed" ||
    snapshot.status === "cancelling"
  );
}

/**
 * App-owned simulation controller that binds to the host's sequenced task
 * state, freezes readings immediately on cancel, and reconciles cleanly across
 * page switches, React Strict Mode reconnects, and remounts.
 */
export class TauriSimulationController {
  private taskSnapshot: Readonly<SimulationTaskSnapshot> = INITIAL_SNAPSHOT;
  private freezeReadings = false;
  private hydrated = false;
  private futureEvent: SimulationTaskEvent | null = null;
  private deferredSnapshot: SimulationTaskSnapshot | null = null;
  private readonly listeners = new Set<() => void>();
  private unlisten: TauriUnlisten | null = null;
  private connectionGen = 0;
  private startLocked = false;
  private startAwaitingEvent = false;
  private startBaselineTaskId: number | null = null;
  private pendingCancel: PendingCancel | null = null;
  private state: TauriSimulationState = {
    snapshot: INITIAL_SNAPSHOT,
    startingLocally: false,
    startBusy: false,
    cancellingLocally: false,
    eventsConnected: false,
    error: null,
  };

  constructor(
    private readonly client: Pick<
      TauriDesktopClient,
      | "getSimulationState"
      | "startSimulation"
      | "cancelSimulation"
      | "onSimulationEvent"
    >,
  ) {}

  get_snapshot = (): TauriSimulationState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private emit(patch: Partial<TauriSimulationState> = {}): void {
    const snapshot = this.taskSnapshot;
    this.state = {
      ...this.state,
      snapshot,
      startingLocally: this.startAwaitingEvent,
      startBusy: this.startLocked,
      cancellingLocally:
        this.pendingCancel !== null &&
        !isCancelSettledForPending(snapshot, this.pendingCancel),
      eventsConnected: this.unlisten !== null,
      ...patch,
    };
    for (const listener of this.listeners) listener();
  }

  private applyEvent(event: SimulationTaskEvent): boolean {
    if (
      event.taskId !== event.snapshot.taskId ||
      event.seq !== event.snapshot.seq ||
      event.taskId < (this.taskSnapshot.taskId ?? 0) ||
      event.seq <= this.taskSnapshot.seq
    ) {
      return false;
    }
    if (!this.hydrated) {
      if (event.seq > (this.futureEvent?.seq ?? 0)) {
        this.futureEvent = event;
      }
      return false;
    }
    if (
      this.pendingCancel !== null &&
      event.taskId === this.pendingCancel.taskId &&
      this.taskSnapshot.status !== "cancelling" &&
      !isCancelling(event.snapshot.status)
    ) {
      if (event.seq > (this.futureEvent?.seq ?? 0)) {
        this.futureEvent = event;
      }
      return false;
    }
    const applied = this.reconcileSnapshot(event.snapshot, false);
    return this.replayFutureEvent() || applied;
  }

  private reconcileHostSnapshot(
    snapshot: SimulationTaskSnapshot,
    settlePending: PendingCancel | null = null,
  ): boolean {
    const cancelSettled =
      settlePending !== null && this.pendingCancel === settlePending;
    const applied = this.reconcileSnapshot(snapshot, cancelSettled);
    if (cancelSettled && this.pendingCancel === settlePending) {
      this.pendingCancel = null;
      if (!isCancelling(this.taskSnapshot.status)) {
        this.freezeReadings = false;
      }
    }
    this.hydrated = true;
    return this.replayFutureEvent() || applied;
  }

  private replayFutureEvent(): boolean {
    if (!this.hydrated || this.pendingCancel !== null) return false;
    const future = this.futureEvent;
    const deferred = this.deferredSnapshot;
    if (future === null && deferred === null) return false;
    this.futureEvent = null;
    this.deferredSnapshot = null;
    if (future !== null && (deferred === null || future.seq >= deferred.seq)) {
      return this.applyEvent(future);
    }
    return deferred !== null ? this.reconcileSnapshot(deferred, false) : false;
  }

  private reconcileSnapshot(
    next: SimulationTaskSnapshot,
    cancelSettled: boolean,
  ): boolean {
    const current = this.taskSnapshot;
    const sameTask = current.taskId === next.taskId;
    const cancelPending = this.pendingCancel !== null;
    if (
      next.seq < current.seq ||
      (next.seq === current.seq &&
        !(sameTask && cancelSettled && cancelPending)) ||
      (next.taskId ?? 0) < (current.taskId ?? 0)
    ) {
      return false;
    }

    const cancelling = isCancelling(next.status);
    const failedCleanup =
      sameTask && current.status === "cancelling" && next.status === "failed";
    if (sameTask) {
      if (
        current.status === "cancelled" ||
        current.status === "completed" ||
        current.status === "failed"
      ) {
        return false;
      }
      if (
        !cancelling &&
        !failedCleanup &&
        (isCancelling(current.status) || (cancelPending && !cancelSettled))
      ) {
        if (
          !isCancelling(current.status) &&
          cancelPending &&
          !cancelSettled &&
          next.seq > (this.deferredSnapshot?.seq ?? 0)
        ) {
          this.deferredSnapshot = { ...next };
        }
        return false;
      }
    }

    this.freezeReadings =
      sameTask && (cancelling || failedCleanup) && this.freezeReadings;
    this.taskSnapshot = this.freezeReadings
      ? {
          ...next,
          completedRuns: current.completedRuns,
          totalRuns: current.totalRuns,
          totalResult: current.totalResult,
          resultFilename: current.resultFilename,
        }
      : { ...next };
    this.pendingCancel = null;
    return true;
  }

  /** Subscribes to live host events and hydrates from authoritative host state. */
  async connect(): Promise<void> {
    const gen = ++this.connectionGen;
    this.unlisten?.();
    this.unlisten = null;
    try {
      const unlisten = await this.client.onSimulationEvent((event) => {
        if (gen !== this.connectionGen) return;
        if (this.applyEvent(event)) {
          const next = this.taskSnapshot;
          if (
            this.startAwaitingEvent &&
            next.taskId !== null &&
            next.taskId !== this.startBaselineTaskId
          ) {
            this.startAwaitingEvent = false;
          }
          this.emit({ error: next.message });
        }
      });
      if (gen !== this.connectionGen) {
        unlisten();
        return;
      }
      this.unlisten = unlisten;
      this.emit();
    } catch (reason) {
      if (gen !== this.connectionGen) return;
      this.emit({ error: toDesktopError(reason).message });
      throw reason;
    }
    await this.refresh_from_host(gen);
  }

  async ensure_connected(): Promise<void> {
    if (this.unlisten === null) {
      await this.connect();
      return;
    }
    await this.refresh_from_host();
  }

  disconnect(): void {
    this.connectionGen += 1;
    this.unlisten?.();
    this.unlisten = null;
  }

  async refresh_from_host(expectedGen = this.connectionGen): Promise<void> {
    const fresh = await this.client.getSimulationState();
    if (expectedGen !== this.connectionGen) return;
    this.reconcileHostSnapshot(fresh);
    const next = this.taskSnapshot;
    if (
      this.startAwaitingEvent &&
      next.taskId !== null &&
      next.taskId !== this.startBaselineTaskId
    ) {
      this.startAwaitingEvent = false;
    }
    this.emit({ error: next.message });
  }

  async start(
    request: SimulationCommandRequest,
    maxThreads: number,
  ): Promise<boolean> {
    if (this.startLocked) return false;
    try {
      validateSimulationCommandRequest(request, maxThreads);
    } catch (reason) {
      this.emit({ error: toDesktopError(reason).message });
      return false;
    }
    this.startLocked = true;
    this.startBaselineTaskId = this.taskSnapshot.taskId;
    this.startAwaitingEvent = true;
    this.emit({ error: null });
    try {
      if (this.unlisten === null) {
        await this.connect();
        this.startBaselineTaskId = this.taskSnapshot.taskId;
      }
      const gen = this.connectionGen;
      const snapshot = await this.client.startSimulation(request);
      this.startAwaitingEvent = false;
      if (gen !== this.connectionGen) {
        this.emit();
        return false;
      }
      this.reconcileHostSnapshot(snapshot);
      this.emit({ error: this.taskSnapshot.message });
      return true;
    } catch (reason) {
      this.startAwaitingEvent = false;
      this.emit({ error: toDesktopError(reason).message });
      return false;
    } finally {
      this.startLocked = false;
      this.startAwaitingEvent = false;
      this.emit();
    }
  }

  async cancel(): Promise<void> {
    const { taskId, status, seq } = this.taskSnapshot;
    if (
      taskId === null ||
      this.pendingCancel !== null ||
      !(status === "starting" || status === "running" || status === "saving")
    ) {
      return;
    }
    const pending: PendingCancel = { taskId, baselineSeq: seq };
    this.pendingCancel = pending;
    this.freezeReadings = true;
    this.emit({ error: null });
    try {
      const snapshot = await this.client.cancelSimulation({ taskId });
      this.reconcileHostSnapshot(snapshot, pending);
      this.emit({ error: this.taskSnapshot.message });
    } catch (reason) {
      const cancelError = toDesktopError(reason);
      try {
        const fresh = await this.client.getSimulationState();
        this.reconcileHostSnapshot(fresh, pending);
        this.emit({
          error: this.taskSnapshot.message ?? cancelError.message,
        });
      } catch {
        // Release the pending-cancel lock so the user can retry cancel
        // and any buffered terminal event or snapshot can reconcile immediately.
        this.reconcileHostSnapshot(this.taskSnapshot, pending);
        this.emit({
          error: this.taskSnapshot.message ?? cancelError.message,
        });
      }
    }
  }
}
