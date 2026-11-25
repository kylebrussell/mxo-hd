import { DistrictGeometry } from '../world/district';
import { Txa, parseTxa } from '../formats/txa';
import { MxoWasm } from '../wasm';
import { Camera, aabbVisible, frustumPlanes, mul4, perspectiveReversedLH, viewLH } from './math';

const SHADER = /* wgsl */ `
struct U { viewProj: mat4x4f, eye: vec4f, sun: vec4f, fog: vec4f };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(1) @binding(0) var tex: texture_2d<f32>;

struct VOut { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) uv: vec2f, @location(2) dist: f32 };

@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f) -> VOut {
  var o: VOut;
  o.pos = u.viewProj * vec4f(p, 1.0);
  o.n = n;
  o.uv = uv;
  o.dist = distance(p, u.eye.xyz);
  return o;
}

@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let c = textureSample(tex, samp, i.uv);
  if (c.a < 0.5) { discard; }
  let n = normalize(i.n);
  let light = 0.55 + 0.45 * max(dot(n, normalize(u.sun.xyz)), 0.0) + 0.1 * n.y;
  let fogT = clamp((i.dist - u.fog.w * 0.25) / u.fog.w, 0.0, 1.0);
  return vec4f(mix(c.rgb * light, u.fog.rgb, fogT * fogT), 1.0);
}`;

/**
 * Something else drawn in the world pass after the static geometry (Stage 4 markers; later avatars). Same colour
 * target and depth32float buffer (reversed Z: compare greater), so it is depth-tested against the world.
 */
export interface Drawable { draw(pass: GPURenderPassEncoder, viewProj: Float32Array, eye: readonly number[]): void }

export interface FrameStats {
  fps: number; frameMs: number; cpuMs: number; gpuMs: number | null;
  drawCalls: number; trianglesDrawn: number; gpuBytes: number; jsHeapBytes: number | null; textures: number;
}

export class Renderer {
  device!: GPUDevice;
  private ctx!: GPUCanvasContext;
  private format!: GPUTextureFormat;
  private pipeline!: GPURenderPipeline;
  private uniform!: GPUBuffer;
  private bg0!: GPUBindGroup;
  private depth?: GPUTexture;
  private vbuf?: GPUBuffer;
  private ibuf?: GPUBuffer;
  private texGroups = new Map<number, GPUBindGroup>();
  private fallbackGroup!: GPUBindGroup;
  private geo?: DistrictGeometry;
  private bc = false;
  private query?: { set: GPUQuerySet; resolve: GPUBuffer; read: GPUBuffer; busy: boolean };
  gpuBytes = 0;
  lastGpuMs: number | null = null;
  readonly fogColor = [0.06, 0.09, 0.07];
  viewDistance = 40000;
  /** Extra draws in the world pass (see Drawable). */
  readonly drawables = new Set<Drawable>();
  /** The last frame's view-projection, for projecting world points to the screen (nameplates). */
  lastViewProj: Float32Array | null = null;
  get colorFormat(): GPUTextureFormat { return this.format; }
  /** The last frame's depth (depth32float, reversed Z), kept after the pass for nameplate occlusion (src/game/occlusion.ts). */
  get depthTexture(): GPUTexture | undefined { return this.depth; }

  static async create(canvas: HTMLCanvasElement): Promise<Renderer> {
    if (!navigator.gpu) throw new Error('WebGPU is not available in this browser');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('no WebGPU adapter');
    const r = new Renderer();
    const features: GPUFeatureName[] = [];
    if (adapter.features.has('texture-compression-bc')) { features.push('texture-compression-bc'); r.bc = true; }
    if (adapter.features.has('timestamp-query')) features.push('timestamp-query');
    r.device = await adapter.requestDevice({
      requiredFeatures: features,
      requiredLimits: { maxBufferSize: adapter.limits.maxBufferSize, maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize },
    });
    r.ctx = canvas.getContext('webgpu')!;
    r.format = navigator.gpu.getPreferredCanvasFormat();
    r.ctx.configure({ device: r.device, format: r.format, alphaMode: 'opaque' });
    r.init(features.includes('timestamp-query'));
    return r;
  }

  get supportsBC(): boolean { return this.bc; }

