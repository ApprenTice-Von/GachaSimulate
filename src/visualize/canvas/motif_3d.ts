import {
  ease_out_cubic,
  ease_out_quad,
  segment_progress,
} from "../animation/progress";
import type { Canvas2DContext } from "./theme";

export type MetricMotifKind =
  | "p50"
  | "mean"
  | "p95"
  | "mode"
  | "iqr"
  | "std"
  | "peak"
  | "baseline"
  | "limit";

export type MotifRarityKey =
  | "gold"
  | "purple"
  | "red"
  | "blue"
  | "green"
  | "gray";

export interface MotifSurfaceMaterial {
  readonly top: string;
  readonly left: string;
  readonly right: string;
  readonly deep: string;
  readonly edge: string;
  readonly top_outline?: string;
}

export interface MotifPlinthPalette {
  readonly top: string;
  readonly left: string;
  readonly right: string;
  readonly rim: string;
  readonly groove: string;
  readonly cast_shadow: string;
}

export interface MotifThemePalette {
  readonly body: MotifSurfaceMaterial;
  readonly plinth: MotifPlinthPalette;
  readonly rarities: Record<MotifRarityKey, MotifSurfaceMaterial>;
}

export const MOTIF_ENTRANCE_START_FRAME = 30;
export const MOTIF_ENTRANCE_END_FRAME = 48;

type Point2D = readonly [number, number];

interface BlockOptions {
  readonly chamfer?: number;
  readonly cast_shadow?: string | null;
  readonly specular?: boolean;
}

