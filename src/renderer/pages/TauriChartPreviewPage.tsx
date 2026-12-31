import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  BarChart2,
  Check,
  Copy,
  LayoutGrid,
  TrendingUp,
} from "lucide-react";
import type {
  CurveViewModel,
  ExactStatisticMetric,
} from "../../visualize/data/curve_model";
import { derive_cdf_range_model } from "../../visualize/data/distribution";
import { derive_hazard_model } from "../../visualize/data/hazard";
import { derive_pmf_model } from "../../visualize/data/pmf";
import type { StatisticKey } from "../../visualize/types/cdf";
import {
  DISPLAY_CONFIG_MAX_BIN_WIDTH,
  type CdfMarkerMode,
  type ChartDisplayConfigs,
  type ChartType,
  type ChartXRange,
} from "../../visualize/types/display_config";
import { Button } from "../components/Button";
import { CanvasChartPreview } from "../components/CanvasChartPreview";
import { GroupedInteger } from "../components/GroupedInteger";
import { WorkbenchIcon } from "../components/WorkbenchIcon";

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

const X_RANGE_OPTIONS: readonly {
  readonly value: ChartXRange;
  readonly label: string;
}[] = [
  { value: "all", label: "全部" },
  { value: "p995", label: "P99.5" },
  { value: "p99", label: "P99" },
];

const CDF_MARKER_OPTIONS: readonly {
  readonly value: CdfMarkerMode;
  readonly label: string;
}[] = [
  { value: "all", label: "全部" },
  { value: "key", label: "仅核心" },
  { value: "none", label: "无标记" },
];

const BIN_WIDTH_PRESETS: readonly {
  readonly key: string;
  readonly value: number | null;
  readonly label: string;
}[] = [
  { key: "auto", value: null, label: "自动" },
  { key: "1", value: 1, label: "1" },
  { key: "5", value: 5, label: "5" },
  { key: "10", value: 10, label: "10" },
];

const MAX_BIN_WIDTH_BIGINT = BigInt(DISPLAY_CONFIG_MAX_BIN_WIDTH);

export type BinWidthParseResult =
  | { readonly ok: true; readonly value: number | null }
  | { readonly ok: false; readonly error: string };

export function parse_bin_width_input(raw: string): BinWidthParseResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      error: "分箱步长必须为正整数，或留空使用自动分箱。",
    };
  }
  const parsed = BigInt(trimmed);
  if (parsed < 1n) {
    return {
      ok: false,
      error: "分箱步长必须大于等于 1。",
    };
  }
  if (parsed > MAX_BIN_WIDTH_BIGINT) {
    return {
      ok: false,
      error: `分箱步长不能超过 ${DISPLAY_CONFIG_MAX_BIN_WIDTH}。`,
    };
  }
  return { ok: true, value: Number(parsed) };
}

function format_percent(ratio: number): string {
  const pct = Math.max(0, Math.min(100, ratio * 100));
  if (pct === 0) return "0%";
  if (pct >= 10) return `${pct.toFixed(1)}%`;
  if (pct >= 0.1) return `${pct.toFixed(2)}%`;
  return `${pct.toFixed(3)}%`;
}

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