  private init(timestamps: boolean) {
    const d = this.device;
    const module = d.createShaderModule({ code: SHADER });
    const bgl0 = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ] });
    const bgl1 = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} }] });
    this.pipeline = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] }),
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: 32, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
      ] }] },
      fragment: { module, entryPoint: 'fs', targets: [{ format: this.format }] },
      // Two-sided for the spike: MxO marks culling per renderstyle (.rsa), which is not decoded yet.
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    });
    this.uniform = d.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const samp = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 8 });
    this.bg0 = d.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: samp }] });
    const fb = d.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    d.queue.writeTexture({ texture: fb }, new Uint8Array([150, 150, 150, 255]), { bytesPerRow: 4 }, [1, 1]);
    this.fallbackGroup = d.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: fb.createView() }] });
    if (timestamps) {
      const set = d.createQuerySet({ type: 'timestamp', count: 2 });
      this.query = {
        set,
        resolve: d.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
        read: d.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
        busy: false,
      };
    }
  }

  setGeometry(geo: DistrictGeometry) {
    const d = this.device;
    if (this.vbuf && this.ibuf) { this.gpuBytes -= this.vbuf.size + this.ibuf.size; this.vbuf.destroy(); this.ibuf.destroy(); }
    this.vbuf = d.createBuffer({ size: Math.max(16, geo.vertices.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.ibuf = d.createBuffer({ size: Math.max(16, geo.indices.byteLength), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(this.vbuf, 0, geo.vertices);
    d.queue.writeBuffer(this.ibuf, 0, geo.indices);
    this.gpuBytes += this.vbuf.size + this.ibuf.size;
    this.geo = geo;
  }

  /** Upload one .txa. Uses native BC when available, otherwise decodes to RGBA8 in WASM. */
  addTexture(rid: number, bytes: Uint8Array, wasm: MxoWasm) {
    if (this.texGroups.has(rid)) return;
    let t: Txa;
    try { t = parseTxa(bytes); } catch { return; }
    const d = this.device;
    const bcFmt = { bc1: 'bc1-rgba-unorm', bc2: 'bc2-rgba-unorm', bc3: 'bc3-rgba-unorm' }[t.format as 'bc1'] as GPUTextureFormat | undefined;
    let mips = t.mips;
    let tex: GPUTexture;
    if (bcFmt && this.bc && t.width % 4 === 0 && t.height % 4 === 0) {
      tex = d.createTexture({ size: [t.width, t.height], format: bcFmt, mipLevelCount: mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      const bb = t.format === 'bc1' ? 8 : 16;
      mips.forEach((m, level) => {
        const bw = Math.ceil(m.width / 4), bh = Math.ceil(m.height / 4);
        d.queue.writeTexture({ texture: tex, mipLevel: level }, t.data.subarray(m.offset, m.offset + m.size),
          { bytesPerRow: bw * bb, rowsPerImage: bh }, [bw * 4, bh * 4]);
        this.gpuBytes += m.size;
      });
    } else if (bcFmt || t.format === 'bgra8') {
      const fmt: GPUTextureFormat = t.format === 'bgra8' ? 'bgra8unorm' : 'rgba8unorm';
      tex = d.createTexture({ size: [t.width, t.height], format: fmt, mipLevelCount: mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      mips.forEach((m, level) => {
        const src = t.data.subarray(m.offset, m.offset + m.size);
        const px = t.format === 'bgra8' ? src : wasm.decodeBC(({ bc1: 1, bc2: 2, bc3: 3 } as const)[t.format as 'bc1'], src, m.width, m.height);
        d.queue.writeTexture({ texture: tex, mipLevel: level }, px, { bytesPerRow: m.width * 4 }, [m.width, m.height]);
        this.gpuBytes += m.width * m.height * 4;
      });
    } else {
      return; // raw16 bump maps: not used for diffuse
    }
    this.texGroups.set(rid, d.createBindGroup({ layout: this.pipeline.getBindGroupLayout(1), entries: [{ binding: 0, resource: tex.createView() }] }));
  }

  get textureCount(): number { return this.texGroups.size; }
  hasTexture(rid: number): boolean { return this.texGroups.has(rid); }

  render(cam: Camera, canvas: HTMLCanvasElement): { drawCalls: number; triangles: number; cpuMs: number } {
    const t0 = performance.now();
    const d = this.device;
    const w = canvas.width, h = canvas.height;
    if (!this.depth || this.depth.width !== w || this.depth.height !== h) {
      this.depth?.destroy();
      this.depth = d.createTexture({ size: [w, h], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    }
    const vp = mul4(perspectiveReversedLH(1.1, w / h, 10), viewLH(cam));
    this.lastViewProj = vp;
    const u = new Float32Array(28);
    u.set(vp, 0);
    u.set([...cam.pos, 1], 16);
    u.set([0.4, 0.8, 0.3, 0], 20);
    u.set([...this.fogColor, this.viewDistance], 24);
    d.queue.writeBuffer(this.uniform, 0, u);
    const planes = frustumPlanes(vp);
    const enc = d.createCommandEncoder();
    const q = this.query && !this.query.busy ? this.query : undefined;
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: this.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [...this.fogColor, 1] as [number, number, number, number] }],
      depthStencilAttachment: { view: this.depth.createView(), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'store' },
      ...(q ? { timestampWrites: { querySet: q.set, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {}),
    });
    let draws = 0, tris = 0;
    if (this.geo && this.vbuf && this.ibuf) {
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.bg0);
      pass.setVertexBuffer(0, this.vbuf);
      pass.setIndexBuffer(this.ibuf, 'uint32');
      const maxD = this.viewDistance * 1.25;
      let bound: number | undefined;
      for (const b of this.geo.batches) {
        // distance cull (box to eye), then frustum cull
        const dx = Math.max(b.min[0] - cam.pos[0], 0, cam.pos[0] - b.max[0]);
        const dy = Math.max(b.min[1] - cam.pos[1], 0, cam.pos[1] - b.max[1]);
        const dz = Math.max(b.min[2] - cam.pos[2], 0, cam.pos[2] - b.max[2]);
        if (dx * dx + dy * dy + dz * dz > maxD * maxD) continue;
        if (!aabbVisible(planes, b.min, b.max)) continue;
        if (bound !== b.texture) { pass.setBindGroup(1, this.texGroups.get(b.texture) ?? this.fallbackGroup); bound = b.texture; }
        pass.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
        draws++; tris += b.indexCount / 3;
      }
    }
    for (const x of this.drawables) x.draw(pass, vp, cam.pos);
    pass.end();
    if (q) {
      enc.resolveQuerySet(q.set, 0, 2, q.resolve, 0);
      enc.copyBufferToBuffer(q.resolve, 0, q.read, 0, 16);
    }
    d.queue.submit([enc.finish()]);
    if (q) {
      q.busy = true;
      q.read.mapAsync(GPUMapMode.READ).then(() => {
        const t = new BigInt64Array(q.read.getMappedRange());
        const ns = Number(t[1] - t[0]);
        if (ns > 0 && ns < 1e9) this.lastGpuMs = ns / 1e6;
        q.read.unmap(); q.busy = false;
      }).catch(() => { q.busy = false; });
    }
    return { drawCalls: draws, triangles: tris, cpuMs: performance.now() - t0 };
  }
}
