import { DistrictGeometry } from '../world/district';
import { Txa, parseTxa } from '../formats/txa';
import { MxoWasm } from '../wasm';
import { Camera, aabbVisible } from './math';
// [render] post chain, settings, shadows (src/render/post/*): the scene pass renders into the chain's HDR targets.
import { FrameHost, type SceneFrame } from './post/frame';
import { DEPTH_FORMAT, SCENE_FORMAT, scene, type MotionContext } from './post/contract';
import { featuresWgsl } from './post/features';
import { SHADOW_DEPTH_STATE, type ShadowContext } from './post/shadows';
import { SettingsStore } from './settings';

const SHADER = /* wgsl */ `
struct U { viewProj: mat4x4f, eye: vec4f, sun: vec4f, fog: vec4f };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(1) @binding(0) var tex: texture_2d<f32>;
${featuresWgsl(2)}

struct VOut { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) uv: vec2f, @location(2) wp: vec3f };

@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f) -> VOut {
  var o: VOut;
  o.pos = u.viewProj * vec4f(p, 1.0);
  o.n = n;
  o.uv = uv;
  o.wp = p;
  return o;
}

@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let c = textureSampleBias(tex, samp, i.uv, mipBias());
  if (c.a < 0.5) { discard; }
  let n = normalize(i.n);
  let ndl = max(dot(n, normalize(u.sun.xyz)), 0.0);
  var sh = 1.0;
  if (ndl > 0.0) { sh = shadowFactor(i.wp, n); }
  // the spike's light model (0.55 ambient + 0.45 sun + 0.1 sky), through the active colour space
  let light = lightTerm(vec3f(0.55 + 0.1 * n.y), vec3f(0.45 * ndl), sh);
  let fogT = clamp((distance(i.wp, u.eye.xyz) - u.fog.w * 0.25) / u.fog.w, 0.0, 1.0);
  return vec4f(fogMix(c.rgb * light, u.fog.rgb, fogT * fogT), 1.0);
}`;

/** Depth-only caster for the static world (alpha-tested). */
const CASTER = /* wgsl */ `
struct C { lightViewProj: mat4x4f };
@group(0) @binding(0) var<uniform> c: C;
@group(0) @binding(1) var samp: sampler;
@group(1) @binding(0) var tex: texture_2d<f32>;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f) -> VOut {
  var o: VOut; o.pos = c.lightViewProj * vec4f(p, 1.0); o.uv = uv; return o;
}
@fragment fn fs(i: VOut) { if (textureSampleLevel(tex, samp, i.uv, 0.0).a < 0.5) { discard; } }`;

/**
 * Something else drawn in the world pass after the static geometry (Stage 4 markers; later avatars). Same colour
 * target (scene.format, HDR) and depth32float buffer (reversed Z: compare greater, scene.sampleCount samples).
 * Optional: drawShadow casts sun shadows (shadows.ts), drawMotion writes motion vectors for things that move
 * (contract.ts), so TAA does not smear them.
 */
export interface Drawable {
  draw(pass: GPURenderPassEncoder, viewProj: Float32Array, eye: readonly number[]): void;
  drawShadow?(ctx: ShadowContext): void;
  drawMotion?(ctx: MotionContext): void;
}

export interface FrameStats {
  fps: number; frameMs: number; cpuMs: number; gpuMs: number | null;
  drawCalls: number; trianglesDrawn: number; gpuBytes: number; jsHeapBytes: number | null; textures: number;
}

interface TexGroups { gamma: GPUBindGroup; linear: GPUBindGroup }

export class Renderer {
  device!: GPUDevice;
  private pipeline!: GPURenderPipeline;
  private caster!: GPURenderPipeline;
  private uniform!: GPUBuffer;
  private bg0!: GPUBindGroup;
  private bgl1!: GPUBindGroupLayout;
  private vbuf?: GPUBuffer;
  private ibuf?: GPUBuffer;
  private texGroups = new Map<number, TexGroups>();
  private fallbackGroup!: TexGroups;
  private geo?: DistrictGeometry;
  private bc = false;
  private sampler!: GPUSampler;
  private samplerAniso = 0;
  /** [render] post chain, features, settings */
  host!: FrameHost;
  settings!: SettingsStore;
  gpuBytes = 0;
  lastGpuMs: number | null = null;
  readonly fogColor = [0.06, 0.09, 0.07];
  sunDir: [number, number, number] = [0.4, 0.8, 0.3];
  viewDistance = 40000;
  /** Extra draws in the world pass (see Drawable). */
  readonly drawables = new Set<Drawable>();
  /** The last frame's (unjittered) view-projection, for projecting world points to the screen (nameplates). */
  lastViewProj: Float32Array | null = null;
  /** Scene colour format (HDR): what drawables' pipelines target. */
  get colorFormat(): GPUTextureFormat { return SCENE_FORMAT; }

