import { useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Check,
  Download,
  FolderOpen,
  Moon,
  Pencil,
  RotateCcw,
  Save,
  Sun,
} from "lucide-react";
import type { DisplayFields } from "../../shared/result_editor";
import {
  is_static_chart,
  SCENE_GEOMETRY,
  type EditableFieldRectMap,
} from "../../visualize/canvas";
import type {
  ChartType,
  DisplayField,
} from "../../visualize/types/display_config";
import { AlertBanner } from "../components/AlertBanner";
import { Button } from "../components/Button";
import { CanvasSceneViewport } from "../components/CanvasSceneViewport";
import { GroupedInteger } from "../components/GroupedInteger";
import { ResultLoadPanel } from "../components/ResultLoadPanel";
import { WorkbenchIcon } from "../components/WorkbenchIcon";
import {
  count_dirty_display_fields,
  type TauriResultSessionController,
  type TauriResultSessionState,
} from "../tauri_result_session_controller";
import { TauriChartPreviewPage } from "./TauriChartPreviewPage";

const FIELD_ORDER: readonly DisplayField[] = [
  "title",
  "subtitle",
  "target",
  "result_item_name",
  "result_item_unit",
  "note",
];

const FIELD_LABELS: Record<DisplayField, string> = {
  title: "标题",
  subtitle: "副标题",
  target: "模拟目标",
  note: "说明",
  result_item_name: "统计物品名称",
  result_item_unit: "单位",
};

const ANALYSIS_CHARTS: readonly {
  readonly id: Exclude<ChartType, "summary">;
  readonly label: string;
  readonly title: string;
}[] = [
  { id: "cdf", label: "累计分布", title: "累计分布 (CDF)" },
  { id: "pmf", label: "概率分布", title: "概率分布 (PMF)" },
  { id: "hazard", label: "条件达成率", title: "条件达成率 (Hazard)" },
];

type VisualizeViewMode = "scene" | "preview";

function get_editable_field_value(
  fields: DisplayFields | null,
  chart_type: ChartType,
  field: DisplayField,
): string {
  if (!fields) return "";
  if (field === "note") return fields.charts[chart_type].note;
  return fields[field];
}

