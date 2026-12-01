/**
 * FrameHost: everything a renderer needs around its scene pass, so the renderer itself only draws geometry.
 *
 *   const host = new FrameHost(device, canvas, settingsStore);
 *   // each frame:
 *   host.frame(camera, {
 *     drawScene(pass, f) { ...pipelines target scene.format / DEPTH_FORMAT / scene.sampleCount, use f.viewProj... },
 *     drawShadows(ctx) { ...casters (shadows.ts)... },
 *     motion: [characters],                // MotionDrawable (contract.ts)
 *     sunDir, fogColor, clearColor,
 *   });
 *
 * It sizes the canvas to device pixels (CanvasSizer), picks the render resolution (settings x dynamic
 * resolution), builds the Hor+ projection with TAA jitter, updates the feature uniform and the shadow cascades,
 * encodes the shadow passes, the scene pass and the post chain, submits, and keeps GPU timings.
 */
import { Camera, cameraBasis, frustumPlanes, mul4, perspectiveReversedLH, viewLH } from '../math';
import { applyUiScale } from '../settings-panel';
import type { RenderSettings } from '../settings';
import { SettingsStore } from '../settings';
import { PostChain, type FrameSetup } from './chain';
import { MotionDrawable, SCENE_FORMAT, scene } from './contract';
import { FrameFeatures } from './features';
import { SHADOW_CONFIGS, type ShadowContext } from './shadows';
import { CanvasSizer, FixedSizer, horPlusFovY, type OutputSizer } from './view';

export interface SceneFrame {
  /** Jittered view-projection (what the scene rasterises with). */
  viewProj: Float32Array;
  /** Unjittered view-projection (culling, screen projection). */
  viewProjStable: Float32Array;
  eye: [number, number, number];
  planes: Float32Array[];
  /** Bind group for featuresWgsl(); bind at the group index your shader declares. */
  features: GPUBindGroup;
  linear: boolean;
  mipBias: number;
  setup: FrameSetup;
  stats: { drawCalls: number; triangles: number };
}

export interface FrameInput {
  drawScene(pass: GPURenderPassEncoder, f: SceneFrame): void;
  drawShadows?(ctx: ShadowContext): void;
  motion?: Iterable<MotionDrawable>;
  /** Towards the sun (world). */
  sunDir: readonly number[];
  /** sRGB as authored (the original's values). */
  fogColor: readonly number[];
  /** [lod] The environment's fog: near, far, max, enabled (the haze is scaled to it). */
  fogRange?: readonly number[];
  clearColor?: readonly number[];
  near?: number;
  time?: number;
  /** [lod] Compute work before the scene pass (GPU culling), with this frame's unjittered view-projection. */
  beforeScene?(enc: GPUCommandEncoder, f: { viewProjStable: Float32Array; planes: Float32Array[]; eye: number[] }): void;
}

export interface FrameResult { drawCalls: number; triangles: number; shadowDrawCalls: number; cpuMs: number }

export class FrameHost {
  readonly ctx: GPUCanvasContext;
  readonly canvasFormat: GPUTextureFormat;
  readonly chain: PostChain;
  readonly features: FrameFeatures;
  readonly sizer: OutputSizer;
  /** Unjittered view-projection of the last frame (nameplates, picking). */
  lastViewProj: Float32Array | null = null;
  lastFovY = 1.1;
  private last = performance.now();
  /** docs/PERF.md frame round 5: CPU ms of each step of the last frame (the perf run's render:host.* parts). */
  readonly parts: Record<string, number> = {};
  private frameNo = 0;
  private t0 = performance.now();
  /** Extra caller tweakables. */
  hdr = { sunScale: 1.15, ambientScale: 1.0, emissiveBoost: 1.5, shadowStrength: 0.6, specular: 0.3 };

  constructor(readonly device: GPUDevice, readonly canvas: HTMLCanvasElement | OffscreenCanvas, readonly settings: SettingsStore) {
    this.ctx = canvas.getContext('webgpu') as GPUCanvasContext;
    this.canvasFormat = navigator.gpu.getPreferredCanvasFormat();
    this.ctx.configure({ device, format: this.canvasFormat, alphaMode: 'opaque' });
    this.chain = new PostChain(device, this.canvasFormat, settings.settings);
    this.features = new FrameFeatures(device);
    scene.format = SCENE_FORMAT;
    scene.sampleCount = this.chain.sampleCount;
    scene.features = this.features;
    // docs/RENDER-WORKER.md: an OffscreenCanvas (the render worker) is sized by the page (FixedSizer.setSize)
    this.sizer = typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement
      ? new CanvasSizer(canvas, device.limits.maxTextureDimension2D) : new FixedSizer(canvas as OffscreenCanvas);
    applyUiScale(settings.settings);
    settings.subscribe((s) => applyUiScale(s));
  }

  get s(): RenderSettings { return this.settings.settings; }

