/**
 * [lod] GPU culling (docs/PERF.md, draw-distance package step 1).
 *
 * - `HiZ` builds a min-depth pyramid (reversed Z: min = farthest) from the last frame's single-sample scene depth.
 * - `GpuCuller` holds one record per draw (a world batch): its world AABB and its indexed-draw arguments. Each frame a
 *   compute pass tests every record against this frame's frustum and, when the camera hasn't cut, against the pyramid
 *   projected with last frame's view-projection. It writes instanceCount 1 or 0 into an indirect-arguments buffer the
 *   render bundles draw from (drawIndexedIndirect), so the CPU never walks the batches.
 *
 * Occlusion uses last frame's depth, so a surface that becomes visible this frame can show a frame late. A camera cut
 * (a big move or turn) turns occlusion off for that frame (frustum only), so a teleport or a fast turn never shows holes.
 */

const WG = 64;

const PYRAMID_WGSL = (srcDepth: boolean) => /* wgsl */ `
@group(0) @binding(0) var src: ${srcDepth ? 'texture_depth_2d' : 'texture_2d<f32>'};
@group(0) @binding(1) var dst: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let dd = textureDimensions(dst);
  if (id.x >= dd.x || id.y >= dd.y) { return; }
  let sd = textureDimensions(src);
  // the source texels this one covers (2x2, or 3 along an odd edge): the farthest depth among them
  let x0 = (id.x * sd.x) / dd.x; let x1 = max(x0 + 1u, ((id.x + 1u) * sd.x + dd.x - 1u) / dd.x);
  let y0 = (id.y * sd.y) / dd.y; let y1 = max(y0 + 1u, ((id.y + 1u) * sd.y + dd.y - 1u) / dd.y);
  var m = 1.0;
  for (var y = y0; y < min(y1, sd.y); y++) {
    for (var x = x0; x < min(x1, sd.x); x++) {
      m = min(m, ${srcDepth ? 'textureLoad(src, vec2u(x, y), 0)' : 'textureLoad(src, vec2u(x, y), 0).r'});
    }
  }
  textureStore(dst, id.xy, vec4f(m, 0.0, 0.0, 0.0));
}`;

const CULL_WGSL = /* wgsl */ `
struct U {
  vp: mat4x4f,        // this frame (unjittered): frustum
  prev: mat4x4f,      // last frame: projects into the pyramid
  planes: array<vec4f, 5>,
  size: vec2f,        // pyramid level 0 in texels
  mips: u32,
  count: u32,
  occlusion: u32,
  pad0: u32, pad1: u32, pad2: u32,
};
struct Box { mn: vec4f, mx: vec4f }; // mn.w: 1 = live record
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> boxes: array<Box>;
@group(0) @binding(2) var<storage, read_write> args: array<u32>;
@group(0) @binding(3) var hiz: texture_2d<f32>;

fn inFrustum(mn: vec3f, mx: vec3f) -> bool {
  for (var i = 0; i < 5; i++) {
    let p = u.planes[i];
    let c = select(mn, mx, p.xyz >= vec3f(0.0));
    if (dot(p.xyz, c) + p.w < 0.0) { return false; }
  }
  return true;
}

fn occluded(mn: vec3f, mx: vec3f) -> bool {
  var lo = vec2f(1e9); var hi = vec2f(-1e9); var zNear = 0.0;
  for (var i = 0u; i < 8u; i++) {
    let c = vec3f(select(mn.x, mx.x, (i & 1u) != 0u), select(mn.y, mx.y, (i & 2u) != 0u), select(mn.z, mx.z, (i & 4u) != 0u));
    let h = u.prev * vec4f(c, 1.0);
    if (h.w <= 1e-3) { return false; }   // reaches behind last frame's camera: can't tell
    let n = h.xyz / h.w;
    let uv = vec2f(n.x * 0.5 + 0.5, 0.5 - n.y * 0.5);
    lo = min(lo, uv); hi = max(hi, uv);
    zNear = max(zNear, n.z);             // reversed Z: the box's nearest point
  }
  if (hi.x < 0.0 || hi.y < 0.0 || lo.x > 1.0 || lo.y > 1.0) { return false; } // off last frame's screen: no depth for it
  let a = clamp(lo, vec2f(0.0), vec2f(1.0)) * u.size;
  let b = clamp(hi, vec2f(0.0), vec2f(1.0)) * u.size;
  let ext = max(b.x - a.x, b.y - a.y);
  let level = min(u32(max(0.0, ceil(log2(max(ext, 1.0))))), u.mips - 1u);
  let dims = vec2i(textureDimensions(hiz, level));
  let s = f32(1u << level);
  let p0 = clamp(vec2i(floor(a / s)), vec2i(0), dims - 1);
  let p1 = clamp(vec2i(floor(b / s)), vec2i(0), dims - 1);
  let far = min(min(textureLoad(hiz, p0, level).r, textureLoad(hiz, vec2i(p1.x, p0.y), level).r),
                min(textureLoad(hiz, vec2i(p0.x, p1.y), level).r, textureLoad(hiz, p1, level).r));
  return zNear < far - 1e-5;
}

@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u.count) { return; }
  let b = boxes[i];
  var show = b.mn.w > 0.5 && inFrustum(b.mn.xyz, b.mx.xyz);
  if (show && u.occlusion != 0u) { show = !occluded(b.mn.xyz, b.mx.xyz); }
  args[i * 5u + 1u] = select(0u, 1u, show);
}`;

