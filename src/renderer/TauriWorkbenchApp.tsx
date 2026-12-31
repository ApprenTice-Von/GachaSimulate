import {
  BarChart3,
  FileSpreadsheet,
  PanelsTopLeft,
  Play,
  Settings,
  Store,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import type {
  DesktopGsrDragState,
  DisplayTheme,
} from "../shared/tauri_desktop_contract";
import { ResultErrorBoundary } from "./components/ResultErrorBoundary";
import { WorkbenchIcon } from "./components/WorkbenchIcon";
import type { TauriDesktopClient } from "./desktop_client";
import { TauriConfigRepositoryPage } from "./pages/TauriConfigRepositoryPage";
import { TauriResultVisualizePage } from "./pages/TauriResultVisualizePage";
import { TauriSettingsPage } from "./pages/TauriSettingsPage";
import { TauriSimulationPage } from "./pages/TauriSimulationPage";
import {
  build_default_export_base_name,
  type TauriExportContext,
} from "./tauri_export_workflow_controller";
import { TauriExportWorkflow } from "./TauriExportWorkflow";
import {
  display_fields_equal,
  TauriResultSessionController,
  type TauriResultSessionState,
} from "./tauri_result_session_controller";
import { TauriSimulationController } from "./tauri_simulation_controller";
import {
  resolve_workbench_theme,
  save_theme,
  watch_theme,
  type WorkbenchTheme,
} from "./theme";

type TauriWorkbenchPage =
  | "simulation"
  | "config-repository"
  | "result-visualize"
  | "settings";

const nav_pages: Array<{
  id: TauriWorkbenchPage;
  label: string;
  shortcut: string;
  icon: ReactNode;
}> = [
  {
    id: "simulation",
    label: "运行模拟",
    shortcut: "Ctrl+1",
    icon: <WorkbenchIcon icon={Play} aria-hidden="true" size={20} />,
  },
  {
    id: "config-repository",
    label: "配置仓库",
    shortcut: "Ctrl+2",
    icon: <WorkbenchIcon icon={Store} aria-hidden="true" size={20} />,
  },
  {
    id: "result-visualize",
    label: "结果可视化",
    shortcut: "Ctrl+3",
    icon: <WorkbenchIcon icon={BarChart3} aria-hidden="true" size={20} />,
  },
];

function WorkbenchShell({
  client,
  theme,
  on_theme,
  theme_error,
  active_page,
  set_active_page,
  simulation_controller,
  result_controller,
  result_session,
  export_active,
  drag_state,
  open_export,
  on_export_idle,
}: {
  client: TauriDesktopClient;
  theme: WorkbenchTheme;
  on_theme: (next: WorkbenchTheme) => void;
  theme_error: string | null;
  active_page: TauriWorkbenchPage;
  set_active_page: Dispatch<SetStateAction<TauriWorkbenchPage>>;
  simulation_controller: TauriSimulationController;
  result_controller: TauriResultSessionController;
  result_session: TauriResultSessionState;
  export_active: boolean;
  drag_state: DesktopGsrDragState;
  open_export: () => void;
  on_export_idle: () => void;
}) {
  useEffect(() => {
    if (!export_active) {
      on_export_idle();
    }
  }, [export_active, on_export_idle]);
  useEffect(() => {
    if (export_active) return;
    const on_keydown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
        return;
      }
      const next: TauriWorkbenchPage | null =
        event.key === "1"
          ? "simulation"
          : event.key === "2"
            ? "config-repository"
            : event.key === "3"
              ? "result-visualize"
              : event.key === "4"
                ? "settings"
                : null;
      if (!next) return;
      event.preventDefault();
      set_active_page(next);
    };
    window.addEventListener("keydown", on_keydown);
    return () => window.removeEventListener("keydown", on_keydown);
  }, [export_active, set_active_page]);

  const result_state = result_session.result;
  const result_dirty = Boolean(
    result_state &&
    result_session.draft &&
    !display_fields_equal(result_session.draft, result_state.fields),
  );

  return (
    <div className="renderer-shell">
      <aside className="renderer-sidebar">
        <div className="renderer-brand" aria-hidden="true">
          <WorkbenchIcon icon={PanelsTopLeft} size={20} />
        </div>
        <nav className="renderer-primary-nav" aria-label="主导航">
          {nav_pages.map((page) => (
            <button
              key={page.id}
              className="renderer-nav-button"
              data-testid={`nav-${page.id}`}
              aria-current={active_page === page.id ? "page" : undefined}
              aria-label={page.label}
              title={`${page.label} (${page.shortcut})`}
              data-tooltip={`${page.label}  ${page.shortcut}`}
              type="button"
              onClick={() => set_active_page(page.id)}
            >
              {page.icon}
              {page.id === "result-visualize" && result_dirty && (
                <span className="renderer-nav-dirty-dot" aria-hidden="true" />
              )}
            </button>
          ))}
        </nav>
        <nav className="renderer-settings-nav" aria-label="应用设置">
          <button
            className="renderer-nav-button"
            data-testid="nav-settings"
            aria-current={active_page === "settings" ? "page" : undefined}
            aria-label="设置"
            title="设置 (Ctrl+4)"
            data-tooltip="设置  Ctrl+4"
            type="button"
            onClick={() => set_active_page("settings")}
          >
            <WorkbenchIcon icon={Settings} aria-hidden="true" size={20} />
          </button>
        </nav>
      </aside>
      <main className="renderer-main">
        <div className="renderer-content">
          <TauriSimulationPage
            active={active_page === "simulation"}
            client={client}
            controller={simulation_controller}
            result_loading={result_session.loading}
            on_view_result={async () => {
              if (!(await result_controller.open_simulation_result())) {
                throw new Error(
                  result_controller.get_snapshot().load_error ??
                    "无法载入本次结果。",
                );
              }
              set_active_page((page) =>
                page === "simulation" ? "result-visualize" : page,
              );
            }}
          />
          {active_page === "result-visualize" ? (
            <ResultErrorBoundary
              key={result_state?.sessionId}
              on_select={result_controller.select_result}
            >
              <TauriResultVisualizePage
                controller={result_controller}
                session={result_session}
                on_select_result={result_controller.select_result}
                export_active={export_active}
                on_export={open_export}
              />
            </ResultErrorBoundary>
          ) : active_page === "config-repository" ? (
            <TauriConfigRepositoryPage client={client} />
          ) : active_page === "settings" ? (
            <TauriSettingsPage
              client={client}
              theme={theme}
              on_theme={on_theme}
              theme_error={theme_error}
            />
          ) : null}
        </div>
      </main>
      {drag_state.active && !export_active && (
        <div
          className={`renderer-drop-overlay${drag_state.valid ? "" : " renderer-drop-overlay--invalid"}`}
          role="status"
          aria-live="polite"
        >
          <div className="renderer-drop-card">
            <WorkbenchIcon
              icon={FileSpreadsheet}
              aria-hidden="true"
              size={28}
            />
            <p className="renderer-drop-title">
              {drag_state.valid
                ? "松开鼠标以载入 GSR 结果文件"
                : "仅支持拖入 .gsr 结果文件"}
            </p>
            <p className="renderer-drop-subtitle">
              {drag_state.valid
                ? "载入后将自动切换到结果可视化页面。"
                : "请选择扩展名为 .gsr 的模拟结果文件。"}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

export function TauriWorkbenchApp({
  client,
  initial_theme,
}: {
  client: TauriDesktopClient;
  initial_theme: WorkbenchTheme;
}) {
  const [theme, set_theme] = useState(initial_theme);
  const resolved_theme_ref = useRef<DisplayTheme>(
    resolve_workbench_theme(initial_theme),
  );
  useLayoutEffect(
    () =>
      watch_theme(theme, (resolved) => {
        resolved_theme_ref.current = resolved;
      }),
    [theme],
  );
  const [theme_error, set_theme_error] = useState<string | null>(null);
  const change_theme = (next: WorkbenchTheme) => {
    resolved_theme_ref.current = resolve_workbench_theme(next);
    set_theme(next);
    set_theme_error(
      save_theme(next)
        ? null
        : "主题已切换，但无法保存偏好；下次启动可能恢复默认主题。",
    );
  };

  const [active_page, set_active_page] =
    useState<TauriWorkbenchPage>("simulation");
  const [drag_state, set_drag_state] = useState<DesktopGsrDragState>({
    active: false,
    valid: false,
  });
  const export_active_ref = useRef(false);
  const pending_after_export_ref = useRef(false);
  const [simulation_controller] = useState(
    () => new TauriSimulationController(client),
  );
  const [result_controller] = useState(
    () =>
      new TauriResultSessionController(
        client,
        () => resolved_theme_ref.current,
      ),
  );

  const open_pending_gsr = useCallback(async () => {
    if (export_active_ref.current) {
      pending_after_export_ref.current = true;
      return;
    }
    pending_after_export_ref.current = false;
    const loaded = await result_controller.open_pending_result();
    if (loaded || result_controller.get_snapshot().load_error) {
      set_active_page("result-visualize");
    }
  }, [result_controller]);

  const drain_pending_after_export = useCallback(() => {
    if (pending_after_export_ref.current) {
      void open_pending_gsr();
    }
  }, [open_pending_gsr]);

  useEffect(() => {
    void simulation_controller.connect().catch(() => undefined);
    return () => simulation_controller.disconnect();
  }, [simulation_controller]);

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];
    void open_pending_gsr();
    void client
      .onOpenGsrRequested(() => {
        if (active) void open_pending_gsr();
      })
      .then((unlisten) => {
        if (active) unlisteners.push(unlisten);
        else unlisten();
      })
      .catch(() => undefined);
    void client
      .onGsrDragState((next) => {
        if (active) set_drag_state(next);
      })
      .then((unlisten) => {
        if (active) unlisteners.push(unlisten);
        else unlisten();
      })
      .catch(() => undefined);
    return () => {
      active = false;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [client, open_pending_gsr]);

  const result_session = useSyncExternalStore(
    result_controller.subscribe,
    result_controller.get_snapshot,
    result_controller.get_snapshot,
  );
  const result_state = result_session.result;

  const export_context = useMemo<TauriExportContext>(
    () =>
      result_state
        ? {
            session_id: result_state.sessionId,
            default_base_name: build_default_export_base_name(
              result_state.filename,
              result_session.active_chart,
            ),
            chart_type: result_session.active_chart,
          }
        : null,
    [result_state, result_session.active_chart],
  );

  return (
    <TauriExportWorkflow
      client={client}
      context={export_context}
      before_prepare={result_controller.wait_for_saves}
      get_saved_model={() => result_controller.get_snapshot().model}
    >
      {({ active: export_active, open: open_export }) => {
        export_active_ref.current = export_active;
        return (
          <WorkbenchShell
            client={client}
            theme={theme}
            on_theme={change_theme}
            theme_error={theme_error}
            active_page={active_page}
            set_active_page={set_active_page}
            simulation_controller={simulation_controller}
            result_controller={result_controller}
            result_session={result_session}
            export_active={export_active}
            drag_state={drag_state}
            open_export={open_export}
            on_export_idle={drain_pending_after_export}
          />
        );
      }}
    </TauriExportWorkflow>
  );
}
