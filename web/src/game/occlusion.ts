/**
 * Nameplate occlusion against the rendered world: after the frame, a compute pass reads the world's depth buffer
 * (depth32float, reversed Z) around each nameplate's anchor point and compares it with the anchor's own depth. A
 * plate whose anchor is behind the scene at every sampled pixel is occluded. The answer is copied to a mappable
 * buffer and read asynchronously, so plates use the result of a frame or two ago (at 60 fps, 16-33 ms).
 *
 * Why depth and not a nav/collision raycast: depth covers everything drawn (buildings, props, other avatars) with
 * one tiny dispatch, while the nav mesh has only floor polygons and wall edges, no props and no building heights.
 *
 *   const occ = new PlateOcclusion(device);
 *   // after renderer.render():
 *   occ.test(renderer.depthTexture, viewProj, [{ id, pos }, ...]);
 *   occ.occluded(id)   // latest answer (false until one arrives)
 */

export type V3 = [number, number, number];

const SHADER = /* wgsl */ `
struct P { x: f32, y: f32, depth: f32, pad: f32 };
@group(0) @binding(0) var depth: texture_depth_2d;
@group(0) @binding(1) var<storage, read> points: array<P>;
@group(0) @binding(2) var<storage, read_write> out: array<u32>;
@group(0) @binding(3) var<uniform> n: vec4u;

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x;
  if (i >= n.x) { return; }
  let p = points[i];
  let size = vec2i(textureDimensions(depth));
  var visible = 0u;
  // 3x3 pixels, 2 apart: a plate counts as visible if any of them shows the anchor in front of the scene.
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let q = clamp(vec2i(i32(p.x) + dx * 2, i32(p.y) + dy * 2), vec2i(0), size - 1);
      let scene = textureLoad(depth, q, 0);
      // reversed Z: larger is nearer. Visible unless the scene is nearer than the anchor (0.2% tolerance).
      if (scene <= p.depth * 1.002) { visible = 1u; }
    }
  }
  out[i] = visible;
}`;

/** What the page reads of the nameplate occlusion test (PlateOcclusion, or the render worker's answers). */
export interface PlateOcclusionApi {
  occluded(id: number): boolean;
  readonly last: { tested: number; occluded: number; at: number; ms: number };
}

export class PlateOcclusion implements PlateOcclusionApi {
  private pipeline: GPUComputePipeline;
  private uniform: GPUBuffer;
  private points?: GPUBuffer;
  private out?: GPUBuffer;
  private read?: GPUBuffer;
  private capacity = 0;
  private busy = false;
  private results = new Map<number, boolean>();
  /** Statistics of the last answer: plates tested, occluded, and when (performance.now()). */
  last = { tested: 0, occluded: 0, at: 0, ms: 0 };
  /** docs/RENDER-WORKER.md: bumped with each answer (the render worker sends the hidden ids when it changes). */
  version = 0;
  private bindCache?: { depth: GPUTexture; group: GPUBindGroup };

  constructor(private device: GPUDevice) {
    this.pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: SHADER }), entryPoint: 'main' } });
    this.uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  occluded(id: number): boolean { return this.results.get(id) === true; }

  /** The plates the last answer hid. */
  occludedIds(): number[] { const out: number[] = []; for (const [id, o] of this.results) if (o) out.push(id); return out; }

  private grow(n: number) {
    this.points?.destroy(); this.out?.destroy(); this.read?.destroy();
    this.capacity = Math.max(64, n);
    const d = this.device;
    this.points = d.createBuffer({ size: this.capacity * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.out = d.createBuffer({ size: this.capacity * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    this.read = d.createBuffer({ size: this.capacity * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.bindCache = undefined;
  }

  /**
   * Queue a test of these anchor points against the depth of the frame just rendered with `viewProj`. Skipped while
   * the previous answer is still being read back. Points behind the camera or off screen are left out (and keep no
   * answer: they're not shown anyway).
   */
  test(depth: GPUTexture | undefined, viewProj: Float32Array | null, anchors: { id: number; pos: V3 }[]): void {
    if (!depth || !viewProj || this.busy || !anchors.length) return;
    const W = depth.width, H = depth.height, m = viewProj;
    const ids: number[] = [];
    const data: number[] = [];
    for (const a of anchors) {
      const p = a.pos;
      const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
      const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
      const z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
      const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
      if (w <= 1) continue;
      const nx = x / w, ny = y / w;
      if (Math.abs(nx) > 1 || Math.abs(ny) > 1) continue;
      ids.push(a.id);
      data.push(((nx + 1) / 2) * W, ((1 - ny) / 2) * H, z / w, 0);
    }
    if (!ids.length) return;
    if (ids.length > this.capacity) this.grow(ids.length * 2);
    if (!this.points) this.grow(ids.length);
    const d = this.device;
    d.queue.writeBuffer(this.points!, 0, new Float32Array(data));
    d.queue.writeBuffer(this.uniform, 0, new Uint32Array([ids.length, 0, 0, 0]));
    if (!this.bindCache || this.bindCache.depth !== depth) {
      this.bindCache = { depth, group: d.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: depth.createView({ aspect: 'depth-only' }) },
        { binding: 1, resource: { buffer: this.points! } },
        { binding: 2, resource: { buffer: this.out! } },
        { binding: 3, resource: { buffer: this.uniform } },
      ] }) };
    }
    const enc = d.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindCache.group);
    pass.dispatchWorkgroups(Math.ceil(ids.length / 64));
    pass.end();
    enc.copyBufferToBuffer(this.out!, 0, this.read!, 0, ids.length * 4);
    d.queue.submit([enc.finish()]);
    this.busy = true;
    const read = this.read!, t0 = performance.now();
    read.mapAsync(GPUMapMode.READ, 0, ids.length * 4).then(() => {
      const v = new Uint32Array(read.getMappedRange(0, ids.length * 4));
      this.results.clear();
      let occ = 0;
      ids.forEach((id, i) => { const o = v[i] === 0; this.results.set(id, o); if (o) occ++; });
      read.unmap();
      this.last = { tested: ids.length, occluded: occ, at: performance.now(), ms: +(performance.now() - t0).toFixed(2) };
      this.version++;
    }).catch(() => {}).finally(() => { this.busy = false; });
  }
}
