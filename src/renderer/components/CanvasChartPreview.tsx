import { useEffect } from "react";
import { ANIMATION_TOTAL_MS } from "../../visualize/animation/timeline";
import {
  get_chart_preview_size,
  render_chart_preview,
} from "../../visualize/canvas";
import type { CurveViewModel } from "../../visualize/data/curve_model";
import type { ChartType } from "../../visualize/types/display_config";
import { useFittedCanvasScale } from "../hooks/useFittedCanvasScale";

const PREVIEW_ARIA_LABELS: Readonly<Record<ChartType, string>> = {
  summary: "核心指标总览预览",
  cdf: "累计分布 CDF 预览",
  pmf: "概率分布 PMF 预览",
  hazard: "条件达成率 Hazard 预览",
};

export interface CanvasChartPreviewProps {
  readonly data: CurveViewModel;
  readonly chart_type?: ChartType;
}

/**
 * Renders the standalone preview canvas for the active chart type on a scaled
 * Canvas 2D fitted cleanly within both available width and height at its exact
 * design aspect ratio, framed by rectilinear stage crop marks.
 */
export function CanvasChartPreview({
  data,
  chart_type = "summary",
}: CanvasChartPreviewProps) {
  const preview_size = get_chart_preview_size(chart_type);
  const {
    container_ref,
    canvas_ref,
    scale,
    display_width,
    display_height,
    fonts_ready,
    prepare_canvas_context,
  } = useFittedCanvasScale({
    design_width: preview_size.width,
    design_height: preview_size.height,
    initial_scale: 0.3,
  });

  useEffect(() => {
    const surface = prepare_canvas_context();
    if (!surface) return;
    render_chart_preview(surface.ctx, data, {
      chart_type,
      elapsed_ms: ANIMATION_TOTAL_MS,
      scale: surface.render_scale,
    });
  }, [chart_type, data, fonts_ready, prepare_canvas_context]);

  return (
    <div
      className="visualize-scope chart-preview-host"
      ref={container_ref}
      data-testid="result-cdf-preview"
      data-canvas-theme={data.theme}
    >
      <div
        className="chart-preview-frame"
        style={{
          width: display_width,
          height: display_height,
        }}
      >
        <canvas
          ref={canvas_ref}
          data-testid="cdf-preview-canvas"
          data-chart-type={chart_type}
          aria-label={PREVIEW_ARIA_LABELS[chart_type]}
          style={{
            width: display_width,
            height: display_height,
            display: "block",
          }}
        />
      </div>
      <div className="viz-stage-readout" aria-hidden="true">
        {preview_size.width} × {preview_size.height} · {Math.round(scale * 100)}
        %
      </div>
    </div>
  );
}
