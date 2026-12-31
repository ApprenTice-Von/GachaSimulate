import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import example_analysis from "../visualize/fixtures/example_analysis.json";
import example_display from "../visualize/fixtures/example_display.json";
import { ANIMATION_TOTAL_MS } from "../visualize/animation/timeline";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "../visualize/constants";
import {
  build_curve_view_model,
  type CurveViewModel,
} from "../visualize/data/curve_model";
import type { Analysis } from "../visualize/types/analysis";
import {
  clone_display_config,
  create_default_display_config,
  type ChartType,
  type DisplayConfig,
} from "../visualize/types/display_config";
import {
  get_chart_preview_size,
  SCENE_GEOMETRY,
  type Canvas2DContext,
  type EditableFieldRectMap,
} from "../visualize/canvas";
import { extract_display_fields } from "../shared/result_editor";
import type { ResultCandidateSession } from "../shared/tauri_desktop_contract";
import { CanvasChartPreview } from "./components/CanvasChartPreview";
import { CanvasSceneViewport } from "./components/CanvasSceneViewport";
import { TauriResultVisualizePage } from "./pages/TauriResultVisualizePage";
import { TauriResultSessionController } from "./tauri_result_session_controller";

const ALL_CHART_TYPES: readonly ChartType[] = [
  "summary",
  "cdf",
  "pmf",
  "hazard",
];

interface CanvasDrawRecord {
  readonly width: number;
  readonly height: number;
  readonly texts: string[];
  readonly max_note_alpha: number;
}

class FakeNode {
  readonly childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  ownerDocument: FakeDocument;
  nodeType: number;
  nodeName: string;
  _textContent = "";

  constructor(doc: FakeDocument, nodeType: number, nodeName: string) {
    this.ownerDocument = doc;
    this.nodeType = nodeType;
    this.nodeName = nodeName;
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  get previousSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }

