/**
 * The contract between scene drawing (world, sky, characters, markers) and the post-processing chain.
 *
 * 1. Scene targets. The scene pass renders into targets the chain provides, not the canvas:
 *      colour  SCENE_FORMAT (rgba16float, HDR) — use `scene.format` (=== renderer.colorFormat) for pipelines
 *      depth   DEPTH_FORMAT (depth32float, reversed Z: clear 0, compare greater)
 *      samples `scene.sampleCount` (4 with MSAA, else 1) — pipelines set multisample: { count: scene.sampleCount }
 *    The chain resolves MSAA, then runs motion, SSAO, TAA, bloom, tonemap, FXAA, upscale and sharpening.
 *
 * 2. Jitter. With TAA the projection carries a sub-pixel offset each frame (jitter.ts). The renderer applies it;
 *    drawables just use the viewProj they are given. For screen-space work that must not jitter (nameplates) use
 *    renderer.lastViewProj, which is unjittered.
 *
 * 3. Motion vectors. Static geometry needs nothing: camera motion is reconstructed from depth. Anything that moves
 *    (characters, animated props) implements drawMotion(ctx) and draws again into the motion pass:
 *      - pipeline layout [ctx.layout, ...own groups], vertex shader includes MOTION_WGSL(0),
 *      - output clip position with mf.viewProj (jittered, matches the depth buffer) and pass
 *        curClip = mf.curViewProj * worldNow and prevClip = mf.prevViewProj * worldPrev (both unjittered) to the
 *        fragment shader, which returns motionVector(curClip, prevClip) to one MOTION_FORMAT target,
 *      - depthStencil MOTION_DEPTH_STATE (read-only depth, compare greater-equal: only visible surfaces write).
 *    Skinned meshes need their previous bone palette and model matrix for worldPrev (see skinned.ts).
 *
 * 4. Shadows: drawShadow(ctx) — see shadows.ts. Receiving shadows and the HDR lighting curve: features.ts.
 */
import type { FrameFeatures } from './features';

export const SCENE_FORMAT: GPUTextureFormat = 'rgba16float';
export const MOTION_FORMAT: GPUTextureFormat = 'rg16float';
export const DEPTH_FORMAT: GPUTextureFormat = 'depth32float';

/**
 * What the scene pass looks like on this page, set once by the Renderer when it is created. Modules that build
 * pipelines for the scene pass (characters, markers) read it, so they need no extra wiring.
 */
export const scene: { format: GPUTextureFormat; sampleCount: number; features: FrameFeatures | null } = {
  format: SCENE_FORMAT, sampleCount: 1, features: null,
};

/** Sample count for a pipeline that targets `format`: the scene's when it is the scene format, else 1. */
export function sampleCountFor(format: GPUTextureFormat): number {
  return format === scene.format ? scene.sampleCount : 1;
}

export const MOTION_DEPTH_STATE: GPUDepthStencilState = { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'greater-equal' };

/** Group-`g` declarations for motion pipelines. */
export function MOTION_WGSL(g = 0): string {
  return /* wgsl */ `
struct MotionFrame { viewProj: mat4x4f, curViewProj: mat4x4f, prevViewProj: mat4x4f };
@group(${g}) @binding(0) var<uniform> mf: MotionFrame;
/** Screen-space motion (uv now - uv before) from unjittered clip positions. */
fn motionVector(curClip: vec4f, prevClip: vec4f) -> vec4f {
  let c = curClip.xy / curClip.w;
  let p = prevClip.xy / max(prevClip.w, 1e-6);
  return vec4f((c - p) * vec2f(0.5, -0.5), 0.0, 1.0);
}
/** Nudge towards the camera so the re-rasterised surface passes the read-only depth test (reversed Z). */
fn motionClip(clip: vec4f) -> vec4f { return vec4f(clip.xy, clip.z * 1.0002, clip.w); }
`;
}

export interface MotionContext {
  pass: GPURenderPassEncoder;
  /** Bind at group 0 of motion pipelines (MotionFrame). */
  group: GPUBindGroup;
  layout: GPUBindGroupLayout;
  /** Jittered (as rasterised), unjittered current and unjittered previous view-projections. */
  viewProj: Float32Array;
  curViewProj: Float32Array;
  prevViewProj: Float32Array;
  eye: readonly number[];
}

export interface MotionDrawable { drawMotion(ctx: MotionContext): void }
