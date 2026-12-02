import { useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Check,
  Download,
  FolderOpen,
  Pencil,
  RotateCcw,
  Save,
} from "lucide-react";
import type { EditableFieldRectMap } from "../../visualize/canvas";
import type { DisplayField } from "../../visualize/types/display_config";
import { AlertBanner } from "../components/AlertBanner";
import { Button } from "../components/Button";
import { CanvasSceneViewport } from "../components/CanvasSceneViewport";
import { GroupedInteger } from "../components/GroupedInteger";
import { ResultLoadPanel } from "../components/ResultLoadPanel";
import { WorkbenchIcon } from "../components/WorkbenchIcon";
import type {
  TauriResultSessionController,
  TauriResultSessionState,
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

type VisualizeViewMode = "scene" | "preview";

function count_dirty_fields(session: TauriResultSessionState): number {
  if (!session.result || !session.draft) return 0;
  let count = 0;
  for (const key of FIELD_ORDER) {
    if (session.draft[key] !== session.result.fields[key]) {
      count += 1;
    }
  }
  return count;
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

  const editing = edit_mode || Boolean(session.save_error);
  const active_view: VisualizeViewMode = editing ? "scene" : view_mode;
  const input = editing ? session.preview : session.model;
  const dirty_count = count_dirty_fields(session);
  const is_dirty = dirty_count > 0;
  const has_unsaved_or_error = is_dirty || Boolean(session.save_error);

  const save = useCallback(() => {
    set_edit_mode(true);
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

  const handle_discard_or_exit = useCallback(async () => {
    if (has_unsaved_or_error) {
      if (await controller.discard_draft()) {
        set_edit_mode(false);
      }
      return;
    }
    set_edit_mode(false);
  }, [controller, has_unsaved_or_error]);

  // Keyboard shortcuts in edit mode: Ctrl+S saves atomically, Escape exits when clean or focuses discard when dirty.
  useEffect(() => {
    if (!editing) return;
    const on_keydown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (
          has_unsaved_or_error &&
          !finishing &&
          !session.saving &&
          !session.discarding &&
          !loading
        ) {
          save();
        }
        return;
      }
      if (event.key === "Escape") {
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
    finishing,
    has_unsaved_or_error,
    loading,
    save,
    session.discarding,
    session.saving,
  ]);

  const render_edit_status = () => {
    if (session.discarding) {
      return (
        <span className="viz-edit-status" role="status">
          正在放弃更改…
        </span>
      );
    }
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

  const render_field_overlay = (rects: EditableFieldRectMap, scale: number) =>
    FIELD_ORDER.map((field) => {
      const rect = rects[field];
      const align_right =
        field === "target" ||
        field === "result_item_name" ||
        field === "result_item_unit";
      const above_error = field === "note";
      const tag_right = field === "result_item_unit";
      const field_dirty = Boolean(
        session.result &&
        session.draft &&
        session.draft[field] !== session.result.fields[field],
      );
      const scaled_h = rect.height * scale;
      const box_h = Math.max(22, scaled_h);
      const box_top = rect.y * scale + (scaled_h - box_h) / 2;

      return (
        <span
          key={field}
          className={`scene-edit-field canvas-edit-field${field_dirty ? " canvas-edit-field--dirty" : ""}`}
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
            readOnly={finishing || session.discarding}
            value={session.draft?.[field] ?? ""}
            style={{
              width: "100%",
              height: "100%",
              fontSize: `${Math.max(12, rect.font_size * scale)}px`,
              fontWeight: rect.font_weight,
              fontFamily: rect.font_family,
              lineHeight: rect.line_height,
              color: rect.color,
              textAlign: rect.text_align,
              boxSizing: "border-box",
              padding: "0 4px",
            }}
            onFocus={() => set_last_field(field)}
            onChange={(event) => {
              set_last_field(field);
              controller.change_field(field, event.currentTarget.value);
            }}
          />
          {session.save_error && last_field === field && (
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
              <button
                type="button"
                disabled={session.discarding || session.saving}
                onClick={save}
              >
                重试保存
              </button>
            </span>
          )}
        </span>
      );
    });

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
              className="segmented-control"
              role="group"
              aria-label="可视化视图"
            >
              <button
                type="button"
                className="segmented-control-item"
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
                className="segmented-control-item"
                data-testid="visualize-view-preview"
                aria-pressed={active_view === "preview"}
                disabled={editing}
                title={editing ? "完成或放弃编辑后可切换" : undefined}
                onClick={() => set_view_mode("preview")}
              >
                图表预览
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
                  disabled={
                    finishing || session.saving || session.discarding || loading
                  }
                  onClick={() => void handle_discard_or_exit()}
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
                    session.discarding ||
                    loading
                  }
                  onClick={save}
                >
                  <Save size={14} aria-hidden="true" />
                  <span>保存</span>
                </Button>
                <Button
                  data-testid="visualize-finish-edit-button"
                  variant="primary"
                  size="compact"
                  disabled={
                    finishing || loading || session.discarding || export_active
                  }
                  onClick={() => void finish()}
                >
                  <Check size={14} aria-hidden="true" />
                  <span>完成编辑</span>
                </Button>
              </>
            ) : (
              <>
                {active_view === "scene" && (
                  <Button
                    data-testid="visualize-replay-button"
                    variant="ghost"
                    size="compact"
                    aria-label="重播动画"
                    title="重播动画"
                    disabled={is_animating || loading || export_active}
                    onClick={() => set_replay_token((n) => n + 1)}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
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
                  <FolderOpen size={14} aria-hidden="true" />
                  <span>更换结果</span>
                </Button>
                <Button
                  data-testid="visualize-edit-button"
                  variant="secondary"
                  size="compact"
                  disabled={
                    finishing || loading || session.discarding || export_active
                  }
                  onClick={() => {
                    set_view_mode("scene");
                    set_edit_mode(true);
                  }}
                >
                  <Pencil size={14} aria-hidden="true" />
                  <span>编辑</span>
                </Button>
                <Button
                  data-testid="visualize-export-button"
                  variant="primary"
                  size="compact"
                  disabled={loading || export_active}
                  onClick={on_export}
                >
                  <Download size={14} aria-hidden="true" />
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
              editing={editing}
              replay_token={replay_token}
              on_animating_change={set_is_animating}
              render_field_overlay={editing ? render_field_overlay : undefined}
            />
          ) : (
            <TauriChartPreviewPage
              data={input}
              filename={session.result?.filename}
            />
          )}

          {!editing && (status || error) && (
            <div className="result-visualize-feedback">
              {status && <p role="status">{status}</p>}
              {error && <AlertBanner>错误：{error}</AlertBanner>}
            </div>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="renderer-placeholder result-load-page">
      <ResultLoadPanel
        description="选择 GSR 文件并完成分析后，即可查看 CDF 曲线、核心统计量和达成路径分布。"
        loading={loading}
        error={error}
        status={status}
        on_select={() => void on_select_result()}
      />
    </section>
  );
}
