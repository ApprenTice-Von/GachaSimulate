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
import type { DisplayConfig } from "../visualize/types/display_config";
import {
  CDF_CHART_SIZE,
  type Canvas2DContext,
  type EditableFieldRectMap,
} from "../visualize/canvas";
import { CanvasChartPreview } from "./components/CanvasChartPreview";
import { CanvasSceneViewport } from "./components/CanvasSceneViewport";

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
    font: "400 36px SourceHanSansSC",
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
      if (
        x === 0 &&
        y === 0 &&
        w === CDF_CHART_SIZE.width &&
        h === CDF_CHART_SIZE.height
      ) {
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

function make_model(overrides: Partial<DisplayConfig> = {}): CurveViewModel {
  return build_curve_view_model(example_analysis as Analysis, {
    ...(example_display as DisplayConfig),
    ...overrides,
  });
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
    addEventListener: () => {},
    removeEventListener: () => {},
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
      seen_rects.at(-1)!.result_item_name.width >
        first_rects.result_item_name.width,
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

test("CanvasChartPreview uses shared fitted canvas scaling for resize and font readiness", async () => {
  const env = setup_viewport_env();
  try {
    const model = make_model({ title: "预览测试" });

    await act(async () => {
      env.root.render(createElement(CanvasChartPreview, { data: model }));
    });

    const preview_root = env.container.findByTestId("result-cdf-preview");
    const preview_canvas = env.container.findByTestId("cdf-preview-canvas");
    assert.ok(preview_root);
    assert.ok(preview_canvas);
    assert.ok(env.draws.length >= 1);
    assert.equal(env.draws.at(-1)!.width, 960);
    assert.equal(env.draws.at(-1)!.height, 480);

    const draws_before_resize = env.draws.length;
    await env.trigger_resize(1400, 700);
    assert.equal(env.draws.length, draws_before_resize + 1);
    assert.equal(env.draws.at(-1)!.width, 1400);
    assert.equal(env.draws.at(-1)!.height, 700);

    await env.finish_fonts();
    assert.equal(env.draws.length, draws_before_resize + 2);
  } finally {
    await env.cleanup();
  }
});
