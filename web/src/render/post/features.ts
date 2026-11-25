/**
 * The "render features" bind group shared by every scene shader that wants the modern features: shadows, the
 * lighting curve (classic gamma-space vs linear HDR), mip bias for upscaling, and the enhanced-shading switches.
 *
 *   layout:  binding 0 uniform Features, binding 1 texture_depth_2d_array shadow map, binding 2 sampler_comparison
 *   WGSL:    featuresWgsl(group) declares them at the given group index plus helper functions:
 *              shadowFactor(worldPos, normal) -> f32       1 = lit, 0 = in shadow (already strength-scaled)
 *              lightTerm(ambient, sun, shadow) -> vec3f   the original's light factor, as linear radiance scale
 *              fogMix(colour, fogColour, t) -> vec3f      the original's fog blend in the active colour space
 *              toScene(c) -> vec3f                        a constant colour authored in sRGB -> scene space
 *              mipBias() -> f32                           LOD bias for textureSampleBias (negative when upscaling)
 *              isLinear() -> bool                         scene targets hold linear light (HDR mode)
 *
 * Colour spaces: with HDR off (Classic) the scene renders exactly like the original's D3D9 fixed-function path,
 * in gamma space (unorm texture views, light multiplied in, fog and blending on encoded values). With HDR on,
 * textures are sampled through their -srgb views (correct filtering and blending in linear light), the light
 * factor is converted to linear (pow 2.2, so mid-tones match the original) with headroom for the sun, and the
 * post chain tonemaps and encodes.
 */
import { ShadowMaps } from './shadows';

export const FEATURES_BYTES = 64 * 4 + 16 * 8;

/** Declarations at `group`, bindings base..base+2 (the world's frame group uses group 0, base 3). */
export function featuresWgsl(group: number, base = 0): string {
  return /* wgsl */ `
struct Features {
  shadowMat: array<mat4x4f, 4>,
  splits: vec4f,    // view depth where each cascade ends
  texel: vec4f,     // world size of a shadow texel per cascade
  shadow: vec4f,    // cascade count, strength, normal offset (texels), 1 / map size
  camFwd: vec4f,    // camera forward (world); w = mip bias
  eye: vec4f,       // camera position; w = 1 when the scene is linear (HDR), 0 classic gamma space
  light: vec4f,     // sun scale, ambient scale, emissive boost, enhanced characters (0/1)
  sun: vec4f,       // direction towards the sun (world); w = specular strength
  misc: vec4f,      // frame index, time (s), shadow fade fraction, -
};
@group(${group}) @binding(${base}) var<uniform> feat: Features;
@group(${group}) @binding(${base + 1}) var shadowMap: texture_depth_2d_array;
@group(${group}) @binding(${base + 2}) var shadowSamp: sampler_comparison;

fn isLinear() -> bool { return feat.eye.w > 0.5; }
fn mipBias() -> f32 { return feat.camFwd.w; }
fn toScene(c: vec3f) -> vec3f { return select(c, pow(max(c, vec3f(0.0)), vec3f(2.2)), isLinear()); }
fn lightTerm(ambient: vec3f, sun: vec3f, shadow: f32) -> vec3f {
  if (!isLinear()) { return ambient + sun * shadow; }
  return pow(max(ambient * feat.light.y + sun * (feat.light.x * shadow), vec3f(0.0)), vec3f(2.2));
}
fn fogMix(c: vec3f, fogColour: vec3f, t: f32) -> vec3f { return mix(c, toScene(fogColour), t); }
/** HDR only: lift the brightest parts of unlit / additive surfaces (lamps, neon, windows) above 1 for bloom. */
fn emissive(c: vec3f) -> vec3f {
  if (!isLinear()) { return c; }
  let l = max(c.r, max(c.g, c.b));
  return c * (1.0 + (feat.light.z - 1.0) * smoothstep(0.35, 0.9, l));
}
fn shadowFactor(wp: vec3f, n: vec3f) -> f32 {
  let count = u32(feat.shadow.x);
  if (count == 0u) { return 1.0; }
  let vd = dot(wp - feat.eye.xyz, feat.camFwd.xyz);
  var ci = 0u;
  for (; ci < count; ci++) { if (vd < feat.splits[ci]) { break; } }
  if (ci >= count) { return 1.0; }
  let L = feat.sun.xyz;
  let nn = select(-n, n, dot(n, L) >= 0.0);
  let b = feat.texel[ci] * feat.shadow.z;
  let p = wp + nn * b + L * b;
  let s = feat.shadowMat[ci] * vec4f(p, 1.0);
  let uv = s.xy * vec2f(0.5, -0.5) + 0.5;
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || s.z >= 1.0) { return 1.0; }
  let t = feat.shadow.w;
  var sum = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      sum += textureSampleCompareLevel(shadowMap, shadowSamp, uv + vec2f(f32(x), f32(y)) * t, ci, s.z);
    }
  }
  var lit = sum / 9.0;
  if (ci == count - 1u) {
    let end = feat.splits[ci];
    lit = mix(lit, 1.0, clamp((vd - end * (1.0 - feat.misc.z)) / (end * feat.misc.z), 0.0, 1.0));
  }
  return mix(1.0, lit, feat.shadow.y);
}
`;
}