/** A min-depth pyramid (r32float, reversed Z) of a depth texture, level 0 at half its resolution. */
export class HiZ {
  texture: GPUTexture | null = null;
  private views: GPUTextureView[] = [];
  private groups: GPUBindGroup[] = [];
  private source: GPUTexture | null = null;
  private first: GPUComputePipeline;
  private down: GPUComputePipeline;
  size: [number, number] = [0, 0];

  constructor(private device: GPUDevice) {
    this.first = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: PYRAMID_WGSL(true) }), entryPoint: 'main' } });
    this.down = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: PYRAMID_WGSL(false) }), entryPoint: 'main' } });
  }

  get mips(): number { return this.views.length; }

  /** Encodes the pyramid of `depth` (its contents as of now in the encoder's order). */
  build(enc: GPUCommandEncoder, depth: GPUTexture): void {
    if (depth !== this.source) this.allocate(depth);
    const pass = enc.beginComputePass();
    let w = this.size[0], h = this.size[1];
    for (let i = 0; i < this.views.length; i++) {
      pass.setPipeline(i === 0 ? this.first : this.down);
      pass.setBindGroup(0, this.groups[i]);
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
      w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); // WebGPU's mip sizes
    }
    pass.end();
  }

  private allocate(depth: GPUTexture) {
    this.texture?.destroy();
    this.source = depth;
    const w = Math.max(1, Math.ceil(depth.width / 2)), h = Math.max(1, Math.ceil(depth.height / 2));
    const mips = Math.floor(Math.log2(Math.max(w, h))) + 1; // a full chain; each level max(1, size >> level)
    this.size = [w, h];
    this.texture = this.device.createTexture({ size: [w, h], format: 'r32float', mipLevelCount: mips,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING, label: 'hi-z' });
    this.views = Array.from({ length: mips }, (_, i) => this.texture!.createView({ baseMipLevel: i, mipLevelCount: 1 }));
    const depthView = depth.createView({ aspect: 'depth-only' });
    this.groups = this.views.map((v, i) => this.device.createBindGroup({
      layout: (i === 0 ? this.first : this.down).getBindGroupLayout(0),
      entries: [{ binding: 0, resource: i === 0 ? depthView : this.views[i - 1] }, { binding: 1, resource: v }],
    }));
  }

  dispose() { this.texture?.destroy(); this.texture = null; this.source = null; }
}

/** Per-draw culling records and the indirect arguments they write. */
export class GpuCuller {
  /** Indirect draw arguments, 5 u32 (20 bytes) per record: drawIndexedIndirect(args, slot * 20). */
  args!: GPUBuffer;
  private boxes!: GPUBuffer;
  private uniform: GPUBuffer;
  private pipe: GPUComputePipeline;
  private group: GPUBindGroup | null = null;
  private groupHiz: GPUTexture | null = null;
  private cpuBoxes = new Float32Array(0);
  private cpuArgs = new Uint32Array(0);
  private dirty = false;
  private free: [number, number][] = [];
  private top = 0;
  private capacity = 0;
  /** Changes whenever `args` is a new buffer (render bundles that draw from it record again). */
  generation = 0;
  readonly hiz: HiZ;
  readonly stats = { records: 0, occlusion: false, cuts: 0 };
  private dummy: GPUTexture;
  private retired: GPUBuffer[] = [];
  private dirtyLo = Infinity;
  private dirtyHi = 0;

  private touch(lo: number, hi: number) { this.dirty = true; this.dirtyLo = Math.min(this.dirtyLo, lo); this.dirtyHi = Math.max(this.dirtyHi, hi); }

