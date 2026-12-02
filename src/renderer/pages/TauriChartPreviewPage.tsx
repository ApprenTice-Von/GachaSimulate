import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  BarChart3,
  Check,
  Copy,
  Layers,
  TrendingUp,
} from "lucide-react";
import type {
  CurveViewModel,
  ExactStatisticMetric,
} from "../../visualize/data/curve_model";
import type { StatisticKey } from "../../visualize/types/cdf";
import { Button } from "../components/Button";
import { CanvasChartPreview } from "../components/CanvasChartPreview";
import { GroupedInteger } from "../components/GroupedInteger";

const QUANTILE_ROWS: readonly StatisticKey[] = [
  "MIN",
  "P5",
  "P25",
  "P50",
  "P75",
  "P95",
  "MAX",
];

const SHORT_LABELS: Readonly<Record<StatisticKey, string>> = {
  MIN: "最小",
  P5: "5%",
  P25: "25%",
  P50: "中位",
  P75: "75%",
  P95: "95%",
  MAX: "最大",
  MEAN: "均值",
};

function metric_tone_class(key: StatisticKey): string {
  if (key === "P50") return "inspector-reading-row--p50";
  if (key === "P95") return "inspector-reading-row--p95";
  if (key === "MEAN") return "inspector-reading-row--mean";
  return "inspector-reading-row--neutral";
}

function ReadingRow({
  metric,
  unit,
}: {
  metric: ExactStatisticMetric;
  unit: string;
}) {
  return (
    <li className={`inspector-reading-row ${metric_tone_class(metric.key)}`}>
      <span className="inspector-reading-swatch" aria-hidden="true" />
      <span className="inspector-reading-key">{metric.key}</span>
      <span className="inspector-reading-label">
        {SHORT_LABELS[metric.key]}
      </span>
      <span className="inspector-reading-value">
        <span className="inspector-reading-number">
          <GroupedInteger value={metric.value_text} />
        </span>
        {unit && <small className="inspector-reading-unit">{unit}</small>}
      </span>
    </li>
  );
}

export function TauriChartPreviewPage({
  data,
  filename,
  on_return,
}: {
  data: CurveViewModel;
  filename?: string;
  on_return?: () => void;
}) {
  const [copied, set_copied] = useState(false);
  const timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer_ref.current !== null) {
        clearTimeout(timer_ref.current);
      }
    };
  }, []);

  const metrics_by_key = new Map<StatisticKey, ExactStatisticMetric>(
    data.metrics.map((m) => [m.key, m]),
  );
  const quantile_metrics = QUANTILE_ROWS.map((key) =>
    metrics_by_key.get(key),
  ).filter((m): m is ExactStatisticMetric => Boolean(m));
  const mean_metric = metrics_by_key.get("MEAN");

  const handle_copy_readings = async () => {
    const all_metrics = mean_metric
      ? [...quantile_metrics, mean_metric]
      : quantile_metrics;
    const tsv = all_metrics
      .map((metric) =>
        data.result_item_unit
          ? `${metric.key}\t${metric.value_text}\t${data.result_item_unit}`
          : `${metric.key}\t${metric.value_text}`,
      )
      .join("\n");
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(tsv);
        set_copied(true);
        if (timer_ref.current !== null) clearTimeout(timer_ref.current);
        timer_ref.current = setTimeout(() => set_copied(false), 1800);
      }
    } catch {
      // Clipboard may be unavailable in headless/restricted environments.
    }
  };

  return (
    <section
      className="chart-preview-layout"
      aria-label="图表预览"
      data-testid="chart-preview-page"
    >
      <div className="chart-preview-stage">
        <CanvasChartPreview data={data} />
      </div>

      <aside
        className="chart-preview-inspector workbench-scroll-region"
        aria-label="图表检查器"
      >
        {on_return && (
          <div className="inspector-section inspector-section--return">
            <Button variant="secondary" size="compact" onClick={on_return}>
              <ArrowLeft size={14} aria-hidden="true" />
              <span>返回完整画面</span>
            </Button>
          </div>
        )}

        <div className="inspector-section">
          <h2 className="inspector-heading">图表类型</h2>
          <div className="inspector-chart-list" role="list">
            <button
              type="button"
              className="inspector-chart-item inspector-chart-item--active"
              aria-current="true"
            >
              <TrendingUp size={15} strokeWidth={1.8} aria-hidden="true" />
              <span className="inspector-chart-name">累计分布 (CDF)</span>
            </button>
            <button
              type="button"
              className="inspector-chart-item inspector-chart-item--planned"
              disabled
            >
              <BarChart3 size={15} strokeWidth={1.8} aria-hidden="true" />
              <span className="inspector-chart-name">概率分布 / 直方图</span>
              <span className="inspector-planned-badge">规划中</span>
            </button>
            <button
              type="button"
              className="inspector-chart-item inspector-chart-item--planned"
              disabled
            >
              <Layers size={15} strokeWidth={1.8} aria-hidden="true" />
              <span className="inspector-chart-name">达成路径拆解</span>
              <span className="inspector-planned-badge">规划中</span>
            </button>
          </div>
        </div>

        <div className="inspector-section">
          <div className="inspector-section-header">
            <h2 className="inspector-heading">分位数读数</h2>
            <Button
              variant="ghost"
              size="compact"
              className="inspector-copy-button"
              onClick={() => void handle_copy_readings()}
            >
              {copied ? (
                <>
                  <Check size={13} aria-hidden="true" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <Copy size={13} aria-hidden="true" />
                  <span>复制读数</span>
                </>
              )}
            </Button>
          </div>
          <ul className="inspector-readings" aria-label="分位数读数列表">
            {quantile_metrics.map((metric) => (
              <ReadingRow
                key={metric.key}
                metric={metric}
                unit={data.result_item_unit}
              />
            ))}
            {mean_metric && (
              <>
                <li className="inspector-reading-divider" aria-hidden="true" />
                <ReadingRow metric={mean_metric} unit={data.result_item_unit} />
              </>
            )}
          </ul>
        </div>

        <div className="inspector-section">
          <h2 className="inspector-heading">数据摘要</h2>
          <dl className="inspector-summary">
            <div>
              <dt>结果指标</dt>
              <dd data-testid="preview-result-item">
                <span className="inspector-summary-name">
                  {data.result_item.name}
                </span>
                <code>{data.result_item.id}</code>
              </dd>
            </div>
            <div>
              <dt>累计模拟次数</dt>
              <dd data-testid="preview-runs">
                <GroupedInteger value={data.runs_text} />
              </dd>
            </div>
            <div>
              <dt>统计物品总量</dt>
              <dd data-testid="preview-total-result">
                <GroupedInteger value={data.total_result_text} />
                {data.result_item_unit && (
                  <small className="preview-summary-unit">
                    {` ${data.result_item_unit}`}
                  </small>
                )}
              </dd>
            </div>
            {filename && (
              <div>
                <dt>来源文件</dt>
                <dd className="inspector-summary-file" title={filename}>
                  {filename}
                </dd>
              </div>
            )}
          </dl>
        </div>
      </aside>
    </section>
  );
}