export interface FeatureValues {
  eye: ArrayLike<number>;
  forward: ArrayLike<number>;
  sunDir: ArrayLike<number>;
  linear: boolean;
  mipBias: number;
  sunScale: number;
  ambientScale: number;
  emissiveBoost: number;
  enhancedCharacters: boolean;
  shadowStrength: number;
  specular: number;
  frame: number;
  time: number;
}

/** Owns the features uniform + shadow maps and the bind group over them. Fetch `group` every frame. */
export class FrameFeatures {
  readonly layout: GPUBindGroupLayout;
  readonly shadows: ShadowMaps;
  private uniform: GPUBuffer;
  private cmpSampler: GPUSampler;
  private _group?: GPUBindGroup;
  private groupVersion = -1;
  readonly data = new Float32Array(FEATURES_BYTES / 4);
  /** The last values written (shaders on the CPU side, e.g. markers, can mirror them). */
  values: FeatureValues = {
    eye: [0, 0, 0], forward: [0, 0, 1], sunDir: [0.4, 0.8, 0.3], linear: false, mipBias: 0, sunScale: 1, ambientScale: 1,
    emissiveBoost: 1, enhancedCharacters: false, shadowStrength: 0.65, specular: 0.25, frame: 0, time: 0,
  };

  constructor(private device: GPUDevice) {
    this.layout = device.createBindGroupLayout({ entries: FrameFeatures.layoutEntries(0) });
    this.uniform = device.createBuffer({ size: FEATURES_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.cmpSampler = device.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.shadows = new ShadowMaps(device);
    this.write(this.values);
  }

  /** Layout entries for embedding the features in another bind group layout at bindings base..base+2. */
  static layoutEntries(base: number): GPUBindGroupLayoutEntry[] {
    return [
      { binding: base, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
      { binding: base + 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
      { binding: base + 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
    ];
  }
  /** Matching bind group entries (rebuild your group when `version` changes). */
  groupEntries(base: number): GPUBindGroupEntry[] {
    return [
      { binding: base, resource: { buffer: this.uniform } },
      { binding: base + 1, resource: this.shadows.arrayView },
      { binding: base + 2, resource: this.cmpSampler },
    ];
  }
  /** Changes when the shadow map is reallocated. */
  get version(): number { return this.shadows.version; }

  get group(): GPUBindGroup {
    if (!this._group || this.groupVersion !== this.shadows.version) {
      this._group = this.device.createBindGroup({ layout: this.layout, entries: this.groupEntries(0) });
      this.groupVersion = this.shadows.version;
    }
    return this._group;
  }

  /** Write the uniform; shadow cascades come from this.shadows (call shadows.update first). */
  write(v: FeatureValues): void {
    this.values = v;
    const d = this.data;
    d.fill(0);
    const cs = this.shadows.cascades;
    cs.forEach((c, i) => { d.set(c.viewProj, i * 16); d[64 + i] = c.split; d[68 + i] = c.texel; });
    const cfg = this.shadows.config;
    d.set([cs.length, v.shadowStrength, 1.5, cfg ? 1 / cfg.size : 1], 72);
    d.set([v.forward[0], v.forward[1], v.forward[2], v.mipBias], 76);
    d.set([v.eye[0], v.eye[1], v.eye[2], v.linear ? 1 : 0], 80);
    d.set([v.sunScale, v.ambientScale, v.emissiveBoost, v.enhancedCharacters ? 1 : 0], 84);
    const l = Math.hypot(v.sunDir[0], v.sunDir[1], v.sunDir[2]) || 1;
    d.set([v.sunDir[0] / l, v.sunDir[1] / l, v.sunDir[2] / l, v.specular], 88);
    d.set([v.frame, v.time, 0.15, 0], 92);
    this.device.queue.writeBuffer(this.uniform, 0, d);
  }
}
