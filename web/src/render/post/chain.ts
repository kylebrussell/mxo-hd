/**
 * The frame graph after the scene pass. Owns the scene targets (HDR colour, depth, MSAA, motion), the history and
 * post targets, and encodes, in order:
 *
 *   [MSAA depth resolve] -> [motion: camera from depth + moving drawables] -> [SSAO + blur]
 *   -> [TAAU at output resolution] -> [bloom down/up chain] -> tonemap (AO, atmosphere, bloom, exposure, filmic,
 *   sRGB encode) -> [FXAA] -> [Catmull-Rom upscale / box downscale] -> canvas (CAS sharpening + dither)
 *
 * Bracketed passes run only when their setting is on. Render resolution = output (device pixels) x render scale
 * x dynamic-resolution scale; with TAA the image is reconstructed at output resolution, otherwise the tonemapped
 * image is resampled to it. Usage (see renderer.ts):
 *
 *   const f = chain.begin(outW, outH, frameMs, settings);    // targets, jitter, timed frame
 *   ...scene pass into f.color / f.depth with the jittered projection...
 *   chain.end(enc, f, view, motionDrawables, canvasTexture);  // after the scene pass, before submit
 *   queue.submit(...); chain.submitted(f);
 */
import { DynamicResolution } from './dynres';
import { Jitter, jitterPhases, jitterProjection, jitterToNdc } from './jitter';
import { GpuTimer, TimedFrame } from './timing';
import { scaledSize } from './view';
import {
  AO_BLUR_WGSL, BLOOM_WGSL, CAMERA_MOTION_WGSL, DEPTH_RESOLVE_WGSL, FINAL_WGSL, FXAA_WGSL, POST_BYTES, SSAO_WGSL,
  TAA_WGSL, TONEMAP_WGSL, UPSCALE_WGSL,
} from './shaders';
import { DEPTH_FORMAT, MOTION_FORMAT, MOTION_WGSL, MotionDrawable, SCENE_FORMAT } from './contract';
import type { RenderSettings } from '../settings';
import { mul4, type Mat4 } from '../math';

const LDR_FORMAT: GPUTextureFormat = 'rgba8unorm';
const AO_FORMAT: GPUTextureFormat = 'r8unorm';
const TONEMAPS = { aces: 1, agx: 2, neutral: 3 } as const;

export interface FrameSetup {
  renderWidth: number; renderHeight: number; outputWidth: number; outputHeight: number;
  /** Effective render scale this frame (settings x dynamic resolution). */
  scale: number;
  jitterPx: [number, number];
  jitterNdc: [number, number];
  /** LOD bias for scene texture sampling (negative when TAA reconstructs above render resolution). */
  mipBias: number;
  color: GPURenderPassColorAttachment;
  depth: GPURenderPassDepthStencilAttachment;
  sampleCount: number;
  timed?: TimedFrame;
  taa: boolean;
}

export interface ChainView {
  view: Mat4;
  /** Unjittered projection. */
  proj: Mat4;
  eye: readonly number[];
  near: number;
  /** Towards the sun (world). */
  sunDir: readonly number[];
  /** Fog / atmosphere colour, sRGB as authored. */
  fogColor: readonly number[];
  /** [lod] The environment's fog: near, far (world units), max amount, enabled (1/0). */
  fogRange?: readonly number[];
  /** Scene is linear light (HDR mode) rather than the original's gamma space. */
  linear: boolean;
  time: number;
}

export interface ChainStats {
  renderWidth: number; renderHeight: number; outputWidth: number; outputHeight: number; scale: number;
  gpuMs: number | null; passes: Record<string, number> | null; aa: string; sampleCount: number;
}

interface Targets {
  key: string;
  rw: number; rh: number; ow: number; oh: number;
  sceneColor: GPUTexture; msaaColor?: GPUTexture;
  depth: GPUTexture; msaaDepth?: GPUTexture;
  motion?: GPUTexture;
  ao?: GPUTexture; aoTmp?: GPUTexture; aoDiv: number;
  history?: [GPUTexture, GPUTexture];
  bloom: GPUTexture[]; bloomUniforms: GPUBuffer[];
  ldr: GPUTexture; ldr2?: GPUTexture; up?: GPUTexture;
  all: GPUTexture[];
}