  frame(cam: Camera, input: FrameInput): FrameResult {
    const t0 = performance.now();
    const now = t0;
    const dt = now - this.last;
    this.last = now;
    const d = this.device;
    const s = this.s;
    const P = this.parts;
    let tp = t0;
    const mark = (k: string) => { const n = performance.now(); P[k] = n - tp; tp = n; };
    this.sizer.maxPixels = s.maxPixels;
    this.sizer.apply();
    const ow = this.canvas.width, oh = this.canvas.height;
    const f = this.chain.begin(ow, oh, dt, s);
    mark('begin');
    const aspect = ow / oh;
    const near = input.near ?? 10;
    const { fovY, proj, view, viewProj: vpStable } = cameraMatrices(cam, ow, oh, s.fovDeg, near);
    this.lastFovY = fovY;
    const vp = f.taa ? mul4(PostChain.jittered(proj, f), view) : vpStable;
    this.lastViewProj = vpStable;
    const linear = s.hdr;
    const { f: fwd, r: right, u: up } = cameraBasis(cam);

    // shadows + features
    const shadowCfg = s.shadows === 'off' ? null : SHADOW_CONFIGS[s.shadows];
    this.features.shadows.configure(shadowCfg ? { ...shadowCfg, distance: shadowCfg.distance * Math.max(1, Math.sqrt(s.drawDistance)) } : null);
    const sun = input.sunDir;
    this.features.shadows.update({ eye: [...cam.pos], forward: fwd, right, up, fovY, aspect, near, sunDir: [sun[0], sun[1], sun[2]] });
    const time = input.time ?? (now - this.t0) / 1000;
    this.features.write({
      eye: cam.pos, forward: fwd, sunDir: sun, linear, mipBias: f.mipBias,
      sunScale: linear ? this.hdr.sunScale : 1, ambientScale: linear ? this.hdr.ambientScale : 1,
      emissiveBoost: linear ? this.hdr.emissiveBoost : 1, enhancedCharacters: s.enhancedCharacters,
      shadowStrength: this.hdr.shadowStrength, specular: this.hdr.specular, frame: this.frameNo, time,
    });

    mark('setup');
    const enc = d.createCommandEncoder();
    let shadowDraws = 0;
    if (shadowCfg && input.drawShadows) {
      const st = this.features.shadows.encode(enc, input.drawShadows, (l) => f.timed?.pass(l));
      shadowDraws = st.drawCalls;
    }
    mark('shadows');
    // docs/PERF.md frame round 7: each cascade's share (0 on frames it is kept)
    const sm = this.features.shadows.encodeMs;
    for (let i = 0; i < 4; i++) P['shadow' + i] = shadowCfg && input.drawShadows ? sm[i] ?? 0 : 0;
    const clear = input.clearColor ?? input.fogColor;
    const cc = linear ? clear.map((c) => Math.pow(c, 2.2)) : [...clear];
    f.color.clearValue = [cc[0], cc[1], cc[2], 1];
    const tw = f.timed?.pass('scene');
    input.beforeScene?.(enc, { viewProjStable: vpStable, planes: frustumPlanes(vpStable), eye: [...cam.pos] });
    const pass = enc.beginRenderPass({ colorAttachments: [f.color], depthStencilAttachment: f.depth, ...(tw ? { timestampWrites: tw } : {}) });
    const sf: SceneFrame = {
      viewProj: vp, viewProjStable: vpStable, eye: [...cam.pos], planes: frustumPlanes(vpStable), features: this.features.group,
      linear, mipBias: f.mipBias, setup: f, stats: { drawCalls: 0, triangles: 0 },
    };
    mark('preScene');
    input.drawScene(pass, sf);
    pass.end();
    mark('scene');
    this.chain.end(enc, f, { view, proj, eye: cam.pos, near, sunDir: sun, fogColor: input.fogColor, fogRange: input.fogRange, linear, time }, input.motion ?? [], this.ctx.getCurrentTexture());
    mark('post');
    this.chain.resolveTimestamps(enc, f);
    d.queue.submit([enc.finish()]);
    this.chain.submitted(f);
    mark('submit');
    this.frameNo++;
    return { drawCalls: sf.stats.drawCalls, triangles: sf.stats.triangles, shadowDrawCalls: shadowDraws, cpuMs: performance.now() - t0 };
  }
}

/**
 * The unjittered camera matrices FrameHost renders with: Hor+ field of view at the output's aspect, reversed-Z
 * projection. docs/RENDER-WORKER.md: the page computes the same matrices for nameplates and picking when the frame is
 * drawn in the render worker.
 */
export function cameraMatrices(cam: Camera, outW: number, outH: number, fovDeg: number, near = 10): { fovY: number; proj: Float32Array; view: Float32Array; viewProj: Float32Array } {
  const aspect = outW / outH;
  const fovY = horPlusFovY((fovDeg * Math.PI) / 180, aspect);
  const proj = perspectiveReversedLH(fovY, aspect, near);
  const view = viewLH(cam);
  return { fovY, proj, view, viewProj: mul4(proj, view) };
}
