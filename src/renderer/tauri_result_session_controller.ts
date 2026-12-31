import {
  clone_display_fields,
  extract_display_fields,
  type DisplayFields,
} from "../shared/result_editor";
import {
  validateDisplayConfig,
  type ChartDisplayConfigs,
  type ChartType,
  type DisplayConfig,
  type DisplayTheme,
  type ResultCandidateSession,
} from "../shared/tauri_desktop_contract";
import {
  apply_curve_display,
  prepare_curve_data,
  type CurveViewModel,
  type PreparedCurveData,
} from "../visualize/data/curve_model";
import { clone_chart_display_configs } from "../visualize/types/display_config";
import {
  DesktopCommandError,
  toDesktopError,
  type TauriDesktopClient,
} from "./desktop_client";

export type TopLevelDisplayTextField =
  | "title"
  | "subtitle"
  | "target"
  | "result_item_name"
  | "result_item_unit";

const TOP_LEVEL_DISPLAY_TEXT_FIELDS: readonly TopLevelDisplayTextField[] = [
  "title",
  "subtitle",
  "target",
  "result_item_name",
  "result_item_unit",
];

export type TauriResultSessionState = Readonly<{
  result: ResultCandidateSession | null;
  draft: DisplayFields | null;
  model: CurveViewModel | null;
  preview: CurveViewModel | null;
  active_chart: ChartType;
  loading: boolean;
  saving: boolean;
  status?: string;
  load_status?: string;
  load_error: string | null;
  save_error: string | null;
}>;

type ActiveSession = {
  result: ResultCandidateSession;
  prepared: PreparedCurveData;
  draft: DisplayFields;
  revision: number;
  enqueued_revision: number;
  save_id: number;
  pending: number;
  queue: Promise<void>;
  error: Error | null;
};

export function count_dirty_display_fields(
  left: DisplayFields,
  right: DisplayFields,
): number {
  if (left === right) return 0;
  let count = 0;
  if (left.theme !== right.theme) count += 1;
  for (const key of TOP_LEVEL_DISPLAY_TEXT_FIELDS) {
    if (left[key] !== right[key]) count += 1;
  }

  if (left.charts.summary.note !== right.charts.summary.note) count += 1;

  if (left.charts.cdf.note !== right.charts.cdf.note) count += 1;
  if (left.charts.cdf.x_range !== right.charts.cdf.x_range) count += 1;
  if (left.charts.cdf.markers !== right.charts.cdf.markers) count += 1;

  if (left.charts.pmf.note !== right.charts.pmf.note) count += 1;
  if (left.charts.pmf.bin_width !== right.charts.pmf.bin_width) count += 1;
  if (left.charts.pmf.x_range !== right.charts.pmf.x_range) count += 1;
  if (
    left.charts.pmf.show_reference_lines !==
    right.charts.pmf.show_reference_lines
  ) {
    count += 1;
  }

  if (left.charts.hazard.note !== right.charts.hazard.note) count += 1;
  if (left.charts.hazard.bin_width !== right.charts.hazard.bin_width) {
    count += 1;
  }
  if (
    left.charts.hazard.show_confidence_band !==
    right.charts.hazard.show_confidence_band
  ) {
    count += 1;
  }
  if (
    left.charts.hazard.show_low_sample_tail !==
    right.charts.hazard.show_low_sample_tail
  ) {
    count += 1;
  }

  return count;
}

export function display_fields_equal(
  left: DisplayFields,
  right: DisplayFields,
): boolean {
  return count_dirty_display_fields(left, right) === 0;
}

function build_display_config(
  base: DisplayConfig,
  fields: DisplayFields,
): DisplayConfig {
  return {
    display_version: base.display_version,
    ...clone_display_fields(fields),
  };
}

function validate_save_display(display: DisplayConfig): void {
  if (display.result_item_name.length === 0) {
    throw new DesktopCommandError("sidecar", "统计物品名称不能为空。");
  }
  try {
    validateDisplayConfig(display);
  } catch (reason) {
    throw new DesktopCommandError("sidecar", toDesktopError(reason).message);
  }
}

/**
 * App-owned result session controller implementing two-phase candidate
 * confirmation: build BigInt-exact curve data before confirming the session
 * switch with the host, preserving the active result on any error or stale
 * confirmation.
 */
export class TauriResultSessionController {
  private session: ActiveSession | null = null;
  private loading: Promise<boolean> | null = null;
  private pending_drain = false;
  private pending_drain_promise: Promise<boolean> | null = null;
  private load_id = 0;
  private readonly listeners = new Set<() => void>();
  private state: TauriResultSessionState = {
    result: null,
    draft: null,
    model: null,
    preview: null,
    active_chart: "summary",
    loading: false,
    saving: false,
    load_error: null,
    save_error: null,
  };