/** 4x4 inverse in double precision (column-major in and out). */
export function invert4(m: ArrayLike<number>): Float64Array {
  const a = Array.from(m), o = new Float64Array(16);
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = a;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  const id = det ? 1 / det : 0;
  o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * id; o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * id;
  o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * id; o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * id;
  o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * id; o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * id;
  o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * id; o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * id;
  o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * id; o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * id;
  o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * id; o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * id;
  o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * id; o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * id;
  o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * id; o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * id;
  return o;
}

function mul4d(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}

export class PostChain {
  readonly timer: GpuTimer;
  readonly dynres = new DynamicResolution({ targetMs: 1000 / 60, min: 0.5, max: 1 });
  readonly jitter = new Jitter();
  /** Fixed for the page's lifetime (pipelines are built for it); MSAA changes apply on reload. */
  readonly sampleCount: number;
  private t?: Targets;
  private post: GPUBuffer;
  private postData = new Float32Array(POST_BYTES / 4);
  private linear: GPUSampler;
  private pipes: Record<string, GPURenderPipeline> = {};
  private black: GPUTexture; private white: GPUTexture;
  private historyIndex = 0;
  private historyValid = false;
  private prevVP: Float64Array | null = null;
  private prevEye: number[] | null = null;
  private frameIndex = 0;
  private lastGpuSeen: unknown = null;
  /**
   * docs/PERF.md frame round 2: one view per texture and one bind group per distinct set of resources, made once and
   * reused, instead of ~25 createView and ~15 createBindGroup calls every frame. Bind groups are dropped whenever the
   * targets are reallocated (their textures are destroyed).
   */
  private views = new WeakMap<GPUTexture, GPUTextureView>();
  private groupCache = new Map<string, GPUBindGroup>();
  private ids = new WeakMap<object, number>();
  private nextId = 1;
  private layouts = new WeakMap<GPURenderPipeline, GPUBindGroupLayout>();
  /** Bind groups created (cache misses) since the page started: the perf run and tests read it. */
  bindGroupsCreated = 0;
  readonly motionLayout: GPUBindGroupLayout;
  private motionBuf: GPUBuffer;
  private motionGroup: GPUBindGroup;
  settings!: RenderSettings;
  stats: ChainStats = { renderWidth: 0, renderHeight: 0, outputWidth: 0, outputHeight: 0, scale: 1, gpuMs: null, passes: null, aa: 'off', sampleCount: 1 };
  /** Debug views (console: renderer.host.chain.debug = 'ao'): AO only, motion vectors, scene depth. */
  debug: 'off' | 'ao' | 'motion' | 'depth' = 'off';
  static readonly DEBUG: Record<string, number> = { off: 0, ao: 1, motion: 2, depth: 3 };
  /** Drop the TAA history next frame (camera cut, teleport). */
  resetHistory(): void { this.historyValid = false; }

