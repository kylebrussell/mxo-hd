import { Character, CharacterTransform } from '../character/character';
import type { CharacterModel, CharacterPiece } from '../character/library';
import { aabbVisible, frustumPlanes } from './math';
import { parseTxa } from '../formats/txa';
// [render] HDR scene targets, features (shadows, colour space), motion vectors, shadow casting
import { MOTION_DEPTH_STATE, MOTION_FORMAT, MOTION_WGSL, scene, sampleCountFor, type MotionContext } from './post/contract';
import { FrameFeatures, featuresWgsl } from './post/features';
import { SHADOW_DEPTH_STATE, SHADOW_FORMAT, type ShadowContext } from './post/shadows';

/**
 * GPU-skinned, textured characters. Owns its pipelines and draws into a render pass it is given, so it can sit
 * next to the world renderer:
 *
 *   const characters = new CharacterRenderer(device, format);
 *   const c = characters.add(model, { position, yaw });   // a Character (animation player + locomotion)
 *   c.setSpeed(unitsPerSecond); c.play('Stand_Emote_Wave');
 *   characters.update(dt);                                 // advance animations, upload bone palettes
 *   characters.draw(pass, viewProj, eye);                  // inside the caller's pass (depth32float, reversed Z)
 *
 * Skinning: one storage buffer of mat4 per character (the rig palette), 4 influences per vertex.
 *
 * [render] With the world renderer's HDR scene format (renderer.colorFormat), it is a full Drawable:
 * `renderer.drawables.add(characters)` also gives it motion vectors for TAA (drawMotion, using the previous
 * frame's palette and model matrix), sun shadow casting (drawShadow), the shared shadows / colour space / enhanced
 * shading (post/features.ts) and the scene's MSAA sample count. With any other format (chars.html) it draws as before.
 */
const SHADER = /* wgsl */ `
struct Frame { viewProj: mat4x4f, eye: vec4f, sun: vec4f, ambient: vec4f };
struct Inst { model: mat4x4f };
struct Mat { tint: vec4f, flags: vec4u };   // flags: colorMod, decal, decalUV2, alphaTest|fullbright<<1
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var samp: sampler;
@group(1) @binding(0) var<uniform> inst: Inst;
@group(1) @binding(1) var<storage, read> bones: array<mat4x4f>;
@group(2) @binding(0) var<uniform> mat: Mat;
@group(2) @binding(1) var baseTex: texture_2d<f32>;
@group(2) @binding(2) var maskTex: texture_2d<f32>;
@group(2) @binding(3) var decalTex: texture_2d<f32>;
${featuresWgsl(3)}

struct VIn {
  @location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) uv: vec2f, @location(3) uv2: vec2f,
  @location(4) weights: vec4f, @location(5) joints: vec4u,
};
struct VOut { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) uv: vec2f, @location(2) uv2: vec2f, @location(3) wpos: vec3f };

@vertex fn vs(v: VIn) -> VOut {
  let skin = bones[v.joints.x] * v.weights.x + bones[v.joints.y] * v.weights.y
           + bones[v.joints.z] * v.weights.z + bones[v.joints.w] * v.weights.w;
  let world = inst.model * skin * vec4f(v.pos, 1.0);
  var o: VOut;
  o.pos = frame.viewProj * world;
  o.n = (inst.model * skin * vec4f(v.nrm, 0.0)).xyz;
  o.uv = v.uv;
  o.uv2 = v.uv2;
  o.wpos = world.xyz;
  return o;
}

fn shade(i: VOut) -> vec4f {
  let b = mipBias();
  var c = textureSampleBias(baseTex, samp, i.uv, b);
  let m = textureSampleBias(maskTex, samp, i.uv, b).r;
  let duv = select(i.uv, i.uv2, mat.flags.z != 0u);
  let dc = textureSampleBias(decalTex, samp, duv, b);
  if (mat.flags.x != 0u) {
    c = vec4f(mix(c.rgb, c.rgb * toScene(mat.tint.rgb), m), c.a);
  }
  if (mat.flags.y != 0u) {
    c = vec4f(mix(c.rgb, dc.rgb, dc.a), c.a);
  }
  if ((mat.flags.w & 2u) != 0u) { return vec4f(c.rgb * feat.light.z, c.a); }
  let n = normalize(i.n);
  let toEye = normalize(frame.eye.xyz - i.wpos);
  let L = normalize(frame.sun.xyz);
  let ndl = dot(n, L);
  let sky = frame.ambient.z * (n.y * 0.5 + 0.5);
  if (feat.light.w < 0.5) {
    // the original's model: ambient + direct + sky
    let light = lightTerm(vec3f(frame.ambient.x + sky), vec3f(frame.ambient.y * max(ndl, 0.0)), 1.0);
    return vec4f(c.rgb * light, c.a);
  }
  // enhanced: wrapped diffuse with sun shadows, a Blinn-Phong highlight, a soft sky rim
  var sh = 1.0;
  if (ndl > -0.2) { sh = shadowFactor(i.wpos, n); }
  let wrap = max((ndl + 0.35) / 1.35, 0.0);
  let light = lightTerm(vec3f(frame.ambient.x + sky), vec3f(frame.ambient.y * wrap), sh);
  let h = normalize(L + toEye);
  let spec = pow(max(dot(n, h), 0.0), 28.0) * feat.sun.w * sh * max(ndl, 0.0);
  let rim = pow(1.0 - max(dot(n, toEye), 0.0), 3.0) * 0.18 * (n.y * 0.5 + 0.5);
  let lum = dot(c.rgb, vec3f(0.3, 0.6, 0.1));
  return vec4f(c.rgb * light + toScene(vec3f(spec * (0.35 + lum) + rim * lum)), c.a);
}

@fragment fn fsOpaque(i: VOut) -> @location(0) vec4f {
  let c = shade(i);
  if ((mat.flags.w & 1u) != 0u && c.a < 0.5) { discard; }
  return vec4f(c.rgb, 1.0);
}
@fragment fn fsBlend(i: VOut) -> @location(0) vec4f {
  let c = shade(i);
  if (c.a < 0.02) { discard; }
  return c;
}`;

