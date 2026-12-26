import { useEffect } from "react";
import { ANIMATION_TOTAL_MS } from "../../visualize/animation/timeline";
import { CDF_CHART_SIZE, render_cdf_preview } from "../../visualize/canvas";
import type { CurveViewModel } from "../../visualize/data/curve_model";
import { useFittedCanvasScale } from "../hooks/useFittedCanvasScale";

export interface CanvasChartPreviewProps {
  readonly data: CurveViewModel;
}

/**
 * Renders the standalone 2800x1400 CDF chart region on a scaled Canvas 2D
 * fitted cleanly within both available width and height at its exact 2:1
 * design aspect ratio, framed by rectilinear stage crop marks.
 */
export function CanvasChartPreview({ data }: CanvasChartPreviewProps) {
  const {
    container_ref,
    canvas_ref,
    scale,
    display_width,
    display_height,
    fonts_ready,
    prepare_canvas_context,
  } = useFittedCanvasScale({
    design_width: CDF_CHART_SIZE.width,
    design_height: CDF_CHART_SIZE.height,
    initial_scale: 0.3,
  });

  useEffect(() => {
    const surface = prepare_canvas_context();
    if (!surface) return;
    render_cdf_preview(surface.ctx, data, {
      elapsed_ms: ANIMATION_TOTAL_MS,
      scale: surface.render_scale,
    });
  }, [data, fonts_ready, prepare_canvas_context]);

  return (
    <div
      className="visualize-scope chart-preview-host"
      ref={container_ref}
      data-testid="result-cdf-preview"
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
          aria-label="模拟结果分布 CDF 预览"
          style={{
            width: display_width,
            height: display_height,
            display: "block",
          }}
        />
      </div>
      <div className="viz-stage-readout" aria-hidden="true">
        {CDF_CHART_SIZE.width} × {CDF_CHART_SIZE.height} ·{" "}
        {Math.round(scale * 100)}%
      </div>
    </div>
  );
}