  constructor(private device: GPUDevice, private canvasFormat: GPUTextureFormat, settings: RenderSettings) {
    const d = device;
    this.settings = settings;
    this.sampleCount = settings.aa === 'msaa' ? 4 : 1;
    this.timer = new GpuTimer(d);
    this.post = d.createBuffer({ size: POST_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.linear = d.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    const tex = (fmt: GPUTextureFormat, v: number[]) => {
      const t = d.createTexture({ size: [1, 1], format: fmt, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      d.queue.writeTexture({ texture: t }, new Uint8Array(v), { bytesPerRow: 4 }, [1, 1]);
      return t;
    };
    this.black = tex('rgba8unorm', [0, 0, 0, 255]);
    this.white = tex('rgba8unorm', [255, 255, 255, 255]);
    this.motionLayout = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
    this.motionBuf = d.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.motionGroup = d.createBindGroup({ layout: this.motionLayout, entries: [{ binding: 0, resource: { buffer: this.motionBuf } }] });
    this.buildPipelines();
  }

  private buildPipelines(): void {
    const d = this.device;
    const mod = (code: string) => d.createShaderModule({ code });
    const full = (code: string, fs: string, format: GPUTextureFormat | null, extra: Partial<GPURenderPipelineDescriptor> = {}, blend?: GPUBlendState) => {
      const m = mod(code);
      return d.createRenderPipeline({
        layout: 'auto',
        vertex: { module: m, entryPoint: 'vsFull' },
        fragment: { module: m, entryPoint: fs, targets: format ? [{ format, blend }] : [] },
        primitive: { topology: 'triangle-list' },
        ...extra,
      });
    };
    if (this.sampleCount > 1) {
      this.pipes.depthResolve = full(DEPTH_RESOLVE_WGSL, 'fs', null, { depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'always' } });
    }
    this.pipes.cameraMotion = full(CAMERA_MOTION_WGSL, 'fs', MOTION_FORMAT, { depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always' } });
    this.pipes.ssao = full(SSAO_WGSL, 'fs', AO_FORMAT);
    this.pipes.aoH = full(AO_BLUR_WGSL, 'fsH', AO_FORMAT);
    this.pipes.aoV = full(AO_BLUR_WGSL, 'fsV', AO_FORMAT);
    this.pipes.taa = full(TAA_WGSL, 'fs', SCENE_FORMAT);
    this.pipes.bloomDown = full(BLOOM_WGSL, 'fsDown', SCENE_FORMAT);
    this.pipes.bloomUp = full(BLOOM_WGSL, 'fsUp', SCENE_FORMAT, {}, {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    });
    this.pipes.tonemap = full(TONEMAP_WGSL, 'fs', LDR_FORMAT);
    this.pipes.fxaa = full(FXAA_WGSL, 'fs', LDR_FORMAT);
    this.pipes.upscale = full(UPSCALE_WGSL, 'fs', LDR_FORMAT);
    this.pipes.final = full(FINAL_WGSL, 'fs', this.canvasFormat);
  }

  // ------------------------------------------------------------ views and bind groups (made once, reused)
  /** The texture's default view, made once (the canvas texture is new every frame, so it gets a new one). */
  private view(t: GPUTexture): GPUTextureView {
    let v = this.views.get(t);
    if (!v) { v = t.createView(); this.views.set(t, v); }
    return v;
  }
  private id(o: object): number {
    let i = this.ids.get(o);
    if (i === undefined) { i = this.nextId++; this.ids.set(o, i); }
    return i;
  }
  /** A bind group for this pipeline and these resources: the same resources give the same (cached) group. */
  private group(pipe: GPURenderPipeline, entries: GPUBindGroupEntry[]): GPUBindGroup {
    let key = String(this.id(pipe));
    for (const e of entries) {
      const r = e.resource as GPUBufferBinding | GPUTextureView | GPUSampler;
      key += ',' + e.binding + ':' + this.id('buffer' in r ? r.buffer : r);
    }
    let g = this.groupCache.get(key);
    if (!g) {
      let layout = this.layouts.get(pipe);
      if (!layout) { layout = pipe.getBindGroupLayout(0); this.layouts.set(pipe, layout); }
      g = this.device.createBindGroup({ layout, entries });
      this.bindGroupsCreated++;
      // bounded: a session that keeps resizing can't grow it
      if (this.groupCache.size > 256) this.groupCache.clear();
      this.groupCache.set(key, g);
    }
    return g;
  }

  // ------------------------------------------------------------ targets
  private targets(rw: number, rh: number, ow: number, oh: number, s: RenderSettings): Targets {
    const taa = s.aa === 'taa';
    const aoDiv = s.ssao ? (s.ssaoFull ? 1 : 2) : 0;
    const key = [rw, rh, ow, oh, +taa, aoDiv, +s.bloom, +(s.aa === 'fxaa')].join(',');
    if (this.t?.key === key) return this.t;
    for (const x of this.t?.all ?? []) x.destroy();
    for (const b of this.t?.bloomUniforms ?? []) b.destroy();
    this.groupCache.clear();
    const d = this.device;
    const all: GPUTexture[] = [];
    const mk = (w: number, h: number, format: GPUTextureFormat, usage: number, sampleCount = 1) => {
      const t = d.createTexture({ size: [Math.max(1, w), Math.max(1, h)], format, usage, sampleCount });
      all.push(t); return t;
    };
    const RA = GPUTextureUsage.RENDER_ATTACHMENT, TB = GPUTextureUsage.TEXTURE_BINDING;
    const ms = this.sampleCount;
    const t: Targets = {
      key, rw, rh, ow, oh, aoDiv,
      sceneColor: mk(rw, rh, SCENE_FORMAT, RA | TB),
      msaaColor: ms > 1 ? mk(rw, rh, SCENE_FORMAT, RA, ms) : undefined,
      depth: mk(rw, rh, DEPTH_FORMAT, RA | TB),
      msaaDepth: ms > 1 ? mk(rw, rh, DEPTH_FORMAT, RA | TB, ms) : undefined,
      motion: taa ? mk(rw, rh, MOTION_FORMAT, RA | TB) : undefined,
      ao: aoDiv ? mk(Math.ceil(rw / aoDiv), Math.ceil(rh / aoDiv), AO_FORMAT, RA | TB) : undefined,
      aoTmp: aoDiv ? mk(Math.ceil(rw / aoDiv), Math.ceil(rh / aoDiv), AO_FORMAT, RA | TB) : undefined,
      history: taa ? [mk(ow, oh, SCENE_FORMAT, RA | TB), mk(ow, oh, SCENE_FORMAT, RA | TB)] : undefined,
      bloom: [], bloomUniforms: [],
      ldr: mk(taa ? ow : rw, taa ? oh : rh, LDR_FORMAT, RA | TB),
      all,
    };
    const sw = taa ? ow : rw, sh = taa ? oh : rh;
    if (s.aa === 'fxaa') t.ldr2 = mk(sw, sh, LDR_FORMAT, RA | TB);
    if (sw !== ow || sh !== oh) t.up = mk(ow, oh, LDR_FORMAT, RA | TB);
    if (s.bloom) {
      let w = sw, h = sh;
      for (let i = 0; i < 6; i++) {
        w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
        t.bloom.push(mk(w, h, SCENE_FORMAT, RA | TB));
        if (w <= 8 || h <= 8) break;
      }
      // uniforms: down level i reads (i == 0 ? source : bloom[i-1]); up level i reads bloom[i+1]
      const n = t.bloom.length;
      for (let i = 0; i < n * 2; i++) t.bloomUniforms.push(d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
      for (let i = 0; i < n; i++) {
        const src = i === 0 ? [sw, sh] : [t.bloom[i - 1].width, t.bloom[i - 1].height];
        d.queue.writeBuffer(t.bloomUniforms[i], 0, new Float32Array([1 / src[0], 1 / src[1], 0, 0, i === 0 ? 1 : 0, 1, 0, 0]));
        if (i < n - 1) {
          const up = t.bloom[i + 1];
          d.queue.writeBuffer(t.bloomUniforms[n + i], 0, new Float32Array([1 / up.width, 1 / up.height, 0, 0, 0, 1, 0, 0]));
        }
      }
    }
    this.t = t;
    this.historyValid = false;
    return t;
  }

  /** Single-sample scene depth of the last frame (reversed Z, render resolution), bindable as a texture. */
  get depthTexture(): GPUTexture | undefined { return this.t?.depth; }

  /** GPU bytes held by the chain's targets. */
  get gpuBytes(): number {
    if (!this.t) return 0;
    const bpp: Record<string, number> = { rgba16float: 8, depth32float: 4, rg16float: 4, r8unorm: 1, rgba8unorm: 4 };
    return this.t.all.reduce((a, x) => a + x.width * x.height * (bpp[x.format] ?? 4) * x.sampleCount, 0);
  }

  // ------------------------------------------------------------ frame
  begin(outW: number, outH: number, frameMs: number, s: RenderSettings): FrameSetup {
    this.settings = s;
    const taa = s.aa === 'taa';
    // dynamic resolution
    let scale = s.renderScale;
    if (s.dynamicResolution) {
      const gpu = this.timer.available;
      this.dynres.configure({ targetMs: 1000 / s.targetFps, min: Math.min(s.minRenderScale, s.renderScale), max: s.renderScale, gpuTimed: gpu });
      const last = this.timer.last;
      if (gpu) { if (last && last !== this.lastGpuSeen) { this.lastGpuSeen = last; this.dynres.update(last.total); } }
      else this.dynres.update(frameMs);
      scale = this.dynres.scale;
    } else this.dynres.reset(s.renderScale);
    const [rw, rh] = scaledSize(outW, outH, scale, this.device.limits.maxTextureDimension2D);
    const t = this.targets(rw, rh, outW, outH, s);
    let jpx: [number, number] = [0, 0];
    if (taa) {
      this.jitter.setPhases(jitterPhases(rw, outW));
      jpx = this.jitter.next();
    }
    const jndc = jitterToNdc(jpx[0], jpx[1], rw, rh);
    const timed = this.timer.frame();
    const ms = this.sampleCount > 1;
    const color: GPURenderPassColorAttachment = {
      view: this.view(ms ? t.msaaColor! : t.sceneColor),
      resolveTarget: ms ? this.view(t.sceneColor) : undefined,
      loadOp: 'clear', storeOp: ms ? 'discard' : 'store', clearValue: [0, 0, 0, 1],
    };
    const depth: GPURenderPassDepthStencilAttachment = {
      view: this.view(ms ? t.msaaDepth! : t.depth), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'store',
    };
    const mipBias = taa ? Math.log2(rw / outW) - 0.5 : 0;
    this.stats = { ...this.stats, renderWidth: rw, renderHeight: rh, outputWidth: outW, outputHeight: outH, scale, aa: s.aa, sampleCount: this.sampleCount };
    return { renderWidth: rw, renderHeight: rh, outputWidth: outW, outputHeight: outH, scale, jitterPx: jpx, jitterNdc: jndc, mipBias, color, depth, sampleCount: this.sampleCount, timed, taa };
  }

  /** Jittered projection for this frame. */
  static jittered(proj: Mat4, f: FrameSetup): Mat4 { return f.taa ? jitterProjection(proj, f.jitterNdc[0], f.jitterNdc[1]) : proj; }

  end(enc: GPUCommandEncoder, f: FrameSetup, v: ChainView, motion: Iterable<MotionDrawable>, canvas: GPUTexture): void {
    const t = this.t!;
    const s = this.settings;
    const d = this.device;
    const taa = f.taa && !!t.history && !!t.motion;
    const ts = (label: string) => f.timed?.pass(label);
    const pass = (label: string, desc: GPURenderPassDescriptor) => {
      const tw = ts(label);
      return enc.beginRenderPass(tw ? { ...desc, timestampWrites: tw } : desc);
    };
    const run = (label: string, pipe: GPURenderPipeline, target: GPUTexture, entries: GPUBindGroupEntry[], load = false) => {
      const p = pass(label, { colorAttachments: [{ view: this.view(target), loadOp: load ? 'load' : 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
      p.setPipeline(pipe);
      p.setBindGroup(0, this.group(pipe, [{ binding: 0, resource: { buffer: this.post } }, ...entries]));
      p.draw(3);
      p.end();
    };

    // ---- matrices
    const vp = mul4d(v.proj, v.view);
    const prev = this.prevVP && this.historyValid ? this.prevVP : vp;
    const cut = this.prevEye ? Math.hypot(v.eye[0] - this.prevEye[0], v.eye[1] - this.prevEye[1], v.eye[2] - this.prevEye[2]) > 3000 : true;
    if (cut) this.historyValid = false;
    const reproj = mul4d(this.historyValid ? prev : vp, invert4(vp));

    // ---- post uniform
    const P = this.postData;
    P.fill(0);
    P.set(reproj, 0);
    // view -> world rotation: transpose of the view matrix's 3x3
    const V = v.view;
    P.set([V[0], V[4], V[8], 0, V[1], V[5], V[9], 0, V[2], V[6], V[10], 0, 0, 0, 0, 1], 16);
    P.set([t.rw, t.rh, 1 / t.rw, 1 / t.rh], 32);
    P.set([t.ow, t.oh, 1 / t.ow, 1 / t.oh], 36);
    P.set([f.jitterPx[0], f.jitterPx[1], f.jitterNdc[0], f.jitterNdc[1]], 40);
    P.set([v.proj[0], v.proj[5], v.near, this.frameIndex], 44);
    const linear = v.linear;
    const nb = t.bloom.length || 1;
    P.set([linear ? Math.pow(2, s.exposure) : 1, linear ? TONEMAPS[s.tonemap] : 4, s.bloom ? (s.bloomIntensity * 0.35) / nb : 0, s.ssao ? 0.75 : 0], 48);
    P.set([0.1, this.historyValid ? 1 : 0, t.ow / t.rw, PostChain.DEBUG[this.debug] ?? 0], 52);
    const fc = linear ? v.fogColor.map((c) => Math.pow(c, 2.2)) : [...v.fogColor];
    P.set([fc[0], fc[1], fc[2], s.atmosphere ? 1 : 0], 56);
    P.set([v.eye[1], 1 / 60000, 1 / 2500, 60000 * s.drawDistance], 60);
    P.set([v.sunDir[0], v.sunDir[1], v.sunDir[2], 0.6], 64);
    P.set([140, 0.06, 1.6, t.aoDiv || 1], 68);
    P.set([s.sharpness, 1, linear ? 1.0 : 0.85, 0.5], 72);
    const lw = t.ldr.width, lh = t.ldr.height;
    P.set([lw, lh, 1 / lw, 1 / lh], 76);
    // [lod] haze: the environment's fog range (the haze is scaled to it), its max amount (0 when the environment has
    // no fog), and the green tint
    const fr = v.fogRange ?? [10000, 60000, 1, 1];
    P.set([fr[0], fr[1], fr[3] ? fr[2] : 0, s.hazeTint ?? 0], 80);
    d.queue.writeBuffer(this.post, 0, P);

    // ---- MSAA depth resolve
    if (t.msaaDepth) {
      const p = pass('depthResolve', { colorAttachments: [], depthStencilAttachment: { view: this.view(t.depth), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'store' } });
      p.setPipeline(this.pipes.depthResolve);
      p.setBindGroup(0, this.group(this.pipes.depthResolve, [{ binding: 0, resource: { buffer: this.post } }, { binding: 1, resource: this.view(t.msaaDepth) }]));
      p.draw(3);
      p.end();
    }
    const depthView = this.view(t.depth);

    // ---- motion
    if (taa) {
      const jvp = mul4(PostChain.jittered(v.proj, f), v.view);
      const cur = new Float32Array(vp), prevF = new Float32Array(this.historyValid ? prev : vp);
      const mf = new Float32Array(48);
      mf.set(jvp, 0); mf.set(cur, 16); mf.set(prevF, 32);
      d.queue.writeBuffer(this.motionBuf, 0, mf);
      const p = pass('motion', {
        colorAttachments: [{ view: this.view(t.motion!), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
        depthStencilAttachment: { view: depthView, depthReadOnly: true },
      });
      p.setPipeline(this.pipes.cameraMotion);
      p.setBindGroup(0, this.group(this.pipes.cameraMotion, [{ binding: 0, resource: { buffer: this.post } }, { binding: 1, resource: depthView }]));
      p.draw(3);
      const ctx = { pass: p, group: this.motionGroup, layout: this.motionLayout, viewProj: jvp, curViewProj: cur, prevViewProj: prevF, eye: v.eye };
      for (const m of motion) m.drawMotion(ctx);
      p.end();
    }

    // ---- SSAO
    if (t.ao && t.aoTmp) {
      run('ssao', this.pipes.ssao, t.ao, [{ binding: 1, resource: depthView }]);
      run('aoBlurH', this.pipes.aoH, t.aoTmp, [{ binding: 1, resource: depthView }, { binding: 2, resource: this.view(t.ao) }]);
      run('aoBlurV', this.pipes.aoV, t.ao, [{ binding: 1, resource: depthView }, { binding: 2, resource: this.view(t.aoTmp) }]);
    }

    // ---- TAA
    let hdr = t.sceneColor;
    if (taa) {
      const out = t.history![this.historyIndex], hist = t.history![1 - this.historyIndex];
      run('taa', this.pipes.taa, out, [
        { binding: 1, resource: this.view(t.sceneColor) }, { binding: 2, resource: depthView },
        { binding: 3, resource: this.view(t.motion!) }, { binding: 4, resource: this.view(hist) }, { binding: 5, resource: this.linear },
      ]);
      hdr = out;
      this.historyIndex = 1 - this.historyIndex;
      this.historyValid = true;
    } else this.historyValid = false;

    // ---- bloom
    if (t.bloom.length) {
      const n = t.bloom.length;
      for (let i = 0; i < n; i++) {
        const src = i === 0 ? hdr : t.bloom[i - 1];
        run('bloom', this.pipes.bloomDown, t.bloom[i], [{ binding: 1, resource: this.view(src) }, { binding: 2, resource: this.linear }, { binding: 3, resource: { buffer: t.bloomUniforms[i] } }]);
      }
      for (let i = n - 2; i >= 0; i--) {
        run('bloom', this.pipes.bloomUp, t.bloom[i], [{ binding: 1, resource: this.view(t.bloom[i + 1]) }, { binding: 2, resource: this.linear }, { binding: 3, resource: { buffer: t.bloomUniforms[n + i] } }], true);
      }
    }

    // ---- tonemap
    run('tonemap', this.pipes.tonemap, t.ldr, [
      { binding: 1, resource: this.view(hdr) },
      { binding: 2, resource: this.view(t.bloom[0] ?? this.black) },
      { binding: 3, resource: this.view(t.ao ?? this.white) },
      { binding: 4, resource: depthView },
      { binding: 5, resource: this.linear },
      { binding: 6, resource: this.view(t.motion ?? this.black) },
    ]);
    let ldr = t.ldr;
    if (t.ldr2 && s.aa === 'fxaa') {
      run('fxaa', this.pipes.fxaa, t.ldr2, [{ binding: 1, resource: this.view(ldr) }, { binding: 2, resource: this.linear }]);
      ldr = t.ldr2;
    }
    if (t.up) {
      run('upscale', this.pipes.upscale, t.up, [{ binding: 1, resource: this.view(ldr) }, { binding: 2, resource: this.linear }]);
      ldr = t.up;
    }
    run('final', this.pipes.final, canvas, [{ binding: 1, resource: this.view(ldr) }]);

    this.prevVP = vp;
    this.prevEye = [...v.eye];
    this.frameIndex++;
  }

  /** After queue.submit: start the timestamp readback, refresh stats. */
  submitted(f: FrameSetup): void {
    f.timed?.collect();
    const last = this.timer.last;
    this.stats.gpuMs = this.timer.smoothed;
    this.stats.passes = last?.passes ?? null;
  }

  /** Resolve timestamps (call after end(), before finishing the encoder). */
  resolveTimestamps(enc: GPUCommandEncoder, f: FrameSetup): void { f.timed?.resolve(enc); }
}

export { MOTION_WGSL };
