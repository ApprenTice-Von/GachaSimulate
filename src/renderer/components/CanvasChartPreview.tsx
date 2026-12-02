import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ANIMATION_TOTAL_MS } from "../../visualize/animation/timeline";
import {
  CDF_CHART_SIZE,
  render_cdf_preview,
  wait_for_canvas_fonts,
} from "../../visualize/canvas";
import type { CurveViewModel } from "../../visualize/data/curve_model";

export interface CanvasChartPreviewProps {
  readonly data: CurveViewModel;
}

/**
 * Renders the standalone 2800x1400 CDF chart region on a scaled Canvas 2D
 * fitted cleanly within both available width and height at its exact 2:1
 * design aspect ratio, framed by rectilinear stage crop marks.
 */
export function CanvasChartPreview({ data }: CanvasChartPreviewProps) {
  const host_ref = useRef<HTMLDivElement>(null);
  const canvas_ref = useRef<HTMLCanvasElement>(null);
  const [scale, set_scale] = useState(0.3);
  const [fonts_ready, set_fonts_ready] = useState(false);

  useLayoutEffect(() => {
    const node = host_ref.current;
    if (!node) return;
    const measure = () => {
      const style = getComputedStyle(node);
      const pad_x =
        (parseFloat(style.paddingLeft) || 0) +
        (parseFloat(style.paddingRight) || 0);
      const pad_y =
        (parseFloat(style.paddingTop) || 0) +
        (parseFloat(style.paddingBottom) || 0);
      const avail_w = Math.max(1, node.clientWidth - pad_x);
      const avail_h = Math.max(1, node.clientHeight - pad_y);
      const next = Math.min(
        avail_w / CDF_CHART_SIZE.width,
        avail_h / CDF_CHART_SIZE.height,
        1,
      );
      if (Number.isFinite(next) && next > 0) {
        set_scale(next);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    void wait_for_canvas_fonts().then(() => {
      if (active) set_fonts_ready(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const canvas = canvas_ref.current;
    if (!canvas) return;
    const dpr =
      typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const render_scale = Math.min(1, Math.max(0.1, scale * dpr));
    const target_w = Math.max(
      1,
      Math.round(CDF_CHART_SIZE.width * render_scale),
    );
    const target_h = Math.max(
      1,
      Math.round(CDF_CHART_SIZE.height * render_scale),
    );
    if (canvas.width !== target_w || canvas.height !== target_h) {
      canvas.width = target_w;
      canvas.height = target_h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    render_cdf_preview(ctx, data, {
      elapsed_ms: ANIMATION_TOTAL_MS,
      scale: target_w / CDF_CHART_SIZE.width,
    });
  }, [data, scale, fonts_ready]);

  const display_w = CDF_CHART_SIZE.width * scale;
  const display_h = CDF_CHART_SIZE.height * scale;

  return (
    <div
      className="visualize-scope chart-preview-host"
      ref={host_ref}
      data-testid="result-cdf-preview"
    >
      <div
        className="chart-preview-frame"
        style={{
          width: display_w,
          height: display_h,
        }}
      >
        <canvas
          ref={canvas_ref}
          data-testid="cdf-preview-canvas"
          aria-label="模拟结果分布 CDF 预览"
          style={{
            width: display_w,
            height: display_h,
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
