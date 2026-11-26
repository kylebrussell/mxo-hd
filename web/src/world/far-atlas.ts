/**
 * [lod] Textured far LOD (docs/PERF.md, draw-distance step 3; settings.farTextures).
 *
 * Every HLOD cluster (src/world/hlod.ts) gets a top-down albedo atlas: a TILE x TILE texel tile per sector, baked on
 * the GPU from the sector's real geometry and textures (whatever exterior tier it showed, the best kept) with an unlit
 * orthographic pass. The cluster's merged silhouettes and the sectors' own silhouettes then sample it with
 * cluster-relative uvs (set at upload), lit by the world shader like any surface, in place of the flat grey.
 *
 * - Tiles not baked yet hold the original flat colour, so an unbaked area looks as it did.
 * - Atlases are saved to the local derived-data cache (OPFS; never in a repo) and come back on the next load.
 * - Sectors that never streamed in are baked in the background from their far tier, one at a time.
 *
 * Façades (draw-distance package 2, step 1; settings.farFacades): each sector is also baked from its four sides (an
 * orthographic view along -x, +x, -z, +z over the sector's height range) into side tiles of the same atlas. Wall
 * triangles of the silhouettes then take the side view that faces the way they do, so walls carry the real façade
 * (window rows, storeys, colour) instead of the roof colour smeared down. The silhouettes are de-indexed for it (a
 * vertex shared by a roof and a wall needs two uvs). Inside a sector the front-most façade wins: a wall behind
 * another building shows the one in front, which at this distance reads as the street's façades.
 *
 * Layout (W x H texels; TILE = 64): the top-down tiles in the top-left TOP_W square (4 x 4 of TILE x TILE); the 64
 * side tiles (16 sectors x 4 faces) of TILE x SIDE_H in the rest: 32 to the right of the top tiles (4 x 8), 32 below
 * (8 x 4).
 *
 * Window glow (package 2, step 2; settings.farGlow): the alpha channel is the glow mask, baked with the colour. Glow-
 * stage materials write their texture's alpha (the unlit part), fullbright ones 1; on the façade views the city's
 * lit windows, ordinary lit textures in a distinct bright green, are found by colour; roofs never glow. The far style adds the masked albedo unlit, so the windows glow at any distance.
 */
import type { Renderer } from '../render/renderer';
import type { Executor } from '../workers/pool';
import { CLUSTER } from './hlod';

export const TILE = 64;
const SIDE_H = 32;
const TOP_W = TILE * CLUSTER;
const W = TOP_W * 2, H = TOP_W + 4 * SIDE_H;
const MIPS = Math.floor(Math.log2(Math.max(W, H))) + 1;
const VERSION = 5;
/** Uniform slots (one per view: top, +x, -x, +z, -z), 256-byte aligned. */
const SLOT = 256;

/** A side tile's texel rect: sector tile `ti` (0..15), face `f` (0 +x, 1 -x, 2 +z, 3 -z). */
export function sideRect(ti: number, f: number): [number, number] {
  const k = ti * 4 + f;
  return k < 32 ? [TOP_W + (k % 4) * TILE, (k >> 2) * SIDE_H] : [((k - 32) % 8) * TILE, TOP_W + ((k - 32) >> 3) * SIDE_H];
}

/** Column-major view-projection from three rows (clip x, y, z as a x + b y + c z + d). */
function rows(r0: number[], r1: number[], r2: number[]): Float32Array {
  return new Float32Array([r0[0], r1[0], r2[0], 0, r0[1], r1[1], r2[1], 0, r0[2], r1[2], r2[2], 0, r0[3], r1[3], r2[3], 1]);
}
/** Pseudo texture ids of the atlases in the renderer's texture cache (no install rid uses this range). */
const RID_BASE = 0xf1000000;

