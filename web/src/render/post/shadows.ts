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

export interface CascadeInput {
  eye: V3; forward: V3;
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
    out.push({ viewProj: m, split: d1, texel, centre: [lx, ly, lz], radius: R });
    d0 = d1;
  }
  return out;
}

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

  update(input: Omit<CascadeInput, 'cascades' | 'size' | 'distance'>): Cascade[] {
    if (!this.config) { this.cascades = []; return []; }
    this.cascades = computeCascades({ ...input, ...this.config });
    this.cascades.forEach((c, i) => this.device.queue.writeBuffer(this.uniforms[i], 0, c.viewProj));
    return this.cascades;
  }

  /** Encode one depth-only pass per cascade; `draw` is called for each with the context for casters. */
  encode(enc: GPUCommandEncoder, draw: (ctx: ShadowContext) => void, timestamps?: (label: string) => GPURenderPassTimestampWrites | undefined): { drawCalls: number; triangles: number } {
    const stats = { drawCalls: 0, triangles: 0 };
    this.ensureViews();
    this.cascades.forEach((c, i) => {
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
    });
    return stats;
  }
}
