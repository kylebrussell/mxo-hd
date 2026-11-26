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
 */
import type { Renderer } from '../render/renderer';
import type { Executor } from '../workers/pool';
import { CLUSTER } from './hlod';

export const TILE = 64;
const SIZE = TILE * CLUSTER;
const MIPS = Math.floor(Math.log2(SIZE)) + 1;
const VERSION = 1;
/** Pseudo texture ids of the atlases in the renderer's texture cache (no install rid uses this range). */
const RID_BASE = 0xf1000000;

const BAKE_WGSL = /* wgsl */ `
struct U { vp: mat4x4f };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(1) @binding(0) var baseTex: texture_2d<f32>;
@group(1) @binding(1) var envTex: texture_2d<f32>;
@group(1) @binding(2) var bumpTex: texture_2d<f32>;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f) -> VOut {
  var o: VOut; o.pos = u.vp * vec4f(p, 1.0); o.uv = uv; return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let c = textureSample(baseTex, samp, i.uv);
  if (c.a < 0.5) { discard; }
  return vec4f(c.rgb, 1.0);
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
  batches: { layout: number; texture: number; env: number; bump?: number; firstIndex: number; indexCount: number; baseVertex: number; blended: boolean; desc: { decal?: boolean; flat?: boolean } }[];
}

interface Atlas { tex: GPUTexture; rid: number; ix: number; iz: number; tiers: Int8Array; dirty: boolean; loaded: boolean }

export class FarAtlas {
  private atlases = new Map<string, Atlas>();
  private bakePipe: GPURenderPipeline | null = null;
  private bakePipeSrgb: GPURenderPipeline | null = null;
  private mipPipe: GPURenderPipeline | null = null;
  private mipPipeSrgb: GPURenderPipeline | null = null;
  private bakeLayout: GPUBindGroupLayout;
  private sampler: GPUSampler;
  private depth: GPUTexture;
  private uniform: GPUBuffer;
  private next = 0;
  private saveTimer: ReturnType<typeof setInterval>;
  /** `firstBakes`: tiles baked for the first time this load; `timeline`: [first bakes, ms since load] every 100. */
  readonly stats = { atlases: 0, bakes: 0, loaded: 0, saved: 0, firstBakes: 0, timeline: [] as [number, number][] };
  private readonly born = performance.now();
  private flatBytes: Uint8Array;

  constructor(private r: Renderer, private exec: Executor, private worldKey: string, readonly cell: number, flatColor: readonly number[]) {
    const d = r.device;
    this.bakeLayout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ] });
    this.sampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });
    this.depth = d.createTexture({ size: [SIZE, SIZE], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    this.uniform = d.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const to8 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
    this.flatBytes = new Uint8Array([to8(flatColor[0] ?? 0.4), to8(flatColor[1] ?? 0.4), to8(flatColor[2] ?? 0.42), 255]);
    // &fardebug=1: tiles not baked yet show magenta
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('fardebug') === '1') this.flatBytes = new Uint8Array([255, 0, 255, 255]);
    this.saveTimer = setInterval(() => this.saveDirty(), 10000);
  }

  /** Tiles baked so far (all atlases). */
  get bakedTiles(): number { let n = 0; for (const a of this.atlases.values()) for (const t of a.tiers) if (t >= 0) n++; return n; }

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
    const tex = d.createTexture({ size: [SIZE, SIZE], format: 'rgba8unorm', viewFormats: ['rgba8unorm-srgb'], mipLevelCount: MIPS, label: 'far atlas ' + id,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
    const fill = new Uint8Array(SIZE * SIZE * 4);
    for (let i = 0; i < fill.length; i += 4) fill.set(this.flatBytes, i);
    let w = SIZE;
    for (let m = 0; m < MIPS; m++) { d.queue.writeTexture({ texture: tex, mipLevel: m }, fill, { bytesPerRow: w * 4 }, [w, w]); w = Math.max(1, w >> 1); }
    a = { tex, rid: RID_BASE + this.next++, ix, iz, tiers: new Int8Array(CLUSTER * CLUSTER).fill(-1), dirty: false, loaded: false };
    this.atlases.set(id, a);
    this.r.textures.adopt(a.rid, tex, Math.round(SIZE * SIZE * 4 * 1.34));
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
   * Bakes a sector's geometry top-down into its tile. Returns false when its materials aren't all resident yet (try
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
    const draws: { b: BakeSource['batches'][number]; g: GPUBindGroup }[] = [];
    for (const b of src.batches) {
      if (b.blended || b.desc.decal || b.desc.flat || b.layout !== 0) continue;
      const m = this.r.materialGroup(b.texture, b.env, b.bump ?? 0);
      // `force`: bake with the fallback for what never arrived (a texture the install lacks would block it for ever)
      if (!m.complete && !force) return false;
      draws.push({ b, g: m.group });
    }
    const d = this.r.device;
    const srgb = t.srgb;
    const pipe = this.pipeline(srgb);
    // orthographic, looking down: x -> u, z -> v (texture rows go +z), highest y nearest
    const yMin = Math.min(min[1], 0) - 1000, yMax = Math.max(max[1], 1) + 1000;
    const sx = 2 / size, sz = 2 / size, sy = 1 / (yMax - yMin);
    const vp = new Float32Array([
      sx, 0, 0, 0,
      0, 0, -sy, 0,
      0, -sz, 0, 0,
      -1 - min[0] * sx, 1 + min[2] * sz, yMax * sy, 1,
    ]);
    d.queue.writeBuffer(this.uniform, 0, vp);
    const group = d.createBindGroup({ layout: this.bakeLayout, entries: [{ binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: this.sampler }] });
    const enc = d.createCommandEncoder();
    const view = a.tex.createView({ format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm', baseMipLevel: 0, mipLevelCount: 1 });
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: this.depth.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard' },
    });
    const tx = ti % CLUSTER, tz = Math.floor(ti / CLUSTER);
    pass.setViewport(tx * TILE, tz * TILE, TILE, TILE, 0, 1);
    pass.setScissorRect(tx * TILE, tz * TILE, TILE, TILE);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, group);
    pass.setVertexBuffer(0, src.vbuf);
    pass.setIndexBuffer(src.ibuf, 'uint32');
    for (const { b, g } of draws) { pass.setBindGroup(1, g); pass.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex); }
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

  private pipeline(srgb: boolean): GPURenderPipeline {
    const have = srgb ? this.bakePipeSrgb : this.bakePipe;
    if (have) return have;
    const d = this.r.device;
    const module = d.createShaderModule({ code: BAKE_WGSL });
    const p = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.bakeLayout, this.r.materialLayout] }),
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: 32, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }, { shaderLocation: 2, offset: 24, format: 'float32x2' },
      ] }] },
      fragment: { module, entryPoint: 'fs', targets: [{ format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    if (srgb) this.bakePipeSrgb = p; else this.bakePipe = p;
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

  /** A saved atlas: [u32 version][16 x i8 tiers][SIZE*SIZE*4 rgba of level 0]. */
  private async load(id: string, a: Atlas) {
    try {
      const res = await this.exec.submit('far:' + id, { type: 'cacheGet', key: this.key(id) }, 5e5);
      if (res.type !== 'blob' || !res.bytes || res.bytes.length !== 4 + 16 + SIZE * SIZE * 4) return;
      if (new DataView(res.bytes.buffer, res.bytes.byteOffset).getUint32(0, true) !== VERSION) return;
      const tiers = new Int8Array(res.bytes.buffer, res.bytes.byteOffset + 4, 16);
      // a tile baked since the load started is newer than the saved one: keep it
      const d = this.r.device;
      d.queue.writeTexture({ texture: a.tex }, res.bytes.subarray(20), { bytesPerRow: SIZE * 4 }, [SIZE, SIZE]);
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
      const buf = d.createBuffer({ size: SIZE * SIZE * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = d.createCommandEncoder();
      enc.copyTextureToBuffer({ texture: a.tex }, { buffer: buf, bytesPerRow: SIZE * 4 }, [SIZE, SIZE]);
      d.queue.submit([enc.finish()]);
      try {
        await buf.mapAsync(GPUMapMode.READ);
        const out = new Uint8Array(4 + 16 + SIZE * SIZE * 4);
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