function clamp_unit(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

/**
 * Computes deterministic hydraulic Z-extrusion reveal in `[0, 1]` for animated
 * scenes: clamps `<= 30` to `0`, `>= 48` to `1`, and eases smoothly with
 * ease-out cubic in between (guaranteeing identical frames `48–59`).
 */
export function compute_motif_reveal(frame: number): number {
  if (frame <= MOTIF_ENTRANCE_START_FRAME) {
    return 0;
  }
  if (frame >= MOTIF_ENTRANCE_END_FRAME) {
    return 1;
  }
  return segment_progress(
    frame,
    MOTIF_ENTRANCE_START_FRAME,
    MOTIF_ENTRANCE_END_FRAME,
    ease_out_cubic,
  );
}

/**
 * Projects architectural 2:1 dimetric `(u, v, z)` coordinates to Canvas 2D:
 *   - `+u`: down-right (`+0.90s, +0.45s`)
 *   - `+v`: down-left (`-0.90s, +0.45s`)
 *   - `+z`: straight up (`0, -0.98s`)
 * Composing elements along `-v` (back-right drawn before front-left) guarantees
 * unobstructed left-to-right silhouettes with unified top-left illumination.
 */
function project_dimetric(
  u: number,
  v: number,
  z: number,
  ox: number,
  oy: number,
  scale: number,
): Point2D {
  return [
    ox + (u - v) * scale * 0.9,
    oy + (u + v) * scale * 0.45 - z * scale * 0.98,
  ];
}

function fill_polygon(
  ctx: Canvas2DContext,
  pts: readonly Point2D[],
  fill: string,
  seam_stroke: string | null = null,
  seam_width = 0.55,
): void {
  if (pts.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) {
    ctx.lineTo(pts[i][0], pts[i][1]);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (seam_stroke) {
    ctx.strokeStyle = seam_stroke;
    ctx.lineWidth = seam_width;
    ctx.stroke();
  }
}

function staggered_height(target_h: number, reveal: number, delay = 0): number {
  const t = clamp_unit(reveal);
  if (t >= 1) {
    return target_h;
  }
  const min_h = Math.min(0.08, target_h * 0.14);
  if (t <= 0) {
    return min_h;
  }
  const denom = Math.max(0.01, 1 - delay);
  const local = clamp_unit((t - delay) / denom);
  return min_h + (target_h - min_h) * ease_out_quad(local);
}

/**
 * Draws a CNC-chamfered 2:1 dimetric architectural prism `[u0..u1] x [v0..v1]
 * x [z0..z1]` using 100% pure flat fills and unified top-left illumination.
 */
function draw_dimetric_block(
  ctx: Canvas2DContext,
  ox: number,
  oy: number,
  s: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  z0: number,
  z1: number,
  mat: MotifSurfaceMaterial,
  opts: BlockOptions = {},
): void {
  const p = (u: number, v: number, z: number): Point2D =>
    project_dimetric(u, v, z, ox, oy, s);
  const raw_chamfer = opts.chamfer ?? 0;
  const max_chamfer = Math.min(
    (z1 - z0) * 0.42,
    (u1 - u0) * 0.32,
    (v1 - v0) * 0.32,
  );
  const chamfer = Math.max(0, Math.min(raw_chamfer, max_chamfer));
  const cast_shadow = opts.cast_shadow ?? null;

  // Hard-edged ground cast shadow extending strictly bottom-right (+u)
  if (cast_shadow && z0 <= 0.05) {
    const sh = Math.min(0.62, Math.max(0.06, (z1 - z0) * 0.34));
    fill_polygon(
      ctx,
      [p(u1, v0, 0), p(u1 + sh, v0, 0), p(u1 + sh, v1, 0), p(u1, v1, 0)],
      cast_shadow,
    );
  }

  const z_top = z1 - chamfer;

  // Front-left face (v = v1, key-lit)
  fill_polygon(
    ctx,
    [p(u0, v1, z0), p(u1, v1, z0), p(u1, v1, z_top), p(u0, v1, z_top)],
    mat.left,
    mat.left,
    0.5,
  );

  // Front-right face (u = u1, shaded)
  fill_polygon(
    ctx,
    [p(u1, v1, z0), p(u1, v0, z0), p(u1, v0, z_top), p(u1, v1, z_top)],
    mat.right,
    mat.right,
    0.5,
  );

  if (chamfer > 0.01) {
    const c = chamfer * 0.72;
    fill_polygon(
      ctx,
      [
        p(u0, v1, z_top),
        p(u1, v1, z_top),
        p(u1 - c, v1 - c, z1),
        p(u0 + c, v1 - c, z1),
      ],
      mat.top,
      mat.top,
      0.4,
    );
    fill_polygon(
      ctx,
      [
        p(u1, v1, z_top),
        p(u1, v0, z_top),
        p(u1 - c, v0 + c, z1),
        p(u1 - c, v1 - c, z1),
      ],
      mat.left,
      mat.left,
      0.4,
    );
    fill_polygon(
      ctx,
      [
        p(u0, v0, z_top),
        p(u0, v1, z_top),
        p(u0 + c, v1 - c, z1),
        p(u0 + c, v0 + c, z1),
      ],
      mat.edge,
      mat.edge,
      0.35,
    );
    fill_polygon(
      ctx,
      [
        p(u0, v0, z_top),
        p(u1, v0, z_top),
        p(u1 - c, v0 + c, z1),
        p(u0 + c, v0 + c, z1),
      ],
      mat.top,
      mat.top,
      0.35,
    );
    fill_polygon(
      ctx,
      [
        p(u0 + c, v0 + c, z1),
        p(u1 - c, v0 + c, z1),
        p(u1 - c, v1 - c, z1),
        p(u0 + c, v1 - c, z1),
      ],
      mat.top,
      mat.top,
      0.4,
    );
  } else {
    fill_polygon(
      ctx,
      [p(u0, v0, z1), p(u1, v0, z1), p(u1, v1, z1), p(u0, v1, z1)],
      mat.top,
      mat.top,
      0.5,
    );
  }

  // Subtle top-back contour hairline on Light porcelain so pale tops never merge into white cards
  if (mat.top_outline && opts.specular !== false) {
    const p_fl = p(u0, v1, z_top);
    const p_bl = p(u0, v0, z_top);
    const p_br = p(u1, v0, z_top);
    ctx.save();
    ctx.strokeStyle = mat.top_outline;
    ctx.lineWidth = Math.max(0.95, s * 0.03);
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    ctx.beginPath();
    ctx.moveTo(p_fl[0], p_fl[1]);
    ctx.lineTo(p_bl[0], p_bl[1]);
    ctx.lineTo(p_br[0], p_br[1]);
    ctx.stroke();
    ctx.restore();
  }

  // Crisp top-left Zaratsu specular catch-light ridge + subtle front arris highlight
  if (opts.specular !== false) {
    const c = chamfer > 0.01 ? chamfer * 0.72 : 0;
    const p_back = p(u0 + c, v0 + c, z1);
    const p_left = p(u0 + c, v1 - c, z1);
    const p_front = p(u1 - c, v1 - c, z1);
    ctx.save();
    ctx.strokeStyle = mat.edge;
    ctx.lineWidth = Math.max(1.2, s * 0.044);
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    ctx.beginPath();
    ctx.moveTo(p_back[0], p_back[1]);
    ctx.lineTo(p_left[0], p_left[1]);
    ctx.lineTo(p_front[0], p_front[1]);
    ctx.stroke();

    ctx.globalAlpha *= 0.42;
    const p_ft = p(u1, v1, z_top);
    const p_fb = p(u1, v1, z0);
    ctx.lineWidth = Math.max(1, s * 0.032);
    ctx.beginPath();
    ctx.moveTo(p_ft[0], p_ft[1]);
    ctx.lineTo(p_fb[0], p_fb[1]);
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Draws a continuous sloped architectural ramp along `v` (`z_br` at `v0`,
 * `z_fl` at `v1`), ideal for ascending soft-pity hazard curves.
 */
function draw_dimetric_slope_v(
  ctx: Canvas2DContext,
  ox: number,
  oy: number,
  s: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  z_base: number,
  z_br: number,
  z_fl: number,
  mat: MotifSurfaceMaterial,
  cast_shadow: string | null = null,
): void {
  const p = (u: number, v: number, z: number): Point2D =>
    project_dimetric(u, v, z, ox, oy, s);

  if (cast_shadow && z_base <= 0.05) {
    const sh = Math.min(0.55, Math.max(0.06, Math.max(z_br, z_fl) * 0.3));
    fill_polygon(
      ctx,
      [p(u1, v0, 0), p(u1 + sh, v0, 0), p(u1 + sh, v1, 0), p(u1, v1, 0)],
      cast_shadow,
    );
  }

  if (z_fl > z_base + 0.01) {
    fill_polygon(
      ctx,
      [p(u0, v1, z_base), p(u1, v1, z_base), p(u1, v1, z_fl), p(u0, v1, z_fl)],
      mat.left,
      mat.left,
      0.5,
    );
  }

  // Right profile trapezoid displaying the acceleration slope
  fill_polygon(
    ctx,
    [p(u1, v1, z_base), p(u1, v0, z_base), p(u1, v0, z_br), p(u1, v1, z_fl)],
    mat.right,
    mat.right,
    0.5,
  );

  // Sloped top deck catching overhead/left light
  const slope_fill = z_br >= z_fl ? mat.top : mat.left;
  fill_polygon(
    ctx,
    [p(u0, v0, z_br), p(u1, v0, z_br), p(u1, v1, z_fl), p(u0, v1, z_fl)],
    slope_fill,
    slope_fill,
    0.5,
  );

  if (mat.top_outline) {
    const p_fl = p(u0, v1, z_fl);
    const p_bl = p(u0, v0, z_br);
    const p_br = p(u1, v0, z_br);
    ctx.save();
    ctx.strokeStyle = mat.top_outline;
    ctx.lineWidth = Math.max(0.95, s * 0.03);
    ctx.beginPath();
    ctx.moveTo(p_fl[0], p_fl[1]);
    ctx.lineTo(p_bl[0], p_bl[1]);
    ctx.lineTo(p_br[0], p_br[1]);
    ctx.stroke();
    ctx.restore();
  }

  const p_bl = p(u0, v0, z_br);
  const p_fl = p(u0, v1, z_fl);
  const p_fr = p(u1, v1, z_fl);
  ctx.save();
  ctx.strokeStyle = mat.edge;
  ctx.lineWidth = Math.max(1.2, s * 0.044);
  ctx.beginPath();
  ctx.moveTo(p_bl[0], p_bl[1]);
  ctx.lineTo(p_fl[0], p_fl[1]);
  if (z_fl > z_base + 0.02) {
    ctx.lineTo(p_fr[0], p_fr[1]);
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Draws a grounded CNC-machined trapezoidal fulcrum saddle (`v_base0..v_base1`
 * tapering cleanly to a flat load-bearing crest `v_top0..v_top1` at `z_top`) so
 * the cantilevered `MEAN` beam locks solidly onto the fulcrum with zero gap.
 */
function draw_dimetric_fulcrum_saddle(
  ctx: Canvas2DContext,
  ox: number,
  oy: number,
  s: number,
  u0: number,
  u1: number,
  v_base0: number,
  v_base1: number,
  v_top0: number,
  v_top1: number,
  z0: number,
  z_top: number,
  mat: MotifSurfaceMaterial,
  cast_shadow: string | null = null,
): void {
  const p = (u: number, v: number, z: number): Point2D =>
    project_dimetric(u, v, z, ox, oy, s);

  if (cast_shadow && z0 <= 0.05) {
    const sh = Math.min(0.48, Math.max(0.06, (z_top - z0) * 0.3));
    fill_polygon(
      ctx,
      [
        p(u1, v_base0, 0),
        p(u1 + sh, v_base0, 0),
        p(u1 + sh, v_base1, 0),
        p(u1, v_base1, 0),
      ],
      cast_shadow,
    );
  }

  // Right trapezoidal profile face (u = u1, shaded)
  fill_polygon(
    ctx,
    [
      p(u1, v_base1, z0),
      p(u1, v_base0, z0),
      p(u1, v_top0, z_top),
      p(u1, v_top1, z_top),
    ],
    mat.right,
    mat.right,
    0.5,
  );

  // Front-left inclined plane (key-lit)
  fill_polygon(
    ctx,
    [
      p(u0, v_base1, z0),
      p(u1, v_base1, z0),
      p(u1, v_top1, z_top),
      p(u0, v_top1, z_top),
    ],
    mat.left,
    mat.left,
    0.5,
  );

  // Back-right inclined plane (overhead-lit)
  fill_polygon(
    ctx,
    [
      p(u0, v_top0, z_top),
      p(u1, v_top0, z_top),
      p(u1, v_base0, z0),
      p(u0, v_base0, z0),
    ],
    mat.top,
    mat.top,
    0.5,
  );

  // Flat load-bearing saddle crest table
  fill_polygon(
    ctx,
    [
      p(u0, v_top0, z_top),
      p(u1, v_top0, z_top),
      p(u1, v_top1, z_top),
      p(u0, v_top1, z_top),
    ],
    mat.deep,
    mat.deep,
    0.4,
  );

  // Crisp front-left chamfer ridge along the fulcrum shoulder
  const p_l0 = p(u0, v_top1, z_top);
  const p_l1 = p(u1, v_top1, z_top);
  ctx.save();
  ctx.strokeStyle = mat.edge;
  ctx.lineWidth = Math.max(1.2, s * 0.04);
  ctx.beginPath();
  ctx.moveTo(p_l0[0], p_l0[1]);
  ctx.lineTo(p_l1[0], p_l1[1]);
  ctx.stroke();
  ctx.restore();
}

function draw_monolith_sculpture(
  ctx: Canvas2DContext,
  ox: number,
  oy: number,
  s: number,
  kind: MetricMotifKind,
  body: MotifSurfaceMaterial,
  accent: MotifSurfaceMaterial,
  plinth: MotifPlinthPalette,
  cast_shadow: string | null,
  reveal: number,
): void {
  const ghost: MotifSurfaceMaterial = {
    top: plinth.top,
    left: plinth.left,
    right: plinth.right,
    deep: plinth.cast_shadow,
    edge: plinth.groove,
  };

  // Painter's order: draw smaller (u + v) first (back-right -> front-left) for 0% occlusion
  switch (kind) {
    case "p50": {
      // Equilibrium Split Keystone: symmetric neutral twin wings framing central Gold spire
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        -1.36,
        -0.44,
        0,
        staggered_height(1.02, reveal, 0.04),
        body,
        { chamfer: 0.07, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.54,
        0.54,
        -0.28,
        0.28,
        0,
        staggered_height(2.14, reveal, 0.14),
        accent,
        { chamfer: 0.13, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        0.44,
        1.36,
        0,
        staggered_height(1.02, reveal, 0),
        body,
        { chamfer: 0.07, cast_shadow },
      );
      return;
    }

    case "mean": {
      // Cantilevered Fulcrum Balance: grounded trapezoidal saddle -> flush beam -> flush mass blocks
      const fulc_h = staggered_height(0.92, reveal, 0);
      const beam_h = staggered_height(0.38, reveal, 0.1);
      // Overlap beam base into fulcrum saddle crest (0.06 lap) so zero air-gap can ever appear
      const beam_z0 = Math.max(0.05, fulc_h - 0.06);
      const beam_z1 = beam_z0 + beam_h;

      // Subtle grounded cast shadow under cantilevered beam wings
      if (cast_shadow) {
        const p = (u: number, v: number, z: number): Point2D =>
          project_dimetric(u, v, z, ox, oy, s);
        const sh = Math.min(0.46, beam_z1 * 0.28);
        fill_polygon(
          ctx,
          [
            p(0.48, -1.24, 0),
            p(0.48 + sh, -1.24, 0),
            p(0.48 + sh, 1.2, 0),
            p(0.48, 1.2, 0),
          ],
          cast_shadow,
        );
      }

      draw_dimetric_fulcrum_saddle(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        -0.62,
        0.46,
        -0.26,
        0.12,
        0,
        fulc_h,
        accent,
        cast_shadow,
      );

      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.48,
        0.48,
        -1.26,
        1.22,
        beam_z0,
        beam_z1,
        body,
        { chamfer: 0.04 },
      );

      // Flush-seated mass blocks inset slightly inside beam flat table (u = ±0.43, 0.04 vertical lap)
      const seat_z = Math.max(beam_z0 + 0.06, beam_z1 - 0.04);
      const mass_h = staggered_height(0.58, reveal, 0.18);
      const counter_h = staggered_height(0.26, reveal, 0.2);

      // Subtle contact shadow on beam top adjacent to expectation mass block
      const p = (u: number, v: number, z: number): Point2D =>
        project_dimetric(u, v, z, ox, oy, s);
      fill_polygon(
        ctx,
        [
          p(-0.43, -1.2, beam_z1),
          p(0.43, -1.2, beam_z1),
          p(0.43, -0.42, beam_z1),
          p(-0.43, -0.42, beam_z1),
        ],
        accent.deep,
      );

      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.43,
        0.43,
        -1.2,
        -0.44,
        seat_z,
        seat_z + mass_h,
        accent,
        { chamfer: 0.07 },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.43,
        0.43,
        0.56,
        1.16,
        seat_z,
        seat_z + counter_h,
        body,
        { chamfer: 0.04 },
      );
      return;
    }

    case "p95": {
      // Ascending Threshold Stele: 3 rising neutral terraces into tall Crimson barrier spire
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.6,
        0.6,
        -1.22,
        -0.56,
        0,
        staggered_height(2.16, reveal, 0.2),
        accent,
        { chamfer: 0.13, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.54,
        0.54,
        -0.48,
        0.04,
        0,
        staggered_height(1.26, reveal, 0.13),
        body,
        { chamfer: 0.07, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.54,
        0.54,
        0.12,
        0.64,
        0,
        staggered_height(0.78, reveal, 0.06),
        body,
        { chamfer: 0.06, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.54,
        0.54,
        0.72,
        1.22,
        0,
        staggered_height(0.38, reveal, 0),
        body,
        { chamfer: 0.05, cast_shadow },
      );
      return;
    }

    case "mode": {
      // 5-Spire Isometric Peak Ridge: 4 stepped columns flanking dominant Gold mode tower
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.46,
        0.46,
        -1.26,
        -0.86,
        0,
        staggered_height(0.58, reveal, 0.2),
        body,
        { chamfer: 0.05, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        -0.76,
        -0.36,
        0,
        staggered_height(1.18, reveal, 0.15),
        body,
        { chamfer: 0.06, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.58,
        0.58,
        -0.24,
        0.24,
        0,
        staggered_height(2.18, reveal, 0.1),
        accent,
        { chamfer: 0.13, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        0.36,
        0.76,
        0,
        staggered_height(1.04, reveal, 0.05),
        body,
        { chamfer: 0.06, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.46,
        0.46,
        0.86,
        1.26,
        0,
        staggered_height(0.48, reveal, 0),
        body,
        { chamfer: 0.05, cast_shadow },
      );
      return;
    }

    case "iqr": {
      // Caliper Span Bridge: twin neutral boundary jaws clamping flush-seated Blue 50% core
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.58,
        0.58,
        -1.24,
        -0.76,
        0,
        staggered_height(1.54, reveal, 0.08),
        body,
        { chamfer: 0.07, cast_shadow },
      );
      const rail_h = staggered_height(0.3, reveal, 0.04);
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.36,
        0.36,
        -0.78,
        0.78,
        0,
        rail_h,
        body,
        { chamfer: 0.03, cast_shadow },
      );
      const core_z0 = Math.max(0.05, rail_h - 0.04);
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.54,
        0.54,
        -0.64,
        0.64,
        core_z0,
        core_z0 + staggered_height(1.28, reveal, 0.14),
        accent,
        { chamfer: 0.11 },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.58,
        0.58,
        0.76,
        1.24,
        0,
        staggered_height(1.54, reveal, 0),
        body,
        { chamfer: 0.07, cast_shadow },
      );
      return;
    }

    case "std": {
      // Symmetric Dispersion Fins (±σ) radiating cleanly around tall neutral center datum
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.44,
        0.44,
        -1.26,
        -0.88,
        0,
        staggered_height(0.62, reveal, 0.18),
        accent,
        { chamfer: 0.05, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        -0.78,
        -0.38,
        0,
        staggered_height(1.18, reveal, 0.1),
        accent,
        { chamfer: 0.07, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.56,
        0.56,
        -0.24,
        0.24,
        0,
        staggered_height(1.98, reveal, 0),
        body,
        { chamfer: 0.1, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        0.38,
        0.78,
        0,
        staggered_height(1.18, reveal, 0.1),
        accent,
        { chamfer: 0.07, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.44,
        0.44,
        0.88,
        1.26,
        0,
        staggered_height(0.62, reveal, 0.18),
        accent,
        { chamfer: 0.05, cast_shadow },
      );
      return;
    }

    case "peak": {
      // Accelerating Hazard Ramp Crest: low flat baseline + sloped neutral ramp -> Gold peak blade
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.6,
        0.6,
        -1.22,
        -0.66,
        0,
        staggered_height(2.18, reveal, 0.18),
        accent,
        { chamfer: 0.13, cast_shadow },
      );
      draw_dimetric_slope_v(
        ctx,
        ox,
        oy,
        s,
        -0.52,
        0.52,
        -0.56,
        0.36,
        0,
        staggered_height(1.62, reveal, 0.09),
        staggered_height(0.36, reveal, 0.09),
        body,
        cast_shadow,
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.52,
        0.52,
        0.44,
        1.22,
        0,
        staggered_height(0.34, reveal, 0),
        body,
        { chamfer: 0.04, cast_shadow },
      );
      return;
    }

    case "baseline": {
      // Calm Datum Terrace: broad low architectural plinth + flush Green datum slab + micro bar
      const z1 = staggered_height(0.46, reveal, 0);
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.72,
        0.72,
        -1.22,
        1.22,
        0,
        z1,
        body,
        { chamfer: 0.05, cast_shadow },
      );
      const seat1 = Math.max(0.04, z1 - 0.03);
      const z2 = seat1 + staggered_height(0.48, reveal, 0.12);
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.58,
        0.58,
        -1.04,
        1.04,
        seat1,
        z2,
        accent,
        { chamfer: 0.07 },
      );
      const seat2 = Math.max(seat1 + 0.04, z2 - 0.025);
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.22,
        0.22,
        -0.72,
        0.72,
        seat2,
        seat2 + staggered_height(0.18, reveal, 0.2),
        body,
        { chamfer: 0.03 },
      );
      return;
    }

    case "limit": {
      // Reliable Runway & Cutoff Gate: faint ghost tail behind -> tall Titanium gate -> Blue runway
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.44,
        0.44,
        -1.24,
        -0.74,
        0,
        staggered_height(0.48, reveal, 0.2),
        ghost,
        { chamfer: 0.04, specular: false },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.66,
        0.66,
        -0.62,
        -0.2,
        0,
        staggered_height(1.98, reveal, 0.12),
        body,
        { chamfer: 0.1, cast_shadow },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.54,
        0.54,
        -0.1,
        1.22,
        0,
        staggered_height(0.94, reveal, 0),
        accent,
        { chamfer: 0.09, cast_shadow },
      );
      return;
    }
  }
}

/**
 * Draws a full Machined 2:1 Dimetric Architectural Semantic Monolith grounded on
 * an open chamfered isometric plinth deck with precision engraved datum axes,
 * micro rarity front index tick, and hard-edged directional cast shadow.
 * 100% pure Canvas 2D flat fills (zero gradients, zero blur).
 */
export function draw_metric_motif(
  ctx: Canvas2DContext,
  cx: number,
  cy: number,
  size: number,
  kind: MetricMotifKind,
  rarity: MotifRarityKey,
  motif_palette: MotifThemePalette,
  reveal = 1,
): void {
  const clamped_reveal = clamp_unit(reveal);
  const body = motif_palette.body;
  const plinth = motif_palette.plinth;
  const accent = motif_palette.rarities[rarity];

  const ox = cx;
  const oy = cy + size * 0.44;
  const s = size * 0.46;
  const p = (u: number, v: number, z: number): Point2D =>
    project_dimetric(u, v, z, ox, oy, s);

  ctx.save();
  ctx.setLineDash([]);

  // Open chamfered isometric machined plinth deck (zero enclosing box-in-box clutter)
  const deck_mat: MotifSurfaceMaterial = {
    top: plinth.top,
    left: plinth.left,
    right: plinth.right,
    deep: plinth.cast_shadow,
    edge: plinth.rim,
    top_outline: body.top_outline,
  };
  draw_dimetric_block(
    ctx,
    ox,
    oy,
    s,
    -1.16,
    1.16,
    -1.62,
    1.62,
    -0.22,
    0,
    deck_mat,
    {
      chamfer: 0.05,
    },
  );

  // Engraved precision hairline datum cross-axes on plinth surface
  ctx.strokeStyle = plinth.groove;
  ctx.lineWidth = Math.max(1.1, s * 0.036);
  ctx.lineCap = "butt";
  const u_a = p(-1.02, 0, 0);
  const u_b = p(1.02, 0, 0);
  const v_a = p(0, -1.48, 0);
  const v_b = p(0, 1.48, 0);
  ctx.beginPath();
  ctx.moveTo(u_a[0], u_a[1]);
  ctx.lineTo(u_b[0], u_b[1]);
  ctx.moveTo(v_a[0], v_a[1]);
  ctx.lineTo(v_b[0], v_b[1]);
  ctx.stroke();

  // Micro rarity calibration tick flush along the front-left plinth bevel
  const t_a = p(-0.38, 1.62, -0.02);
  const t_b = p(0.38, 1.62, -0.02);
  ctx.strokeStyle = accent.left;
  ctx.lineWidth = Math.max(2, s * 0.072);
  ctx.beginPath();
  ctx.moveTo(t_a[0], t_a[1]);
  ctx.lineTo(t_b[0], t_b[1]);
  ctx.stroke();

  draw_monolith_sculpture(
    ctx,
    ox,
    oy,
    s,
    kind,
    body,
    accent,
    plinth,
    plinth.cast_shadow,
    clamped_reveal,
  );

  ctx.restore();
}

/**
 * Draws the plinthless compact miniature 2:1 dimetric emblem for `MODE`/`PEAK`
 * hero callout cards and `u64::MAX` big-integer header-row avoidance badges.
 * Preserves unmistakable per-metric silhouette even at `radius = 16–22px`.
 */
export function draw_mini_motif(
  ctx: Canvas2DContext,
  cx: number,
  cy: number,
  radius: number,
  kind: MetricMotifKind,
  rarity: MotifRarityKey,
  motif_palette: MotifThemePalette,
  reveal = 1,
): void {
  const clamped_reveal = clamp_unit(reveal);
  const body = motif_palette.body;
  const accent = motif_palette.rarities[rarity];

  const ox = cx;
  const oy = cy + radius * 0.42;
  const s = radius * 0.48;

  ctx.save();
  ctx.setLineDash([]);

  switch (kind) {
    case "p50":
    case "mode": {
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        -1.24,
        -0.44,
        0,
        staggered_height(0.96, clamped_reveal, 0.04),
        body,
        { chamfer: 0.08 },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.56,
        0.56,
        -0.3,
        0.3,
        0,
        staggered_height(1.98, clamped_reveal, 0.12),
        accent,
        { chamfer: 0.13 },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        0.44,
        1.24,
        0,
        staggered_height(0.96, clamped_reveal, 0),
        body,
        { chamfer: 0.08 },
      );
      break;
    }

    case "p95": {
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.58,
        0.58,
        -1.18,
        -0.46,
        0,
        staggered_height(1.98, clamped_reveal, 0.16),
        accent,
        { chamfer: 0.13 },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        -0.34,
        0.34,
        0,
        staggered_height(1.12, clamped_reveal, 0.08),
        body,
        { chamfer: 0.07 },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        0.46,
        1.18,
        0,
        staggered_height(0.54, clamped_reveal, 0),
        body,
        { chamfer: 0.05 },
      );
      break;
    }

    case "peak": {
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.58,
        0.58,
        -1.18,
        -0.52,
        0,
        staggered_height(2.02, clamped_reveal, 0.16),
        accent,
        { chamfer: 0.13 },
      );
      draw_dimetric_slope_v(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        -0.42,
        1.16,
        0,
        staggered_height(1.42, clamped_reveal, 0.04),
        staggered_height(0.36, clamped_reveal, 0.04),
        body,
      );
      break;
    }

    case "mean": {
      const fulc_h = staggered_height(0.92, clamped_reveal, 0);
      const beam_z0 = Math.max(0.05, fulc_h - 0.06);
      const beam_z1 = beam_z0 + staggered_height(0.44, clamped_reveal, 0.1);
      draw_dimetric_fulcrum_saddle(
        ctx,
        ox,
        oy,
        s,
        -0.5,
        0.5,
        -0.58,
        0.46,
        -0.24,
        0.14,
        0,
        fulc_h,
        accent,
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.46,
        0.46,
        -1.18,
        1.16,
        beam_z0,
        beam_z1,
        body,
        { chamfer: 0.05 },
      );
      const seat_z = Math.max(beam_z0 + 0.05, beam_z1 - 0.04);
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.42,
        0.42,
        -1.12,
        -0.38,
        seat_z,
        seat_z + staggered_height(0.56, clamped_reveal, 0.18),
        accent,
        { chamfer: 0.07 },
      );
      break;
    }

    case "iqr": {
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.54,
        0.54,
        -1.18,
        -0.68,
        0,
        staggered_height(1.48, clamped_reveal, 0.06),
        body,
        { chamfer: 0.08 },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.52,
        0.52,
        -0.56,
        0.56,
        0.22,
        0.22 + staggered_height(1.26, clamped_reveal, 0.12),
        accent,
        { chamfer: 0.11 },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.54,
        0.54,
        0.68,
        1.18,
        0,
        staggered_height(1.48, clamped_reveal, 0),
        body,
        { chamfer: 0.08 },
      );
      break;
    }

    case "std": {
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.46,
        0.46,
        -1.18,
        -0.5,
        0,
        staggered_height(1.06, clamped_reveal, 0.12),
        accent,
        { chamfer: 0.07 },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.54,
        0.54,
        -0.32,
        0.32,
        0,
        staggered_height(1.86, clamped_reveal, 0),
        body,
        { chamfer: 0.1 },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.46,
        0.46,
        0.5,
        1.18,
        0,
        staggered_height(1.06, clamped_reveal, 0.12),
        accent,
        { chamfer: 0.07 },
      );
      break;
    }

    case "baseline": {
      const z1 = staggered_height(0.58, clamped_reveal, 0);
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.68,
        0.68,
        -1.16,
        1.16,
        0,
        z1,
        body,
        { chamfer: 0.06 },
      );
      const seat = Math.max(0.04, z1 - 0.03);
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.56,
        0.56,
        -0.96,
        0.96,
        seat,
        seat + staggered_height(0.6, clamped_reveal, 0.12),
        accent,
        { chamfer: 0.09 },
      );
      break;
    }

    case "limit": {
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.62,
        0.62,
        -0.92,
        -0.34,
        0,
        staggered_height(1.88, clamped_reveal, 0.1),
        body,
        { chamfer: 0.09 },
      );
      draw_dimetric_block(
        ctx,
        ox,
        oy,
        s,
        -0.54,
        0.54,
        -0.22,
        1.16,
        0,
        staggered_height(1.04, clamped_reveal, 0),
        accent,
        { chamfer: 0.09 },
      );
      break;
    }
  }

  ctx.restore();
}