  get textContent(): string {
    if (this.nodeType === 3) return this._textContent;
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(value: string) {
    this._textContent = String(value ?? "");
    if (this.nodeType !== 3) {
      for (const child of this.childNodes) {
        child.parentNode = null;
      }
      this.childNodes.length = 0;
    }
  }

  get nodeValue(): string {
    return this._textContent;
  }

  set nodeValue(value: string) {
    this._textContent = String(value ?? "");
  }

  appendChild<T extends FakeNode>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends FakeNode>(child: T, before: FakeNode | null): T {
    if (!before) return this.appendChild(child);
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    const idx = this.childNodes.indexOf(before);
    child.parentNode = this;
    if (idx >= 0) {
      this.childNodes.splice(idx, 0, child);
    } else {
      this.childNodes.push(child);
    }
    return child;
  }

  removeChild<T extends FakeNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly namespaceURI = "http://www.w3.org/1999/xhtml";
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  clientWidth = 960;
  clientHeight = 540;

  constructor(doc: FakeDocument, tag: string) {
    super(doc, 1, tag.toUpperCase());
    this.tagName = tag.toUpperCase();
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(value: string) {
    this.attributes.set("class", value);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(): void {}
  removeEventListener(): void {}

  findByTestId(testId: string): FakeElement | null {
    if (this.getAttribute("data-testid") === testId) return this;
    for (const child of this.childNodes) {
      if (child instanceof FakeElement) {
        const found = child.findByTestId(testId);
        if (found) return found;
      }
    }
    return null;
  }
}

class FakeCanvasElement extends FakeElement {
  width = 300;
  height = 150;
  private readonly ctx: Canvas2DContext;

  constructor(doc: FakeDocument, draws: CanvasDrawRecord[]) {
    super(doc, "canvas");
    const get_size = () => ({ width: this.width, height: this.height });
    this.ctx = create_fake_canvas_ctx(get_size, draws);
  }

  getContext(type: string): Canvas2DContext | null {
    return type === "2d" ? this.ctx : null;
  }
}

function create_fake_canvas_ctx(
  get_size: () => { width: number; height: number },
  draws: CanvasDrawRecord[],
): Canvas2DContext {
  const state_stack: Array<{
    font: string;
    globalAlpha: number;
    textAlign: CanvasTextAlign;
    textBaseline: CanvasTextBaseline;
  }> = [];
  let current_draw: {
    width: number;
    height: number;
    texts: string[];
    max_note_alpha: number;
  } | null = null;

  const parse_font_size = (font: string): number => {
    const match = /(\d+(?:\.\d+)?)px/.exec(font);
    return match ? Number(match[1]) : 36;
  };

  return {
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 10,
    globalAlpha: 1,
    font: '400 36px "IBM Plex Sans SC"',
    textAlign: "left",
    textBaseline: "alphabetic",
    save() {
      state_stack.push({
        font: this.font,
        globalAlpha: this.globalAlpha,
        textAlign: this.textAlign,
        textBaseline: this.textBaseline,
      });
    },
    restore() {
      const prev = state_stack.pop();
      if (prev) {
        this.font = prev.font;
        this.globalAlpha = prev.globalAlpha;
        this.textAlign = prev.textAlign;
        this.textBaseline = prev.textBaseline;
      }
    },
    scale() {},
    translate() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    fillRect(x, y, w, h) {
      if (x === 0 && y === 0 && w === CANVAS_WIDTH && h === CANVAS_HEIGHT) {
        const size = get_size();
        current_draw = {
          width: size.width,
          height: size.height,
          texts: [],
          max_note_alpha: 0,
        };
        draws.push(current_draw);
      }
    },
    strokeRect() {},
    clearRect(x, y, w, h) {
      const matches_preview = ALL_CHART_TYPES.some((chart) => {
        const size = get_chart_preview_size(chart);
        return w === size.width && h === size.height;
      });
      if (x === 0 && y === 0 && matches_preview) {
        const size = get_size();
        current_draw = {
          width: size.width,
          height: size.height,
          texts: [],
          max_note_alpha: 0,
        };
        draws.push(current_draw);
      }
    },
    setLineDash() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    fillText(text, _x, y) {
      if (current_draw) {
        current_draw.texts.push(text);
        if (y > 2050) {
          current_draw.max_note_alpha = Math.max(
            current_draw.max_note_alpha,
            this.globalAlpha,
          );
        }
      }
    },
    strokeText() {},
    measureText(text) {
      const size = parse_font_size(this.font);
      let width = 0;
      for (const ch of text) {
        width += ch.charCodeAt(0) > 0x7f ? size * 0.95 : size * 0.58;
      }
      return {
        width,
        actualBoundingBoxAscent: size * 0.78,
        actualBoundingBoxDescent: size * 0.22,
      };
    },
  };
}

class FakeDocument {
  readonly nodeType = 9;
  readonly nodeName = "#document";
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  readonly defaultView: Record<string, unknown>;
  readonly fonts: {
    load: () => Promise<unknown[]>;
    ready: Promise<void>;
  };
  private readonly draws: CanvasDrawRecord[];

  constructor(
    win: Record<string, unknown>,
    draws: CanvasDrawRecord[],
    fonts_ready_promise: Promise<void>,
  ) {
    this.defaultView = win;
    this.draws = draws;
    this.fonts = {
      load: async () => [],
      ready: fonts_ready_promise,
    };
    this.documentElement = new FakeElement(this, "html");
    this.body = new FakeElement(this, "body");
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): FakeElement {
    if (tag.toLowerCase() === "canvas") {
      return new FakeCanvasElement(this, this.draws);
    }
    return new FakeElement(this, tag);
  }

  createElementNS(_ns: string, tag: string): FakeElement {
    return this.createElement(tag);
  }

  createTextNode(text: string): FakeNode {
    const node = new FakeNode(this, 3, "#text");
    node._textContent = text;
    return node;
  }

  createComment(text: string): FakeNode {
    const node = new FakeNode(this, 8, "#comment");
    node._textContent = text;
    return node;
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

function make_model(
  overrides: Partial<Omit<DisplayConfig, "charts">> & {
    note?: string;
    chart_notes?: Partial<Record<ChartType, string>>;
  } = {},
): CurveViewModel {
  const base = clone_display_config(example_display as DisplayConfig);
  const { note, chart_notes, ...top_overrides } = overrides;
  const display: DisplayConfig = {
    ...base,
    ...top_overrides,
    charts: {
      summary: {
        ...base.charts.summary,
        ...(note !== undefined ? { note } : {}),
        ...(chart_notes?.summary !== undefined
          ? { note: chart_notes.summary }
          : {}),
      },
      cdf: {
        ...base.charts.cdf,
        ...(note !== undefined ? { note } : {}),
        ...(chart_notes?.cdf !== undefined ? { note: chart_notes.cdf } : {}),
      },
      pmf: {
        ...base.charts.pmf,
        ...(note !== undefined ? { note } : {}),
        ...(chart_notes?.pmf !== undefined ? { note: chart_notes.pmf } : {}),
      },
      hazard: {
        ...base.charts.hazard,
        ...(note !== undefined ? { note } : {}),
        ...(chart_notes?.hazard !== undefined
          ? { note: chart_notes.hazard }
          : {}),
      },
    },
  };
  return build_curve_view_model(example_analysis as Analysis, display);
}

function setup_viewport_env(options: { reduced_motion?: boolean } = {}) {
  const draws: CanvasDrawRecord[] = [];
  let raf_seq = 0;
  let raf_scheduled_total = 0;
  const pending_rafs = new Map<number, (ts: number) => void>();
  const resize_callbacks: Array<() => void> = [];
  const observed_nodes: FakeElement[] = [];
  let resolve_fonts!: () => void;
  const fonts_ready_promise = new Promise<void>((resolve) => {
    resolve_fonts = resolve;
  });

  const window_listeners = new Map<
    string,
    Set<(event: Record<string, unknown>) => void>
  >();

  const win: Record<string, unknown> = {
    devicePixelRatio: 1,
    HTMLIFrameElement: class FakeHTMLIFrameElement {},
    matchMedia: (query: string) => ({
      matches:
        Boolean(options.reduced_motion) &&
        query.includes("prefers-reduced-motion: reduce"),
      media: query,
    }),
    requestAnimationFrame: (cb: (ts: number) => void) => {
      raf_seq += 1;
      raf_scheduled_total += 1;
      pending_rafs.set(raf_seq, cb);
      return raf_seq;
    },
    cancelAnimationFrame: (id: number) => {
      pending_rafs.delete(id);
    },
    addEventListener: (
      type: string,
      fn: (event: Record<string, unknown>) => void,
    ) => {
      let set = window_listeners.get(type);
      if (!set) {
        set = new Set();
        window_listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (
      type: string,
      fn: (event: Record<string, unknown>) => void,
    ) => {
      window_listeners.get(type)?.delete(fn);
    },
  };

  const doc = new FakeDocument(win, draws, fonts_ready_promise);
  win.document = doc;

  class FakeResizeObserver {
    private readonly cb: () => void;
    constructor(cb: () => void) {
      this.cb = cb;
      resize_callbacks.push(cb);
    }
    observe(node: FakeElement): void {
      observed_nodes.push(node);
    }
    disconnect(): void {
      const idx = resize_callbacks.indexOf(this.cb);
      if (idx >= 0) resize_callbacks.splice(idx, 1);
    }
  }

  const prev = {
    window: (globalThis as Record<string, unknown>).window,
    document: (globalThis as Record<string, unknown>).document,
    getComputedStyle: (globalThis as Record<string, unknown>).getComputedStyle,
    ResizeObserver: (globalThis as Record<string, unknown>).ResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>)
      .IS_REACT_ACT_ENVIRONMENT,
  };

  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.document = doc;
  g.getComputedStyle = () => ({
    paddingLeft: "0px",
    paddingRight: "0px",
    paddingTop: "0px",
    paddingBottom: "0px",
  });
  g.ResizeObserver = FakeResizeObserver;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);

  const step_raf = async (timestamp: number) => {
    const entries = [...pending_rafs.entries()];
    pending_rafs.clear();
    await act(async () => {
      for (const [, cb] of entries) {
        cb(timestamp);
      }
    });
  };

  const trigger_resize = async (width: number, height: number) => {
    await act(async () => {
      for (const node of observed_nodes) {
        node.clientWidth = width;
        node.clientHeight = height;
      }
      for (const cb of [...resize_callbacks]) {
        cb();
      }
    });
  };

  const finish_fonts = async () => {
    await act(async () => {
      resolve_fonts();
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  const cleanup = async () => {
    await act(async () => {
      root.unmount();
    });
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) {
        delete g[k];
      } else {
        g[k] = v;
      }
    }
  };

  const dispatch_window_keydown = async (event: {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
  }) => {
    let prevented = false;
    const payload = {
      key: event.key,
      ctrlKey: Boolean(event.ctrlKey),
      metaKey: Boolean(event.metaKey),
      preventDefault() {
        prevented = true;
      },
    };
    await act(async () => {
      for (const listener of [...(window_listeners.get("keydown") ?? [])]) {
        listener(payload);
      }
    });
    return prevented;
  };

  return {
    root,
    container,
    draws,
    pending_rafs,
    get raf_scheduled_total() {
      return raf_scheduled_total;
    },
    step_raf,
    trigger_resize,
    finish_fonts,
    dispatch_window_keydown,
    cleanup,
  };
}

test("after replay completes, scale/resize changes redraw terminal frame without restarting animation from 0ms", async () => {
  const env = setup_viewport_env();
  try {
    const model = make_model({ note: "终态底部备注" });
    const animating_history: boolean[] = [];

    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "cdf",
          editing: false,
          replay_token: 0,
          on_animating_change: (flag) => animating_history.push(flag),
        }),
      );
    });

    // Complete initial mount animation
    assert.equal(env.pending_rafs.size, 1);
    await env.step_raf(100);
    await env.step_raf(100 + ANIMATION_TOTAL_MS);
    assert.equal(env.pending_rafs.size, 0);
    assert.equal(animating_history.at(-1), false);

    // Trigger replay via replay_token and complete the replayed animation
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "cdf",
          editing: false,
          replay_token: 1,
          on_animating_change: (flag) => animating_history.push(flag),
        }),
      );
    });
    assert.equal(env.pending_rafs.size, 1);
    assert.equal(animating_history.at(-1), true);
    await env.step_raf(500);
    await env.step_raf(500 + ANIMATION_TOTAL_MS);
    assert.equal(env.pending_rafs.size, 0);
    assert.equal(animating_history.at(-1), false);

    const root_el = env.container.findByTestId("visualize-root");
    assert.equal(root_el?.getAttribute("data-animation-state"), "idle");
    assert.equal(root_el?.getAttribute("data-load-state"), null);
    assert.equal(root_el?.getAttribute("data-render-mode"), null);
    assert.equal(env.container.findByTestId("visualize-a11y-summary"), null);

    // Resize viewport after replay completed -> MUST NOT restart animation from 0ms
    const rafs_before_resize = env.raf_scheduled_total;
    const draws_before_resize = env.draws.length;
    await env.trigger_resize(1280, 720);

    assert.equal(env.raf_scheduled_total, rafs_before_resize);
    assert.equal(env.pending_rafs.size, 0);
    assert.equal(animating_history.at(-1), false);
    assert.equal(root_el?.getAttribute("data-animation-state"), "idle");
    assert.equal(env.draws.length, draws_before_resize + 1);
    const resized_draw = env.draws.at(-1)!;
    assert.equal(resized_draw.width, 1280);
    assert.equal(resized_draw.height, 720);
    // Terminal note is visible at full opacity (proving it redrew terminal state, not 0ms)
    assert.ok(resized_draw.texts.includes("终态底部备注"));
    assert.equal(resized_draw.max_note_alpha, 1);

    // Entering and exiting edit mode after replay also stays at terminal state without restarting RAF
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "cdf",
          editing: true,
          replay_token: 1,
          on_animating_change: (flag) => animating_history.push(flag),
        }),
      );
    });
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "cdf",
          editing: false,
          replay_token: 1,
          on_animating_change: (flag) => animating_history.push(flag),
        }),
      );
    });
    assert.equal(env.raf_scheduled_total, rafs_before_resize);
    assert.equal(env.pending_rafs.size, 0);
    assert.ok(env.draws.at(-1)!.texts.includes(model.title));
  } finally {
    await env.cleanup();
  }
});

