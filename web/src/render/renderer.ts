/**
 * WebGPU renderer: one render pass per frame into the canvas, with a hook for anything that wants to draw into it.
 *
 *   const r = await Renderer.create(canvas);
 *   r.addDrawable({ order: 0, draw(f) { ... f.pass.draw(...) }, drawTransparent(f) { ... } });
 *   r.render(camera, canvas);        // each frame
 *
 * Drawables are called in `order` (lower first): drawBackground (sky; no depth writes), then draw (opaque and
 * alpha-tested), then drawTransparent (blended; sort back to front yourself). Every pipeline used in the pass must
 * target `r.format` + DEPTH_FORMAT; bind group 0 (`r.frameLayout` / `f.frameGroup`) holds the frame uniform
 * (FRAME_WGSL) and the samplers, so other modules (characters, markers) can share the camera, lighting and fog.
 *
 * World geometry uses the uber-shader below: `r.worldPipeline(layout, style)` gives a pipeline for a vertex layout
 * (bundle.ts LAYOUT_*) and a .rsa-derived StyleDesc (culling, blending, alpha test, env map, fullbright, lightmap,
 * flat), compiled once per distinct key. Coordinates are LithTech-native: left-handed, Y up, rendered as-is with a
 * reversed-Z infinite projection (depth clear 0, compare greater).
 */
import { Camera, frustumPlanes, mul4, perspectiveReversedLH, viewLH } from './math';
import type { DecodedTexture, StyleDesc } from '../world/bundle';
import { LAYOUT_PNTL } from '../world/bundle';
// [render] post chain, settings, shadows, colour space (src/render/post/*, settings.ts)
import { FrameHost } from './post/frame';
import { FrameFeatures, featuresWgsl } from './post/features';
import { scene, type MotionContext } from './post/contract';
import { SHADOW_DEPTH_STATE, type ShadowContext } from './post/shadows';
import { adapterFacts, type AdapterFacts } from './gpu-class';
import { SettingsStore } from './settings';

export const DEPTH_FORMAT: GPUTextureFormat = 'depth32float';
/** [world8] Decal alpha until a sky sets the .tsec SHADOW_ALPHA (pages without a sky, tests). */
export const DEFAULT_SHADOW_ALPHA = 0.5;

/** Frame uniform, group 0 binding 0. Byte size FRAME_BYTES. */
export const FRAME_WGSL = /* wgsl */ `
struct Frame {
  viewProj: mat4x4f,
  eye: vec4f,        // xyz camera position, w = time (s)
  sunDir: vec4f,     // xyz towards the sun (normalised)
  sunColor: vec4f,
  ambient: vec4f,
  fogColor: vec4f,
  fog: vec4f,        // near, far, max amount, enabled (0/1)
  flatColor: vec4f,  // far-LOD silhouettes
  interior: vec4f,   // rgb interior ambient, w lightmap scale
  prevViewProj: mat4x4f,     // last frame's unjittered view-projection (motion vectors)
  viewProjNoJitter: mat4x4f, // this frame's, unjittered
  jitter: vec4f,             // xy this frame's sub-pixel jitter in NDC, zw last frame's
  shadow: vec4f,             // [world8] prop shadow decals: rgb shadow colour, a its alpha (0 = decals off)
  surface: vec4f,            // [world8] x: bump-env reflections on (1) / off (0)
};
@group(0) @binding(0) var<uniform> f: Frame;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var lmSamp: sampler;
${featuresWgsl(0, 3)}`;
const FRAME_BYTES = 64 + 16 * 8 + 64 + 64 + 16 + 32;

export interface Lighting {
  sunDir: [number, number, number];
  sunColor: [number, number, number];
  ambient: [number, number, number];
  clearColor: [number, number, number];
  fogColor: [number, number, number];
  fogNear: number;
  fogFar: number;
  fogMax: number;
  fogEnabled: boolean;
  flatColor: [number, number, number];
  interiorAmbient: [number, number, number];
  lightmapScale: number;
  /** [world8] Prop shadow decal colour and alpha (the .tsec SHADOW_COLOR / SHADOW_ALPHA for the time of day). */
  shadowColor?: [number, number, number];
  shadowAlpha?: number;
}

/**
 * Where a frame renders. Default: the canvas swapchain + an internal depth buffer. A post-processing chain passes
 * its own views (e.g. an rgba16float HDR colour target, a depth it reads later, a motion-vector target). Pipelines
 * must match `format` (= renderer.format, set by RendererOptions.colorFormat) and, when `motion` is given,
 * renderer.motionFormat as colour target 1.
 */
export interface RenderTarget {
  color: GPUTextureView;
  depth: GPUTextureView;
  motion?: GPUTextureView;
  width: number;
  height: number;
  /** Keep the depth contents after the pass (default: discard). */
  storeDepth?: boolean;
}

export interface RendererOptions {
  /** Scene colour format (default: the swapchain's preferred format; 'rgba16float' for an HDR chain). */
  colorFormat?: GPUTextureFormat;
  /** When set, world pipelines also write screen-space motion (NDC delta, current - previous) to colour target 1. */
  motionFormat?: GPUTextureFormat;
  /** Sampler anisotropy for material textures (1..16, default 8). */
  anisotropy?: number;
  /** 'gamma' (D3D9-like: textures and lighting maths in gamma space, default) or 'srgb' (textures sampled as sRGB). */
  colorSpace?: 'gamma' | 'srgb';
  /**
   * [render] Render through the post chain (src/render/post: HDR targets, TAA/MSAA/FXAA, SSAO, bloom, tonemap,
   * upscaling, shadows), driven by `settings`. Default on; render(cam, canvas, target) with an explicit target
   * bypasses it.
   */
  post?: boolean;
  /** docs/RENDER-WORKER.md: give an OffscreenCanvas the post chain too (the render worker's canvas, sized by the page). */
  offscreenHost?: boolean;
  settings?: SettingsStore;
  /** [input/platform] false: don't use BC textures even where the GPU has them (tests the WASM decode fallback, ?bc=0). */
  bc?: boolean;
}