  constructor(private device: GPUDevice) {
    this.pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: CULL_WGSL }), entryPoint: 'main' } });
    this.uniform = device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.hiz = new HiZ(device);
    this.dummy = device.createTexture({ size: [1, 1], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING });
    // room for a 4x draw distance from the start (~15k records at Mara): growing re-records every bundle that draws from it
    this.grow(32768);
  }

  /** Reserves `n` consecutive records; returns the first. */
  allocate(n: number): number {
    for (let i = 0; i < this.free.length; i++) {
      const [at, len] = this.free[i];
      if (len < n) continue;
      if (len === n) this.free.splice(i, 1); else this.free[i] = [at + n, len - n];
      this.stats.records += n;
      return at;
    }
    if (this.top + n > this.capacity) this.grow(Math.max(this.capacity * 2, this.top + n));
    const at = this.top;
    this.top += n;
    this.stats.records += n;
    return at;
  }

  /** One record: the draw's arguments and its world box (min, max). */
  set(slot: number, indexCount: number, firstIndex: number, baseVertex: number, min: ArrayLike<number>, max: ArrayLike<number>) {
    this.cpuBoxes.set([min[0], min[1], min[2], 1, max[0], max[1], max[2], 0], slot * 8);
    this.cpuArgs.set([indexCount, 1, firstIndex, baseVertex >>> 0, 0], slot * 5);
    this.touch(slot, slot + 1);
  }

  release(at: number, n: number) {
    for (let i = at; i < at + n; i++) { this.cpuBoxes[i * 8 + 3] = 0; this.cpuArgs[i * 5 + 1] = 0; }
    this.free.push([at, n]);
    this.stats.records -= n;
    this.touch(at, at + n);
  }

  /**
   * Encodes this frame's cull: the pyramid of last frame's depth (when given), then the test of every record.
   * `occlusion` false: frustum only (no depth yet, or the camera cut).
   */
  encode(enc: GPUCommandEncoder, o: { viewProj: Float32Array; prevViewProj: Float32Array | null; planes: Float32Array[]; depth?: GPUTexture; occlusion: boolean }) {
    for (const b of this.retired) b.destroy();
    this.retired = [];
    if (this.dirty) {
      // only the records changed since the last frame (a streaming world touches a few bundles at a time)
      const lo = this.dirtyLo, hi = Math.min(this.dirtyHi, this.top);
      if (hi > lo) {
        this.device.queue.writeBuffer(this.boxes, lo * 32, this.cpuBoxes, lo * 8, (hi - lo) * 8);
        this.device.queue.writeBuffer(this.args, lo * 20, this.cpuArgs, lo * 5, (hi - lo) * 5);
      }
      this.dirty = false; this.dirtyLo = Infinity; this.dirtyHi = 0;
    }
    const occ = o.occlusion && !!o.depth && !!o.prevViewProj;
    if (occ) this.hiz.build(enc, o.depth!);
    this.stats.occlusion = occ;
    const tex = this.hiz.texture ?? this.dummy;
    if (!this.group || this.groupHiz !== tex) {
      this.groupHiz = tex;
      this.group = this.device.createBindGroup({ layout: this.pipe.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: { buffer: this.boxes } },
        { binding: 2, resource: { buffer: this.args } }, { binding: 3, resource: tex.createView() },
      ] });
    }
    const u = new ArrayBuffer(256), f = new Float32Array(u), w = new Uint32Array(u);
    f.set(o.viewProj, 0);
    f.set(o.prevViewProj ?? o.viewProj, 16);
    for (let i = 0; i < 5; i++) f.set(o.planes[i] ?? [0, 0, 0, 1], 32 + i * 4);
    f[52] = this.hiz.size[0]; f[53] = this.hiz.size[1];
    w[54] = Math.max(1, this.hiz.mips); w[55] = this.top; w[56] = occ ? 1 : 0;
    this.device.queue.writeBuffer(this.uniform, 0, u);
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipe);
    pass.setBindGroup(0, this.group);
    pass.dispatchWorkgroups(Math.max(1, Math.ceil(this.top / WG)));
    pass.end();
  }

  private grow(n: number) {
    const boxes = new Float32Array(n * 8), args = new Uint32Array(n * 5);
    boxes.set(this.cpuBoxes); args.set(this.cpuArgs);
    this.cpuBoxes = boxes; this.cpuArgs = args;
    // the old buffers may be in this frame's bundles still: destroyed at the next encode, after this frame's submit
    if (this.boxes) this.retired.push(this.boxes, this.args);
    this.boxes = this.device.createBuffer({ size: n * 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'cull boxes' });
    this.args = this.device.createBuffer({ size: n * 20, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, label: 'cull args' });
    this.capacity = n;
    this.group = null;
    this.generation++;
    this.touch(0, this.top);
  }

  /** Debug / checks: how many live records the last cull showed (reads the arguments back). */
  async visibleCount(): Promise<{ live: number; visible: number }> {
    const n = this.top;
    const rb = this.device.createBuffer({ size: Math.max(20, n * 20), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.args, 0, rb, 0, Math.max(20, n * 20));
    this.device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(rb.getMappedRange().slice(0));
    rb.unmap(); rb.destroy();
    let live = 0, visible = 0;
    for (let i = 0; i < n; i++) { if (this.cpuBoxes[i * 8 + 3] > 0) { live++; if (a[i * 5 + 1]) visible++; } }
    return { live, visible, sample: Array.from(a.subarray(0, 15)), cpu: Array.from(this.cpuArgs.subarray(0, 15)) } as { live: number; visible: number };
  }

  dispose() { this.boxes.destroy(); this.args.destroy(); this.uniform.destroy(); this.hiz.dispose(); this.dummy.destroy(); }
}