test("in edit mode, a single edit triggers exactly one redraw and preserves editable_rects reference when unchanged", async () => {
  const env = setup_viewport_env();
  try {
    const seen_rects: EditableFieldRectMap[] = [];
    const model_initial = make_model({ title: "初始标题" });

    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model_initial,
          chart_type: "summary",
          editing: true,
          render_field_overlay: (rects) => {
            seen_rects.push(rects);
            return createElement("span", { "data-testid": "overlay-probe" });
          },
        }),
      );
    });

    assert.equal(env.pending_rafs.size, 0, "pending_rafs");
    assert.equal(env.draws.length, 1, "initial draws");
    assert.ok(seen_rects.length >= 1, "initial seen_rects");
    const overlay_probe = env.container.findByTestId("overlay-probe");
    assert.ok(overlay_probe);
    const overlay_wrapper = overlay_probe.parentNode as FakeElement;
    assert.equal(overlay_wrapper.className, "");
    assert.equal(overlay_wrapper.style.position, "absolute");
    assert.equal(overlay_wrapper.style.pointerEvents, "none");
    const first_rects = seen_rects.at(-1)!;
    // Hidden editable text is not drawn on canvas during edit mode
    assert.ok(!env.draws[0].texts.includes("初始标题"));

    // Single edit on title: must trigger ONLY ONE canvas redraw and keep identical editable_rects ref
    const draws_before_edit = env.draws.length;
    const seen_before_edit = seen_rects.length;
    const model_edited = make_model({ title: "初始标题A" });
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model_edited,
          chart_type: "summary",
          editing: true,
          render_field_overlay: (rects) => {
            seen_rects.push(rects);
            return null;
          },
        }),
      );
    });

    assert.equal(env.draws.length, draws_before_edit + 1);
    assert.equal(seen_rects.length, seen_before_edit + 1);
    assert.equal(seen_rects.at(-1), first_rects);

    // Edit that changes result_item_name width updates editable_rects once with only one canvas draw
    const draws_before_wide = env.draws.length;
    const model_wide_name = make_model({
      title: "初始标题A",
      result_item_name: "这是一个更长的统计物品名称",
    });
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model_wide_name,
          chart_type: "summary",
          editing: true,
          render_field_overlay: (rects) => {
            seen_rects.push(rects);
            return null;
          },
        }),
      );
    });

    assert.equal(env.draws.length, draws_before_wide + 1);
    assert.notEqual(seen_rects.at(-1), first_rects);
    assert.ok(
      seen_rects.at(-1)!.result_item_name!.width >
        first_rects.result_item_name!.width,
    );

    // Font readiness in edit mode triggers exactly one redraw
    const draws_before_fonts = env.draws.length;
    await env.finish_fonts();
    assert.equal(env.draws.length, draws_before_fonts + 1);

    // Exiting edit mode triggers exactly one redraw and restores canvas text
    const draws_before_exit = env.draws.length;
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model_wide_name,
          chart_type: "summary",
          editing: false,
        }),
      );
    });
    assert.equal(env.draws.length, draws_before_exit + 1);
    assert.ok(env.draws.at(-1)!.texts.includes("初始标题A"));
  } finally {
    await env.cleanup();
  }
});