export interface FrameContext {
  device: GPUDevice;
  pass: GPURenderPassEncoder;
  /** Jittered view-projection (what the scene is rasterised with). */
  viewProj: Float32Array;
  /** Unjittered current and previous view-projections (motion vectors, reprojection). */
  viewProjNoJitter: Float32Array;
  prevViewProj: Float32Array;
  /** Motion-vector target format when this frame has one (pipelines need it as colour target 1). */
  motionFormat?: GPUTextureFormat;
  eye: [number, number, number];
  planes: Float32Array[];
  frameGroup: GPUBindGroup;
  format: GPUTextureFormat;
  depthFormat: GPUTextureFormat;
  time: number;
  /** Add what you draw, for the HUD. */
  stats: { drawCalls: number; triangles: number };
}

export interface Drawable {
  order?: number;
  drawBackground?(f: FrameContext): void;
  draw?(f: FrameContext): void;
  drawTransparent?(f: FrameContext): void;
  /** [render] Sun shadow casting into one cascade (post/shadows.ts). */
  drawShadow?(ctx: ShadowContext): void;
  /** [render] Motion vectors for things that move (post/contract.ts); static geometry needs none. */
  drawMotion?(ctx: MotionContext): void;
  /** [lod] Compute work before the scene pass, e.g. GPU culling (src/render/cull/gpu-cull.ts). */
  encodeCompute?(enc: GPUCommandEncoder, c: ComputeContext): void;
}

/** [lod] What encodeCompute gets: this frame's and last frame's unjittered view-projections and last frame's depth. */
export interface ComputeContext {
  viewProj: Float32Array;
  prevViewProj: Float32Array | null;
  planes: Float32Array[];
  eye: number[];
  /** Last frame's single-sample scene depth (reversed Z), when the post chain keeps one. */
  depth?: GPUTexture;
}

export interface FrameStats { drawCalls: number; triangles: number; cpuMs: number }

const D3D_TO_GPU: Record<number, GPUBlendFactor> = {
  1: 'zero', 2: 'one', 3: 'src', 4: 'one-minus-src', 5: 'src-alpha', 6: 'one-minus-src-alpha',
  7: 'dst-alpha', 8: 'one-minus-dst-alpha', 9: 'dst', 10: 'one-minus-dst',
};

function blendState(s: StyleDesc): GPUBlendState | undefined {
  if (s.blend === 'opaque' || s.blend === 'alphaTest') return undefined;
  const def: Record<string, [GPUBlendFactor, GPUBlendFactor]> = {
    alphaBlend: ['src-alpha', 'one-minus-src-alpha'], additive: ['one', 'one'], multiply: ['dst', 'zero'],
  };
  const [ds, dd] = def[s.blend] ?? def.alphaBlend;
  const src = D3D_TO_GPU[s.src] ?? ds, dst = D3D_TO_GPU[s.dst] ?? dd;
  return { color: { srcFactor: src, dstFactor: dst, operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } };
}

