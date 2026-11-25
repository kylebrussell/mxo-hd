/**
 * Placeholder bodies for entities until Stage 3's avatars are wired in: an octagonal column (feet to head) with a
 * nose showing the heading, one instanced draw in the world pass, depth-tested against the world.
 *
 * The API is what a character renderer needs, so avatars can replace it behind the same calls:
 *   add(id, style)            an entity appears (style: player / npc / object / self, optional colour)
 *   update(id, transform)     where it stands: server position (95 above the floor) and yaw in radians
 *   remove(id)                it's gone (view delete)
 * plus Drawable.draw(frame), called by the Renderer inside its pass (renderer.drawables / addDrawable).
 */
import type { Drawable, FrameContext } from './renderer';
import { DEPTH_FORMAT, sampleCountFor, scene } from './post/contract';

export type V3 = [number, number, number];
export type MarkerKind = 'player' | 'npc' | 'object' | 'self';
export interface MarkerStyle { kind: MarkerKind; color?: [number, number, number] }
export interface EntityTransform { pos: V3; yaw: number }

/** The server's positions stand this far above the floor (NavMesh.Locate). */
const ABOVE_FLOOR = 95;

export const MARKER_COLORS: Record<MarkerKind, [number, number, number]> = {
  player: [0.25, 0.75, 1.0],
  npc: [1.0, 0.55, 0.2],
  object: [0.75, 0.75, 0.35],
  self: [0.35, 1.0, 0.45],
};
const SIZE: Record<MarkerKind, [number, number]> = { player: [32, 180], npc: [32, 180], object: [25, 60], self: [32, 180] };

const SHADER = /* wgsl */ `
struct U { viewProj: mat4x4f, eye: vec4f };
@group(0) @binding(0) var<uniform> u: U;
struct VOut { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) c: vec3f };
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f,
              @location(2) at: vec4f,      // feet x y z, yaw
              @location(3) size: vec2f,    // radius, height
              @location(4) color: vec3f) -> VOut {
  let s = sin(at.w); let c = cos(at.w);
  // local +z is forward: yaw 0 faces +Z, increasing towards +X (the camera's convention)
  let lp = vec3f(p.x * size.x, p.y * size.y, p.z * size.x);
  let wp = vec3f(lp.x * c + lp.z * s, lp.y, lp.z * c - lp.x * s) + at.xyz;
  var o: VOut;
  o.pos = u.viewProj * vec4f(wp, 1.0);
  o.n = vec3f(n.x * c + n.z * s, n.y, n.z * c - n.x * s);
  o.c = color;
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let l = 0.55 + 0.45 * max(dot(normalize(i.n), normalize(vec3f(0.4, 0.8, 0.3))), 0.0);
  let c = i.c * l;
  // eye.w = 1: the scene is linear light (HDR settings), so decode the sRGB-authored colour
  return vec4f(select(c, pow(c, vec3f(2.2)), u.eye.w > 0.5), 1.0);
}`;

/** Unit column: octagon radius 1, y 0..1, plus a nose wedge at the front (local +z). Non-indexed triangles. */
function columnMesh(): Float32Array {
  const v: number[] = [];
  const push = (p: number[], n: number[]) => v.push(p[0], p[1], p[2], n[0], n[1], n[2]);
  const N = 8;
  for (let i = 0; i < N; i++) {
    const a0 = (i / N) * Math.PI * 2, a1 = ((i + 1) / N) * Math.PI * 2, am = (a0 + a1) / 2;
    const p0 = [Math.sin(a0), Math.cos(a0)], p1 = [Math.sin(a1), Math.cos(a1)], n = [Math.sin(am), 0, Math.cos(am)];
    // side
    push([p0[0], 0, p0[1]], n); push([p1[0], 0, p1[1]], n); push([p1[0], 1, p1[1]], n);
    push([p0[0], 0, p0[1]], n); push([p1[0], 1, p1[1]], n); push([p0[0], 1, p0[1]], n);
    // top cap
    push([0, 1, 0], [0, 1, 0]); push([p1[0], 1, p1[1]], [0, 1, 0]); push([p0[0], 1, p0[1]], [0, 1, 0]);
  }
  // nose: a wedge at eye height pointing forward
  const y0 = 0.72, y1 = 0.86, f = 1.9, w = 0.45;
  const tip = [0, (y0 + y1) / 2, f], l0 = [-w, y0, 0.8], r0 = [w, y0, 0.8], l1 = [-w, y1, 0.8], r1 = [w, y1, 0.8];
  const tri = (a: number[], b: number[], c: number[]) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], t = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * t[2] - u[2] * t[1], u[2] * t[0] - u[0] * t[2], u[0] * t[1] - u[1] * t[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    for (const p of [a, b, c]) push(p, [n[0] / l, n[1] / l, n[2] / l]);
  };
  tri(l1, r1, tip); tri(r0, l0, tip); tri(l0, l1, tip); tri(r1, r0, tip);
  return new Float32Array(v);
}