/** Skinning with the current and the previous frame's palette / model matrix. */
const SKIN_COMMON = /* wgsl */ `
struct Inst { model: mat4x4f };
@group(1) @binding(0) var<uniform> inst: Inst;
@group(1) @binding(1) var<storage, read> bones: array<mat4x4f>;
@group(1) @binding(2) var<uniform> prevInst: Inst;
@group(1) @binding(3) var<storage, read> prevBones: array<mat4x4f>;
struct VIn {
  @location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) uv: vec2f, @location(3) uv2: vec2f,
  @location(4) weights: vec4f, @location(5) joints: vec4u,
};
fn skinned(v: VIn) -> vec4f {
  let s = bones[v.joints.x] * v.weights.x + bones[v.joints.y] * v.weights.y + bones[v.joints.z] * v.weights.z + bones[v.joints.w] * v.weights.w;
  return inst.model * s * vec4f(v.pos, 1.0);
}
fn skinnedPrev(v: VIn) -> vec4f {
  let s = prevBones[v.joints.x] * v.weights.x + prevBones[v.joints.y] * v.weights.y + prevBones[v.joints.z] * v.weights.z + prevBones[v.joints.w] * v.weights.w;
  return prevInst.model * s * vec4f(v.pos, 1.0);
}`;
const MOTION_SHADER = MOTION_WGSL(0) + SKIN_COMMON + /* wgsl */ `
struct MOut { @builtin(position) pos: vec4f, @location(0) cur: vec4f, @location(1) prev: vec4f };
@vertex fn vs(v: VIn) -> MOut {
  let w = skinned(v);
  var o: MOut;
  o.pos = motionClip(mf.viewProj * w);
  o.cur = mf.curViewProj * w;
  o.prev = mf.prevViewProj * skinnedPrev(v);
  return o;
}
@fragment fn fs(i: MOut) -> @location(0) vec4f { return motionVector(i.cur, i.prev); }`;
const CASTER_SHADER = /* wgsl */ `
struct C { lightViewProj: mat4x4f };
@group(0) @binding(0) var<uniform> c: C;
` + SKIN_COMMON + /* wgsl */ `
@vertex fn vs(v: VIn) -> @builtin(position) vec4f { return c.lightViewProj * skinned(v); }
@fragment fn fs() {}`;

const STRIDE = 64; // pos 12, normal 12, uv 8, uv2 8, weights 16, joints u16x4 8

interface TexViews { gamma: GPUTextureView; linear: GPUTextureView; tex?: GPUTexture; bytes?: number }
/** A piece's indices are `count` from `first` in its model's shared index buffer (uint32, model-wide vertex numbers). */
interface GpuPiece { piece: CharacterPiece; first: number; mu: GPUBuffer; count: number; group: GPUBindGroup; linearGroup: GPUBindGroup; blend: boolean; twoSided: boolean }
/**
 * docs/PERF.md: one vertex and one index buffer per model, the opaque pieces first: the shadow and motion passes draw
 * them in one call (`solid` indices from 0), the main pass per piece for its material, without rebinding buffers.
 */
interface GpuModel { model: CharacterModel; pieces: GpuPiece[]; refs: number; vbuf: GPUBuffer; ibuf: GPUBuffer; solid: number }

