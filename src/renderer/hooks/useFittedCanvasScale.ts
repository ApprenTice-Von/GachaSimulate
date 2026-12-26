import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { wait_for_canvas_fonts } from "../../visualize/canvas";

export interface FittedCanvasSurface {
  readonly ctx: CanvasRenderingContext2D;
  readonly render_scale: number;
}

export interface UseFittedCanvasScaleOptions {
  readonly design_width: number;
  readonly design_height: number;
  readonly initial_scale?: number;
}

export interface UseFittedCanvasScaleResult {
  readonly container_ref: RefObject<HTMLDivElement | null>;
  readonly canvas_ref: RefObject<HTMLCanvasElement | null>;
  readonly scale: number;
  readonly display_width: number;
  readonly display_height: number;
  readonly fonts_ready: boolean;
  readonly prepare_canvas_context: () => FittedCanvasSurface | null;
}

/**
 * Shared Canvas 2D viewport sizing hook: tracks container resize to fit fixed
 * design coordinates proportionally (never enlarging >1), waits for bundled
 * fonts, and synchronizes canvas backing-store dimensions with devicePixelRatio.
 */
export function useFittedCanvasScale({
  design_width,
  design_height,
  initial_scale = 0.25,
}: UseFittedCanvasScaleOptions): UseFittedCanvasScaleResult {
  const container_ref = useRef<HTMLDivElement>(null);
  const canvas_ref = useRef<HTMLCanvasElement>(null);
  const [scale, set_scale] = useState(initial_scale);
  const [fonts_ready, set_fonts_ready] = useState(false);

  useLayoutEffect(() => {
    const node = container_ref.current;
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
      const next = Math.min(avail_w / design_width, avail_h / design_height, 1);
      if (Number.isFinite(next) && next > 0) {
        set_scale(next);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [design_width, design_height]);

  useEffect(() => {
    let active = true;
    void wait_for_canvas_fonts().then(() => {
      if (active) set_fonts_ready(true);
    });
    return () => {
      active = false;
    };
  }, []);

  const prepare_canvas_context = useCallback((): FittedCanvasSurface | null => {
    const canvas = canvas_ref.current;
    if (!canvas) return null;
    const dpr =
      typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const render_scale = Math.min(1, Math.max(0.1, scale * dpr));
    const target_w = Math.max(1, Math.round(design_width * render_scale));
    const target_h = Math.max(1, Math.round(design_height * render_scale));
    if (canvas.width !== target_w || canvas.height !== target_h) {
      canvas.width = target_w;
      canvas.height = target_h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    return {
      ctx,
      render_scale: target_w / design_width,
    };
  }, [design_width, design_height, scale]);

  return {
    container_ref,
    canvas_ref,
    scale,
    display_width: design_width * scale,
    display_height: design_height * scale,
    fonts_ready,
    prepare_canvas_context,
  };
}