  constructor(
    private readonly client: Pick<
      TauriDesktopClient,
      | "selectGsrResult"
      | "openSimulationResult"
      | "confirmResultSession"
      | "saveResultFields"
    > &
      Partial<Pick<TauriDesktopClient, "takePendingGsrResult">>,
    private readonly get_default_theme?: () => DisplayTheme,
  ) {}

  get_snapshot = (): TauriResultSessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private update(patch: Partial<TauriResultSessionState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  set_active_chart = (chart: ChartType): void => {
    if (this.state.active_chart === chart) return;
    this.update({ active_chart: chart });
  };

  select_result = (): Promise<boolean> =>
    this.load_candidate(() =>
      this.client.selectGsrResult(this.get_default_theme?.()),
    );

  open_pending_result = (): Promise<boolean> => {
    const take = this.client.takePendingGsrResult;
    if (!take) return Promise.resolve(false);
    if (this.loading) {
      this.pending_drain = true;
      if (!this.pending_drain_promise) {
        this.pending_drain_promise = this.loading
          .catch(() => false)
          .then(() => {
            this.pending_drain_promise = null;
            if (!this.pending_drain) return false;
            this.pending_drain = false;
            return this.open_pending_result();
          });
      }
      return this.pending_drain_promise;
    }
    return this.load_candidate(() => take(this.get_default_theme?.()), {
      silent_empty: true,
    });
  };

  open_simulation_result = (): Promise<boolean> =>
    this.load_candidate(async () => {
      await this.save();
      if (this.session?.error) throw this.session.error;
      return this.client.openSimulationResult(this.get_default_theme?.());
    });

  private load_candidate(
    load: () => Promise<ResultCandidateSession | null>,
    options?: { silent_empty?: boolean },
  ): Promise<boolean> {
    if (this.loading) return this.loading;
    const request = ++this.load_id;
    const prev_status = this.state.status;
    const prev_load_status = this.state.load_status;
    this.update({
      loading: true,
      load_error: null,
      status: "正在分析…",
      load_status: "正在分析…",
    });
    const operation = (async () => {
      try {
        const candidate = await Promise.resolve().then(load);
        if (request !== this.load_id) return false;
        if (!candidate) {
          if (options?.silent_empty) {
            this.update({
              status: prev_status,
              load_status: prev_load_status,
            });
          } else {
            this.update({
              status: "未选择文件。",
              load_status: "未选择文件。",
            });
          }
          return false;
        }
        // Build exact curve data & display model BEFORE confirming session switch.
        const prepared = prepare_curve_data(candidate.analysis);
        const model = apply_curve_display(prepared, candidate.display);

        const confirmation = await this.client.confirmResultSession({
          sessionId: candidate.sessionId,
        });
        if (request !== this.load_id) return false;
        if (
          !confirmation.confirmed ||
          confirmation.activeSessionId !== candidate.sessionId
        ) {
          this.update({
            load_error: "结果会话已过期，当前结果保持不变。",
            status: "会话确认已过期。",
            load_status: "会话确认已过期。",
          });
          return false;
        }

        const committed_fields = extract_display_fields(candidate.display);
        const confirmed_result: ResultCandidateSession = {
          ...candidate,
          fields: committed_fields,
        };
        const initial_draft = clone_display_fields(committed_fields);

        this.session = {
          result: confirmed_result,
          prepared,
          draft: initial_draft,
          revision: 0,
          enqueued_revision: -1,
          save_id: 0,
          pending: 0,
          queue: Promise.resolve(),
          error: null,
        };
        this.update({
          result: confirmed_result,
          draft: initial_draft,
          model,
          preview: model,
          active_chart: "summary",
          saving: false,
          save_error: null,
          status: "分析完成，尚无未保存更改。",
          load_status: undefined,
        });
        return true;
      } catch (reason) {
        if (request === this.load_id) {
          this.update({
            load_error: toDesktopError(reason).message,
            status: "分析失败。",
            load_status: "分析失败。",
          });
        }
        return false;
      } finally {
        if (request === this.load_id) {
          this.loading = null;
          this.update({ loading: false });
        }
      }
    })();
    this.loading = operation;
    return operation;
  }

  private commit_draft(
    session: ActiveSession,
    next_draft: DisplayFields,
  ): void {
    session.draft = next_draft;
    session.revision += 1;
    this.update({
      draft: next_draft,
      preview: apply_curve_display(
        session.prepared,
        build_display_config(session.result.display, next_draft),
      ),
    });
  }

  change_theme = (theme: DisplayTheme): void => {
    const session = this.session;
    if (!session || this.state.loading || session.draft.theme === theme) {
      return;
    }
    const next_draft: DisplayFields = {
      ...session.draft,
      theme,
      charts: clone_chart_display_configs(session.draft.charts),
    };
    this.commit_draft(session, next_draft);
  };

  change_field = (field: TopLevelDisplayTextField, value: string): void => {
    const session = this.session;
    if (!session || this.state.loading || session.draft[field] === value) {
      return;
    }
    const next_draft: DisplayFields = {
      ...session.draft,
      [field]: value,
      charts: clone_chart_display_configs(session.draft.charts),
    };
    this.commit_draft(session, next_draft);
  };

  change_chart_note = (chart_type: ChartType, note: string): void => {
    this.change_chart_config(chart_type, {
      note,
    } as Partial<ChartDisplayConfigs[typeof chart_type]>);
  };

  change_chart_config = <K extends ChartType>(
    chart_type: K,
    patch: Partial<ChartDisplayConfigs[K]>,
  ): void => {
    const session = this.session;
    if (!session || this.state.loading) {
      return;
    }
    const current_chart = session.draft.charts[chart_type];
    const next_chart: ChartDisplayConfigs[K] = { ...current_chart };
    let changed = false;
    for (const key of Object.keys(patch) as Array<
      keyof ChartDisplayConfigs[K]
    >) {
      const value = patch[key];
      if (value !== undefined && current_chart[key] !== value) {
        next_chart[key] = value;
        changed = true;
      }
    }
    if (!changed) return;

    const next_charts = clone_chart_display_configs(session.draft.charts);
    next_charts[chart_type] = next_chart;
    this.commit_draft(session, {
      ...session.draft,
      charts: next_charts,
    });
  };

  discard_draft = (): boolean => {
    const session = this.session;
    if (!session || session.pending || this.state.loading) {
      return false;
    }
    const restored_draft = clone_display_fields(session.result.fields);
    session.draft = restored_draft;
    session.revision += 1;
    session.error = null;
    this.update({
      draft: restored_draft,
      preview: this.state.model,
      save_error: null,
      load_error: null,
      load_status: undefined,
      status: "已放弃未保存更改。",
    });
    return true;
  };

  save = (): Promise<void> => {
    const session = this.session;
    if (!session) return Promise.resolve();
    if (session.pending && session.enqueued_revision === session.revision) {
      return session.queue;
    }
    if (
      !session.pending &&
      !session.error &&
      display_fields_equal(session.draft, session.result.fields)
    ) {
      return Promise.resolve();
    }
    const fields = clone_display_fields(session.draft);
    const revision = session.revision;
    const request = ++session.save_id;
    session.enqueued_revision = revision;
    session.pending += 1;
    this.update({
      saving: true,
      save_error: null,
      ...(!this.state.loading ? { status: "正在保存…" } : {}),
    });
    const operation = session.queue
      .then(async () => {
        if (this.session !== session) {
          throw new Error("result session has changed");
        }
        validate_save_display(
          build_display_config(session.result.display, fields),
        );
        const saved = await this.client.saveResultFields({
          sessionId: session.result.sessionId,
          fields,
        });
        if (this.session !== session) return;
        if (saved.sessionId !== session.result.sessionId) {
          throw new Error("result session has changed");
        }
        const display = saved.display;
        const saved_fields = extract_display_fields(display);
        session.result = { ...session.result, display, fields: saved_fields };
        session.error = null;
        const model = apply_curve_display(session.prepared, display);
        if (session.revision === revision) {
          session.draft = clone_display_fields(saved_fields);
        }
        this.update({
          result: session.result,
          model,
          draft: session.draft,
          ...(session.revision === revision ? { preview: model } : {}),
          ...(request === session.save_id
            ? {
                save_error: null,
                ...(!this.state.loading
                  ? {
                      status:
                        session.revision === revision
                          ? "已保存。"
                          : "仍有未保存更改。",
                    }
                  : {}),
              }
            : {}),
        });
      })
      .catch((reason) => {
        if (this.session === session) {
          session.error = toDesktopError(reason);
          if (request === session.save_id) {
            this.update({
              save_error: session.error.message,
              ...(!this.state.loading
                ? { status: "保存失败，现有 sidecar 未被覆盖。" }
                : {}),
            });
          }
        }
        throw reason;
      })
      .finally(() => {
        session.pending -= 1;
        if (this.session === session) {
          this.update({ saving: session.pending > 0 });
        }
      });
    session.queue = operation.catch(() => undefined);
    return operation;
  };

  wait_for_saves = async (sessionId: string): Promise<void> => {
    const session = this.session;
    const assert_current = () => {
      if (
        !session ||
        this.session !== session ||
        session.result.sessionId !== sessionId ||
        this.state.loading
      ) {
        throw new Error("result session has changed; please export again");
      }
    };
    assert_current();
    if (session?.error && !session.pending) throw session.error;
    await this.save();
    for (;;) {
      const barrier = session!.queue;
      await barrier;
      assert_current();
      if (barrier !== session!.queue) continue;
      if (session!.error) throw session!.error;
      return;
    }
  };
}
