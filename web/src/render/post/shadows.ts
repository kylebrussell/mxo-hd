/**
 * Cascaded shadow maps for the sun: cascade fitting (pure math, unit-tested) and the GPU side (a depth32float
 * array texture, one layer per cascade, and the depth-only passes that casters draw into).
 *
 * Stability: each cascade is the bounding sphere of its slice of the view frustum, which depends only on the
 * slice distances and the FOV, not on where the camera looks, so rotating the camera never changes the projection
 * size; and the sphere centre is snapped to whole shadow texels in light space, so moving the camera never makes
 * shadow edges crawl.
 *
 * Casters: a drawable implements drawShadow(ctx) and draws depth-only into ctx.pass with a pipeline laid out as
 * [ctx.casterLayout, ...its own groups] (group 0 binding 0 = { lightViewProj: mat4x4f }, binding 1 = a linear
 * repeat sampler for alpha-tested casters), with depthStencil SHADOW_DEPTH_STATE and no colour targets.
 */
import { aabbVisible } from '../math';

export type V3 = [number, number, number];
export const SHADOW_FORMAT: GPUTextureFormat = 'depth32float';
/** Depth state every caster pipeline uses (slope-scaled bias against acne; the receivers add a normal offset). */
export const SHADOW_DEPTH_STATE: GPUDepthStencilState = {
  format: SHADOW_FORMAT, depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0, depthBiasClamp: 0,
};

export interface ShadowConfig { cascades: number; size: number; distance: number }
export const SHADOW_CONFIGS: Record<'low' | 'medium' | 'high', ShadowConfig> = {
  low: { cascades: 2, size: 1024, distance: 6000 },
  medium: { cascades: 3, size: 2048, distance: 10000 },
  high: { cascades: 4, size: 2048, distance: 16000 },
};

/** Far distance of each cascade: the practical split scheme (log/linear blend by lambda). */
export function cascadeSplits(near: number, far: number, n: number, lambda = 0.8): number[] {
  const out: number[] = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const log = near * Math.pow(far / near, t), lin = near + (far - near) * t;
    out.push(lambda * log + (1 - lambda) * lin);
  }
  out[n - 1] = far;
  return out;
}

/**
 * Bounding sphere of the frustum slice between view distances d0 and d1 (along the view axis): centre distance
 * along the axis and radius. Independent of the camera orientation.
 */
export function sliceSphere(d0: number, d1: number, fovY: number, aspect: number): { centre: number; radius: number } {
  const t2 = Math.tan(fovY / 2) ** 2 * (1 + aspect * aspect); // squared slope of the frustum corner rays
  let c = ((d0 + d1) * (1 + t2)) / 2;
  if (c > d1) c = d1;
  const r0 = Math.sqrt((c - d0) ** 2 + d0 * d0 * t2), r1 = Math.sqrt((d1 - c) ** 2 + d1 * d1 * t2);
  return { centre: c, radius: Math.max(r0, r1) };
}

