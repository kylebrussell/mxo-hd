import { Character, CharacterTransform } from '../character/character';
import type { CharacterModel, CharacterPiece } from '../character/library';
import { parseTxa } from '../formats/txa';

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
  var c = textureSample(baseTex, samp, i.uv);
  if (mat.flags.x != 0u) {
    let m = textureSample(maskTex, samp, i.uv).r;
    c = vec4f(mix(c.rgb, c.rgb * mat.tint.rgb, m), c.a);
  }
  if (mat.flags.y != 0u) {
    let duv = select(i.uv, i.uv2, mat.flags.z != 0u);
    let d = textureSample(decalTex, samp, duv);
    c = vec4f(mix(c.rgb, d.rgb, d.a), c.a);
  }
  var light = 1.0;
  if ((mat.flags.w & 2u) == 0u) {
    let n = normalize(i.n);
    light = frame.ambient.x + frame.ambient.y * max(dot(n, normalize(frame.sun.xyz)), 0.0) + frame.ambient.z * (n.y * 0.5 + 0.5);
  }
  return vec4f(c.rgb * light, c.a);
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

const STRIDE = 64; // pos 12, normal 12, uv 8, uv2 8, weights 16, joints u16x4 8

interface GpuPiece { piece: CharacterPiece; vbuf: GPUBuffer; ibuf: GPUBuffer; count: number; group: GPUBindGroup; blend: boolean; twoSided: boolean }
interface GpuModel { model: CharacterModel; pieces: GpuPiece[]; refs: number }
interface GpuInstance { character: Character; gpu: GpuModel; uniform: GPUBuffer; bones: GPUBuffer; group: GPUBindGroup; matrix: Float32Array }

export interface CharacterRendererOptions {
  depthFormat?: GPUTextureFormat;
  /** 'greater' for the world renderer's reversed Z. */
  depthCompare?: GPUCompareFunction;
  /** BC1-3 to RGBA8 decoder (e.g. MxoWasm.decodeBC) when the device lacks texture-compression-bc. */
  decodeBC?: (format: 1 | 2 | 3, data: Uint8Array, width: number, height: number) => Uint8Array;
  /** Front-face winding of the source meshes (D3D: clockwise). */
  frontFace?: GPUFrontFace;
  cullBackFaces?: boolean;
}

export class CharacterRenderer {
  readonly characters: Character[] = [];
  private instances = new Map<Character, GpuInstance>();
  private models = new Map<CharacterModel, GpuModel>();
  private textures = new Map<number, GPUTextureView>();
  private pipes: { opaque: GPURenderPipeline; opaque2: GPURenderPipeline; blend: GPURenderPipeline };
  private frameBuf: GPUBuffer;
  private frameGroup: GPUBindGroup;
  private bgl1: GPUBindGroupLayout;
  private bgl2: GPUBindGroupLayout;
  private white: GPUTextureView;
  private black: GPUTextureView;
  private clear: GPUTextureView;
  private bc: boolean;
  gpuBytes = 0;
  sun: [number, number, number] = [0.4, 0.8, -0.3];
  /** ambient, direct, sky terms of the simple lighting model */
  lighting: [number, number, number] = [0.42, 0.5, 0.18];