test("prefers_reduced_motion stays idle across mount, fonts_ready, and replay_token while redrawing on font load", async () => {
  const env = setup_viewport_env({ reduced_motion: true });
  try {
    const model = make_model({ note: "减动效备注" });

    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "cdf",
          editing: false,
          replay_token: 0,
        }),
      );
    });

    assert.equal(env.raf_scheduled_total, 0);
    assert.equal(env.draws.length, 1);
    assert.ok(env.draws[0].texts.includes("减动效备注"));
    assert.equal(env.draws[0].max_note_alpha, 1);

    // Font load triggers a single redraw without starting RAF
    await env.finish_fonts();
    assert.equal(env.raf_scheduled_total, 0);
    assert.equal(env.draws.length, 2);

    // Replay token increment is ignored under reduced motion
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "cdf",
          editing: false,
          replay_token: 1,
        }),
      );
    });
    assert.equal(env.raf_scheduled_total, 0);
  } finally {
    await env.cleanup();
  }
});

test("mid-animation resize and fonts_ready keep RAF timeline running without restarting from 0ms", async () => {
  const env = setup_viewport_env();
  try {
    const model = make_model({ note: "动画中缩放备注" });

    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "cdf",
          editing: false,
          replay_token: 0,
        }),
      );
    });

    // Advance animation partway (start_ts = 1000, elapsed = 400ms)
    await env.step_raf(1000);
    await env.step_raf(1400);
    assert.equal(env.pending_rafs.size, 1);
    const rafs_before_resize = env.raf_scheduled_total;

    // Resize + resolve fonts mid-animation -> must NOT cancel/restart RAF from 0ms
    await env.trigger_resize(1280, 720);
    await env.finish_fonts();
    assert.equal(env.raf_scheduled_total, rafs_before_resize);
    assert.equal(env.pending_rafs.size, 1);

    // Next RAF tick reaches terminal time relative to original start_ts (1000) and draws at 1280x720
    await env.step_raf(1000 + ANIMATION_TOTAL_MS);
    assert.equal(env.pending_rafs.size, 0);
    const final_draw = env.draws.at(-1)!;
    assert.equal(final_draw.width, 1280);
    assert.equal(final_draw.height, 720);
    assert.ok(final_draw.texts.includes("动画中缩放备注"));
    assert.equal(final_draw.max_note_alpha, 1);
  } finally {
    await env.cleanup();
  }
});