/** The world uber-shader for one variant. */
export function worldShader(layout: number, s: StyleDesc, motion = false, dither = false): string {
  const lm = layout === LAYOUT_PNTL;
  const mv = motion;
  const lines: string[] = [FRAME_WGSL, `
@group(1) @binding(0) var baseTex: texture_2d<f32>;
@group(1) @binding(1) var envTex: texture_2d<f32>;
@group(1) @binding(2) var bumpTex: texture_2d<f32>;
${lm ? '@group(2) @binding(0) var lmTex: texture_2d<f32>;' : ''}
${dither ? `// [lod] screen-door cross-fade (x progress 0..1, y 1 = fading in, 0 = fading out)
@group(${lm ? 3 : 2}) @binding(0) var<uniform> fade: vec4f;
fn bayer4(p: vec2f) -> f32 {
  let m = array<f32, 16>(0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  let q = vec2u(p) % vec2u(4u);
  return (m[q.y * 4u + q.x] + 0.5) / 16.0;
}` : ''}
struct VOut { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) uv: vec2f, @location(2) wp: vec3f${lm ? ', @location(3) luv: vec2f' : ''}${mv ? ', @location(4) cur: vec4f, @location(5) prev: vec4f' : ''} };
${mv ? 'struct FOut { @location(0) color: vec4f, @location(1) motion: vec4f };' : ''}
${s.far ? 'fn h21(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }' : ''}
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f${lm ? ', @location(3) luv: vec2f' : ''}) -> VOut {
  var o: VOut;
  o.pos = f.viewProj * vec4f(p, 1.0);
  o.n = n; o.uv = uv; o.wp = p;${lm ? ' o.luv = luv;' : ''}${mv ? ' o.cur = f.viewProjNoJitter * vec4f(p, 1.0); o.prev = f.prevViewProj * vec4f(p, 1.0);' : ''}
  return o;
}
@fragment fn fs(i: VOut) -> ${mv ? 'FOut' : '@location(0) vec4f'} {${dither ? `
  // the incoming and the outgoing LOD use complementary thresholds: each pixel shows exactly one of them
  let th = bayer4(i.pos.xy);
  if (fade.y > 0.5) { if (th >= fade.x) { discard; } } else { if (th < fade.x) { discard; } }` : ''}
  let toEye = f.eye.xyz - i.wp;${s.decal ? `
  // [world8] prop shadow decal: the shadow colour by the texture's alpha, faded out with the fog
  let dc = textureSampleBias(baseTex, samp, i.uv, mipBias());
  let dd = length(toEye);
  let dt = clamp((dd - f.fog.x) / max(f.fog.y - f.fog.x, 1.0), 0.0, 1.0) * f.fog.z * f.fog.w;
  let da = dc.a * f.shadow.a * (1.0 - dt);
  if (da < 0.004) { discard; }
  let decalOut = vec4f(toScene(f.shadow.rgb), da);
  ${mv ? 'return FOut(decalOut, vec4f(i.cur.xy / i.cur.w - i.prev.xy / i.prev.w, 0.0, 1.0));' : 'return decalOut;'}
}` : ''}${s.decal ? '' : `
  var n = normalize(i.n);
  if (dot(n, toEye) < 0.0) { n = -n; } // two-sided lighting, whatever the winding
  ${s.flat ? 'let c = vec4f(toScene(f.flatColor.rgb), f.flatColor.a);' : 'let c = textureSampleBias(baseTex, samp, i.uv, mipBias());'}
  ${s.env ? `let r = reflect(-normalize(toEye), n);
  let m = 2.0 * sqrt(r.x * r.x + r.y * r.y + (r.z + 1.0) * (r.z + 1.0)) + 1e-4;
  let e = textureSampleBias(envTex, samp, r.xy / m + vec2f(0.5), mipBias()).rgb;` : ''}
  ${s.bumpEnv ? `// [world8] texbem: the bump map's du/dv (rg8unorm, 128 = 0) offsets the env lookup
  let bm = (textureSampleBias(bumpTex, samp, i.uv, mipBias()).rg * 255.0 - vec2f(128.0)) / 127.0;
  let br = reflect(-normalize(toEye), n);
  let bmm = 2.0 * sqrt(br.x * br.x + br.y * br.y + (br.z + 1.0) * (br.z + 1.0)) + 1e-4;
  let be = textureSampleBias(envTex, samp, br.xy / bmm + vec2f(0.5) + bm, mipBias()).rgb;` : ''}
  ${lm ? 'let lmc = textureSample(lmTex, lmSamp, i.luv).rgb;' : ''}
  ${s.alphaTest ? `if (c.a < ${Math.max(0.004, s.alphaRef).toFixed(4)}) { discard; }` : ''}
  ${s.fullbright ? 'let light = vec3f(1.0);'
    : lm ? 'let light = lightTerm(f.interior.rgb + lmc * f.interior.w, vec3f(0.0), 1.0);'
    // [render] sun shadows + the colour-space-aware light curve (features.ts)
    : `let ndl = max(dot(n, f.sunDir.xyz), 0.0);
  var sh = 1.0;
  if (ndl > 0.0) { sh = shadowFactor(i.wp, n); }
  let light = lightTerm(f.ambient.rgb, f.sunColor.rgb * ndl, sh);`}
  var rgb = c.rgb * light;
  ${s.fullbright || s.blend === 'additive' ? 'rgb = emissive(rgb);' : ''}
  ${s.far ? `// [lod] far silhouettes (docs/PERF.md, LOD package 2):
  //  - variation: a tint per building block and faint storey bands on the walls, so no two blocks are the same grey
  //    (also where the atlas isn't baked yet);
  //  - window glow: the atlas alpha says where the façade bake found lit windows; there, walls get a window pattern
  //    (3 m x one storey cells, about half lit, each its own brightness) in the city's window green, added unlit and
  //    brighter with distance so it carries through the haze. Past the point where a window is under a pixel the
  //    pattern is its average (no shimmer). Roofs never glow; the mask is capped, so a face never lights up whole.
  let an = abs(n);
  let wall = an.y < 0.6;
  let blk = floor(i.wp.xz / 2400.0);
  let tint = 0.8 + 0.4 * h21(blk);
  let storey = fract(i.wp.y / 350.0);
  rgb = rgb * tint * select(1.0, 0.86 + 0.14 * smoothstep(0.0, 0.18, storey), wall);` : ''}
  ${s.farGlow ? `let wu = select(i.wp.x, i.wp.z, an.x > an.z) / 300.0;
  let wv = i.wp.y / 350.0;
  let cell = floor(vec2f(wu, wv));
  let fr = fract(vec2f(wu, wv));
  let inWin = step(0.22, fr.x) * step(fr.x, 0.78) * step(0.28, fr.y) * step(fr.y, 0.78);
  let lit = step(0.45, h21(cell + blk * 13.0)) * (0.55 + 0.45 * h21(cell * 1.37 + 5.0));
  let fw = max(fwidth(wu), fwidth(wv));
  let pat = mix(inWin * lit, 0.17, smoothstep(0.3, 1.0, fw));
  let mask = select(0.0, min(c.a * 1.4, 0.75), wall);
  rgb = rgb + emissive(toScene(vec3f(0.42, 1.0, 0.6))) * mask * pat * (2.4 + 1.0 * clamp(length(toEye) / 200000.0, 0.0, 1.0));` : ''}
  ${s.env ? 'rgb = rgb + (1.0 - c.a) * e;' : ''}
  ${s.bumpEnv ? 'rgb = rgb + be * c.a * f.surface.x;' : ''}
  let d = length(toEye);
  let t = clamp((d - f.fog.x) / max(f.fog.y - f.fog.x, 1.0), 0.0, 1.0) * f.fog.z * f.fog.w;
  ${s.blend === 'additive' ? 'rgb = rgb * (1.0 - t);' : s.blend === 'multiply' ? 'rgb = mix(rgb, vec3f(1.0), t);' : 'rgb = fogMix(rgb, f.fogColor.rgb, t);'}
  let outc = vec4f(rgb, ${s.blend === 'opaque' || s.blend === 'alphaTest' ? '1.0' : 'c.a'});
  ${mv ? 'return FOut(outc, vec4f(i.cur.xy / i.cur.w - i.prev.xy / i.prev.w, 0.0, 1.0));' : 'return outc;'}
}`}`];
  return lines.join('\n');
}

export function pipelineKey(layout: number, s: StyleDesc): string {
  return [layout, s.blend, s.src, s.dst, s.cull, +s.depthWrite, +s.depthTest, +s.alphaTest, s.alphaRef.toFixed(3), +s.env, +s.fullbright, +!!s.flat, +!!s.decal, +!!s.bumpEnv, +!!s.far, +!!s.farGlow].join('|');
}

const SRGB: Record<string, GPUTextureFormat> = {
  'bc1-rgba-unorm': 'bc1-rgba-unorm-srgb', 'bc2-rgba-unorm': 'bc2-rgba-unorm-srgb', 'bc3-rgba-unorm': 'bc3-rgba-unorm-srgb',
  'rgba8unorm': 'rgba8unorm-srgb', 'bgra8unorm': 'bgra8unorm-srgb',
};

