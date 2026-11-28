import { ChartColumn } from "lucide-react";
import type { CurveViewModel } from "../../visualize/data/curve_model";
import { Button } from "../components/Button";
import { CanvasChartPreview } from "../components/CanvasChartPreview";
import { WorkbenchIcon } from "../components/WorkbenchIcon";

export function TauriChartPreviewPage({
  data,
  on_return,
}: {
  data: CurveViewModel;
  on_return: () => void;
}) {
  return (
    <section className="renderer-placeholder chart-preview-page">
      <header className="page-heading chart-preview-header">
        <div className="renderer-placeholder-mark" aria-hidden="true">
          <WorkbenchIcon icon={ChartColumn} size={20} />
        </div>
        <h1 className="page-title">图表预览</h1>
        <Button variant="secondary" onClick={on_return}>
          返回完整画面
        </Button>
      </header>
      <section
        className="instrument-panel result-cdf-preview"
        data-testid="result-cdf-preview"
      >
        <div className="panel-heading">
          <div>
            <p className="panel-kicker">CDF</p>
            <h2 className="panel-title">模拟结果分布</h2>
          </div>
        </div>
        <dl className="preview-summary">
          <div>
            <dt>结果指标</dt>
            <dd data-testid="preview-result-item">
              <code>{data.result_item.id}</code>
            </dd>
          </div>
          <div>
            <dt>累计模拟次数</dt>
            <dd data-testid="preview-runs">{data.runs_text}</dd>
          </div>
          <div>
            <dt>统计物品总量</dt>
            <dd data-testid="preview-total-result">
              {data.total_result_text}
              {data.result_item_unit && (
                <small className="preview-summary-unit">
                  {` ${data.result_item_unit}`}
                </small>
              )}
            </dd>
          </div>
        </dl>
        <div className="result-cdf-chart workbench-scroll-region">
          <CanvasChartPreview data={data} />
        </div>
      </section>
    </section>
  );
}