function BinWidthControl({
  value,
  test_id_prefix,
  disabled,
  on_commit,
}: {
  value: number | null;
  test_id_prefix: string;
  disabled?: boolean;
  on_commit: (next: number | null) => void;
}) {
  const [input_text, set_input_text] = useState(() =>
    value === null ? "" : String(value),
  );
  const [error, set_error] = useState<string | null>(null);
  const prev_value_ref = useRef(value);

  useEffect(() => {
    if (prev_value_ref.current !== value) {
      prev_value_ref.current = value;
      set_input_text(value === null ? "" : String(value));
      set_error(null);
    }
  }, [value]);

  const handle_preset = (preset: number | null) => {
    prev_value_ref.current = preset;
    set_input_text(preset === null ? "" : String(preset));
    set_error(null);
    on_commit(preset);
  };

  const handle_input_change = (raw: string) => {
    set_input_text(raw);
    const parsed = parse_bin_width_input(raw);
    if (!parsed.ok) {
      set_error(parsed.error);
      return;
    }
    set_error(null);
    prev_value_ref.current = parsed.value;
    on_commit(parsed.value);
  };

  const handle_blur = () => {
    if (error === null) {
      set_input_text(value === null ? "" : String(value));
    }
  };

  return (
    <div className="inspector-param-group">
      <span className="inspector-param-label">分箱步长</span>
      <div
        className="segmented-control segmented-control--fill"
        role="group"
        aria-label="分箱步长预设"
      >
        {BIN_WIDTH_PRESETS.map((preset) => (
          <button
            key={preset.key}
            type="button"
            data-testid={`${test_id_prefix}-bin-preset-${preset.key}`}
            aria-pressed={error === null && value === preset.value}
            disabled={disabled}
            onClick={() => handle_preset(preset.value)}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <input
        type="text"
        inputMode="numeric"
        className={`field-control field-control--mono inspector-bin-input${error ? " inspector-bin-input--invalid" : ""}`}
        data-testid={`${test_id_prefix}-bin-input`}
        aria-label="自定义分箱步长"
        aria-invalid={error ? true : undefined}
        placeholder="自定义正整数（空=自动）"
        disabled={disabled}
        value={input_text}
        onChange={(event) => handle_input_change(event.currentTarget.value)}
        onBlur={handle_blur}
      />
      {error && (
        <p
          className="inspector-param-error"
          data-testid={`${test_id_prefix}-bin-error`}
          role="alert"
        >
          {error}
        </p>
      )}
    </div>
  );
}

export interface TauriChartPreviewPageProps {
  readonly data: CurveViewModel;
  readonly chart_type?: ChartType;
  readonly on_chart_type_change?: (chart: ChartType) => void;
  readonly on_change_chart_config?: <K extends ChartType>(
    chart_type: K,
    patch: Partial<ChartDisplayConfigs[K]>,
  ) => void;
  readonly filename?: string;
  readonly disabled?: boolean;
}

export function TauriChartPreviewPage({
  data,
  chart_type = "summary",
  on_chart_type_change,
  on_change_chart_config,
  filename,
  disabled = false,
}: TauriChartPreviewPageProps) {
  const [copied, set_copied] = useState(false);
  const timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer_ref.current !== null) {
        clearTimeout(timer_ref.current);
      }
    };
  }, []);

  const metrics_by_key = useMemo(
    () =>
      new Map<StatisticKey, ExactStatisticMetric>(
        data.metrics.map((m) => [m.key, m]),
      ),
    [data.metrics],
  );
  const quantile_metrics = useMemo(
    () =>
      QUANTILE_ROWS.map((key) => metrics_by_key.get(key)).filter(
        (m): m is ExactStatisticMetric => Boolean(m),
      ),
    [metrics_by_key],
  );
  const mean_metric = metrics_by_key.get("MEAN");

  const cdf_model = useMemo(
    () =>
      chart_type === "cdf"
        ? derive_cdf_range_model(data, data.charts.cdf.x_range)
        : null,
    [chart_type, data],
  );

  const pmf_model = useMemo(
    () =>
      chart_type === "pmf"
        ? derive_pmf_model(data, {
            bin_width: data.charts.pmf.bin_width,
            x_range: data.charts.pmf.x_range,
          })
        : null,
    [chart_type, data],
  );

  const hazard_model = useMemo(
    () =>
      chart_type === "hazard"
        ? derive_hazard_model(data, {
            bin_width: data.charts.hazard.bin_width,
          })
        : null,
    [chart_type, data],
  );

  const build_copy_tsv = (): string => {
    const unit = data.result_item_unit;
    if (chart_type === "pmf" && pmf_model) {
      const rows: string[] = [];
      if (pmf_model.mode_bin) {
        rows.push(
          `MODE\t${pmf_model.mode_bin.label}\t${format_percent(pmf_model.mode_bin.probability)}`,
        );
      }
      rows.push(
        `IQR\t${pmf_model.iqr.p25.toString()}-${pmf_model.iqr.p75.toString()}\t${pmf_model.iqr.span.toString()}`,
      );
      const p50 = metrics_by_key.get("P50");
      if (p50) rows.push(`P50\t${p50.value_text}${unit ? `\t${unit}` : ""}`);
      if (mean_metric) {
        rows.push(`MEAN\t${mean_metric.value_text}${unit ? `\t${unit}` : ""}`);
      }
      rows.push(`BIN_WIDTH\t${pmf_model.effective_bin_width.toString()}`);
      if (pmf_model.is_truncated) {
        rows.push(`TAIL_RATIO\t${format_percent(pmf_model.tail_ratio)}`);
      }
      return rows.join("\n");
    }

    if (chart_type === "hazard" && hazard_model) {
      const rows: string[] = [];
      if (hazard_model.is_degenerate) {
        rows.push(`HAZARD\t${hazard_model.degenerate_reason ?? "退化分布"}`);
      } else {
        if (hazard_model.baseline_rate !== null) {
          rows.push(`BASELINE\t${format_percent(hazard_model.baseline_rate)}`);
        }
        if (hazard_model.reliable_peak) {
          rows.push(
            `PEAK\t${hazard_model.reliable_peak.label}\t${format_percent(hazard_model.reliable_peak.rate)}`,
          );
        }
        if (hazard_model.reliable_cutoff_draw !== null) {
          rows.push(
            `RELIABLE_MAX\t${hazard_model.reliable_cutoff_draw.toString()}`,
          );
        }
        rows.push(`BIN_WIDTH\t${hazard_model.effective_bin_width.toString()}`);
      }
      return rows.join("\n");
    }

    const all_metrics = mean_metric
      ? [...quantile_metrics, mean_metric]
      : quantile_metrics;
    const rows = all_metrics.map((metric) =>
      unit
        ? `${metric.key}\t${metric.value_text}\t${unit}`
        : `${metric.key}\t${metric.value_text}`,
    );
    if (chart_type === "summary") {
      rows.push(`MEAN_LEVEL\t${format_percent(data.statistic.MEAN_LEVEL)}`);
    } else if (chart_type === "cdf" && cdf_model?.is_truncated) {
      rows.push(`CLIP_MAX\t${cdf_model.clip_max.toString()}`);
      rows.push(`TAIL_RATIO\t${format_percent(cdf_model.tail_ratio)}`);
    }
    return rows.join("\n");
  };

  const handle_copy_readings = async () => {
    const tsv = build_copy_tsv();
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

  const readings_heading =
    chart_type === "summary"
      ? "核心指标读数"
      : chart_type === "cdf"
        ? "分位数读数"
        : chart_type === "pmf"
          ? "分布形态读数"
          : "条件达成率读数";

  const unit = data.result_item_unit;

  return (
    <section
      className="chart-preview-layout"
      aria-label="图表预览"
      data-testid="chart-preview-page"
    >
      <div className="chart-preview-stage">
        <CanvasChartPreview data={data} chart_type={chart_type} />
      </div>

      <aside
        className="chart-preview-inspector workbench-scroll-region"
        aria-label="图表检查器"
      >
        <div className="inspector-section">
          <h2 className="inspector-heading">图表类型</h2>
          <div className="inspector-chart-groups">
            <div className="inspector-chart-group">
              <div className="inspector-chart-group-label">
                结果总览（静态）
              </div>
              <div className="inspector-chart-list" role="list">
                <button
                  type="button"
                  data-testid="preview-chart-summary"
                  className={`inspector-chart-item${chart_type === "summary" ? " inspector-chart-item--active" : ""}`}
                  aria-current={chart_type === "summary" ? "true" : undefined}
                  onClick={() => on_chart_type_change?.("summary")}
                >
                  <WorkbenchIcon
                    icon={LayoutGrid}
                    size={15}
                    aria-hidden="true"
                  />
                  <span className="inspector-chart-name">核心指标总览</span>
                </button>
              </div>
            </div>

            <div className="inspector-chart-group">
              <div className="inspector-chart-group-label">分析图表</div>
              <div className="inspector-chart-list" role="list">
                <button
                  type="button"
                  data-testid="preview-chart-cdf"
                  className={`inspector-chart-item${chart_type === "cdf" ? " inspector-chart-item--active" : ""}`}
                  aria-current={chart_type === "cdf" ? "true" : undefined}
                  onClick={() => on_chart_type_change?.("cdf")}
                >
                  <WorkbenchIcon
                    icon={TrendingUp}
                    size={15}
                    aria-hidden="true"
                  />
                  <span className="inspector-chart-name">累计分布 CDF</span>
                </button>
                <button
                  type="button"
                  data-testid="preview-chart-pmf"
                  className={`inspector-chart-item${chart_type === "pmf" ? " inspector-chart-item--active" : ""}`}
                  aria-current={chart_type === "pmf" ? "true" : undefined}
                  onClick={() => on_chart_type_change?.("pmf")}
                >
                  <WorkbenchIcon
                    icon={BarChart2}
                    size={15}
                    aria-hidden="true"
                  />
                  <span className="inspector-chart-name">概率分布 PMF</span>
                </button>
                <button
                  type="button"
                  data-testid="preview-chart-hazard"
                  className={`inspector-chart-item${chart_type === "hazard" ? " inspector-chart-item--active" : ""}`}
                  aria-current={chart_type === "hazard" ? "true" : undefined}
                  onClick={() => on_chart_type_change?.("hazard")}
                >
                  <WorkbenchIcon icon={Activity} size={15} aria-hidden="true" />
                  <span className="inspector-chart-name">
                    条件达成率 Hazard
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {chart_type !== "summary" && (
          <div className="inspector-section" data-testid="preview-chart-params">
            <h2 className="inspector-heading">图表参数</h2>
            <div className="inspector-params">
              {chart_type === "cdf" && (
                <>
                  <div className="inspector-param-group">
                    <span className="inspector-param-label">横轴范围</span>
                    <div
                      className="segmented-control segmented-control--fill"
                      role="group"
                      aria-label="CDF 横轴范围"
                    >
                      {X_RANGE_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          data-testid={`preview-cdf-xrange-${option.value}`}
                          aria-pressed={
                            data.charts.cdf.x_range === option.value
                          }
                          disabled={disabled}
                          onClick={() =>
                            on_change_chart_config?.("cdf", {
                              x_range: option.value,
                            })
                          }
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="inspector-param-group">
                    <span className="inspector-param-label">标记层级</span>
                    <div
                      className="segmented-control segmented-control--fill"
                      role="group"
                      aria-label="CDF 标记层级"
                    >
                      {CDF_MARKER_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          data-testid={`preview-cdf-markers-${option.value}`}
                          aria-pressed={
                            data.charts.cdf.markers === option.value
                          }
                          disabled={disabled}
                          onClick={() =>
                            on_change_chart_config?.("cdf", {
                              markers: option.value,
                            })
                          }
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {chart_type === "pmf" && (
                <>
                  <BinWidthControl
                    key="pmf"
                    value={data.charts.pmf.bin_width}
                    test_id_prefix="preview-pmf"
                    disabled={disabled}
                    on_commit={(bin_width) =>
                      on_change_chart_config?.("pmf", { bin_width })
                    }
                  />
                  <div className="inspector-param-group">
                    <span className="inspector-param-label">横轴范围</span>
                    <div
                      className="segmented-control segmented-control--fill"
                      role="group"
                      aria-label="PMF 横轴范围"
                    >
                      {X_RANGE_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          data-testid={`preview-pmf-xrange-${option.value}`}
                          aria-pressed={
                            data.charts.pmf.x_range === option.value
                          }
                          disabled={disabled}
                          onClick={() =>
                            on_change_chart_config?.("pmf", {
                              x_range: option.value,
                            })
                          }
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <label className="inspector-param-toggle">
                    <input
                      type="checkbox"
                      data-testid="preview-pmf-reference-lines"
                      checked={data.charts.pmf.show_reference_lines}
                      disabled={disabled}
                      onChange={(event) =>
                        on_change_chart_config?.("pmf", {
                          show_reference_lines: event.currentTarget.checked,
                        })
                      }
                    />
                    <span>显示 P50 / MEAN / P95 参考线</span>
                  </label>
                </>
              )}

              {chart_type === "hazard" && (
                <>
                  <BinWidthControl
                    key="hazard"
                    value={data.charts.hazard.bin_width}
                    test_id_prefix="preview-hazard"
                    disabled={disabled}
                    on_commit={(bin_width) =>
                      on_change_chart_config?.("hazard", { bin_width })
                    }
                  />
                  <label className="inspector-param-toggle">
                    <input
                      type="checkbox"
                      data-testid="preview-hazard-confidence-band"
                      checked={data.charts.hazard.show_confidence_band}
                      disabled={disabled}
                      onChange={(event) =>
                        on_change_chart_config?.("hazard", {
                          show_confidence_band: event.currentTarget.checked,
                        })
                      }
                    />
                    <span>显示 Wilson 95% 置信带</span>
                  </label>
                  <label className="inspector-param-toggle">
                    <input
                      type="checkbox"
                      data-testid="preview-hazard-low-sample-tail"
                      checked={data.charts.hazard.show_low_sample_tail}
                      disabled={disabled}
                      onChange={(event) =>
                        on_change_chart_config?.("hazard", {
                          show_low_sample_tail: event.currentTarget.checked,
                        })
                      }
                    />
                    <span>虚线续绘低样本尾部</span>
                  </label>
                </>
              )}
            </div>
          </div>
        )}

        <div className="inspector-section">
          <div className="inspector-section-header">
            <h2 className="inspector-heading">{readings_heading}</h2>
            <Button
              variant="ghost"
              size="compact"
              className="inspector-copy-button"
              onClick={() => void handle_copy_readings()}
            >
              {copied ? (
                <>
                  <WorkbenchIcon icon={Check} size={13} aria-hidden="true" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <WorkbenchIcon icon={Copy} size={13} aria-hidden="true" />
                  <span>复制读数</span>
                </>
              )}
            </Button>
          </div>

          {(chart_type === "summary" || chart_type === "cdf") && (
            <>
              <ul className="inspector-readings" aria-label="分位数读数列表">
                {quantile_metrics.map((metric) => (
                  <ReadingRow key={metric.key} metric={metric} unit={unit} />
                ))}
                {mean_metric && (
                  <>
                    <li
                      className="inspector-reading-divider"
                      aria-hidden="true"
                    />
                    <ReadingRow metric={mean_metric} unit={unit} />
                  </>
                )}
              </ul>
              {chart_type === "summary" && (
                <p className="inspector-context-note">
                  ≤ 均值占比：{format_percent(data.statistic.MEAN_LEVEL)}
                </p>
              )}
              {chart_type === "cdf" && cdf_model?.is_truncated && (
                <p className="inspector-context-note">
                  横轴截断至{" "}
                  <GroupedInteger value={cdf_model.clip_max.toString()} />
                  {unit ? ` ${unit}` : ""} · 尾外{" "}
                  {format_percent(cdf_model.tail_ratio)}
                </p>
              )}
            </>
          )}

          {chart_type === "pmf" && pmf_model && (
            <dl className="inspector-context-stats">
              <div>
                <dt>众数 / 峰值区间</dt>
                <dd>
                  {pmf_model.mode_bin ? (
                    <>
                      <span>{pmf_model.mode_bin.label}</span>
                      {unit && (
                        <small className="preview-summary-unit">
                          {` ${unit}`}
                        </small>
                      )}
                      <span className="inspector-context-sub">
                        {format_percent(pmf_model.mode_bin.probability)}
                      </span>
                    </>
                  ) : (
                    "—"
                  )}
                </dd>
              </div>
              <div>
                <dt>IQR（P25 – P75）</dt>
                <dd>
                  <GroupedInteger value={pmf_model.iqr.p25.toString()} /> –{" "}
                  <GroupedInteger value={pmf_model.iqr.p75.toString()} />
                  <span className="inspector-context-sub">
                    跨度{" "}
                    <GroupedInteger value={pmf_model.iqr.span.toString()} />
                  </span>
                </dd>
              </div>
              <div>
                <dt>中位 / 均值</dt>
                <dd>
                  <GroupedInteger value={data.statistic.P50.text} /> /{" "}
                  <GroupedInteger value={data.statistic.MEAN.text} />
                  {unit && (
                    <small className="preview-summary-unit">{` ${unit}`}</small>
                  )}
                </dd>
              </div>
              <div>
                <dt>分箱口径</dt>
                <dd>
                  {pmf_model.mode === "discrete" ? "离散精确" : "等宽分箱"}（
                  {pmf_model.is_manual_bin_width ? "手动" : "自动"}箱宽{" "}
                  <GroupedInteger
                    value={pmf_model.effective_bin_width.toString()}
                  />
                  ）
                </dd>
              </div>
              {pmf_model.is_truncated && (
                <div>
                  <dt>横轴截断</dt>
                  <dd>
                    至 <GroupedInteger value={pmf_model.clip_max.toString()} />
                    <span className="inspector-context-sub">
                      尾外 {format_percent(pmf_model.tail_ratio)}
                    </span>
                  </dd>
                </div>
              )}
            </dl>
          )}

          {chart_type === "hazard" && hazard_model && (
            <>
              {hazard_model.is_degenerate ? (
                <p className="inspector-context-note">
                  {hazard_model.degenerate_reason}
                </p>
              ) : (
                <dl className="inspector-context-stats">
                  <div>
                    <dt>前段基线率</dt>
                    <dd>
                      {hazard_model.baseline_rate !== null
                        ? format_percent(hazard_model.baseline_rate)
                        : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt>可靠段峰值</dt>
                    <dd>
                      {hazard_model.reliable_peak ? (
                        <>
                          {format_percent(hazard_model.reliable_peak.rate)}
                          <span className="inspector-context-sub">
                            @ {hazard_model.reliable_peak.label}
                          </span>
                        </>
                      ) : (
                        "—"
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>可靠分析上限</dt>
                    <dd>
                      {hazard_model.reliable_cutoff_draw !== null ? (
                        <GroupedInteger
                          value={hazard_model.reliable_cutoff_draw.toString()}
                        />
                      ) : (
                        "—"
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>分箱口径</dt>
                    <dd>
                      {hazard_model.mode === "step" ? "单步" : "区间聚合"}（
                      {hazard_model.is_manual_bin_width ? "手动" : "自动"}步长{" "}
                      <GroupedInteger
                        value={hazard_model.effective_bin_width.toString()}
                      />
                      ）
                    </dd>
                  </div>
                </dl>
              )}
              {hazard_model.is_small_sample &&
                hazard_model.min_reliable_survivors !== null && (
                  <p className="inspector-context-note">
                    小样本模式：可靠阈值为幸存样本 ≥{" "}
                    {hazard_model.min_reliable_survivors}
                  </p>
                )}
              {hazard_model.has_low_sample_tail && (
                <p className="inspector-context-note">
                  低样本尾部：
                  {data.charts.hazard.show_low_sample_tail
                    ? "虚线续绘"
                    : "已在可靠上限截断"}
                </p>
              )}
            </>
          )}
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
                {unit && (
                  <small className="preview-summary-unit">{` ${unit}`}</small>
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