test("static summary skips RAF, chart_type switches manage RAF cleanly, and hazard partial EditableFieldRectMap never crashes", async () => {
  const env = setup_viewport_env();
  try {
    const model = make_model({
      chart_notes: {
        summary: "总览说明",
        cdf: "CDF说明",
        pmf: "PMF说明",
        hazard: "Hazard说明",
      },
    });
    const animating_history: boolean[] = [];

    // 1. Default summary starts idle with zero RAF scheduled and ignores replay_token
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "summary",
          editing: false,
          replay_token: 0,
          on_animating_change: (flag) => animating_history.push(flag),
        }),
      );
    });
    const root_el = env.container.findByTestId("visualize-root");
    assert.equal(env.raf_scheduled_total, 0);
    assert.equal(env.pending_rafs.size, 0);
    assert.equal(root_el?.getAttribute("data-animation-state"), "idle");
    assert.equal(animating_history.at(-1), false);
    assert.ok(env.draws.at(-1)!.texts.includes("总览说明"));

    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "summary",
          editing: false,
          replay_token: 1,
          on_animating_change: (flag) => animating_history.push(flag),
        }),
      );
    });
    assert.equal(env.raf_scheduled_total, 0);

    // 2. Switching summary -> cdf plays animation cleanly from 0ms
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "cdf",
          editing: false,
          replay_token: 1,
          on_animating_change: (flag) => animating_history.push(flag),
        }),
      );
    });
    assert.equal(env.pending_rafs.size, 1);
    assert.equal(root_el?.getAttribute("data-animation-state"), "playing");
    await env.step_raf(200);
    assert.equal(env.pending_rafs.size, 1);

    // 3. Switching mid-animation cdf -> summary cancels RAF immediately and settles to idle
    const draws_before_summary = env.draws.length;
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "summary",
          editing: false,
          replay_token: 1,
          on_animating_change: (flag) => animating_history.push(flag),
        }),
      );
    });
    assert.equal(env.pending_rafs.size, 0);
    assert.equal(root_el?.getAttribute("data-animation-state"), "idle");
    assert.equal(animating_history.at(-1), false);
    assert.ok(env.draws.length > draws_before_summary);
    assert.ok(env.draws.at(-1)!.texts.includes("总览说明"));

    // 4. Switching summary -> pmf plays animation and does NOT restart on resize/data change after completion
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "pmf",
          editing: false,
          replay_token: 1,
          on_animating_change: (flag) => animating_history.push(flag),
        }),
      );
    });
    assert.equal(env.pending_rafs.size, 1);
    await env.step_raf(500);
    await env.step_raf(500 + ANIMATION_TOTAL_MS);
    assert.equal(env.pending_rafs.size, 0);
    assert.equal(root_el?.getAttribute("data-animation-state"), "idle");

    const rafs_after_pmf = env.raf_scheduled_total;
    await env.trigger_resize(1280, 720);
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: make_model({ title: "PMF更新标题" }),
          chart_type: "pmf",
          editing: false,
          replay_token: 1,
          on_animating_change: (flag) => animating_history.push(flag),
        }),
      );
    });
    assert.equal(env.raf_scheduled_total, rafs_after_pmf);

    // 5. Partial EditableFieldRectMap on hazard omits result_item_unit cleanly without crashing
    const seen_hazard_rects: EditableFieldRectMap[] = [];
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: model,
          chart_type: "hazard",
          editing: true,
          render_field_overlay: (rects) => {
            seen_hazard_rects.push(rects);
            return null;
          },
        }),
      );
    });
    assert.ok(seen_hazard_rects.length >= 1);
    const first_hazard_rects = seen_hazard_rects.at(-1)!;
    assert.equal(first_hazard_rects.result_item_unit, undefined);
    assert.ok(first_hazard_rects.title);
    assert.ok(first_hazard_rects.note);

    // Unchanged hazard edit preserves rect object reference safely via guarded equality
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: make_model({ title: "Hazard更新标题" }),
          chart_type: "hazard",
          editing: true,
          render_field_overlay: (rects) => {
            seen_hazard_rects.push(rects);
            return null;
          },
        }),
      );
    });
    assert.equal(seen_hazard_rects.at(-1), first_hazard_rects);
  } finally {
    await env.cleanup();
  }
});

test("CanvasChartPreview uses shared fitted canvas scaling for resize, font readiness, and chart_type changes", async () => {
  const env = setup_viewport_env();
  try {
    const model = make_model({ title: "预览测试" });

    await act(async () => {
      env.root.render(
        createElement(CanvasChartPreview, { data: model, chart_type: "cdf" }),
      );
    });

    const preview_root = env.container.findByTestId("result-cdf-preview");
    const preview_canvas = env.container.findByTestId("cdf-preview-canvas");
    assert.ok(preview_root);
    assert.ok(preview_canvas);
    assert.equal(preview_canvas.getAttribute("data-chart-type"), "cdf");
    assert.ok(env.draws.length >= 1);
    const cdf_size = get_chart_preview_size("cdf");
    const expected_init_scale = Math.min(
      960 / cdf_size.width,
      540 / cdf_size.height,
      1,
    );
    assert.equal(
      env.draws.at(-1)!.width,
      Math.round(cdf_size.width * expected_init_scale),
    );
    assert.equal(
      env.draws.at(-1)!.height,
      Math.round(cdf_size.height * expected_init_scale),
    );

    const draws_before_resize = env.draws.length;
    await env.trigger_resize(1400, 700);
    assert.equal(env.draws.length, draws_before_resize + 1);
    const expected_resized_scale = Math.min(
      1400 / cdf_size.width,
      700 / cdf_size.height,
      1,
    );
    assert.equal(
      env.draws.at(-1)!.width,
      Math.round(cdf_size.width * expected_resized_scale),
    );
    assert.equal(
      env.draws.at(-1)!.height,
      Math.round(cdf_size.height * expected_resized_scale),
    );

    await env.finish_fonts();
    assert.equal(env.draws.length, draws_before_resize + 2);

    // Switching chart_type updates data-chart-type and triggers redraw
    const draws_before_switch = env.draws.length;
    await act(async () => {
      env.root.render(
        createElement(CanvasChartPreview, { data: model, chart_type: "pmf" }),
      );
    });
    assert.equal(preview_canvas.getAttribute("data-chart-type"), "pmf");
    assert.equal(env.draws.length, draws_before_switch + 1);
  } finally {
    await env.cleanup();
  }
});

function get_react_props(el: FakeElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) throw new Error(`Missing React props on <${el.tagName}>`);
  return (el as unknown as Record<string, Record<string, unknown>>)[key];
}