  constructor(readonly device: GPUDevice, format: GPUTextureFormat, private o: CharacterRendererOptions = {}) {
    const d = device;
    this.bc = d.features.has('texture-compression-bc');
    const module = d.createShaderModule({ code: SHADER });
    const bgl0 = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ] });
    this.bgl1 = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ] });
    this.bgl2 = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} },
    ] });
    const layout = d.createPipelineLayout({ bindGroupLayouts: [bgl0, this.bgl1, this.bgl2] });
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
    });
    const cull: GPUCullMode = o.cullBackFaces ? 'back' : 'none';
    this.pipes = { opaque: mk('fsOpaque', cull, false), opaque2: mk('fsOpaque', 'none', false), blend: mk('fsBlend', 'none', true) };
    this.frameBuf = d.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const samp = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 4 });
    this.frameGroup = d.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: this.frameBuf } }, { binding: 1, resource: samp }] });
    const solid = (rgba: number[]) => {
      const t = d.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      d.queue.writeTexture({ texture: t }, new Uint8Array(rgba), { bytesPerRow: 4 }, [1, 1]);
      return t.createView();
    };
    this.white = solid([200, 200, 200, 255]); this.black = solid([0, 0, 0, 255]); this.clear = solid([0, 0, 0, 0]);
  }

  /** Add a character for a model (or an existing Character). Animations start once its clips load. */
  add(model: CharacterModel | Character, t: CharacterTransform = {}): Character {
    const character = model instanceof Character ? model : new Character(model, t);
    if (model instanceof Character) character.setTransform(t);
    const gpu = this.modelGpu(character.model);
    gpu.refs++;
    const d = this.device;
    const uniform = d.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const bones = d.createBuffer({ size: Math.max(64, character.model.rig.bones.length * 64), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const group = d.createBindGroup({ layout: this.bgl1, entries: [{ binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: { buffer: bones } }] });
    this.instances.set(character, { character, gpu, uniform, bones, group, matrix: new Float32Array(16) });
    this.characters.push(character);
    this.upload(this.instances.get(character)!);
    return character;
  }

  remove(c: Character): void {
    const inst = this.instances.get(c);
    if (!inst) return;
    inst.uniform.destroy(); inst.bones.destroy();
    this.instances.delete(c);
    this.characters.splice(this.characters.indexOf(c), 1);
    if (--inst.gpu.refs === 0) {
      for (const p of inst.gpu.pieces) { p.vbuf.destroy(); p.ibuf.destroy(); this.gpuBytes -= p.vbuf.size + p.ibuf.size; }
      this.models.delete(inst.gpu.model);
    }
  }

  /** Advance every character's animation by dt seconds and upload palettes. */
  update(dt: number): void {
    for (const inst of this.instances.values()) { inst.character.update(dt); this.upload(inst); }
  }

  private upload(inst: GpuInstance): void {
    const q = this.device.queue;
    q.writeBuffer(inst.uniform, 0, inst.character.matrix(inst.matrix));
    q.writeBuffer(inst.bones, 0, inst.character.player.palette);
  }

  /** Draw all visible characters into the caller's pass. viewProj is column-major (src/render/math.ts). */
  draw(pass: GPURenderPassEncoder, viewProj: Float32Array, eye: ArrayLike<number> = [0, 0, 0]): { drawCalls: number; triangles: number } {
    const u = new Float32Array(28);
    u.set(viewProj, 0);
    u.set([eye[0], eye[1], eye[2], 1], 16);
    u.set([...this.sun, 0], 20);
    u.set([...this.lighting, 0], 24);
    this.device.queue.writeBuffer(this.frameBuf, 0, u);
    let draws = 0, tris = 0;
    pass.setBindGroup(0, this.frameGroup);
    for (const phase of ['opaque', 'blend'] as const) {
      let bound: GPURenderPipeline | undefined;
      for (const inst of this.instances.values()) {
        if (!inst.character.visible) continue;
        pass.setBindGroup(1, inst.group);
        for (const p of inst.gpu.pieces) {
          if ((phase === 'blend') !== p.blend) continue;
          const pipe = p.blend ? this.pipes.blend : p.twoSided ? this.pipes.opaque2 : this.pipes.opaque;
          if (pipe !== bound) { pass.setPipeline(pipe); bound = pipe; }
          pass.setBindGroup(2, p.group);
          pass.setVertexBuffer(0, p.vbuf);
          pass.setIndexBuffer(p.ibuf, 'uint16');
          pass.drawIndexed(p.count);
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
    const pieces: GpuPiece[] = model.pieces.map((piece) => {
      const l = piece.lod;
      const buf = new ArrayBuffer(l.vertexCount * STRIDE);
      const f = new Float32Array(buf), u = new Uint16Array(buf);
      for (let v = 0; v < l.vertexCount; v++) {
        const o = (v * STRIDE) / 4;
        f.set(l.positions.subarray(v * 3, v * 3 + 3), o);
        f.set(l.normals.subarray(v * 3, v * 3 + 3), o + 3);
        f.set(l.uvs.subarray(v * 2, v * 2 + 2), o + 6);
        f.set(l.uvs2.subarray(v * 2, v * 2 + 2), o + 8);
        f.set(l.weights.subarray(v * 4, v * 4 + 4), o + 10);
        u.set(piece.joints.subarray(v * 4, v * 4 + 4), (v * STRIDE + 56) / 2);
      }
      const vbuf = d.createBuffer({ size: buf.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(vbuf, 0, buf);
      const idx = new Uint16Array((l.indices.length + 1) & ~1);
      idx.set(l.indices);
      const ibuf = d.createBuffer({ size: Math.max(4, idx.byteLength), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(ibuf, 0, idx);
      this.gpuBytes += vbuf.size + ibuf.size;
      const m = piece.material;
      const tr = m.traits;
      const mu = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const mb = new ArrayBuffer(32);
      new Float32Array(mb, 0, 4).set([...m.tint, 1]);
      new Uint32Array(mb, 16, 4).set([(tr.colorMod || m.token === '0000') && m.cmap ? 1 : 0, tr.decal && m.decal ? 1 : 0, tr.decalUV2 ? 1 : 0, (tr.alphaTest ? 1 : 0) | (tr.fullbright ? 2 : 0)]);
      d.queue.writeBuffer(mu, 0, mb);
      const group = d.createBindGroup({ layout: this.bgl2, entries: [
        { binding: 0, resource: { buffer: mu } },
        { binding: 1, resource: (m.base && this.textures.get(m.base)) || this.white },
        { binding: 2, resource: (m.cmap && this.textures.get(m.cmap)) || this.black },
        { binding: 3, resource: (m.decal && this.textures.get(m.decal)) || this.clear },
      ] });
      return { piece, vbuf, ibuf, count: l.indices.length, group, blend: tr.alphaBlend, twoSided: tr.twoSided };
    });
    g = { model, pieces, refs: 0 };
    this.models.set(model, g);
    return g;
  }

  private texture(rid: number, bytes: Uint8Array): GPUTextureView | undefined {
    const have = this.textures.get(rid);
    if (have) return have;
    let t;
    try { t = parseTxa(bytes); } catch { return undefined; }
    const d = this.device;
    const bcFmt = ({ bc1: 'bc1-rgba-unorm', bc2: 'bc2-rgba-unorm', bc3: 'bc3-rgba-unorm' } as Record<string, GPUTextureFormat>)[t.format];
    let tex: GPUTexture;
    if (bcFmt && this.bc && t.width % 4 === 0 && t.height % 4 === 0) {
      tex = d.createTexture({ size: [t.width, t.height], format: bcFmt, mipLevelCount: t.mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      const bb = t.format === 'bc1' ? 8 : 16;
      t.mips.forEach((m, level) => {
        const bw = Math.ceil(m.width / 4), bh = Math.ceil(m.height / 4);
        d.queue.writeTexture({ texture: tex, mipLevel: level }, t.data.subarray(m.offset, m.offset + m.size), { bytesPerRow: bw * bb, rowsPerImage: bh }, [bw * 4, bh * 4]);
        this.gpuBytes += m.size;
      });
    } else if (t.format === 'bgra8' || (bcFmt && this.o.decodeBC)) {
      const fmt: GPUTextureFormat = t.format === 'bgra8' ? 'bgra8unorm' : 'rgba8unorm';
      tex = d.createTexture({ size: [t.width, t.height], format: fmt, mipLevelCount: t.mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      t.mips.forEach((m, level) => {
        const src = t.data.subarray(m.offset, m.offset + m.size);
        const px = t.format === 'bgra8' ? src : this.o.decodeBC!(({ bc1: 1, bc2: 2, bc3: 3 } as const)[t.format as 'bc1'], src, m.width, m.height);
        d.queue.writeTexture({ texture: tex, mipLevel: level }, px, { bytesPerRow: m.width * 4 }, [m.width, m.height]);
        this.gpuBytes += m.width * m.height * 4;
      });
    } else return undefined;
    const view = tex.createView();
    this.textures.set(rid, view);
    return view;
  }
}