const BAKE_WGSL = /* wgsl */ `
struct U { vp: mat4x4f, view: vec4f };  // view.x: 1 for the side (façade) views
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(1) @binding(0) var baseTex: texture_2d<f32>;
@group(1) @binding(1) var envTex: texture_2d<f32>;
@group(1) @binding(2) var bumpTex: texture_2d<f32>;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f) -> VOut {
  var o: VOut; o.pos = u.vp * vec4f(p, 1.0); o.uv = uv; return o;
}
// MODE 0: lit; 1: alpha-tested, lit; 2: glow stage (the texture's alpha is the unlit part: the mask); 3: fullbright;
// 4: env-mapped (glass: the env texture added where the base alpha is low, as the world shader does; the city's green
// windows are this, so the mask comes from the env colour there)
override MODE: u32 = 0u;
// The city's lit windows are ordinary lit textures in a distinct bright green: on the façade views, texels that are
// clearly green and bright are the glow mask (roofs never glow).
fn windowMask(c: vec3f) -> f32 {
  return smoothstep(0.08, 0.22, c.g - max(c.r, c.b)) * smoothstep(0.3, 0.55, c.g);
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let c = textureSample(baseTex, samp, i.uv);
  if (MODE == 1u && c.a < 0.5) { discard; }
  var rgb = c.rgb;
  if (MODE == 4u) {
    // the env texture's average (its smallest mip): a reflection seen from far away
    let e = textureSampleLevel(envTex, samp, vec2f(0.5), 16.0).rgb;
    rgb = c.rgb + (1.0 - c.a) * e;
  }
  var g = select(0.0, windowMask(rgb), u.view.x > 0.5);
  if (MODE == 2u) { g = max(g, c.a); }
  if (MODE == 3u) { g = 1.0; }
  return vec4f(rgb, g);
}`;