test("TauriResultVisualizePage coordinates chart switching, partial hazard edit overlay, preview param guard, non-edit Save/Discard, and Ctrl+S", async () => {
  const env = setup_viewport_env({ reduced_motion: true });
  try {
    const initial_display = create_default_display_config("抽数");
    const candidate: ResultCandidateSession = {
      sessionId: "sess-ui",
      filename: "ui-test.gsr",
      fields: extract_display_fields(initial_display),
      analysis: example_analysis as Analysis,
      display: initial_display,
    };

    let save_should_fail = false;
    let save_calls = 0;

    const controller = new TauriResultSessionController({
      selectGsrResult: async () => candidate,
      openSimulationResult: async () => candidate,
      confirmResultSession: async () => ({
        confirmed: true,
        activeSessionId: candidate.sessionId,
      }),
      saveResultFields: async (req) => {
        save_calls += 1;
        if (save_should_fail) {
          throw new Error("disk read-only");
        }
        return {
          sessionId: req.sessionId,
          display: {
            display_version: 3,
            ...req.fields,
          },
        };
      },
    });
    assert.equal(await controller.select_result(), true);

    let export_active = false;
    const render_page = async () => {
      await act(async () => {
        env.root.render(
          createElement(TauriResultVisualizePage, {
            controller,
            session: controller.get_snapshot(),
            on_select_result: controller.select_result,
            export_active,
            on_export: () => {},
          }),
        );
      });
    };

    await render_page();

    // 1. Default summary hides replay button and selects summary button
    assert.equal(
      env.container
        .findByTestId("visualize-chart-summary")
        ?.getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(env.container.findByTestId("visualize-replay-button"), null);

    // 1b. Focus result_item_unit on summary edit mode, exit via Escape (clean), then verify save_error anchors safely on hazard where result_item_unit is absent
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("visualize-edit-button")!)
          .onClick as () => void
      )();
    });
    await render_page();
    await act(async () => {
      (
        get_react_props(
          env.container.findByTestId("visualize-field-result-item-unit")!,
        ).onFocus as () => void
      )();
    });
    await env.dispatch_window_keydown({ key: "Escape" });
    await render_page();
    assert.equal(env.container.findByTestId("visualize-field-title"), null);

    // 2. Switching to hazard and entering edit mode renders only 5 fields (omits result_item_unit)
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("visualize-chart-hazard")!)
          .onClick as () => void
      )();
    });
    await render_page();
    assert.ok(env.container.findByTestId("visualize-replay-button"));

    await act(async () => {
      (
        get_react_props(env.container.findByTestId("visualize-edit-button")!)
          .onClick as () => void
      )();
    });
    await render_page();

    // Chart switcher disabled in edit mode; hazard omits result_item_unit
    assert.equal(
      get_react_props(env.container.findByTestId("visualize-chart-cdf")!)
        .disabled,
      true,
    );
    assert.ok(env.container.findByTestId("visualize-field-title"));
    assert.ok(env.container.findByTestId("visualize-field-note"));
    assert.equal(
      env.container.findByTestId("visualize-field-result-item-unit"),
      null,
    );

    // Save error while last_field was previously "result_item_unit" still anchors visibly on a present field
    save_should_fail = true;
    controller.change_chart_note("hazard", "触发锚点回退错误");
    await render_page();
    await act(async () => {
      (
        get_react_props(
          env.container.findByTestId("visualize-save-edit-button")!,
        ).onClick as () => void
      )();
      await Promise.resolve();
      await Promise.resolve();
    });
    await render_page();
    assert.match(env.container.textContent, /保存失败：disk read-only/);
    save_should_fail = false;

    // Editing note in hazard edit mode updates draft.charts.hazard.note only
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("visualize-field-note")!)
          .onChange as (e: { currentTarget: { value: string } }) => void
      )({ currentTarget: { value: "条件达成率专属说明" } });
    });
    await render_page();
    assert.equal(
      controller.get_snapshot().draft?.charts.hazard.note,
      "条件达成率专属说明",
    );
    assert.equal(controller.get_snapshot().draft?.charts.cdf.note, "");

    // Discard exits edit mode cleanly
    await act(async () => {
      (
        get_react_props(
          env.container.findByTestId("visualize-discard-edit-button")!,
        ).onClick as () => void
      )();
    });
    await render_page();
    assert.equal(env.container.findByTestId("visualize-field-title"), null);

    // 3. Switch to Chart Preview -> PMF -> invalid custom bin_width is guarded; valid param shows non-edit toolbar Save/Discard
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("visualize-view-preview")!)
          .onClick as () => void
      )();
    });
    await render_page();
    assert.ok(env.container.findByTestId("chart-preview-page"));

    await act(async () => {
      (
        get_react_props(env.container.findByTestId("preview-chart-pmf")!)
          .onClick as () => void
      )();
    });
    await render_page();
    assert.equal(controller.get_snapshot().active_chart, "pmf");

    // Invalid custom bin_width ("0") shows inline error and NEVER mutates draft
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("preview-pmf-bin-input")!)
          .onChange as (e: { currentTarget: { value: string } }) => void
      )({ currentTarget: { value: "0" } });
    });
    await render_page();
    assert.ok(env.container.findByTestId("preview-pmf-bin-error"));
    assert.equal(controller.get_snapshot().draft?.charts.pmf.bin_width, null);
    assert.equal(
      env.container.findByTestId("visualize-save-edit-button"),
      null,
    );

    // Valid custom bin_width ("8") commits to draft and exposes non-edit Save + Discard in toolbar
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("preview-pmf-bin-input")!)
          .onChange as (e: { currentTarget: { value: string } }) => void
      )({ currentTarget: { value: "8" } });
    });
    await render_page();
    assert.equal(env.container.findByTestId("preview-pmf-bin-error"), null);
    assert.equal(controller.get_snapshot().draft?.charts.pmf.bin_width, 8);
    assert.ok(env.container.findByTestId("visualize-save-edit-button"));
    assert.ok(env.container.findByTestId("visualize-discard-edit-button"));
    assert.match(env.container.textContent, /1 处未保存/);

    // Escape outside edit_mode does NOT discard or hijack view
    const esc_prevented = await env.dispatch_window_keydown({ key: "Escape" });
    assert.equal(esc_prevented, false);
    assert.equal(controller.get_snapshot().draft?.charts.pmf.bin_width, 8);
    assert.ok(env.container.findByTestId("chart-preview-page"));

    // Switching back to Full Scene renders shared session.preview live (with unsaved PMF param)
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("visualize-view-scene")!)
          .onClick as () => void
      )();
    });
    await render_page();
    assert.ok(env.container.findByTestId("visualize-root"));
    assert.equal(controller.get_snapshot().preview?.charts.pmf.bin_width, 8);
    assert.equal(controller.get_snapshot().model?.charts.pmf.bin_width, null);

    // Switch back to Chart Preview for save-error decoupling check
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("visualize-view-preview")!)
          .onClick as () => void
      )();
    });
    await render_page();

    // 4. Save error while in Chart Preview does NOT yank user into Full Scene text-edit mode!
    save_should_fail = true;
    await act(async () => {
      (
        get_react_props(
          env.container.findByTestId("visualize-save-edit-button")!,
        ).onClick as () => void
      )();
      await Promise.resolve();
      await Promise.resolve();
    });
    await render_page();
    assert.equal(controller.get_snapshot().save_error, "disk read-only");
    assert.ok(env.container.findByTestId("chart-preview-page"));
    assert.equal(env.container.findByTestId("visualize-field-title"), null);
    assert.match(env.container.textContent, /disk read-only/);

    // 5. Ctrl+S is ignored while export_active is true, and saves when export_active is false!
    save_should_fail = false;
    export_active = true;
    await render_page();
    const calls_before_blocked_ctrl_s = save_calls;
    await env.dispatch_window_keydown({ key: "s", ctrlKey: true });
    assert.equal(save_calls, calls_before_blocked_ctrl_s);

    export_active = false;
    await render_page();
    await env.dispatch_window_keydown({ key: "s", ctrlKey: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await render_page();
    assert.equal(save_calls, calls_before_blocked_ctrl_s + 1);
    assert.equal(controller.get_snapshot().save_error, null);
    assert.equal(controller.get_snapshot().model?.charts.pmf.bin_width, 8);
    assert.equal(
      env.container.findByTestId("visualize-save-edit-button"),
      null,
    );
  } finally {
    await env.cleanup();
  }
});

