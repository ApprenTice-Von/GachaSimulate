import { ChartColumn } from "lucide-react";
import type { CurveViewModel } from "../../visualize/data/curve_model";
import { Button } from "../components/Button";
import { CanvasChartPreview } from "../components/CanvasChartPreview";
import { PageHeader } from "../components/PageHeader";
import { Panel } from "../components/Panel";

export function TauriChartPreviewPage({
  data,
  on_return,
}: {
  data: CurveViewModel;
  on_return: () => void;
}) {
  return (
    <section className="renderer-placeholder chart-preview-page">
      <PageHeader
        icon={ChartColumn}
        title="图表预览"
        actions={
          <Button variant="secondary" onClick={on_return}>
            返回完整画面
          </Button>
        }
      />
      <Panel
        className="result-cdf-preview"
        data-testid="result-cdf-preview"
        kicker="CDF"
        title="模拟结果分布"
      >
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
      </Panel>
    </section>
  );
}