export function TauriResultVisualizePage({
  controller,
  session,
  on_select_result,
  export_active,
  on_export,
}: {
  controller: TauriResultSessionController;
  session: TauriResultSessionState;
  on_select_result: () => Promise<boolean>;
  export_active: boolean;
  on_export: () => void;
}) {
  const { loading, load_error: error, load_status: status } = session;
  const [view_mode, set_view_mode] = useState<VisualizeViewMode>("scene");
  const [edit_mode, set_edit_mode] = useState(false);
  const [finishing, set_finishing] = useState(false);
  const [last_field, set_last_field] = useState<DisplayField>("title");
  const [replay_token, set_replay_token] = useState(0);
  const [is_animating, set_is_animating] = useState(false);
  const discard_button = useRef<HTMLButtonElement>(null);

  const active_chart = session.active_chart;
  const active_session_id = session.result?.sessionId ?? null;
  const static_chart = is_static_chart(active_chart);
  const editing = edit_mode;

  useEffect(() => {
    set_edit_mode(false);
  }, [active_session_id]);
  const active_view: VisualizeViewMode = editing ? "scene" : view_mode;
  const input = session.preview;
  const dirty_count =
    session.result && session.draft
      ? count_dirty_display_fields(session.draft, session.result.fields)
      : 0;
  const is_dirty = dirty_count > 0;
  const has_unsaved_or_error = is_dirty || Boolean(session.save_error);

  const save = useCallback(() => {
    void controller.save().catch(() => undefined);
  }, [controller]);

  const finish = useCallback(async () => {
    if (!has_unsaved_or_error) {
      set_edit_mode(false);
      return;
    }
    set_finishing(true);
    try {
      await controller.save();
      if (!controller.get_snapshot().save_error) {
        set_edit_mode(false);
      }
    } catch {
      // Session retains draft and surfaces error inline beside the field.
    } finally {
      set_finishing(false);
    }
  }, [controller, has_unsaved_or_error]);

  const handle_discard_or_exit = useCallback(() => {
    if (has_unsaved_or_error) {
      if (controller.discard_draft()) {
        set_edit_mode(false);
      }
      return;
    }
    set_edit_mode(false);
  }, [controller, has_unsaved_or_error]);

  const handle_discard_draft = useCallback(() => {
    controller.discard_draft();
  }, [controller]);

  // Keyboard shortcuts:
  // - Ctrl+S / Cmd+S saves whenever there are unsaved changes or a save error (in or out of edit mode).
  // - Escape stays scoped to edit mode.
  useEffect(() => {
    if (export_active || (!editing && !has_unsaved_or_error)) return;
    const on_keydown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (
          has_unsaved_or_error &&
          !export_active &&
          !finishing &&
          !session.saving &&
          !loading
        ) {
          save();
        }
        return;
      }
      if (editing && event.key === "Escape") {
        if (!has_unsaved_or_error) {
          event.preventDefault();
          set_edit_mode(false);
        } else if (discard_button.current) {
          event.preventDefault();
          discard_button.current.focus();
        }
      }
    };
    window.addEventListener("keydown", on_keydown);
    return () => window.removeEventListener("keydown", on_keydown);
  }, [
    editing,
    export_active,
    finishing,
    has_unsaved_or_error,
    loading,
    save,
    session.saving,
  ]);

  const render_edit_status = () => {
    if (session.saving) {
      return (
        <span className="viz-edit-status" role="status">
          正在保存…
        </span>
      );
    }
    if (session.save_error) {
      return (
        <span className="viz-edit-status viz-edit-status--danger" role="status">
          <span
            className="unsaved-square-dot unsaved-square-dot--danger"
            aria-hidden="true"
          />
          <span>保存失败</span>
        </span>
      );
    }
    if (is_dirty) {
      return (
        <span
          className="viz-edit-status viz-edit-status--warning"
          role="status"
        >
          <span
            className="unsaved-square-dot unsaved-square-dot--warning"
            aria-hidden="true"
          />
          <span>{dirty_count} 处未保存</span>
        </span>
      );
    }
    return (
      <span className="viz-edit-status" role="status">
        {session.status === "已保存。" ? "已保存" : "无未保存更改"}
      </span>
    );
  };

  const render_field_overlay = (rects: EditableFieldRectMap, scale: number) => {
    const visible_fields = FIELD_ORDER.filter((field) => Boolean(rects[field]));
    const error_anchor_field: DisplayField | null = rects[last_field]
      ? last_field
      : (visible_fields[0] ?? null);
    const meta_row_step =
      SCENE_GEOMETRY.meta_rows[1].y - SCENE_GEOMETRY.meta_rows[0].y;
    const title_rect = rects.title ?? SCENE_GEOMETRY.title_rect;
    const title_scaled_h = title_rect.height * scale;
    const title_box_h = Math.max(22, title_scaled_h);
    const title_box_bottom =
      title_rect.y * scale + (title_scaled_h + title_box_h) / 2;

    return visible_fields.map((field) => {
      const rect = rects[field];
      if (!rect) return null;
      const align_right =
        field === "target" ||
        field === "result_item_name" ||
        field === "result_item_unit";
      const above_error = field === "note";
      const tag_right = field === "result_item_unit";
      const field_value = get_editable_field_value(
        session.draft,
        active_chart,
        field,
      );
      const saved_value = get_editable_field_value(
        session.result?.fields ?? null,
        active_chart,
        field,
      );
      const field_dirty = Boolean(
        session.result && session.draft && field_value !== saved_value,
      );
      const scaled_h = rect.height * scale;
      let box_h: number;
      let box_top: number;
      if (field === "target" || field === "result_item_name") {
        const max_meta_h = Math.max(14, Math.floor(meta_row_step * scale) - 1);
        box_h = Math.max(scaled_h, Math.min(20, max_meta_h));
        box_top = rect.y * scale + (scaled_h - box_h) / 2;
      } else if (field === "subtitle") {
        box_h = Math.max(18, scaled_h);
        const centered_top = rect.y * scale + (scaled_h - box_h) / 2;
        box_top = Math.max(title_box_bottom + 3, centered_top);
      } else {
        box_h = Math.max(22, scaled_h);
        box_top = rect.y * scale + (scaled_h - box_h) / 2;
      }
      const font_size = Math.max(11, rect.font_size * scale);

      return (
        <span
          key={field}
          className="scene-edit-field"
          data-field={field}
          style={{
            position: "absolute",
            left: rect.x * scale,
            top: box_top,
            width: rect.width * scale,
            height: box_h,
            pointerEvents: "auto",
            display: "flex",
            alignItems: "center",
          }}
        >
          <span
            className={`canvas-edit-tag${tag_right ? " canvas-edit-tag--right" : ""}`}
            aria-hidden="true"
          >
            {FIELD_LABELS[field]}
          </span>
          {field_dirty && (
            <span className="canvas-edit-dirty-dot" aria-hidden="true" />
          )}
          <input
            type="text"
            data-testid={`visualize-field-${field.replaceAll("_", "-")}`}
            aria-label={FIELD_LABELS[field]}
            placeholder={`添加${FIELD_LABELS[field]}`}
            readOnly={finishing}
            value={field_value}
            style={{
              width: "100%",
              height: "100%",
              fontSize: `${font_size}px`,
              fontWeight: rect.font_weight,
              fontFamily: rect.font_family,
              lineHeight: box_h <= 18 ? 1 : rect.line_height,
              color: rect.color,
              textAlign: rect.text_align,
              boxSizing: "border-box",
              padding: "0 4px",
            }}
            onFocus={() => set_last_field(field)}
            onChange={(event) => {
              set_last_field(field);
              const next_value = event.currentTarget.value;
              if (field === "note") {
                controller.change_chart_note(active_chart, next_value);
              } else {
                controller.change_field(field, next_value);
              }
            }}
          />
          {session.save_error && error_anchor_field === field && (
            <span
              className="scene-save-error"
              role="alert"
              style={{
                position: "absolute",
                ...(above_error
                  ? { bottom: "calc(100% + 4px)", top: "auto" }
                  : { top: "calc(100% + 4px)", bottom: "auto" }),
                ...(align_right
                  ? { right: 0, left: "auto" }
                  : { left: 0, right: "auto" }),
                fontSize: "13px",
                lineHeight: 1.35,
                maxWidth: "360px",
                zIndex: 10,
              }}
            >
              保存失败：{session.save_error}
              <button type="button" disabled={session.saving} onClick={save}>
                重试保存
              </button>
            </span>
          )}
        </span>
      );
    });
  };

  if (input) {
    return (
      <section className="result-visualize-loaded">
        <header className="viz-toolbar">
          <div className="viz-toolbar-left">
            <WorkbenchIcon
              icon={BarChart3}
              size={18}
              className="viz-toolbar-icon"
              aria-hidden="true"
            />
            <h1 className="viz-toolbar-title">结果可视化</h1>
            <span className="viz-toolbar-divider" aria-hidden="true" />
            <div
              className="segmented-control segmented-control--compact"
              role="group"
              aria-label="可视化视图"
            >
              <button
                type="button"
                data-testid="visualize-view-scene"
                aria-pressed={active_view === "scene"}
                disabled={editing}
                title={editing ? "完成或放弃编辑后可切换" : undefined}
                onClick={() => set_view_mode("scene")}
              >
                完整画面
              </button>
              <button
                type="button"
                data-testid="visualize-view-preview"
                aria-pressed={active_view === "preview"}
                disabled={editing}
                title={editing ? "完成或放弃编辑后可切换" : undefined}
                onClick={() => set_view_mode("preview")}
              >
                图表预览
              </button>
            </div>
            <span className="viz-toolbar-divider" aria-hidden="true" />
            <div
              className="viz-chart-switcher"
              role="group"
              aria-label="图表切换"
            >
              <div className="segmented-control segmented-control--compact">
                <button
                  type="button"
                  data-testid="visualize-chart-summary"
                  aria-pressed={active_chart === "summary"}
                  disabled={editing}
                  title={
                    editing ? "完成或放弃编辑后可切换" : "核心指标总览（静态）"
                  }
                  onClick={() => controller.set_active_chart("summary")}
                >
                  核心指标
                </button>
              </div>
              <span className="viz-chart-switcher-sep" aria-hidden="true" />
              <div className="segmented-control segmented-control--compact">
                {ANALYSIS_CHARTS.map((chart) => (
                  <button
                    key={chart.id}
                    type="button"
                    data-testid={`visualize-chart-${chart.id}`}
                    aria-pressed={active_chart === chart.id}
                    disabled={editing}
                    title={editing ? "完成或放弃编辑后可切换" : chart.title}
                    onClick={() => controller.set_active_chart(chart.id)}
                  >
                    {chart.label}
                  </button>
                ))}
              </div>
            </div>
            <span className="viz-toolbar-divider" aria-hidden="true" />
            <div
              className="segmented-control segmented-control--compact viz-theme-toggle"
              role="group"
              aria-label="画布主题"
            >
              <button
                type="button"
                data-testid="viz-theme-light"
                aria-label="浅色画布"
                aria-pressed={input.theme === "light"}
                title="浅色画布"
                disabled={finishing || loading || export_active}
                onClick={() => controller.change_theme("light")}
              >
                <WorkbenchIcon icon={Sun} size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                data-testid="viz-theme-dark"
                aria-label="深色画布"
                aria-pressed={input.theme === "dark"}
                title="深色画布"
                disabled={finishing || loading || export_active}
                onClick={() => controller.change_theme("dark")}
              >
                <WorkbenchIcon icon={Moon} size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="viz-toolbar-meta">
            {session.result && (
              <span
                className="viz-toolbar-file"
                title={session.result.filename}
              >
                {session.result.filename}
              </span>
            )}
            <span className="viz-toolbar-runs">
              <GroupedInteger value={input.runs_text} /> 次模拟
            </span>
          </div>

          <div
            className="viz-toolbar-actions"
            role="group"
            aria-label="可视化操作"
          >
            {editing ? (
              <>
                {render_edit_status()}
                <Button
                  ref={discard_button}
                  data-testid="visualize-discard-edit-button"
                  variant="ghost"
                  size="compact"
                  className={
                    has_unsaved_or_error ? "viz-discard-button--dirty" : ""
                  }
                  disabled={finishing || session.saving || loading}
                  onClick={handle_discard_or_exit}
                >
                  {has_unsaved_or_error ? "放弃更改" : "退出编辑"}
                </Button>
                <Button
                  data-testid="visualize-save-edit-button"
                  variant="secondary"
                  size="compact"
                  disabled={
                    !has_unsaved_or_error ||
                    finishing ||
                    session.saving ||
                    loading
                  }
                  onClick={save}
                >
                  <WorkbenchIcon icon={Save} size={14} aria-hidden="true" />
                  <span>保存</span>
                </Button>
                <Button
                  data-testid="visualize-finish-edit-button"
                  variant="primary"
                  size="compact"
                  disabled={finishing || loading || export_active}
                  onClick={() => void finish()}
                >
                  <WorkbenchIcon icon={Check} size={14} aria-hidden="true" />
                  <span>完成编辑</span>
                </Button>
              </>
            ) : (
              <>
                {has_unsaved_or_error && (
                  <>
                    {render_edit_status()}
                    <Button
                      data-testid="visualize-discard-edit-button"
                      variant="ghost"
                      size="compact"
                      className="viz-discard-button--dirty"
                      disabled={session.saving || loading || export_active}
                      onClick={handle_discard_draft}
                    >
                      放弃更改
                    </Button>
                    <Button
                      data-testid="visualize-save-edit-button"
                      variant="secondary"
                      size="compact"
                      disabled={session.saving || loading || export_active}
                      onClick={save}
                    >
                      <WorkbenchIcon icon={Save} size={14} aria-hidden="true" />
                      <span>保存</span>
                    </Button>
                    <span className="viz-toolbar-divider" aria-hidden="true" />
                  </>
                )}
                {active_view === "scene" && !static_chart && (
                  <Button
                    data-testid="visualize-replay-button"
                    variant="ghost"
                    size="compact"
                    aria-label="重播动画"
                    title="重播动画"
                    disabled={is_animating || loading || export_active}
                    onClick={() => set_replay_token((n) => n + 1)}
                  >
                    <WorkbenchIcon
                      icon={RotateCcw}
                      size={14}
                      aria-hidden="true"
                    />
                    <span>重播动画</span>
                  </Button>
                )}
                <Button
                  data-testid="visualize-change-result-button"
                  variant="secondary"
                  size="compact"
                  disabled={loading || export_active}
                  onClick={() => void on_select_result()}
                >
                  <WorkbenchIcon
                    icon={FolderOpen}
                    size={14}
                    aria-hidden="true"
                  />
                  <span>更换结果</span>
                </Button>
                <Button
                  data-testid="visualize-edit-button"
                  variant="secondary"
                  size="compact"
                  disabled={finishing || loading || export_active}
                  onClick={() => {
                    set_view_mode("scene");
                    set_edit_mode(true);
                  }}
                >
                  <WorkbenchIcon icon={Pencil} size={14} aria-hidden="true" />
                  <span>编辑</span>
                </Button>
                <Button
                  data-testid="visualize-export-button"
                  variant="primary"
                  size="compact"
                  disabled={loading || export_active}
                  onClick={on_export}
                >
                  <WorkbenchIcon icon={Download} size={14} aria-hidden="true" />
                  <span>导出素材</span>
                </Button>
              </>
            )}
          </div>
        </header>

        <div className="viz-workspace-body">
          {active_view === "scene" ? (
            <CanvasSceneViewport
              data={input}
              chart_type={active_chart}
              editing={editing}
              replay_token={replay_token}
              on_animating_change={set_is_animating}
              render_field_overlay={editing ? render_field_overlay : undefined}
            />
          ) : (
            <TauriChartPreviewPage
              data={input}
              chart_type={active_chart}
              on_chart_type_change={controller.set_active_chart}
              on_change_chart_config={controller.change_chart_config}
              filename={session.result?.filename}
              disabled={loading || session.saving || export_active}
            />
          )}

          {((!editing && (status || session.save_error)) || error) && (
            <div
              className={`result-visualize-feedback${active_view === "preview" ? " result-visualize-feedback--preview" : ""}`}
            >
              {!editing && status && <p role="status">{status}</p>}
              {error && <AlertBanner>错误：{error}</AlertBanner>}
              {!editing && session.save_error && (
                <AlertBanner>
                  <div className="viz-save-error-banner">
                    <span>保存失败：{session.save_error}</span>
                    <Button
                      variant="secondary"
                      size="compact"
                      disabled={session.saving || loading || export_active}
                      onClick={save}
                    >
                      重试保存
                    </Button>
                  </div>
                </AlertBanner>
              )}
            </div>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="renderer-placeholder">
      <ResultLoadPanel
        description="选择 GSR 文件并完成分析后，即可查看核心指标总览、累计分布、概率分布与条件达成率。"
        loading={loading}
        error={error}
        status={status}
        on_select={() => void on_select_result()}
      />
    </section>
  );
}