/** Orthonormal light basis looking along -sunDir (towards the ground). */
export function lightBasis(sunDir: V3): { right: V3; up: V3; fwd: V3 } {
  const l = Math.hypot(...sunDir) || 1;
  const fwd: V3 = [-sunDir[0] / l, -sunDir[1] / l, -sunDir[2] / l];
  const ref: V3 = Math.abs(fwd[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
  // LH: right = ref x fwd ... any consistent orthonormal frame works for an orthographic projection
  let right: V3 = [ref[1] * fwd[2] - ref[2] * fwd[1], ref[2] * fwd[0] - ref[0] * fwd[2], ref[0] * fwd[1] - ref[1] * fwd[0]];
  const rl = Math.hypot(...right);
  right = [right[0] / rl, right[1] / rl, right[2] / rl];
  const up: V3 = [fwd[1] * right[2] - fwd[2] * right[1], fwd[2] * right[0] - fwd[0] * right[2], fwd[0] * right[1] - fwd[1] * right[0]];
  return { right, up, fwd };
}

/** The camera's forward, right and up; right and up from forward with no roll (render/math.ts cameraBasis) when absent. */
export function cameraFrame(f: V3, r?: V3, u?: V3): { f: V3; r: V3; u: V3 } {
  if (r && u) return { f, r, u };
  const h = Math.hypot(f[0], f[2]);
  const right: V3 = h > 1e-6 ? [f[2] / h, 0, -f[0] / h] : [1, 0, 0];
  const up: V3 = [f[1] * right[2] - f[2] * right[1], f[2] * right[0] - f[0] * right[2], f[0] * right[1] - f[1] * right[0]];
  return { f, r: right, u: up };
}

export interface CascadeInput {
  eye: V3; forward: V3;
  /** The camera's right and up (for the view slices' corners); derived from forward with no roll when absent. */
  right?: V3; up?: V3;
  fovY: number; aspect: number; near: number;
  sunDir: V3;
  cascades: number; size: number; distance: number;
  /** How far behind each cascade (towards the sun) casters are still captured. */
  casterReach?: number;
  lambda?: number;
}

export interface Cascade {
  /** World -> shadow clip (x, y in [-1, 1], z in [0, 1]); column-major. */
  viewProj: Float32Array;
  /** View-depth where this cascade ends. */
  split: number;
  /** World size of one shadow texel. */
  texel: number;
  /** Light-space centre after snapping (for tests / debugging). */
  centre: [number, number, number];
  radius: number;
  /** Light-space depth range (world units) the cascade's z maps onto [0, 1]. */
  depth: number;
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function computeCascades(c: CascadeInput): Cascade[] {
  const splits = cascadeSplits(c.near, c.distance, c.cascades, c.lambda ?? 0.8);
  const { right, up, fwd } = lightBasis(c.sunDir);
  const reach = c.casterReach ?? 30000;
  const out: Cascade[] = [];
  let d0 = c.near;
  for (let i = 0; i < c.cascades; i++) {
    const d1 = splits[i];
    const s = sliceSphere(d0, d1, c.fovY, c.aspect);
    // Round the radius up so float noise in fov/aspect does not change the texel size frame to frame.
    const R = Math.ceil(s.radius / 16) * 16;
    const w: V3 = [c.eye[0] + c.forward[0] * s.centre, c.eye[1] + c.forward[1] * s.centre, c.eye[2] + c.forward[2] * s.centre];
    const texel = (2 * R) / c.size;
    let lx = dot(w, right), ly = dot(w, up);
    const lz = dot(w, fwd);
    lx = Math.floor(lx / texel) * texel; ly = Math.floor(ly / texel) * texel;
    const zmin = lz - R - reach, zmax = lz + R, zr = zmax - zmin;
    const m = new Float32Array(16);
    // rows: x' = (dot(p, right) - lx) / R ; y' = (dot(p, up) - ly) / R ; z' = (dot(p, fwd) - zmin) / zr
    m[0] = right[0] / R; m[4] = right[1] / R; m[8] = right[2] / R; m[12] = -lx / R;
    m[1] = up[0] / R; m[5] = up[1] / R; m[9] = up[2] / R; m[13] = -ly / R;
    m[2] = fwd[0] / zr; m[6] = fwd[1] / zr; m[10] = fwd[2] / zr; m[14] = -zmin / zr;
    m[15] = 1;
    out.push({ viewProj: m, split: d1, texel, centre: [lx, ly, lz], radius: R, depth: zr });
    d0 = d1;
  }
  return out;
}

/**
 * docs/PERF.md frame round 7: how often each cascade is drawn, in frames. The nearest cascades every frame; the farthest
 * two (one with two cascades) every other frame, staggered (`cascadeDue`) so each frame draws the same number.
 */
export function cascadePeriods(n: number): number[] {
  const every = n >= 4 ? 2 : n - 1; // 4: [1, 1, 2, 2]; 3: [1, 1, 2]; 2: [1, 2]; 1: [1]
  return Array.from({ length: n }, (_, i) => (i < Math.max(1, every) ? 1 : 2));
}

/** Is cascade i's turn to be drawn on frame `frame`? */
export function cascadeDue(i: number, period: number, frame: number): boolean {
  return period <= 1 || (frame + i) % period === 0;
}

/** The eight corners of the view frustum between view depths d0 and d1 (camera basis f, r, u). */
export function sliceCorners(eye: V3, f: V3, r: V3, u: V3, fovY: number, aspect: number, d0: number, d1: number): V3[] {
  const ty = Math.tan(fovY / 2), tx = ty * aspect, out: V3[] = [];
  for (const d of [d0, d1]) {
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const k = d, x = sx * d * tx, y = sy * d * ty;
        out.push([eye[0] + f[0] * k + r[0] * x + u[0] * y, eye[1] + f[1] * k + r[1] * x + u[1] * y, eye[2] + f[2] * k + r[2] * x + u[2] * y]);
      }
    }
  }
  return out;
}

/**
 * Does the cascade drawn with `viewProj` still cover every point of the convex set with these corners: inside the map
 * by `marginXY` (clip units, for the receivers' normal offset and filter footprint) and in front of its far depth by
 * `marginZ`? Points are receivers in the view, so the slice's corners bound them.
 */
export function cascadeCovers(viewProj: Float32Array, corners: readonly V3[], marginXY: number, marginZ: number): boolean {
  const m = viewProj, lim = 1 - marginXY;
  for (const p of corners) {
    const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
    const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
    const z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
    if (x < -lim || x > lim || y < -lim || y > lim || z < 0 || z > 1 - marginZ) return false;
  }
  return true;
}

/** Receivers' reach past a texel (features.ts shadowFactor: 1.5 texels of normal offset, a 3x3 filter) plus slack, in texels. */
const COVER_TEXELS = 4;
/** A stale cascade whose sun differs by more than this (cosine; about 1 degree) is drawn again. */
const SUN_COS = Math.cos(Math.PI / 180);

/** The six planes (a, b, c, d; inside when a*x + b*y + c*z + d >= 0) of a clip space with z in [0, 1]. */
export function clipPlanesZ01(m: Float32Array): Float32Array[] {
  const row = (i: number) => [m[i], m[4 + i], m[8 + i], m[12 + i]];
  const x = row(0), y = row(1), z = row(2), w = row(3);
  const p = (a: number[], s: number, b: number[]) => new Float32Array([0, 1, 2, 3].map((i) => a[i] + s * b[i]));
  return [p(w, 1, x), p(w, -1, x), p(w, 1, y), p(w, -1, y), new Float32Array(z), p(w, -1, z)];
}

export interface ShadowContext {
  pass: GPURenderPassEncoder;
  cascade: number;
  viewProj: Float32Array;
  planes: Float32Array[];
  /** Bind at group 0 of caster pipelines. */
  group: GPUBindGroup;
  casterLayout: GPUBindGroupLayout;
  /** True for an AABB (world) that may cast into this cascade. */
  visible(min: ArrayLike<number>, max: ArrayLike<number>): boolean;
  stats: { drawCalls: number; triangles: number };
}

/** GPU side: the shadow map array and per-cascade caster bind groups. */
export class ShadowMaps {
  readonly casterLayout: GPUBindGroupLayout;
  texture: GPUTexture;
  /** Bumped when the texture is reallocated (bind groups that sample it must be rebuilt). */
  version = 0;
  config: ShadowConfig | null = null;
  cascades: Cascade[] = [];
  private uniforms: GPUBuffer[] = [];
  private groups: GPUBindGroup[] = [];
  private sampler: GPUSampler;

  constructor(private device: GPUDevice) {
    this.casterLayout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ] });
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });
    for (let i = 0; i < 4; i++) {
      const u = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.uniforms.push(u);
      this.groups.push(device.createBindGroup({ layout: this.casterLayout, entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: this.sampler }] }));
    }
    this.texture = this.alloc(1, 1);
  }

  private alloc(size: number, layers: number): GPUTexture {
    this.version++;
    return this.device.createTexture({ size: [size, size, layers], format: SHADOW_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING, dimension: '2d' });
  }

  /** null = shadows off (a 1x1 placeholder stays bound). */
  configure(cfg: ShadowConfig | null): void {
    const same = cfg && this.config && cfg.size === this.config.size && cfg.cascades === this.config.cascades;
    this.config = cfg;
    if (same) return;
    this.texture.destroy();
    // always at least 2 layers so the view is a 2d-array even with one cascade
    this.texture = cfg ? this.alloc(cfg.size, Math.max(2, cfg.cascades)) : this.alloc(1, 2);
    if (!cfg) this.cascades = [];
  }

  /** docs/PERF.md frame round 2: the array view and the per-cascade views, made once per shadow texture. */
  private viewsFor: GPUTexture | null = null;
  private arrayV: GPUTextureView | null = null;
  private layerViews: GPUTextureView[] = [];
  private ensureViews(): void {
    if (this.viewsFor === this.texture) return;
    this.viewsFor = this.texture;
    this.arrayV = this.texture.createView({ dimension: '2d-array' });
    this.layerViews = Array.from({ length: this.texture.depthOrArrayLayers }, (_, i) => this.texture.createView({ dimension: '2d', baseArrayLayer: i, arrayLayerCount: 1 }));
  }
  get arrayView(): GPUTextureView { this.ensureViews(); return this.arrayV!; }

  /**
   * docs/PERF.md frame round 7: false draws every cascade every frame (before that round); a test switch for A/B.
   * True: the cascades past the nearest are drawn on their turn (cascadePeriods); between turns a layer keeps the map
   * and the matrix it was drawn with, which the receivers sample it with. A layer is drawn off its turn when it no
   * longer covers its slice of the view (a fast turn, a teleport), the sun moved, or the map or the splits changed.
   */
  stagger = true;
  /** CPU ms encode() spent on each cascade this frame (0 when kept). */
  encodeMs: number[] = [];
  /** Which layers encode() draws this frame (set by update()). */
  drawn: boolean[] = [];
  /** Layers drawn, kept, and drawn off their turn because they no longer covered the view (cumulative). */
  readonly stats = { drawn: 0, kept: 0, forced: 0 };
  private frameNo = 0;
  private layerKey = '';
  private layerSun: V3[] = [];

  update(input: Omit<CascadeInput, 'cascades' | 'size' | 'distance'>): Cascade[] {
    if (!this.config) { this.cascades = []; this.drawn = []; return []; }
    const cfg = this.config, fresh = computeCascades({ ...input, ...cfg });
    const key = `${this.version}|${cfg.cascades}|${cfg.size}|${cfg.distance}|${input.near}|${input.lambda ?? 0.8}|${input.casterReach ?? 30000}`;
    const reset = !this.stagger || key !== this.layerKey || this.cascades.length !== fresh.length;
    this.layerKey = key;
    const periods = cascadePeriods(fresh.length), sun = input.sunDir, sl = Math.hypot(...sun) || 1;
    let basis: { f: V3; r: V3; u: V3 } | null = null;
    for (let i = 0; i < fresh.length; i++) {
      let draw = reset || cascadeDue(i, periods[i], this.frameNo);
      if (!draw) {
        const old = this.cascades[i], s0 = this.layerSun[i];
        if (dot(s0, sun) / sl < SUN_COS) draw = true;
        else {
          basis ??= cameraFrame(input.forward, input.right, input.up);
          const corners = sliceCorners(input.eye, basis.f, basis.r, basis.u, input.fovY, input.aspect, i ? fresh[i - 1].split : input.near, fresh[i].split);
          if (!cascadeCovers(old.viewProj, corners, (COVER_TEXELS * 2) / cfg.size, (COVER_TEXELS * old.texel) / old.depth)) { draw = true; this.stats.forced++; }
        }
      }
      this.drawn[i] = draw;
      if (draw) {
        this.cascades[i] = fresh[i];
        this.layerSun[i] = [sun[0] / sl, sun[1] / sl, sun[2] / sl];
        this.device.queue.writeBuffer(this.uniforms[i], 0, fresh[i].viewProj);
        this.stats.drawn++;
      } else this.stats.kept++;
    }
    this.cascades.length = this.drawn.length = fresh.length;
    this.frameNo++;
    return this.cascades;
  }

  /** Encode one depth-only pass per cascade; `draw` is called for each with the context for casters. */
  encode(enc: GPUCommandEncoder, draw: (ctx: ShadowContext) => void, timestamps?: (label: string) => GPURenderPassTimestampWrites | undefined): { drawCalls: number; triangles: number } {
    const stats = { drawCalls: 0, triangles: 0 };
    this.ensureViews();
    this.cascades.forEach((c, i) => {
      this.encodeMs[i] = 0;
      if (!this.drawn[i]) return; // docs/PERF.md frame round 7: kept from an earlier frame
      const t0 = performance.now();
      const tw = timestamps?.('shadow' + i);
      const pass = enc.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.layerViews[i],
          depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store',
        },
        ...(tw ? { timestampWrites: tw } : {}),
      });
      const planes = clipPlanesZ01(c.viewProj);
      draw({ pass, cascade: i, viewProj: c.viewProj, planes, group: this.groups[i], casterLayout: this.casterLayout, visible: (mn, mx) => aabbVisible(planes, mn as number[], mx as number[]), stats });
      pass.end();
      this.encodeMs[i] = performance.now() - t0;
    });
    this.encodeMs.length = this.cascades.length;
    return stats;
  }
}