test("CanvasSceneViewport and CanvasChartPreview expose data-canvas-theme and redraw on theme switches", async () => {
  const env = setup_viewport_env({ reduced_motion: true });
  try {
    const dark_model = make_model({ theme: "dark", title: "深色主题测试" });
    const light_model = make_model({ theme: "light", title: "浅色主题测试" });

    // 1. CanvasSceneViewport dark -> light
    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: dark_model,
          chart_type: "summary",
          editing: false,
        }),
      );
    });
    const scene_root = env.container.findByTestId("visualize-root");
    assert.equal(scene_root?.getAttribute("data-canvas-theme"), "dark");
    const draws_after_dark = env.draws.length;
    const rafs_before_theme_switch = env.raf_scheduled_total;

    await act(async () => {
      env.root.render(
        createElement(CanvasSceneViewport, {
          data: light_model,
          chart_type: "summary",
          editing: false,
        }),
      );
    });
    assert.equal(scene_root?.getAttribute("data-canvas-theme"), "light");
    assert.equal(env.draws.length, draws_after_dark + 1);
    assert.equal(env.raf_scheduled_total, rafs_before_theme_switch);

    // 2. CanvasChartPreview dark -> light
    await act(async () => {
      env.root.render(
        createElement(CanvasChartPreview, {
          data: dark_model,
          chart_type: "cdf",
        }),
      );
    });
    const preview_root = env.container.findByTestId("result-cdf-preview");
    assert.equal(preview_root?.getAttribute("data-canvas-theme"), "dark");
    const preview_draws_after_dark = env.draws.length;

    await act(async () => {
      env.root.render(
        createElement(CanvasChartPreview, {
          data: light_model,
          chart_type: "cdf",
        }),
      );
    });
    assert.equal(preview_root?.getAttribute("data-canvas-theme"), "light");
    assert.equal(env.draws.length, preview_draws_after_dark + 1);
  } finally {
    await env.cleanup();
  }
});

