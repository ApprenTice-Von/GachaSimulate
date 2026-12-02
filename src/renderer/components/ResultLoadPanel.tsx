import { BarChart3, FolderOpen } from "lucide-react";
import { AlertBanner } from "./AlertBanner";
import { Button } from "./Button";
import { WorkbenchIcon } from "./WorkbenchIcon";

export function ResultLoadPanel({
  description,
  loading,
  error,
  status,
  on_select,
}: {
  description: string;
  loading: boolean;
  error?: string | null;
  status?: string;
  on_select: () => void;
}) {
  return (
    <div className="result-load-state" data-testid="result-load-state">
      <div className="instrument-panel result-load-panel">
        <div className="result-load-icon" aria-hidden="true">
          <WorkbenchIcon icon={BarChart3} size={24} />
        </div>
        <h1>载入模拟结果</h1>
        <p>{description}</p>
        <Button
          type="button"
          data-testid="result-select-gsr-button"
          disabled={loading}
          onClick={on_select}
        >
          <WorkbenchIcon icon={FolderOpen} size={14} aria-hidden="true" />
          {loading ? "正在载入…" : "选择 GSR"}
        </Button>
        {status && (
          <p className="result-load-status" role="status">
            {status}
          </p>
        )}
        {error && (
          <AlertBanner className="result-load-error">错误：{error}</AlertBanner>
        )}
      </div>
    </div>
  );
}