const MIP_WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VOut; o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0); o.uv = vec2f(p.x, 1.0 - p.y); return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f { return textureSample(src, samp, i.uv); }`;

/** What a bake needs of a sector's shown geometry (a GpuBundle's buffers and opaque batches). */
export interface BakeSource {
  vbuf?: GPUBuffer; ibuf?: GPUBuffer;
  batches: { layout: number; texture: number; env: number; bump?: number; firstIndex: number; indexCount: number; baseVertex: number; blended: boolean; desc: { decal?: boolean; flat?: boolean; alphaTest?: boolean; fullbright?: boolean; glow?: boolean; env?: boolean } }[];
}

interface Atlas { tex: GPUTexture; rid: number; ix: number; iz: number; tiers: Int8Array; dirty: boolean; loaded: boolean }

export class FarAtlas {
  private atlases = new Map<string, Atlas>();
  private bakePipes = new Map<string, GPURenderPipeline>();
  private mipPipe: GPURenderPipeline | null = null;
  private mipPipeSrgb: GPURenderPipeline | null = null;
  private bakeLayout: GPUBindGroupLayout;
  private sampler: GPUSampler;
  private depth: GPUTexture;
  private uniform: GPUBuffer;
  private groups: GPUBindGroup[] = [];
  /** Sector height ranges by `${cluster}:${tile}` (the side tiles' vertical extent). */
  private heights = new Map<string, [number, number]>();
  private next = 0;
  private saveTimer: ReturnType<typeof setInterval>;
  /** `firstBakes`: tiles baked for the first time this load; `timeline`: [first bakes, ms since load] every 100. */
  readonly stats = { atlases: 0, bakes: 0, loaded: 0, saved: 0, firstBakes: 0, timeline: [] as [number, number][], modes: [0, 0, 0, 0, 0] };
  private readonly born = performance.now();
  private flatBytes: Uint8Array;

  constructor(private r: Renderer, private exec: Executor, private worldKey: string, readonly cell: number, flatColor: readonly number[]) {
    const d = r.device;
    this.bakeLayout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ] });
    this.sampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });
    this.depth = d.createTexture({ size: [W, H], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    this.uniform = d.createBuffer({ size: SLOT * 5, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    for (let i = 0; i < 5; i++) {
      this.groups.push(d.createBindGroup({ layout: this.bakeLayout, entries: [{ binding: 0, resource: { buffer: this.uniform, offset: i * SLOT, size: 80 } }, { binding: 1, resource: this.sampler }] }));
    }
    const to8 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
    this.flatBytes = new Uint8Array([to8(flatColor[0] ?? 0.4), to8(flatColor[1] ?? 0.4), to8(flatColor[2] ?? 0.42), 0]);
    // &fardebug=1: tiles not baked yet show magenta
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('fardebug') === '1') this.flatBytes = new Uint8Array([255, 0, 255, 0]);
    this.saveTimer = setInterval(() => this.saveDirty(), 10000);
  }

  /** Tiles baked so far (all atlases). */
  get bakedTiles(): number { let n = 0; for (const a of this.atlases.values()) for (const t of a.tiers) if (t >= 0) n++; return n; }

  /** A sector's height range for its side tiles (call for every sector before its silhouettes upload). */
  addSector(min: ArrayLike<number>, max: ArrayLike<number>): void {
    const c = this.cellOf(min[0] + 1, min[2] + 1);
    const y0 = Math.min(min[1], max[1]);
    this.heights.set(`${c.id}:${this.tileIndex(c, min[0], min[2], max[0] - min[0])}`, [y0, Math.max(max[1], y0 + 1000)]);
  }

  private heightsOf(id: string, ti: number): [number, number] { return this.heights.get(`${id}:${ti}`) ?? [0, 20000]; }

  /**
   * Silhouette geometry onto its cluster's atlas (by the bundle's centre: a silhouette can overhang its sector, a
   * cluster's centre is inside it). Without `facades` every vertex takes the top-down uv of where it is (the vertices
   * are changed in place); with it the mesh is de-indexed, roofs take the top-down tile and walls the side tile of their
   * sector facing their way. Returns the atlas id and the arrays to upload (the caller renumbers the batches: in order,
   * firstIndex the running sum, baseVertex 0, when `indices` is new).
   */
  mapSilhouette(b: { vertices: Float32Array; indices: Uint32Array; batches: readonly { firstIndex: number; indexCount: number; baseVertex: number }[]; min: ArrayLike<number>; max: ArrayLike<number> }, facades: boolean): { rid: number; vertices: Float32Array; indices: Uint32Array } {
    const c = this.cellOf((b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2);
    const a = this.atlas(c.id, c.ix, c.iz);
    const cell = this.cell, size = cell / CLUSTER, u0 = c.ix * cell, v0 = c.iz * cell, F = 8;
    const cl = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
    const top = (v: Float32Array, k: number) => {
      v[k + 6] = cl((v[k] - u0) / cell, 0.001, 0.999) * TOP_W / W;
      v[k + 7] = cl((v[k + 2] - v0) / cell, 0.001, 0.999) * TOP_W / H;
    };
    if (!facades) {
      for (let k = 0; k < b.vertices.length; k += F) top(b.vertices, k);
      return { rid: a.rid, vertices: b.vertices, indices: b.indices };
    }
    let n = 0;
    for (const x of b.batches) n += x.indexCount;
    const src = b.vertices, idx = b.indices;
    const v = new Float32Array(n * F), out = new Uint32Array(n);
    let o = 0;
    for (const x of b.batches) {
      for (let i = 0; i < x.indexCount; i++, o++) { const s = (idx[x.firstIndex + i] + x.baseVertex) * F; v.set(src.subarray(s, s + F), o * F); out[o] = o; }
    }
    for (let t = 0; t + 2 < n; t += 3) {
      const p = t * F, q = p + F, r = q + F;
      const ax = v[q] - v[p], ay = v[q + 1] - v[p + 1], az = v[q + 2] - v[p + 2];
      const bx = v[r] - v[p], by = v[r + 1] - v[p + 1], bz = v[r + 2] - v[p + 2];
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const len = Math.hypot(nx, ny, nz);
      const vx = v[p + 3] + v[q + 3] + v[r + 3], vy = v[p + 4] + v[q + 4] + v[r + 4], vz = v[p + 5] + v[q + 5] + v[r + 5];
      if (len < 1e-6) { nx = vx; ny = vy; nz = vz; } else {
        nx /= len; ny /= len; nz /= len;
        // the winding isn't known: the vertex normals say which side is out
        if (nx * vx + ny * vy + nz * vz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      }
      if (Math.abs(ny) >= 0.6 * Math.hypot(nx, ny, nz)) { top(v, p); top(v, q); top(v, r); continue; }
      const f = Math.abs(nx) >= Math.abs(nz) ? (nx > 0 ? 0 : 1) : (nz > 0 ? 2 : 3);
      // the sector the wall belongs to: its centre, a little inside
      const hl = Math.hypot(nx, nz) || 1;
      const cx = (v[p] + v[q] + v[r]) / 3 - (nx / hl) * 50, cz = (v[p + 2] + v[q + 2] + v[r + 2]) / 3 - (nz / hl) * 50;
      const tx = cl(Math.floor((cx - u0) / size), 0, CLUSTER - 1), tz = cl(Math.floor((cz - v0) / size), 0, CLUSTER - 1);
      const ti = tz * CLUSTER + tx;
      const [y0, y1] = this.heightsOf(c.id, ti);
      const sx0 = u0 + tx * size, sz0 = v0 + tz * size;
      const [rx, ry] = sideRect(ti, f);
      for (const k of [p, q, r]) {
        const h = cl((f < 2 ? v[k + 2] - sz0 : v[k] - sx0) / size, 0.5 / TILE, 1 - 0.5 / TILE);
        const y = cl((y1 - v[k + 1]) / (y1 - y0), 0.5 / SIDE_H, 1 - 0.5 / SIDE_H);
        v[k + 6] = (rx + h * TILE) / W;
        v[k + 7] = (ry + y * SIDE_H) / H;
      }
    }
    return { rid: a.rid, vertices: v, indices: out };
  }

  /** The grid cell (cluster) a world point is in, and the uv of the point in its atlas. */
  cellOf(x: number, z: number): { id: string; ix: number; iz: number } {
    const ix = Math.floor(x / this.cell), iz = Math.floor(z / this.cell);
    return { id: `${ix}_${iz}`, ix, iz };
  }

  /** The atlas of a cluster (made, filled with the flat colour and handed to the texture cache the first time). */
  atlas(id: string, ix: number, iz: number): Atlas {
    let a = this.atlases.get(id);
    if (a) return a;
    const d = this.r.device;
    const tex = d.createTexture({ size: [W, H], format: 'rgba8unorm', viewFormats: ['rgba8unorm-srgb'], mipLevelCount: MIPS, label: 'far atlas ' + id,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
    const fill = new Uint8Array(W * H * 4);
    for (let i = 0; i < fill.length; i += 4) fill.set(this.flatBytes, i);
    let w = W, h = H;
    for (let m = 0; m < MIPS; m++) { d.queue.writeTexture({ texture: tex, mipLevel: m }, fill, { bytesPerRow: w * 4 }, [w, h]); w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
    a = { tex, rid: RID_BASE + this.next++, ix, iz, tiers: new Int8Array(CLUSTER * CLUSTER).fill(-1), dirty: false, loaded: false };
    this.atlases.set(id, a);
    this.r.textures.adopt(a.rid, tex, Math.round(W * H * 4 * 1.34));
    this.stats.atlases++;
    void this.load(id, a);
    return a;
  }

  /** The texture id and the cluster-relative uv mapping for geometry around (x, z). */
  bindingFor(x: number, z: number): { rid: number; u0: number; v0: number; scale: number } {
    const c = this.cellOf(x, z);
    const a = this.atlas(c.id, c.ix, c.iz);
    return { rid: a.rid, u0: c.ix * this.cell, v0: c.iz * this.cell, scale: 1 / this.cell };
  }

  /** The tier a sector's tile was baked from (-1 none). */
  tierOf(minX: number, minZ: number, size: number): number {
    const c = this.cellOf(minX + 1, minZ + 1);
    const a = this.atlases.get(c.id);
    if (!a) return -1;
    return a.tiers[this.tileIndex(c, minX, minZ, size)];
  }

  private tileIndex(c: { ix: number; iz: number }, minX: number, minZ: number, size: number) {
    const tx = Math.min(CLUSTER - 1, Math.floor((minX - c.ix * this.cell) / size));
    const tz = Math.min(CLUSTER - 1, Math.floor((minZ - c.iz * this.cell) / size));
    return tz * CLUSTER + tx;
  }

  /**
   * Bakes a sector's geometry top-down into its tile, and from its four sides into its side tiles. Returns false when its materials aren't all resident yet (try
   * again later, or pass `force`). `tier`: the exterior tier the geometry is (lower is better; a tile keeps its best).
   */
  bake(src: BakeSource, min: ArrayLike<number>, max: ArrayLike<number>, tier: number, force = false): boolean {
    const size = max[0] - min[0];
    const c = this.cellOf(min[0] + 1, min[2] + 1);
    const a = this.atlas(c.id, c.ix, c.iz);
    const ti = this.tileIndex(c, min[0], min[2], size);
    if (a.tiers[ti] >= 0 && a.tiers[ti] <= tier) return true;
    if (!src.vbuf || !src.ibuf) {
      // nothing to draw at this tier: a forced bake marks the tile done (it keeps the flat colour)
      if (force) { a.tiers[ti] = tier; a.dirty = true; return true; }
      return false;
    }
    const t = this.r.textures;
    const draws: { b: BakeSource['batches'][number]; g: GPUBindGroup; mode: number }[] = [];
    for (const b of src.batches) {
      if (b.blended || b.desc.decal || b.desc.flat || b.layout !== 0) continue;
      const m = this.r.materialGroup(b.texture, b.env, b.bump ?? 0);
      // `force`: bake with the fallback for what never arrived (a texture the install lacks would block it for ever)
      if (!m.complete && !force) return false;
      draws.push({ b, g: m.group, mode: b.desc.fullbright ? 3 : b.desc.glow ? 2 : b.desc.env && b.env ? 4 : b.desc.alphaTest ? 1 : 0 });
      this.stats.modes[draws[draws.length - 1].mode]++;
    }
    const d = this.r.device;
    const srgb = t.srgb;
    if (!this.heights.has(`${c.id}:${ti}`)) this.addSector(min, max);
    const [y0, y1] = this.heightsOf(c.id, ti);
    // orthographic, looking down: x -> u, z -> v (texture rows go +z), highest y nearest
    const yMin = Math.min(min[1], 0) - 1000, yMax = Math.max(max[1], 1) + 1000;
    const s2 = 2 / size, sy = 1 / (yMax - yMin), hy = 2 / (y1 - y0);
    const X0 = min[0] - 1000, X1 = max[0] + 1000, Z0 = min[2] - 1000, Z1 = max[2] + 1000;
    const views: Float32Array[] = [
      rows([s2, 0, 0, -1 - min[0] * s2], [0, 0, -s2, 1 + min[2] * s2], [0, -sy, 0, yMax * sy]),
      // the sides: along the face -> u, height -> v (row 0 the top of the range), the face's own side nearest
      rows([0, 0, s2, -1 - min[2] * s2], [0, hy, 0, -1 - y0 * hy], [-1 / (X1 - X0), 0, 0, X1 / (X1 - X0)]),
      rows([0, 0, s2, -1 - min[2] * s2], [0, hy, 0, -1 - y0 * hy], [1 / (X1 - X0), 0, 0, -X0 / (X1 - X0)]),
      rows([s2, 0, 0, -1 - min[0] * s2], [0, hy, 0, -1 - y0 * hy], [0, 0, -1 / (Z1 - Z0), Z1 / (Z1 - Z0)]),
      rows([s2, 0, 0, -1 - min[0] * s2], [0, hy, 0, -1 - y0 * hy], [0, 0, 1 / (Z1 - Z0), -Z0 / (Z1 - Z0)]),
    ];
    views.forEach((m, i) => { d.queue.writeBuffer(this.uniform, i * SLOT, m); d.queue.writeBuffer(this.uniform, i * SLOT + 64, new Float32Array([i > 0 ? 1 : 0, 0, 0, 0])); });
    const enc = d.createCommandEncoder();
    const view = a.tex.createView({ format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm', baseMipLevel: 0, mipLevelCount: 1 });
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: this.depth.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard' },
    });
    const tx = ti % CLUSTER, tz = Math.floor(ti / CLUSTER);
    pass.setVertexBuffer(0, src.vbuf);
    pass.setIndexBuffer(src.ibuf, 'uint32');
    // one pass: every view has its own region of the colour and depth targets
    for (let i = 0; i < 5; i++) {
      const [x, y, w, h] = i === 0 ? [tx * TILE, tz * TILE, TILE, TILE] : [...sideRect(ti, i - 1), TILE, SIDE_H];
      pass.setViewport(x, y, w, h, 0, 1);
      pass.setScissorRect(x, y, w, h);
      pass.setBindGroup(0, this.groups[i]);
      for (const { b, g, mode } of draws) { pass.setPipeline(this.pipeline(srgb, mode)); pass.setBindGroup(1, g); pass.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex); }
    }
    pass.end();
    this.mips(enc, a, srgb);
    d.queue.submit([enc.finish()]);
    if (a.tiers[ti] < 0 && ++this.stats.firstBakes % 100 === 0) this.stats.timeline.push([this.stats.firstBakes, Math.round(performance.now() - this.born)]);
    a.tiers[ti] = tier;
    a.dirty = true;
    t.touch(a.rid);
    this.stats.bakes++;
    return true;
  }

  private pipeline(srgb: boolean, mode: number): GPURenderPipeline {
    const key = `${+srgb}${mode}`;
    const have = this.bakePipes.get(key);
    if (have) return have;
    const d = this.r.device;
    const module = d.createShaderModule({ code: BAKE_WGSL });
    const p = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.bakeLayout, this.r.materialLayout] }),
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: 32, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }, { shaderLocation: 2, offset: 24, format: 'float32x2' },
      ] }] },
      fragment: { module, entryPoint: 'fs', targets: [{ format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm' }], constants: { MODE: mode } },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.bakePipes.set(key, p);
    return p;
  }

  /** Box-filtered mip chain of an atlas (render passes, linear sampling of the level above). */
  private mips(enc: GPUCommandEncoder, a: Atlas, srgb: boolean) {
    const d = this.r.device;
    const fmt: GPUTextureFormat = srgb ? 'rgba8unorm-srgb' : 'rgba8unorm';
    let pipe = srgb ? this.mipPipeSrgb : this.mipPipe;
    if (!pipe) {
      const module = d.createShaderModule({ code: MIP_WGSL });
      pipe = d.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [{ format: fmt }] }, primitive: { topology: 'triangle-list' } });
      if (srgb) this.mipPipeSrgb = pipe; else this.mipPipe = pipe;
    }
    for (let m = 1; m < MIPS; m++) {
      const src = a.tex.createView({ format: fmt, baseMipLevel: m - 1, mipLevelCount: 1 });
      const dst = a.tex.createView({ format: fmt, baseMipLevel: m, mipLevelCount: 1 });
      const g = d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: src }, { binding: 1, resource: this.sampler }] });
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: dst, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
      pass.setPipeline(pipe); pass.setBindGroup(0, g); pass.draw(3); pass.end();
    }
  }

  private key(id: string) { return `far-${this.worldKey}-${id}-v${VERSION}`; }

  /** A saved atlas: [u32 version][16 x i8 tiers][W*H*4 rgba of level 0]. */
  private async load(id: string, a: Atlas) {
    try {
      const res = await this.exec.submit('far:' + id, { type: 'cacheGet', key: this.key(id) }, 5e5);
      if (res.type !== 'blob' || !res.bytes || res.bytes.length !== 4 + 16 + W * H * 4) return;
      if (new DataView(res.bytes.buffer, res.bytes.byteOffset).getUint32(0, true) !== VERSION) return;
      const tiers = new Int8Array(res.bytes.buffer, res.bytes.byteOffset + 4, 16);
      // a tile baked since the load started is newer than the saved one: keep it
      const d = this.r.device;
      d.queue.writeTexture({ texture: a.tex }, res.bytes.subarray(20), { bytesPerRow: W * 4 }, [W, H]);
      for (let i = 0; i < 16; i++) if (a.tiers[i] < 0 || (tiers[i] >= 0 && tiers[i] < a.tiers[i])) a.tiers[i] = tiers[i];
      const enc = d.createCommandEncoder();
      this.mips(enc, a, false);
      d.queue.submit([enc.finish()]);
      a.loaded = true;
      this.stats.loaded++;
    } catch { /* not cached */ }
  }

  private async saveDirty() {
    for (const [id, a] of this.atlases) {
      if (!a.dirty) continue;
      a.dirty = false;
      const d = this.r.device;
      const buf = d.createBuffer({ size: W * H * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = d.createCommandEncoder();
      enc.copyTextureToBuffer({ texture: a.tex }, { buffer: buf, bytesPerRow: W * 4 }, [W, H]);
      d.queue.submit([enc.finish()]);
      try {
        await buf.mapAsync(GPUMapMode.READ);
        const out = new Uint8Array(4 + 16 + W * H * 4);
        new DataView(out.buffer).setUint32(0, VERSION, true);
        out.set(new Uint8Array(a.tiers.buffer), 4);
        out.set(new Uint8Array(buf.getMappedRange()), 20);
        buf.unmap();
        await this.exec.submit('farsave:' + id, { type: 'cachePut', key: this.key(id), bytes: out }, 5e6);
        this.stats.saved++;
      } catch { a.dirty = true; } finally { buf.destroy(); }
    }
  }

  dispose() {
    clearInterval(this.saveTimer);
    void this.saveDirty();
    this.depth.destroy(); this.uniform.destroy();
    // the atlases belong to the texture cache now (evicted / destroyed with it)
  }
}