test("TauriResultVisualizePage toolbar theme toggle updates Full Scene and Chart Preview, stays enabled in edit mode, and drives Save/Discard", async () => {
  const env = setup_viewport_env({ reduced_motion: true });
  try {
    const initial_display = create_default_display_config("抽数", "dark");
    const candidate: ResultCandidateSession = {
      sessionId: "sess-theme-ui",
      filename: "theme-ui.gsr",
      fields: extract_display_fields(initial_display),
      analysis: example_analysis as Analysis,
      display: initial_display,
    };

    const saved_themes: string[] = [];
    const controller = new TauriResultSessionController({
      selectGsrResult: async () => candidate,
      openSimulationResult: async () => candidate,
      confirmResultSession: async () => ({
        confirmed: true,
        activeSessionId: candidate.sessionId,
      }),
      saveResultFields: async (req) => {
        saved_themes.push(req.fields.theme);
        return {
          sessionId: req.sessionId,
          display: {
            display_version: 3,
            ...req.fields,
          },
        };
      },
    });
    assert.equal(await controller.select_result(), true);

    let export_active = false;
    const render_page = async () => {
      await act(async () => {
        env.root.render(
          createElement(TauriResultVisualizePage, {
            controller,
            session: controller.get_snapshot(),
            on_select_result: controller.select_result,
            export_active,
            on_export: () => {},
          }),
        );
      });
    };

    await render_page();

    // Initial dark state
    assert.equal(
      env.container
        .findByTestId("viz-theme-dark")
        ?.getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      env.container
        .findByTestId("viz-theme-light")
        ?.getAttribute("aria-pressed"),
      "false",
    );
    assert.equal(
      env.container
        .findByTestId("visualize-root")
        ?.getAttribute("data-canvas-theme"),
      "dark",
    );
    assert.equal(
      env.container.findByTestId("visualize-save-edit-button"),
      null,
    );

    // Toggle to light in Full Scene -> marks 1 dirty, updates viewport, propagates to Chart Preview
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("viz-theme-light")!)
          .onClick as () => void
      )();
    });
    await render_page();
    assert.equal(
      env.container
        .findByTestId("viz-theme-light")
        ?.getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      env.container
        .findByTestId("visualize-root")
        ?.getAttribute("data-canvas-theme"),
      "light",
    );
    assert.match(env.container.textContent, /1 处未保存/);
    assert.ok(env.container.findByTestId("visualize-save-edit-button"));
    assert.ok(env.container.findByTestId("visualize-discard-edit-button"));

    await act(async () => {
      (
        get_react_props(env.container.findByTestId("visualize-view-preview")!)
          .onClick as () => void
      )();
    });
    await render_page();
    assert.equal(
      env.container
        .findByTestId("result-cdf-preview")
        ?.getAttribute("data-canvas-theme"),
      "light",
    );

    // Discard reverts theme back to dark across preview and clears dirty buttons
    await act(async () => {
      (
        get_react_props(
          env.container.findByTestId("visualize-discard-edit-button")!,
        ).onClick as () => void
      )();
    });
    await render_page();
    assert.equal(saved_themes.length, 0);
    assert.equal(
      env.container
        .findByTestId("result-cdf-preview")
        ?.getAttribute("data-canvas-theme"),
      "dark",
    );
    assert.equal(
      env.container
        .findByTestId("viz-theme-dark")
        ?.getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      env.container.findByTestId("visualize-save-edit-button"),
      null,
    );

    // Enter edit mode -> theme toggle remains ENABLED while view/chart switchers are disabled
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("visualize-edit-button")!)
          .onClick as () => void
      )();
    });
    await render_page();
    assert.equal(
      get_react_props(env.container.findByTestId("visualize-view-preview")!)
        .disabled,
      true,
    );
    assert.equal(
      get_react_props(env.container.findByTestId("viz-theme-light")!).disabled,
      false,
    );
    assert.equal(
      get_react_props(env.container.findByTestId("viz-theme-dark")!).disabled,
      false,
    );

    // Toggle light while in edit mode and save
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("viz-theme-light")!)
          .onClick as () => void
      )();
    });
    await render_page();
    assert.equal(
      env.container
        .findByTestId("visualize-root")
        ?.getAttribute("data-canvas-theme"),
      "light",
    );
    assert.match(env.container.textContent, /1 处未保存/);

    await act(async () => {
      (
        get_react_props(
          env.container.findByTestId("visualize-save-edit-button")!,
        ).onClick as () => void
      )();
      await Promise.resolve();
      await Promise.resolve();
    });
    await render_page();
    assert.deepEqual(saved_themes, ["light"]);
    assert.equal(controller.get_snapshot().model?.theme, "light");

    // During active export, theme toggles are disabled
    export_active = true;
    await render_page();
    assert.equal(
      get_react_props(env.container.findByTestId("viz-theme-light")!).disabled,
      true,
    );
    assert.equal(
      get_react_props(env.container.findByTestId("viz-theme-dark")!).disabled,
      true,
    );
  } finally {
    await env.cleanup();
  }
});

test("TauriResultVisualizePage edit overlay keeps title/subtitle and top-right meta rows vertically non-overlapping at compact scales", async () => {
  const env = setup_viewport_env({ reduced_motion: true });
  try {
    const initial_display = create_default_display_config("抽数");
    const candidate: ResultCandidateSession = {
      sessionId: "sess-compact-overlay",
      filename: "compact-overlay.gsr",
      fields: extract_display_fields(initial_display),
      analysis: example_analysis as Analysis,
      display: initial_display,
    };

    const controller = new TauriResultSessionController({
      selectGsrResult: async () => candidate,
      openSimulationResult: async () => candidate,
      confirmResultSession: async () => ({
        confirmed: true,
        activeSessionId: candidate.sessionId,
      }),
      saveResultFields: async (req) => ({
        sessionId: req.sessionId,
        display: {
          display_version: 3,
          ...req.fields,
        },
      }),
    });
    assert.equal(await controller.select_result(), true);

    const render_page = async () => {
      await act(async () => {
        env.root.render(
          createElement(TauriResultVisualizePage, {
            controller,
            session: controller.get_snapshot(),
            on_select_result: controller.select_result,
            export_active: false,
            on_export: () => {},
          }),
        );
      });
    };

    await render_page();
    await act(async () => {
      (
        get_react_props(env.container.findByTestId("visualize-edit-button")!)
          .onClick as () => void
      )();
    });
    await render_page();

    const field_box = (test_id: string) => {
      const input = env.container.findByTestId(test_id);
      assert.ok(input, `expected ${test_id} to be rendered`);
      const wrapper = input.parentNode as FakeElement | null;
      assert.ok(wrapper, `expected ${test_id} wrapper`);
      const top = Number.parseFloat(wrapper.style.top);
      const height = Number.parseFloat(wrapper.style.height);
      assert.ok(Number.isFinite(top) && Number.isFinite(height));
      return { top, height, bottom: top + height };
    };

    const title_box = field_box("visualize-field-title");
    const subtitle_box = field_box("visualize-field-subtitle");
    const target_box = field_box("visualize-field-target");
    const name_box = field_box("visualize-field-result-item-name");
    const unit_box = field_box("visualize-field-result-item-unit");
    const note_box = field_box("visualize-field-note");

    // scale = 960 / 3840 = 0.25 in FakeElement default viewport
    const scale = 960 / CANVAS_WIDTH;
    const row1_top = SCENE_GEOMETRY.meta_rows[1].y * scale;
    const row1_bottom =
      (SCENE_GEOMETRY.meta_rows[1].y + SCENE_GEOMETRY.meta_rows[1].height) *
      scale;

    assert.ok(
      subtitle_box.top >= title_box.bottom + 2,
      `subtitle top (${subtitle_box.top}) must stay clear below title bottom (${title_box.bottom})`,
    );
    assert.ok(
      target_box.bottom <= row1_top,
      `target bottom (${target_box.bottom}) must stay above meta row 1 top (${row1_top})`,
    );
    assert.ok(
      name_box.top >= row1_bottom,
      `result_item_name top (${name_box.top}) must stay below meta row 1 bottom (${row1_bottom})`,
    );
    assert.ok(unit_box.height >= 22);
    assert.ok(note_box.height >= 22);
  } finally {
    await env.cleanup();
  }
});