/**
 * docs/PERF.md frame round 3: every instance's pose (model matrix and bone palette, current and previous) lives in one
 * GPU buffer with a CPU mirror. Uploads write the mirror; flush() sends the changed span in one writeBuffer, instead
 * of four writeBuffer calls per animated character every frame. Slots are aligned to the device's buffer-offset
 * alignment and bound with offsets. When it fills up, a buffer twice the size replaces it (`version` changes, and
 * the instances' bind groups are rebuilt); the old one is dropped, not destroyed, since this frame's commands may
 * still use it.
 */
export class PoseArena {
  buffer: GPUBuffer;
  data: Float32Array;
  /** Bumped when the buffer is replaced: bind groups made against an older version must be rebuilt. */
  version = 0;
  readonly align: number;
  private top = 0;
  private free = new Map<number, number[]>();
  private lo = Infinity;
  private hi = 0;
  /** writeBuffer calls made (tests and docs/PERF.md). */
  writes = 0;

  constructor(private device: GPUDevice, bytes = 64 * 1024) {
    const l = device.limits as GPUSupportedLimits | undefined;
    this.align = Math.max(256, l?.minUniformBufferOffsetAlignment ?? 256, l?.minStorageBufferOffsetAlignment ?? 256);
    this.buffer = this.make(bytes);
    this.data = new Float32Array(bytes / 4);
  }

  private make(bytes: number): GPUBuffer {
    return this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }

  /** Round up to the slot alignment. */
  up(n: number): number { return Math.ceil(n / this.align) * this.align; }

  /** A slot of `size` bytes (a multiple of align); its byte offset. */
  alloc(size: number): number {
    const reuse = this.free.get(size)?.pop();
    if (reuse !== undefined) return reuse;
    if (this.top + size > this.data.byteLength) this.grow(Math.max(this.data.byteLength * 2, this.top + size));
    const off = this.top;
    this.top += size;
    return off;
  }

  release(off: number, size: number): void {
    let l = this.free.get(size);
    if (!l) this.free.set(size, (l = []));
    l.push(off);
  }

  private grow(bytes: number): void {
    const n = this.up(bytes);
    const data = new Float32Array(n / 4);
    data.set(this.data);
    this.data = data;
    const old = this.buffer;
    this.buffer = this.make(n);
    if (typeof this.device.queue?.onSubmittedWorkDone === 'function') {
      void this.device.queue.onSubmittedWorkDone().then(() => old.destroy?.(), () => {});
    } else {
      old.destroy?.();
    }
    this.version++;
    this.lo = 0; this.hi = this.top;
  }

  /** Copy floats into the mirror at a byte offset; flush() sends them. */
  write(byteOffset: number, src: ArrayLike<number>): void {
    this.data.set(src, byteOffset / 4);
    if (byteOffset < this.lo) this.lo = byteOffset;
    const end = byteOffset + src.length * 4;
    if (end > this.hi) this.hi = end;
  }

  /** One writeBuffer of everything written since the last flush (call before the GPU reads it; cheap when clean). */
  flush(): void {
    if (this.hi <= this.lo) return;
    this.device.queue.writeBuffer(this.buffer, this.lo, this.data.buffer, this.data.byteOffset + this.lo, this.hi - this.lo);
    this.writes++;
    this.lo = Infinity; this.hi = 0;
  }
}

/** A character's slot in the arena: byte offsets of its current and previous matrix and palette. */
interface PoseSlot { off: number; size: number; boneBytes: number; mat: number; bones: number; prevMat: number; prevBones: number }
interface GpuInstance {
  character: Character; gpu: GpuModel; matrix: Float32Array;
  /** Its pose slot in the renderer's arena, and the bind group over it (rebuilt when the arena's version changes). */
  slot: PoseSlot; group: GPUBindGroup; groupVersion: number;
  /** previous frame's model matrix and palette (motion vectors) */
  prevMatrix: Float32Array; prevPalette: Float32Array;
  lastPalette: Float32Array | null; uploaded: boolean;
  /** The player's poseVersion at the last upload (docs/PERF.md frame round 2). */
  lastPose?: number;
  /** Outside the view in this frame's draw() (docs/PERF.md); the motion pass skips it too. */
  culled?: boolean;
  /** The previous-pose buffers equal the current ones (no motion) since the last upload. */
  prevSynced?: boolean;
}

export interface CharacterRendererOptions {
  depthFormat?: GPUTextureFormat;
  /** 'greater' for the world renderer's reversed Z. */
  depthCompare?: GPUCompareFunction;
  /** BC1-3 to RGBA8 decoder (e.g. MxoWasm.decodeBC) when the device lacks texture-compression-bc. */
  decodeBC?: (format: 1 | 2 | 3, data: Uint8Array, width: number, height: number) => Uint8Array;
  /** Front-face winding of the source meshes (D3D: clockwise). */
  frontFace?: GPUFrontFace;
  cullBackFaces?: boolean;
  /** MSAA sample count of the target pass (default: the scene's for the scene format, see post/contract.ts). */
  sampleCount?: number;
  /**
   * docs/PERF.md frame round 3: models that never move once placed (props). Each shadow cascade replays a render bundle
   * of every instance, recorded again only when instances come or go; no per-instance culling or encoding per frame.
   * Off-screen instances cast too (they can shadow what is on screen).
   */
  staticShadows?: boolean;
}