interface TexEntry { tex: GPUTexture; view: GPUTextureView; srgbView?: GPUTextureView; bytes: number; refs: number; used: number }

/** GPU textures by key (texture rid or lightmap key), with reference counts for eviction. */
export class TextureCache {
  private m = new Map<number | string, TexEntry>();
  bytes = 0;
  /** Bumped when a texture is added: incomplete bind groups rebuild. */
  version = 0;
  /** Bumped when a texture is destroyed: every cached bind group rebuilds. */
  epoch = 0;
  /**
   * [render] Colour textures are uploaded once with an -srgb view format; `srgb` picks which view view() returns
   * (true: decoded to linear light by the sampler, for the HDR chain; false: the original's gamma-space values).
   * Lightmaps (string keys) are data and always use the plain view. Toggling bumps `epoch` so bind groups rebuild.
   */
  private _srgb = false;
  get srgb(): boolean { return this._srgb; }
  set srgb(v: boolean) { if (v !== this._srgb) { this._srgb = v; this.epoch++; } }
  constructor(private device: GPUDevice) {}

  has(k: number | string): boolean { return this.m.has(k); }
  view(k: number | string): GPUTextureView | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    e.used = performance.now();
    return this._srgb && e.srgbView ? e.srgbView : e.view;
  }
  get count(): number { return this.m.size; }

  add(t: DecodedTexture): void {
    if (this.m.has(t.key)) return;
    const d = this.device;
    const srgbFmt = typeof t.key === 'number' ? SRGB[t.format as string] : undefined;
    const tex = d.createTexture({ size: [t.width, t.height], format: t.format, viewFormats: srgbFmt ? [srgbFmt] : [], mipLevelCount: t.mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    t.mips.forEach((m, level) => {
      d.queue.writeTexture({ texture: tex, mipLevel: level }, m.data, { bytesPerRow: m.bytesPerRow, rowsPerImage: m.rowsPerImage }, [m.width, m.height]);
    });
    const prev = this.pendingRefs.get(t.key) ?? 0;
    this.pendingRefs.delete(t.key);
    this.m.set(t.key, { tex, view: tex.createView(), srgbView: srgbFmt ? tex.createView({ format: srgbFmt }) : undefined, bytes: t.bytes, refs: prev, used: performance.now() });
    this.bytes += t.bytes;
    this.version++;
  }

  /**
   * [lod] A texture made on the GPU (far-LOD atlases): created rgba8unorm with an 'rgba8unorm-srgb' view format, like
   * uploaded colour textures, so view() follows `srgb`. The cache owns it from here (eviction, destroy).
   */
  adopt(key: number, tex: GPUTexture, bytes: number): void {
    if (this.m.has(key)) return;
    const prev = this.pendingRefs.get(key) ?? 0;
    this.pendingRefs.delete(key);
    this.m.set(key, { tex, view: tex.createView({ format: 'rgba8unorm' }), srgbView: tex.createView({ format: 'rgba8unorm-srgb' }), bytes, refs: prev, used: performance.now() });
    this.bytes += bytes;
    this.version++;
  }

  /** [lod] Mark a texture's contents changed (bind groups that sample it stay valid; nothing to rebuild). */
  touch(key: number): void { const e = this.m.get(key); if (e) e.used = performance.now(); }

  private pendingRefs = new Map<number | string, number>();
  retain(keys: Iterable<number | string>): void {
    for (const k of keys) { const e = this.m.get(k); if (e) e.refs++; else this.pendingRefs.set(k, (this.pendingRefs.get(k) ?? 0) + 1); }
  }
  release(keys: Iterable<number | string>): void {
    for (const k of keys) {
      const e = this.m.get(k);
      if (e) e.refs = Math.max(0, e.refs - 1);
      else { const p = (this.pendingRefs.get(k) ?? 0) - 1; if (p > 0) this.pendingRefs.set(k, p); else this.pendingRefs.delete(k); }
    }
  }
  /** Is anyone (resident geometry) waiting for this key? */
  wanted(k: number | string): boolean { return (this.pendingRefs.get(k) ?? 0) > 0; }

  /** Destroy unreferenced textures, least recently used first, until under `budget` bytes. */
  evict(budget: number): number {
    if (this.bytes <= budget) return 0;
    const free = [...this.m.entries()].filter(([, e]) => e.refs === 0).sort((a, b) => a[1].used - b[1].used);
    let n = 0;
    for (const [k, e] of free) {
      if (this.bytes <= budget) break;
      e.tex.destroy(); this.m.delete(k); this.bytes -= e.bytes; n++;
    }
    if (n) this.epoch++;
    return n;
  }
}

export class Renderer {
  device!: GPUDevice;
  format!: GPUTextureFormat;
  frameLayout!: GPUBindGroupLayout;
  materialLayout!: GPUBindGroupLayout;
  lightmapLayout!: GPUBindGroupLayout;
  textures!: TextureCache;
  private ctx!: GPUCanvasContext;
  private frameBuffer!: GPUBuffer;
  private frameGroup!: GPUBindGroup;
  private depth?: GPUTexture;
  private bc = false;
  /**
   * THE drawable hook: everything drawn in the frame's pass (world, sky, Stage 4 markers, avatars...).
   * `renderer.drawables.add(d)` or `addDrawable(d)`; called in `order` (lower first) each frame.
   */
  readonly drawables = new Set<Drawable>();
  /** The last frame's view-projection, for projecting world points to the screen (nameplates). */
  lastViewProj: Float32Array | null = null;
  get colorFormat(): GPUTextureFormat { return this.format; }
  /**
   * The last frame's depth (depth32float, reversed Z), stored after the pass and bindable as a texture, for
   * nameplate occlusion (src/game/occlusion.ts). With an external RenderTarget this is the caller's depth instead.
   */
  get depthTexture(): GPUTexture | undefined { return this.host?.chain.depthTexture ?? this.depth; }
  /** Colour target 1 for motion vectors, when configured (RendererOptions.motionFormat). */
  motionFormat?: GPUTextureFormat;
  /** Sub-pixel projection jitter in pixels (TAA). Set before render(); [0, 0] = none. */
  jitter: [number, number] = [0, 0];
  private prevVP?: Float32Array;
  private prevJitter: [number, number] = [0, 0];
  colorSpace: 'gamma' | 'srgb' = 'gamma';
  private anisotropy = 8;
  private sampler!: GPUSampler;
  private lmSampler!: GPUSampler;
  /** The canvas swapchain format (the default scene target). */
  swapFormat!: GPUTextureFormat;
  /** [render] Frame host: post chain, shadows, features, canvas sizing (undefined with RendererOptions.post false). */
  host?: FrameHost;
  /** [render] Graphics settings (presets, saved per browser); the settings panel edits these. */
  settings!: SettingsStore;
  /** [render] scene features shared with characters (post/features.ts) */
  features!: FrameFeatures;
  private casters = new Map<string, GPURenderPipeline>();
  private featuresVersion = -1;
  private pipelines = new Map<string, GPURenderPipeline>();
  private modules = new Map<string, GPUShaderModule>();
  private groups = new Map<string, { g: GPUBindGroup; ver: number; complete: boolean; epoch: number }>();
  private fallback!: { grey: GPUTextureView; black: GPUTextureView; white: GPUTextureView; flat: GPUTextureView };
  private query?: { set: GPUQuerySet; resolve: GPUBuffer; read: GPUBuffer; busy: boolean };
  private t0 = performance.now();
  /** Bytes in vertex/index buffers, maintained by whoever creates them (World does). */
  bufferBytes = 0;
  lastGpuMs: number | null = null;
  /** What the WebGPU adapter says it is (vendor, architecture, software or not): the first-run preset (gpu-class.ts). */
  adapter: AdapterFacts = { vendor: '', architecture: '', description: '', fallback: false };
  /** CPU ms per drawable and pass in the last frame, plus the post chain and frame host (`chain`). */
  lastParts: Record<string, number> = {};
  fovY = 1.1;
  near = 10;
  lighting: Lighting = {
    sunDir: norm([0.4, 0.8, 0.3]), sunColor: [0.55, 0.55, 0.5], ambient: [0.55, 0.57, 0.55],
    clearColor: [0.06, 0.09, 0.07], fogColor: [0.06, 0.09, 0.07], fogNear: 10000, fogFar: 40000, fogMax: 1, fogEnabled: true,
    flatColor: [0.32, 0.34, 0.33], interiorAmbient: [0.18, 0.18, 0.18], lightmapScale: 1.6,
  };

  static async create(canvas: HTMLCanvasElement | OffscreenCanvas, opts: RendererOptions = {}): Promise<Renderer> {
    if (!navigator.gpu) throw new Error('WebGPU is not available in this browser');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('no WebGPU adapter');
    const r = new Renderer();
    r.adapter = adapterFacts(adapter);
    const features: GPUFeatureName[] = [];
    if (adapter.features.has('texture-compression-bc') && opts.bc !== false) { features.push('texture-compression-bc'); r.bc = true; }
    if (adapter.features.has('timestamp-query')) features.push('timestamp-query');
    r.device = await adapter.requestDevice({
      requiredFeatures: features,
      requiredLimits: { maxBufferSize: adapter.limits.maxBufferSize, maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize },
    });
    r.device.lost.then((i) => console.error('[mxo] WebGPU device lost:', i.message));
    r.settings = opts.settings ?? new SettingsStore(undefined, typeof location !== 'undefined' ? new URLSearchParams(location.search).get('preset') : null);
    // docs/RENDER-WORKER.md: an OffscreenCanvas gets the post chain too when asked (the render worker's canvas)
    const page = typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement;
    if (opts.post !== false && (page || opts.offscreenHost)) {
      // [render] the post chain owns the canvas context; the scene renders into its HDR targets
      r.host = new FrameHost(r.device, canvas, r.settings);
      r.ctx = r.host.ctx;
      r.swapFormat = r.host.canvasFormat;
      r.format = scene.format;
    } else {
      r.ctx = canvas.getContext('webgpu') as GPUCanvasContext;
      r.swapFormat = navigator.gpu.getPreferredCanvasFormat();
      r.ctx.configure({ device: r.device, format: r.swapFormat, alphaMode: 'opaque' });
      r.format = opts.colorFormat ?? r.swapFormat;
    }
    r.motionFormat = opts.motionFormat;
    r.anisotropy = r.host ? r.settings.settings.anisotropy : opts.anisotropy ?? 8;
    r.colorSpace = r.host ? (r.settings.settings.hdr ? 'srgb' : 'gamma') : opts.colorSpace ?? 'gamma';
    r.init(features.includes('timestamp-query'));
    return r;
  }

  get supportsBC(): boolean { return this.bc; }
  get gpuBytes(): number { return this.textures.bytes + this.bufferBytes; }
  get textureCount(): number { return this.textures.count; }

  addDrawable(d: Drawable): () => void {
    this.drawables.add(d);
    return () => this.removeDrawable(d);
  }
  removeDrawable(d: Drawable): void { this.drawables.delete(d); }

  private init(timestamps: boolean) {
    const d = this.device;
    this.textures = new TextureCache(d);
    this.frameLayout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      // [render] features (shadows, colour space, mip bias) at bindings 3-5: FRAME_WGSL declares them
      ...FrameFeatures.layoutEntries(3),
    ] });
    this.features = this.host?.features ?? new FrameFeatures(d);
    this.materialLayout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      // [world8] bump (du/dv) texture of bump-env styles; a neutral 128 texel elsewhere
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
    ] });
    this.lightmapLayout = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} }] });
    this.fadeLayout = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} }] });
    this.frameBuffer = d.createBuffer({ size: FRAME_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.textures.srgb = this.colorSpace === 'srgb';
    this.setAnisotropy(this.anisotropy);
    const solid = (rgba: number[]) => {
      const t = d.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      d.queue.writeTexture({ texture: t }, new Uint8Array(rgba), { bytesPerRow: 4 }, [1, 1]);
      return t.createView();
    };
    this.fallback = { grey: solid([150, 150, 150, 255]), black: solid([0, 0, 0, 0]), white: solid([255, 255, 255, 255]), flat: solid([128, 128, 128, 255]) };
    if (timestamps) {
      this.query = {
        set: d.createQuerySet({ type: 'timestamp', count: 2 }),
        resolve: d.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
        read: d.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
        busy: false,
      };
    }
  }

  /**
   * The material samplers live here, in group 0 (`samp`: repeat, trilinear, anisotropic; `lmSamp`: clamped
   * lightmaps). Changing anisotropy rebuilds them for every pipeline that binds the frame group.
   */
  setAnisotropy(n: number): void {
    const d = this.device;
    this.anisotropy = Math.max(1, Math.min(16, Math.round(n)));
    this.sampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: this.anisotropy });
    this.lmSampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.rebuildFrameGroup();
  }
  private rebuildFrameGroup(): void {
    this.frameGroup = this.device.createBindGroup({ layout: this.frameLayout, entries: [
      { binding: 0, resource: { buffer: this.frameBuffer } }, { binding: 1, resource: this.sampler }, { binding: 2, resource: this.lmSampler },
      ...this.features.groupEntries(3),
    ] });
    this.featuresVersion = this.features.version;
  }

  /**
   * [render] Depth-only caster pipeline for a world vertex layout (post/shadows.ts): layout [casterLayout,
   * materialLayout]; alpha-tested styles sample the base texture and discard, others have no fragment stage.
   */
  casterPipeline(layout: number, s: StyleDesc): GPURenderPipeline {
    const at = s.alphaTest || s.blend === 'alphaTest';
    const ref = Math.max(0.004, s.alphaRef || 0.5);
    const key = layout + '|' + (at ? ref.toFixed(3) : '-');
    let p = this.casters.get(key);
    if (p) return p;
    const lm = layout === LAYOUT_PNTL;
    const code = /* wgsl */ `
struct C { lightViewProj: mat4x4f };
@group(0) @binding(0) var<uniform> c: C;
@group(0) @binding(1) var samp: sampler;
@group(1) @binding(0) var baseTex: texture_2d<f32>;
@group(1) @binding(1) var envTex: texture_2d<f32>;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f) -> VOut {
  var o: VOut; o.pos = c.lightViewProj * vec4f(p, 1.0); o.uv = uv; return o;
}
@fragment fn fs(i: VOut) { if (textureSampleLevel(baseTex, samp, i.uv, 0.0).a < ${ref.toFixed(4)}) { discard; } }`;
    const module = this.shaderModule(code);
    p = this.device.createRenderPipeline({
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.features.shadows.casterLayout, this.materialLayout] }),
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: lm ? 40 : 32, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }, { shaderLocation: 2, offset: 24, format: 'float32x2' },
      ] }] },
      ...(at ? { fragment: { module, entryPoint: 'fs', targets: [] } } : {}),
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: SHADOW_DEPTH_STATE,
    });
    this.casters.set(key, p);
    return p;
  }
  get materialSampler(): GPUSampler { return this.sampler; }

  /** Shader module cache (by source). */
  shaderModule(code: string): GPUShaderModule {
    let m = this.modules.get(code);
    if (!m) { m = this.device.createShaderModule({ code }); this.modules.set(code, m); }
    return m;
  }

  /** The uber-shader pipeline for a vertex layout and render style (cached; compiles synchronously if new). */
  worldPipeline(layout: number, s: StyleDesc): GPURenderPipeline {
    const key = pipelineKey(layout, s);
    let p = this.pipelines.get(key);
    if (p) return p;
    p = this.device.createRenderPipeline(this.worldPipelineDesc(layout, s));
    this.pipelines.set(key, p);
    return p;
  }

  /**
   * docs/PERF.md: the attachments of the scene pass the world pipelines target (as worldPipelineDesc builds them), for
   * GPURenderBundleEncoders, and a key that changes whenever they do.
   */
  sceneBundleDescriptor(): GPURenderBundleEncoderDescriptor {
    return { colorFormats: [this.format, ...(this.motionFormat ? [this.motionFormat] : [])], depthStencilFormat: DEPTH_FORMAT, sampleCount: this.host ? scene.sampleCount : 1 };
  }
  sceneBundleKey(): string { return `${this.format}|${this.motionFormat ?? ''}|${this.host ? scene.sampleCount : 1}`; }

  private pending = new Map<string, Promise<GPURenderPipeline>>();
  /** [lod] Bind group layout of the cross-fade uniform (one vec4) of dithered world pipelines. */
  fadeLayout!: GPUBindGroupLayout;
  /** Same, compiled off the frame (createRenderPipelineAsync): no hitch when a new render style streams in. */
  worldPipelineAsync(layout: number, s: StyleDesc, dither = false): GPURenderPipeline | Promise<GPURenderPipeline> {
    const key = pipelineKey(layout, s) + (dither ? '|dither' : '');
    const have = this.pipelines.get(key);
    if (have) return have;
    let p = this.pending.get(key);
    if (!p) {
      p = this.device.createRenderPipelineAsync(this.worldPipelineDesc(layout, s, dither)).then((x) => {
        this.pipelines.set(key, x); this.pending.delete(key); return x;
      });
      this.pending.set(key, p);
    }
    return p;
  }

  private worldPipelineDesc(layout: number, s: StyleDesc, dither = false): GPURenderPipelineDescriptor {
    const module = this.shaderModule(worldShader(layout, s, !!this.motionFormat, dither));
    const lm = layout === LAYOUT_PNTL;
    const attrs: GPUVertexAttribute[] = [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'float32x2' },
    ];
    if (lm) attrs.push({ shaderLocation: 3, offset: 32, format: 'float32x2' });
    const blended = s.blend !== 'opaque' && s.blend !== 'alphaTest';
    return {
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.frameLayout, this.materialLayout, ...(lm ? [this.lightmapLayout] : []), ...(dither ? [this.fadeLayout] : [])] }),
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: lm ? 40 : 32, attributes: attrs }] },
      fragment: { module, entryPoint: 'fs', targets: [{ format: this.format, blend: blendState(s) }, ...(this.motionFormat ? [{ format: this.motionFormat }] : [])] },
      // LithTech/D3D9: clockwise front faces; .rsa cull 'back' = D3DCULL_CCW.
      primitive: { topology: 'triangle-list', cullMode: s.cull, frontFace: 'cw' },
      multisample: { count: this.host ? scene.sampleCount : 1 },
      depthStencil: {
        format: DEPTH_FORMAT,
        // Blended surfaces are sorted back to front and never write depth.
        depthWriteEnabled: s.depthWrite && !blended,
        depthCompare: !s.depthTest ? 'always' : blended ? 'greater-equal' : 'greater',
        // [world8] decals lie on the ground they shadow: pulled towards the camera (reversed Z: towards larger depth)
        ...(s.decal ? { depthBias: 8, depthBiasSlopeScale: 2, depthBiasClamp: 0 } : {}),
      },
    };
  }

  get pipelineCount(): number { return this.pipelines.size; }

  /** [world8] Frame.shadow and Frame.surface: decal colour / alpha and the bump-env switch, from lighting and settings. */
  private surfaceUniform(u: Float32Array): void {
    const L = this.lighting, s = this.settings?.settings;
    const on = (k: 'shadowDecals' | 'bumpMaps') => (s ? s[k] !== false : true);
    u.set([...(L.shadowColor ?? [0, 0, 0]), on('shadowDecals') ? (L.shadowAlpha ?? DEFAULT_SHADOW_ALPHA) : 0], 84);
    u.set([on('bumpMaps') ? 1 : 0, 0, 0, 0], 88);
  }

  /** Bind group 1 for a base + env (+ bump) texture; falls back to grey / black / flat until they are resident. */
  materialGroup(base: number, env: number, bump = 0): { group: GPUBindGroup; complete: boolean } {
    const key = base + ':' + env + (bump ? ':' + bump : '');
    const t = this.textures;
    const c = this.groups.get(key);
    if (c && c.epoch === t.epoch && (c.complete || c.ver === t.version)) return { group: c.g, complete: c.complete };
    const bv = base ? t.view(base) : undefined, ev = env ? t.view(env) : undefined, mv = bump ? t.view(bump) : undefined;
    const complete = (!base || !!bv) && (!env || !!ev) && (!bump || !!mv);
    const g = this.device.createBindGroup({ layout: this.materialLayout, entries: [
      { binding: 0, resource: bv ?? this.fallback.grey }, { binding: 1, resource: ev ?? this.fallback.black },
      { binding: 2, resource: mv ?? this.fallback.flat },
    ] });
    this.groups.set(key, { g, ver: t.version, complete, epoch: t.epoch });
    return { group: g, complete };
  }

  /** Bind group 2 (lightmap) for a lightmap key; white until resident. */
  lightmapGroup(key: string): { group: GPUBindGroup; complete: boolean } {
    const t = this.textures;
    const k = 'lm:' + key;
    const c = this.groups.get(k);
    if (c && c.epoch === t.epoch && (c.complete || c.ver === t.version)) return { group: c.g, complete: c.complete };
    const v = t.view(key);
    const g = this.device.createBindGroup({ layout: this.lightmapLayout, entries: [{ binding: 0, resource: v ?? this.fallback.white }] });
    this.groups.set(k, { g, ver: t.version, complete: !!v, epoch: t.epoch });
    return { group: g, complete: !!v };
  }

  /** Drop cached bind groups that reference destroyed textures (call after textures.evict). */
  pruneGroups(): void {
    for (const [k, v] of this.groups) if (v.epoch !== this.textures.epoch) this.groups.delete(k);
  }

  /**
   * View-projection for a camera. `jitterNdc` shifts the projection by a sub-pixel offset in NDC units
   * (pixels * 2 / size): x' = x + jx * w; with this projection w = view z, so it is a term in column 2.
   */
  viewProjection(cam: Camera, aspect: number, jitterNdc: [number, number] = [0, 0]): Float32Array {
    const p = perspectiveReversedLH(this.fovY, aspect, this.near);
    p[8] += jitterNdc[0]; p[9] += jitterNdc[1];
    return mul4(p, viewLH(cam));
  }

  /** Render one frame: into the canvas by default, or into `target` (post-processing chains). Uses `this.jitter`. */
  render(cam: Camera, canvas: HTMLCanvasElement | OffscreenCanvas, target?: RenderTarget): FrameStats {
    if (this.host && !target) return this.renderPost(cam);
    const t0 = performance.now();
    const d = this.device;
    const w = target?.width ?? canvas.width, h = target?.height ?? canvas.height;
    if (!target && (!this.depth || this.depth.width !== w || this.depth.height !== h)) {
      this.depth?.destroy();
      this.depth = d.createTexture({ size: [w, h], format: DEPTH_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    }
    const jit: [number, number] = [(this.jitter[0] * 2) / w, (this.jitter[1] * 2) / h];
    const vp = this.viewProjection(cam, w / h, jit);
    const vp0 = jit[0] || jit[1] ? this.viewProjection(cam, w / h) : vp;
    const prev = this.prevVP ?? vp0;
    this.lastViewProj = vp0;
    const L = this.lighting;
    const time = (performance.now() - this.t0) / 1000;
    const u = new Float32Array(FRAME_BYTES / 4);
    u.set(vp, 0);
    u.set([...cam.pos, time], 16);
    u.set([...L.sunDir, 0], 20);
    u.set([...L.sunColor, 1], 24);
    u.set([...L.ambient, 1], 28);
    u.set([...L.fogColor, 1], 32);
    u.set([L.fogNear, L.fogFar, L.fogMax, L.fogEnabled ? 1 : 0], 36);
    u.set([...L.flatColor, 1], 40);
    u.set([...L.interiorAmbient, L.lightmapScale], 44);
    u.set(prev, 48);
    u.set(vp0, 64);
    u.set([jit[0], jit[1], ...this.prevJitter], 80);
    this.surfaceUniform(u);
    d.queue.writeBuffer(this.frameBuffer, 0, u);
    this.prevVP = vp0; this.prevJitter = jit;
    const enc = d.createCommandEncoder();
    const q = this.query && !this.query.busy ? this.query : undefined;
    const pass = enc.beginRenderPass({
      colorAttachments: [
        { view: target?.color ?? this.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [...L.clearColor, 1] as [number, number, number, number] },
        ...(target?.motion ? [{ view: target.motion, loadOp: 'clear' as const, storeOp: 'store' as const, clearValue: [0, 0, 0, 0] as [number, number, number, number] }] : []),
      ],
      depthStencilAttachment: { view: target?.depth ?? this.depth!.createView(), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: !target || target.storeDepth ? 'store' : 'discard' },
      ...(q ? { timestampWrites: { querySet: q.set, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {}),
    });
    const f: FrameContext = {
      device: d, pass, viewProj: vp, viewProjNoJitter: vp0, prevViewProj: prev, motionFormat: target?.motion ? this.motionFormat : undefined, eye: [...cam.pos], planes: frustumPlanes(vp), frameGroup: this.frameGroup,
      format: this.format, depthFormat: DEPTH_FORMAT, time, stats: { drawCalls: 0, triangles: 0 },
    };
    const list = [...this.drawables].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (const x of list) x.drawBackground?.(f);
    for (const x of list) x.draw?.(f);
    for (const x of list) x.drawTransparent?.(f);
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
    return { drawCalls: f.stats.drawCalls, triangles: f.stats.triangles, cpuMs: performance.now() - t0 };
  }

  /**
   * [render] One frame through the post chain: settings -> sampler / colour space, then FrameHost encodes the shadow
   * cascades (drawables' drawShadow), the scene pass (the same drawable phases as render()), the motion pass
   * (drawMotion) and the post chain, and presents.
   */
  private renderPost(cam: Camera): FrameStats {
    const host = this.host!;
    const s = this.settings.settings;
    if (s.anisotropy !== this.anisotropy) this.setAnisotropy(s.anisotropy);
    this.textures.srgb = s.hdr;
    this.colorSpace = s.hdr ? 'srgb' : 'gamma';
    const L = this.lighting;
    const list = [...this.drawables].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const d = this.device;
    // docs/PERF.md: CPU ms per drawable and pass in this frame (the perf run reports it for slow frames)
    const parts: Record<string, number> = {};
    const part = (x: Drawable, pass: string, t: number) => { const k = (x.constructor?.name || 'drawable') + (pass ? '.' + pass : ''); parts[k] = (parts[k] ?? 0) + performance.now() - t; };
    const tFrame = performance.now();
    const r = host.frame(cam, {
      sunDir: L.sunDir, fogColor: L.fogColor, clearColor: L.clearColor, near: this.near,
      fogRange: [L.fogNear, L.fogFar, L.fogMax, L.fogEnabled ? 1 : 0],
      motion: list.filter((x) => x.drawMotion) as { drawMotion(ctx: MotionContext): void }[],
      beforeScene: (enc, sf) => {
        const c: ComputeContext = { viewProj: sf.viewProjStable, prevViewProj: this.prevVP ?? null, planes: sf.planes, eye: sf.eye, depth: this.depthTexture };
        for (const x of list) x.encodeCompute?.(enc, c);
      },
      drawShadows: (ctx) => { for (const x of list) if (x.drawShadow) { const t = performance.now(); x.drawShadow(ctx); part(x, 'shadow', t); } },
      drawScene: (pass, sf) => {
        // the shadow map may have been reallocated for this frame's settings
        if (this.featuresVersion !== this.features.version) this.rebuildFrameGroup();
        const prev = this.prevVP ?? sf.viewProjStable;
        const time = (performance.now() - this.t0) / 1000;
        const u = new Float32Array(FRAME_BYTES / 4);
        u.set(sf.viewProj, 0);
        u.set([...cam.pos, time], 16);
        u.set([...L.sunDir, 0], 20);
        u.set([...L.sunColor, 1], 24);
        u.set([...L.ambient, 1], 28);
        u.set([...L.fogColor, 1], 32);
        // [lod] with the atmosphere on, the post chain's haze does the fogging (no hard end at the fog distance)
        u.set([L.fogNear, L.fogFar, L.fogMax, L.fogEnabled && !this.settings.settings.atmosphere ? 1 : 0], 36);
        u.set([...L.flatColor, 1], 40);
        u.set([...L.interiorAmbient, L.lightmapScale], 44);
        u.set(prev, 48);
        u.set(sf.viewProjStable, 64);
        u.set([sf.setup.jitterNdc[0], sf.setup.jitterNdc[1], 0, 0], 80);
        this.surfaceUniform(u);
        d.queue.writeBuffer(this.frameBuffer, 0, u);
        this.prevVP = sf.viewProjStable;
        const f: FrameContext = {
          device: d, pass, viewProj: sf.viewProj, viewProjNoJitter: sf.viewProjStable, prevViewProj: prev, eye: sf.eye,
          planes: sf.planes, frameGroup: this.frameGroup, format: this.format, depthFormat: DEPTH_FORMAT, time, stats: sf.stats,
        };
        for (const x of list) if (x.drawBackground) { const t = performance.now(); x.drawBackground(f); part(x, 'bg', t); }
        for (const x of list) if (x.draw) { const t = performance.now(); x.draw(f); part(x, '', t); }
        for (const x of list) if (x.drawTransparent) { const t = performance.now(); x.drawTransparent(f); part(x, 'blend', t); }
      },
    });
    let inDrawables = 0;
    for (const v of Object.values(parts)) inDrawables += v;
    parts.chain = performance.now() - tFrame - inDrawables;
    // the host's own steps (their drawables' time removed where they call drawables: shadows, scene, post's motion)
    for (const [k, v] of Object.entries(host.parts)) parts['host.' + k] = v;
    this.lastParts = parts;
    this.fovY = host.lastFovY;
    this.lastViewProj = host.lastViewProj;
    this.lastGpuMs = host.chain.stats.gpuMs;
    return { drawCalls: r.drawCalls, triangles: r.triangles, cpuMs: r.cpuMs };
  }
}

function norm(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