  static async create(canvas: HTMLCanvasElement, settings?: SettingsStore): Promise<Renderer> {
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
    r.device.lost.then((i) => console.error('[mxo] WebGPU device lost:', i.message));
    r.settings = settings ?? new SettingsStore(undefined, new URLSearchParams(location.search).get('preset'));
    r.host = new FrameHost(r.device, canvas, r.settings);
    r.init();
    return r;
  }

  get supportsBC(): boolean { return this.bc; }

  private init() {
    const d = this.device;
    const module = d.createShaderModule({ code: SHADER });
    const bgl0 = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ] });
    this.bgl1 = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} }] });
    const vertex: GPUVertexState = { module, entryPoint: 'vs', buffers: [{ arrayStride: 32, attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'float32x2' },
    ] }] };
    this.pipeline = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [bgl0, this.bgl1, this.host.features.layout] }),
      vertex,
      fragment: { module, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT }] },
      // Two-sided for the spike: MxO marks culling per renderstyle (.rsa), which is not decoded yet.
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' },
      multisample: { count: scene.sampleCount },
    });
    const cmod = d.createShaderModule({ code: CASTER });
    this.caster = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.host.features.shadows.casterLayout, this.bgl1] }),
      vertex: { ...vertex, module: cmod },
      fragment: { module: cmod, entryPoint: 'fs', targets: [] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: SHADOW_DEPTH_STATE,
    });
    this.uniform = d.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.bg0Layout = bgl0;
    this.updateSampler();
    const fb = d.createTexture({ size: [1, 1], format: 'rgba8unorm', viewFormats: ['rgba8unorm-srgb'], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    d.queue.writeTexture({ texture: fb }, new Uint8Array([150, 150, 150, 255]), { bytesPerRow: 4 }, [1, 1]);
    this.fallbackGroup = this.groupsFor(fb, 'rgba8unorm');
  }
  private bg0Layout!: GPUBindGroupLayout;

  /** Sampler with the setting's anisotropy (trilinear, repeat). */
  private updateSampler() {
    const a = this.settings.settings.anisotropy;
    if (a === this.samplerAniso && this.bg0) return;
    this.samplerAniso = a;
    this.sampler = this.device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: a });
    this.bg0 = this.device.createBindGroup({ layout: this.bg0Layout, entries: [{ binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: this.sampler }] });
  }

  /** Gamma (unorm view, the original's) and linear (-srgb view) bind groups for one texture. */
  private groupsFor(tex: GPUTexture, fmt: GPUTextureFormat): TexGroups {
    const d = this.device;
    const srgb = (fmt + '-srgb') as GPUTextureFormat;
    return {
      gamma: d.createBindGroup({ layout: this.bgl1, entries: [{ binding: 0, resource: tex.createView({ format: fmt }) }] }),
      linear: d.createBindGroup({ layout: this.bgl1, entries: [{ binding: 0, resource: tex.createView({ format: srgb }) }] }),
    };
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
    let fmt: GPUTextureFormat;
    if (bcFmt && this.bc && t.width % 4 === 0 && t.height % 4 === 0) {
      fmt = bcFmt;
      tex = d.createTexture({ size: [t.width, t.height], format: bcFmt, viewFormats: [(bcFmt + '-srgb') as GPUTextureFormat], mipLevelCount: mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      const bb = t.format === 'bc1' ? 8 : 16;
      mips.forEach((m, level) => {
        const bw = Math.ceil(m.width / 4), bh = Math.ceil(m.height / 4);
        d.queue.writeTexture({ texture: tex, mipLevel: level }, t.data.subarray(m.offset, m.offset + m.size),
          { bytesPerRow: bw * bb, rowsPerImage: bh }, [bw * 4, bh * 4]);
        this.gpuBytes += m.size;
      });
    } else if (bcFmt || t.format === 'bgra8') {
      fmt = t.format === 'bgra8' ? 'bgra8unorm' : 'rgba8unorm';
      tex = d.createTexture({ size: [t.width, t.height], format: fmt, viewFormats: [(fmt + '-srgb') as GPUTextureFormat], mipLevelCount: mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      mips.forEach((m, level) => {
        const src = t.data.subarray(m.offset, m.offset + m.size);
        const px = t.format === 'bgra8' ? src : wasm.decodeBC(({ bc1: 1, bc2: 2, bc3: 3 } as const)[t.format as 'bc1'], src, m.width, m.height);
        d.queue.writeTexture({ texture: tex, mipLevel: level }, px, { bytesPerRow: m.width * 4 }, [m.width, m.height]);
        this.gpuBytes += m.width * m.height * 4;
      });
    } else {
      return; // raw16 bump maps: not used for diffuse
    }
    this.texGroups.set(rid, this.groupsFor(tex, fmt));
  }

  get textureCount(): number { return this.texGroups.size; }
  hasTexture(rid: number): boolean { return this.texGroups.has(rid); }

  /** Batches within the draw distance of the eye. */
  private *batches(eye: readonly number[]) {
    if (!this.geo) return;
    const maxD = this.viewDistance * this.settings.settings.drawDistance * 1.25;
    for (const b of this.geo.batches) {
      const dx = Math.max(b.min[0] - eye[0], 0, eye[0] - b.max[0]);
      const dy = Math.max(b.min[1] - eye[1], 0, eye[1] - b.max[1]);
      const dz = Math.max(b.min[2] - eye[2], 0, eye[2] - b.max[2]);
      if (dx * dx + dy * dy + dz * dz > maxD * maxD) continue;
      yield b;
    }
  }

  render(cam: Camera, _canvas?: HTMLCanvasElement): { drawCalls: number; triangles: number; cpuMs: number } {
    const d = this.device;
    this.updateSampler();
    const linear = this.settings.settings.hdr;
    const dist = this.viewDistance * this.settings.settings.drawDistance;
    const r = this.host.frame(cam, {
      sunDir: this.sunDir,
      fogColor: this.fogColor,
      motion: [...this.drawables].filter((x) => x.drawMotion) as { drawMotion(ctx: MotionContext): void }[],
      drawShadows: (ctx) => {
        if (this.geo && this.vbuf && this.ibuf) {
          const pass = ctx.pass;
          pass.setPipeline(this.caster);
          pass.setBindGroup(0, ctx.group);
          pass.setVertexBuffer(0, this.vbuf);
          pass.setIndexBuffer(this.ibuf, 'uint32');
          let bound: number | undefined;
          for (const b of this.batches(cam.pos)) {
            if (!ctx.visible(b.min, b.max)) continue;
            if (bound !== b.texture) { pass.setBindGroup(1, (this.texGroups.get(b.texture) ?? this.fallbackGroup).gamma); bound = b.texture; }
            pass.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
            ctx.stats.drawCalls++; ctx.stats.triangles += b.indexCount / 3;
          }
        }
        for (const x of this.drawables) x.drawShadow?.(ctx);
      },
      drawScene: (pass, f: SceneFrame) => {
        const u = new Float32Array(28);
        u.set(f.viewProj, 0);
        u.set([...cam.pos, 1], 16);
        u.set([...this.sunDir, 0], 20);
        u.set([...this.fogColor, dist], 24);
        d.queue.writeBuffer(this.uniform, 0, u);
        if (this.geo && this.vbuf && this.ibuf) {
          pass.setPipeline(this.pipeline);
          pass.setBindGroup(0, this.bg0);
          pass.setBindGroup(2, f.features);
          pass.setVertexBuffer(0, this.vbuf);
          pass.setIndexBuffer(this.ibuf, 'uint32');
          let bound: number | undefined;
          for (const b of this.batches(cam.pos)) {
            if (!aabbVisible(f.planes, b.min, b.max)) continue;
            if (bound !== b.texture) { const g = this.texGroups.get(b.texture) ?? this.fallbackGroup; pass.setBindGroup(1, linear ? g.linear : g.gamma); bound = b.texture; }
            pass.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
            f.stats.drawCalls++; f.stats.triangles += b.indexCount / 3;
          }
        }
        for (const x of this.drawables) x.draw(pass, f.viewProj, cam.pos);
      },
    });
    this.lastViewProj = this.host.lastViewProj;
    this.lastGpuMs = this.host.chain.stats.gpuMs;
    return { drawCalls: r.drawCalls, triangles: r.triangles, cpuMs: r.cpuMs };
  }
}