export class CharacterRenderer {
  readonly characters: Character[] = [];
  private instances = new Map<Character, GpuInstance>();
  private models = new Map<CharacterModel, GpuModel>();
  private textures = new Map<number, TexViews>();
  private pipes: { opaque: GPURenderPipeline; opaque2: GPURenderPipeline; blend: GPURenderPipeline };
  private motionPipe?: GPURenderPipeline;
  private casterPipe?: GPURenderPipeline;
  /** Shared scene features (shadows, colour space) or a private default when drawing outside the post chain. */
  private features: FrameFeatures;
  private ownFeatures: boolean;
  private frameBuf: GPUBuffer;
  private frameGroup: GPUBindGroup;
  private bgl1: GPUBindGroupLayout;
  private bgl2: GPUBindGroupLayout;
  private white: TexViews;
  private black: TexViews;
  private clear: TexViews;
  private bc: boolean;
  /** Every instance's pose in one buffer (docs/PERF.md frame round 3). */
  readonly arena: PoseArena;
  /** Bumped when an instance is added or removed (static shadow bundles are recorded again). */
  private instancesVersion = 0;
  private shadowBundles: ({ bundle: GPURenderBundle; key: string; group: GPUBindGroup; draws: number; triangles: number } | undefined)[] = [];
  /** Shadow bundles recorded (tests and docs/PERF.md). */
  shadowBundlesRecorded = 0;
  gpuBytes = 0;
  sun: [number, number, number] = [0.4, 0.8, -0.3];
  /** ambient, direct, sky terms of the simple lighting model */
  lighting: [number, number, number] = [0.42, 0.5, 0.18];