const INSTANCE_FLOATS = 12; // at(4) size(2) pad(2) color(3) pad(1)

export class MarkerRenderer implements Drawable {
  private pipeline: GPURenderPipeline;
  private uniform: GPUBuffer;
  private group: GPUBindGroup;
  private mesh: GPUBuffer;
  private vertexCount: number;
  private instances: GPUBuffer;
  private capacity = 0;
  private items = new Map<number, { style: MarkerStyle; t: EntityTransform | null }>();
  private dirty = true;
  private count = 0;
  /** Hidden ids (e.g. the own body in first person). */
  readonly hidden = new Set<number>();

  constructor(private device: GPUDevice, format: GPUTextureFormat) {
    const module = device.createShaderModule({ code: SHADER });
    const bgl = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
    this.pipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
      vertex: {
        module, entryPoint: 'vs', buffers: [
          { arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] },
          { arrayStride: INSTANCE_FLOATS * 4, stepMode: 'instance', attributes: [
            { shaderLocation: 2, offset: 0, format: 'float32x4' },
            { shaderLocation: 3, offset: 16, format: 'float32x2' },
            { shaderLocation: 4, offset: 32, format: 'float32x3' },
          ] },
        ],
      },
      fragment: { module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' },
      multisample: { count: sampleCountFor(format) },
    });
    this.uniform = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.group = device.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: { buffer: this.uniform } }] });
    const mesh = columnMesh();
    this.vertexCount = mesh.length / 6;
    this.mesh = device.createBuffer({ size: mesh.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.mesh, 0, mesh);
    this.instances = this.grow(64);
  }

  private grow(n: number): GPUBuffer {
    this.instances?.destroy();
    this.capacity = n;
    this.instances = this.device.createBuffer({ size: n * INSTANCE_FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    return this.instances;
  }

  add(id: number, style: MarkerStyle) { this.items.set(id, { style, t: this.items.get(id)?.t ?? null }); this.dirty = true; }
  update(id: number, t: EntityTransform) {
    const it = this.items.get(id);
    if (!it) return;
    it.t = t; this.dirty = true;
  }
  remove(id: number) { if (this.items.delete(id)) this.dirty = true; }
  has(id: number) { return this.items.has(id); }
  clear() { this.items.clear(); this.dirty = true; }
  get size() { return this.items.size; }

  /** After the static world (order 0). */
  readonly order = 10;

  draw(f: FrameContext) {
    const { pass, viewProj, eye } = f;
    if (this.dirty) this.upload();
    if (!this.count) return;
    const u = new Float32Array(20);
    u.set(viewProj, 0);
    u.set([eye[0], eye[1], eye[2], scene.features?.values.linear ? 1 : 0], 16);
    this.device.queue.writeBuffer(this.uniform, 0, u);
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group);
    pass.setVertexBuffer(0, this.mesh);
    pass.setVertexBuffer(1, this.instances);
    pass.draw(this.vertexCount, this.count);
    f.stats.drawCalls++;
  }

  private upload() {
    this.dirty = false;
    const list = [...this.items].filter(([id, it]) => it.t && !this.hidden.has(id));
    if (list.length > this.capacity) this.grow(Math.max(list.length, this.capacity * 2));
    const data = new Float32Array(Math.max(1, list.length) * INSTANCE_FLOATS);
    list.forEach(([, it], i) => {
      const t = it.t!, o = i * INSTANCE_FLOATS;
      const [r, h] = SIZE[it.style.kind];
      data.set([t.pos[0], t.pos[1] - ABOVE_FLOOR, t.pos[2], t.yaw, r, h, 0, 0, ...(it.style.color ?? MARKER_COLORS[it.style.kind]), 0], o);
    });
    this.count = list.length;
    if (list.length) this.device.queue.writeBuffer(this.instances, 0, data);
  }
}