  constructor(readonly device: GPUDevice, format: GPUTextureFormat, private o: CharacterRendererOptions = {}) {
    const d = device;
    this.bc = d.features.has('texture-compression-bc');
    this.arena = new PoseArena(d);
    const module = d.createShaderModule({ code: SHADER });
    const bgl0 = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ] });
    this.bgl1 = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: {} },
      { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ] });
    this.bgl2 = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} },
    ] });
    this.ownFeatures = !(format === scene.format && scene.features);
    this.features = this.ownFeatures ? new FrameFeatures(d) : scene.features!;
    const sampleCount = o.sampleCount ?? sampleCountFor(format);
    const layout = d.createPipelineLayout({ bindGroupLayouts: [bgl0, this.bgl1, this.bgl2, this.features.layout] });
    const vertex: GPUVertexState = { module, entryPoint: 'vs', buffers: [{ arrayStride: STRIDE, attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'float32x2' },
      { shaderLocation: 3, offset: 32, format: 'float32x2' },
      { shaderLocation: 4, offset: 40, format: 'float32x4' },
      { shaderLocation: 5, offset: 56, format: 'uint16x4' },
    ] }] };
    const depthFormat = o.depthFormat ?? 'depth32float';
    const depthCompare = o.depthCompare ?? 'greater';
    const frontFace = o.frontFace ?? 'cw';
    const mk = (fs: string, cull: GPUCullMode, blend: boolean) => d.createRenderPipeline({
      layout, vertex,
      fragment: { module, entryPoint: fs, targets: [{ format, ...(blend ? { blend: {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } } } : {}) }] },
      primitive: { topology: 'triangle-list', cullMode: cull, frontFace },
      depthStencil: { format: depthFormat, depthWriteEnabled: !blend, depthCompare },
      multisample: { count: sampleCount },
    });
    const cull: GPUCullMode = o.cullBackFaces ? 'back' : 'none';
    this.pipes = { opaque: mk('fsOpaque', cull, false), opaque2: mk('fsOpaque', 'none', false), blend: mk('fsBlend', 'none', true) };
    if (!this.ownFeatures) {
      const mm = d.createShaderModule({ code: MOTION_SHADER });
      this.motionPipe = d.createRenderPipeline({
        layout: d.createPipelineLayout({ bindGroupLayouts: [motionLayout(d), this.bgl1] }),
        vertex: { ...vertex, module: mm }, fragment: { module: mm, entryPoint: 'fs', targets: [{ format: MOTION_FORMAT }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' }, depthStencil: MOTION_DEPTH_STATE,
      });
      const cm = d.createShaderModule({ code: CASTER_SHADER });
      this.casterPipe = d.createRenderPipeline({
        layout: d.createPipelineLayout({ bindGroupLayouts: [this.features.shadows.casterLayout, this.bgl1] }),
        vertex: { ...vertex, module: cm }, fragment: { module: cm, entryPoint: 'fs', targets: [] },
        primitive: { topology: 'triangle-list', cullMode: 'none' }, depthStencil: SHADOW_DEPTH_STATE,
      });
    }
    this.frameBuf = d.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const samp = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 16 });
    this.frameGroup = d.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: this.frameBuf } }, { binding: 1, resource: samp }] });
    const solid = (rgba: number[]): TexViews => {
      const t = d.createTexture({ size: [1, 1], format: 'rgba8unorm', viewFormats: ['rgba8unorm-srgb'], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      d.queue.writeTexture({ texture: t }, new Uint8Array(rgba), { bytesPerRow: 4 }, [1, 1]);
      return { gamma: t.createView(), linear: t.createView({ format: 'rgba8unorm-srgb' }) };
    };
    this.white = solid([200, 200, 200, 255]); this.black = solid([0, 0, 0, 255]); this.clear = solid([0, 0, 0, 0]);
  }

  /** Add a character for a model (or an existing Character). Animations start once its clips load. */
  add(model: CharacterModel | Character, t: CharacterTransform = {}): Character {
    const character = model instanceof Character ? model : new Character(model, t);
    if (model instanceof Character) character.setTransform(t);
    const gpu = this.modelGpu(character.model);
    gpu.refs++;
    const a = this.arena;
    const boneBytes = Math.max(64, character.model.rig.bones.length * 64);
    const half = a.up(64) + a.up(boneBytes);
    const size = half * 2;
    const off = a.alloc(size);
    const slot: PoseSlot = { off, size, boneBytes, mat: off, bones: off + a.up(64), prevMat: off + half, prevBones: off + half + a.up(64) };
    const inst: GpuInstance = {
      character, gpu, slot, group: this.slotGroup(slot), groupVersion: a.version, matrix: new Float32Array(16),
      prevMatrix: new Float32Array(16), prevPalette: new Float32Array(0), lastPalette: null, uploaded: false,
    };
    this.instances.set(character, inst);
    this.instancesVersion++;
    this.characters.push(character);
    this.upload(inst);
    return character;
  }

  remove(c: Character): void {
    const inst = this.instances.get(c);
    if (!inst) return;
    this.arena.release(inst.slot.off, inst.slot.size);
    this.instances.delete(c);
    this.instancesVersion++;
    this.characters.splice(this.characters.indexOf(c), 1);
    if (--inst.gpu.refs === 0) {
      for (const p of inst.gpu.pieces) p.mu.destroy();
      inst.gpu.vbuf.destroy(); inst.gpu.ibuf.destroy(); this.gpuBytes -= inst.gpu.vbuf.size + inst.gpu.ibuf.size;
      this.models.delete(inst.gpu.model);
    }
  }

  /**
   * Destroys the textures no model on the GPU uses any more (a world change: the old district's NPC looks). Returns
   * how many went. Models still drawn keep theirs; a model uploaded again later re-uploads its textures.
   */
  pruneTextures(): number {
    const used = new Set<number>();
    for (const g of this.models.values()) for (const rid of g.model.textures.keys()) used.add(rid);
    let n = 0;
    for (const [rid, v] of this.textures) {
      if (used.has(rid) || !v.tex) continue;
      v.tex.destroy();
      this.textures.delete(rid);
      n++;
    }
    return n;
  }

  private scratch = new Float32Array(16);
  /** A caster's box, reused for every instance and cascade (no two arrays per test). */
  private boxMin = [0, 0, 0];
  private boxMax = [0, 0, 0];

  /** The bind group over a pose slot: matrix and palette, current and previous, at their offsets in the arena. */
  private slotGroup(s: PoseSlot): GPUBindGroup {
    const b = this.arena.buffer;
    return this.device.createBindGroup({ layout: this.bgl1, entries: [
      { binding: 0, resource: { buffer: b, offset: s.mat, size: 64 } }, { binding: 1, resource: { buffer: b, offset: s.bones, size: s.boneBytes } },
      { binding: 2, resource: { buffer: b, offset: s.prevMat, size: 64 } }, { binding: 3, resource: { buffer: b, offset: s.prevBones, size: s.boneBytes } },
    ] });
  }
  private groupOf(inst: GpuInstance): GPUBindGroup {
    if (inst.groupVersion !== this.arena.version) { inst.group = this.slotGroup(inst.slot); inst.groupVersion = this.arena.version; }
    return inst.group;
  }

  /** Advance every character's animation by dt seconds and upload palettes. */
  update(dt: number): void {
    for (const inst of this.instances.values()) { inst.character.update(dt); this.upload(inst); }
  }

  private upload(inst: GpuInstance): void {
    const pal = inst.character.player.palette;
    // docs/PERF.md: a character whose pose and placement didn't change this frame (animation LOD, standing NPCs) keeps
    // its buffers: no writes. drawMotion then syncs the previous pose once (prevSynced) so it shows no motion.
    const pose = inst.character.player.poseVersion;
    if (inst.lastPalette && inst.lastPalette.length === pal.length) {
      const m = inst.character.matrix(this.scratch);
      // the pose version says whether the palette can have changed; only then compare it
      if (same(m, inst.matrix) && (pose === inst.lastPose || same(pal, inst.lastPalette))) { inst.lastPose = pose; return; }
    }
    inst.lastPose = pose;
    inst.prevSynced = false;
    // What was current becomes previous (motion vectors); the very first upload has no motion.
    if (!inst.lastPalette || inst.lastPalette.length !== pal.length) {
      inst.lastPalette = new Float32Array(pal);
      inst.prevPalette = new Float32Array(pal);
      inst.character.matrix(inst.matrix);
      inst.prevMatrix.set(inst.matrix);
    } else {
      inst.prevPalette.set(inst.lastPalette);
      inst.prevMatrix.set(inst.matrix);
      inst.character.matrix(inst.matrix);
      inst.lastPalette.set(pal);
    }
    const a = this.arena, s = inst.slot;
    a.write(s.prevMat, inst.prevMatrix);
    a.write(s.prevBones, inst.prevPalette);
    a.write(s.mat, inst.matrix);
    a.write(s.bones, pal);
    inst.uploaded = true;
  }

  /** Motion vectors for the TAA pass (Drawable.drawMotion; post/contract.ts). */
  drawMotion(ctx: MotionContext): void {
    if (!this.motionPipe) return;
    const { pass } = ctx;
    pass.setPipeline(this.motionPipe);
    pass.setBindGroup(0, ctx.group);
    for (const inst of this.instances.values()) {
      if (!inst.uploaded && inst.lastPalette && !inst.prevSynced) {
        // not animated since the last frame: no motion (written once, until the next upload)
        inst.prevMatrix.set(inst.matrix); inst.prevPalette.set(inst.lastPalette);
        this.arena.write(inst.slot.prevMat, inst.prevMatrix); this.arena.write(inst.slot.prevBones, inst.prevPalette);
        inst.prevSynced = true;
      }
      inst.uploaded = false;
      if (!inst.character.visible || inst.culled) continue;
      if (!inst.gpu.solid) continue;
      pass.setBindGroup(1, this.groupOf(inst));
      pass.setVertexBuffer(0, inst.gpu.vbuf);
      pass.setIndexBuffer(inst.gpu.ibuf, 'uint32');
      pass.drawIndexed(inst.gpu.solid);
    }
    this.arena.flush(); // the previous poses synced above
  }

  /** Sun shadow casting (Drawable.drawShadow; post/shadows.ts). */
  drawShadow(ctx: ShadowContext): void {
    this.arena.flush();
    if (!this.casterPipe) return;
    if (this.o.staticShadows) { this.drawStaticShadow(ctx); return; }
    const { pass } = ctx;
    pass.setPipeline(this.casterPipe);
    pass.setBindGroup(0, ctx.group);
    for (const inst of this.instances.values()) {
      if (!inst.character.visible) continue;
      const p0 = inst.character.position, lo = this.boxMin, hi = this.boxMax;
      lo[0] = p0[0] - 150; lo[1] = p0[1] - 50; lo[2] = p0[2] - 150; hi[0] = p0[0] + 150; hi[1] = p0[1] + 250; hi[2] = p0[2] + 150;
      if (!ctx.visible(lo, hi)) continue;
      if (!inst.gpu.solid) continue;
      pass.setBindGroup(1, this.groupOf(inst));
      pass.setVertexBuffer(0, inst.gpu.vbuf);
      pass.setIndexBuffer(inst.gpu.ibuf, 'uint32');
      pass.drawIndexed(inst.gpu.solid);
      ctx.stats.drawCalls++; ctx.stats.triangles += inst.gpu.solid / 3;
    }
  }

  /** Static models' shadows: one bundle per cascade, recorded when the instances, the arena or the cascade's group change. */
  private drawStaticShadow(ctx: ShadowContext): void {
    const key = this.instancesVersion + ':' + this.arena.version;
    let b = this.shadowBundles[ctx.cascade];
    if (!b || b.key !== key || b.group !== ctx.group) {
      const enc = this.device.createRenderBundleEncoder({ colorFormats: [], depthStencilFormat: SHADOW_FORMAT, sampleCount: 1 });
      enc.setPipeline(this.casterPipe!);
      enc.setBindGroup(0, ctx.group);
      let draws = 0, triangles = 0;
      for (const inst of this.instances.values()) {
        if (!inst.gpu.solid) continue;
        enc.setBindGroup(1, this.groupOf(inst));
        enc.setVertexBuffer(0, inst.gpu.vbuf);
        enc.setIndexBuffer(inst.gpu.ibuf, 'uint32');
        enc.drawIndexed(inst.gpu.solid);
        draws++; triangles += inst.gpu.solid / 3;
      }
      b = { bundle: enc.finish(), key, group: ctx.group, draws, triangles };
      this.shadowBundles[ctx.cascade] = b;
      this.shadowBundlesRecorded++;
    }
    ctx.pass.executeBundles([b.bundle]);
    ctx.stats.drawCalls += b.draws; ctx.stats.triangles += b.triangles;
  }

  /** Draw all visible characters into the caller's pass. viewProj is column-major (src/render/math.ts). */
  draw(pass: GPURenderPassEncoder, viewProj: Float32Array, eye: ArrayLike<number> = [0, 0, 0]): { drawCalls: number; triangles: number } {
    this.arena.flush();
    const u = new Float32Array(28);
    u.set(viewProj, 0);
    u.set([eye[0], eye[1], eye[2], 1], 16);
    // in the world: the scene's sun (shadows come from it too)
    const sd = this.ownFeatures ? this.sun : this.features.values.sunDir;
    u.set([sd[0], sd[1], sd[2], 0], 20);
    u.set([...this.lighting, 0], 24);
    this.device.queue.writeBuffer(this.frameBuf, 0, u);
    if (this.ownFeatures) this.features.write({ ...this.features.values, eye, sunDir: this.sun, linear: false, enhancedCharacters: false });
    const linear = this.features.values.linear;
    let draws = 0, tris = 0;
    pass.setBindGroup(0, this.frameGroup);
    pass.setBindGroup(3, this.features.group);
    // docs/PERF.md: characters outside the view are not drawn (nor in the motion pass that follows); shadows cull per cascade.
    const planes = frustumPlanes(viewProj);
    for (const inst of this.instances.values()) {
      const p0 = inst.character.position;
      inst.culled = !aabbVisible(planes, [p0[0] - 150, p0[1] - 50, p0[2] - 150], [p0[0] + 150, p0[1] + 250, p0[2] + 150]);
    }
    for (const phase of ['opaque', 'blend'] as const) {
      let bound: GPURenderPipeline | undefined;
      for (const inst of this.instances.values()) {
        if (!inst.character.visible || inst.culled) continue;
        pass.setBindGroup(1, this.groupOf(inst));
        let buffers = false;
        for (const p of inst.gpu.pieces) {
          if ((phase === 'blend') !== p.blend) continue;
          const pipe = p.blend ? this.pipes.blend : p.twoSided ? this.pipes.opaque2 : this.pipes.opaque;
          if (pipe !== bound) { pass.setPipeline(pipe); bound = pipe; }
          pass.setBindGroup(2, linear ? p.linearGroup : p.group);
          if (!buffers) { pass.setVertexBuffer(0, inst.gpu.vbuf); pass.setIndexBuffer(inst.gpu.ibuf, 'uint32'); buffers = true; }
          pass.drawIndexed(p.count, 1, p.first);
          draws++; tris += p.count / 3;
        }
      }
    }
    return { drawCalls: draws, triangles: tris };
  }

  private modelGpu(model: CharacterModel): GpuModel {
    let g = this.models.get(model);
    if (g) return g;
    const d = this.device;
    for (const [rid, bytes] of model.textures) this.texture(rid, bytes);
    // Opaque pieces first, so their indices are one range from 0 (the shadow and motion passes' single draw).
    const order = [...model.pieces].sort((a, b) => Number(a.material.traits.alphaBlend) - Number(b.material.traits.alphaBlend));
    let vertices = 0, indexCount = 0;
    for (const p of order) { vertices += p.lod.vertexCount; indexCount += p.lod.indices.length; }
    const buf = new ArrayBuffer(Math.max(STRIDE, vertices * STRIDE));
    const f = new Float32Array(buf), u = new Uint16Array(buf);
    const all = new Uint32Array(Math.max(1, indexCount));
    let base = 0, first = 0, solid = 0;
    const pieces: GpuPiece[] = order.map((piece) => {
      const l = piece.lod;
      for (let v = 0; v < l.vertexCount; v++) {
        const o = ((base + v) * STRIDE) / 4;
        f.set(l.positions.subarray(v * 3, v * 3 + 3), o);
        f.set(l.normals.subarray(v * 3, v * 3 + 3), o + 3);
        f.set(l.uvs.subarray(v * 2, v * 2 + 2), o + 6);
        f.set(l.uvs2.subarray(v * 2, v * 2 + 2), o + 8);
        f.set(l.weights.subarray(v * 4, v * 4 + 4), o + 10);
        u.set(piece.joints.subarray(v * 4, v * 4 + 4), ((base + v) * STRIDE + 56) / 2);
      }
      const start = first;
      for (let i = 0; i < l.indices.length; i++) all[first + i] = l.indices[i] + base;
      first += l.indices.length; base += l.vertexCount;
      if (!piece.material.traits.alphaBlend) solid = first;
      const m = piece.material;
      const tr = m.traits;
      const mu = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const mb = new ArrayBuffer(32);
      new Float32Array(mb, 0, 4).set([...m.tint, 1]);
      new Uint32Array(mb, 16, 4).set([(tr.colorMod || m.token === '0000') && m.cmap ? 1 : 0, tr.decal && m.decal ? 1 : 0, tr.decalUV2 ? 1 : 0, (tr.alphaTest ? 1 : 0) | (tr.fullbright ? 2 : 0)]);
      d.queue.writeBuffer(mu, 0, mb);
      const views = (k: 'gamma' | 'linear') => d.createBindGroup({ layout: this.bgl2, entries: [
        { binding: 0, resource: { buffer: mu } },
        { binding: 1, resource: ((m.base && this.textures.get(m.base)) || this.white)[k] },
        // the colour-mod mask is data, never sRGB-decoded
        { binding: 2, resource: ((m.cmap && this.textures.get(m.cmap)) || this.black).gamma },
        { binding: 3, resource: ((m.decal && this.textures.get(m.decal)) || this.clear)[k] },
      ] });
      return { piece, first: start, mu, count: l.indices.length, group: views('gamma'), linearGroup: views('linear'), blend: tr.alphaBlend, twoSided: tr.twoSided };
    });
    const vbuf = d.createBuffer({ size: buf.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(vbuf, 0, buf);
    const ibuf = d.createBuffer({ size: all.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(ibuf, 0, all);
    this.gpuBytes += vbuf.size + ibuf.size;
    g = { model, pieces, refs: 0, vbuf, ibuf, solid };
    this.models.set(model, g);
    return g;
  }

  private texture(rid: number, bytes: Uint8Array): TexViews | undefined {
    const have = this.textures.get(rid);
    if (have) return have;
    let t;
    try { t = parseTxa(bytes); } catch { return undefined; }
    const d = this.device;
    const bcFmt = ({ bc1: 'bc1-rgba-unorm', bc2: 'bc2-rgba-unorm', bc3: 'bc3-rgba-unorm' } as Record<string, GPUTextureFormat>)[t.format];
    let tex: GPUTexture;
    let fmt: GPUTextureFormat;
    if (bcFmt && this.bc && t.width % 4 === 0 && t.height % 4 === 0) {
      fmt = bcFmt;
      tex = d.createTexture({ size: [t.width, t.height], format: bcFmt, viewFormats: [(bcFmt + '-srgb') as GPUTextureFormat], mipLevelCount: t.mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      const bb = t.format === 'bc1' ? 8 : 16;
      t.mips.forEach((m, level) => {
        const bw = Math.ceil(m.width / 4), bh = Math.ceil(m.height / 4);
        d.queue.writeTexture({ texture: tex, mipLevel: level }, t.data.subarray(m.offset, m.offset + m.size), { bytesPerRow: bw * bb, rowsPerImage: bh }, [bw * 4, bh * 4]);
        this.gpuBytes += m.size;
      });
    } else if (t.format === 'bgra8' || (bcFmt && this.o.decodeBC)) {
      fmt = t.format === 'bgra8' ? 'bgra8unorm' : 'rgba8unorm';
      tex = d.createTexture({ size: [t.width, t.height], format: fmt, viewFormats: [(fmt + '-srgb') as GPUTextureFormat], mipLevelCount: t.mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      t.mips.forEach((m, level) => {
        const src = t.data.subarray(m.offset, m.offset + m.size);
        const px = t.format === 'bgra8' ? src : this.o.decodeBC!(({ bc1: 1, bc2: 2, bc3: 3 } as const)[t.format as 'bc1'], src, m.width, m.height);
        d.queue.writeTexture({ texture: tex, mipLevel: level }, px, { bytesPerRow: m.width * 4 }, [m.width, m.height]);
        this.gpuBytes += m.width * m.height * 4;
      });
    } else return undefined;
    const views: TexViews = { gamma: tex.createView({ format: fmt }), linear: tex.createView({ format: (fmt + '-srgb') as GPUTextureFormat }), tex, bytes: tex.width * tex.height * 4 };
    this.textures.set(rid, views);
    return views;
  }
}

let sharedMotionLayout: { d: GPUDevice; l: GPUBindGroupLayout } | undefined;
/** Same shape as PostChain.motionLayout (one uniform at binding 0), so the chain's motion group binds to it. */
function motionLayout(d: GPUDevice): GPUBindGroupLayout {
  if (sharedMotionLayout?.d !== d) sharedMotionLayout = { d, l: d.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] }) };
  return sharedMotionLayout.l;
}

/** Element-wise equality of two float arrays of the same length. */
function same(a: Float32Array, b: Float32Array): boolean {
  for (let i = a.length - 1; i >= 0; i--) if (a[i] !== b[i]) return false;
  return true;
}
