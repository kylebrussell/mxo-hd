/**
 * [lod] Distant characters as impostors (docs/PERF.md, draw-distance step 5; settings.impostors).
 *
 * One instanced draw of upright, camera-facing quads; the fragment shader draws a humanoid silhouette (head, torso,
 * arms, legs swinging with the character's speed), flat-shaded in a per-character tone with a little top light. It
 * stands in for the skinned model past IMPOSTOR_NEAR, where a figure is a handful of pixels and the full model's
 * animation, palette upload and draws were the cost.
 */
import { DEPTH_FORMAT } from './renderer';
import { sampleCountFor, scene } from './post/contract';
import type { FrameContext } from './renderer';

/**
 * Characters this far and beyond draw as impostors (35 m). The server sends characters only within 50 m
 * (`ViewRange = 5000`, mxo-hd ViewVisibleThread), so today impostors cover 35-50 m. With the far view tier of
 * docs/SERVER-PROPOSALS.md #10 this would move out to 60 m.
 */
export const IMPOSTOR_NEAR = 3500;
/** ... out to here (the skinned ones were hidden past 150 m; impostors would carry on to 250 m with the far tier). */
export const IMPOSTOR_FAR = 25000;

const FLOATS = 8; // pos.xyz, height, colour.rgb, stride phase rate

const SHADER = /* wgsl */ `
struct U { vp: mat4x4f, eye: vec4f, right: vec4f, time: vec4f };
@group(0) @binding(0) var<uniform> u: U;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) col: vec3f, @location(2) phase: f32 };
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) at: vec4f, @location(1) col: vec4f) -> VOut {
  let corners = array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(1, 1), vec2f(0, 0), vec2f(1, 1), vec2f(0, 1));
  let c = corners[vi];
  let h = at.w;
  let w = h * 0.5;
  let p = at.xyz + u.right.xyz * (c.x - 0.5) * w + vec3f(0.0, c.y * h, 0.0);
  var o: VOut;
  o.pos = u.vp * vec4f(p, 1.0);
  o.uv = c;
  o.col = col.rgb;
  o.phase = u.time.x * col.w;
  return o;
}
fn capsule(p: vec2f, a: vec2f, b: vec2f, r: f32) -> f32 {
  let pa = p - a; let ba = b - a;
  let t = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * t) - r;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  // silhouette in a 1 x 2 box (x 0..1 across the quad, y 0..2 up): the quad is twice as tall as it is wide
  let p = vec2f(i.uv.x, i.uv.y * 2.0);
  let s = sin(i.phase) * 0.06;
  var d = length(p - vec2f(0.5, 1.84)) - 0.11;                                  // head
  d = min(d, capsule(p, vec2f(0.5, 1.62), vec2f(0.5, 1.12), 0.15));             // torso
  d = min(d, capsule(p, vec2f(0.36, 1.6), vec2f(0.3 - s, 1.1), 0.055));         // arms
  d = min(d, capsule(p, vec2f(0.64, 1.6), vec2f(0.7 + s, 1.1), 0.055));
  d = min(d, capsule(p, vec2f(0.44, 1.08), vec2f(0.42 + s, 0.05), 0.07));       // legs
  d = min(d, capsule(p, vec2f(0.56, 1.08), vec2f(0.58 - s, 0.05), 0.07));
  if (d > 0.0) { discard; }
  var c = i.col * (0.75 + 0.35 * clamp(i.uv.y, 0.0, 1.0));
  if (u.eye.w > 0.5) { c = pow(c, vec3f(2.2)); }
  return vec4f(c, 1.0);
}`;

export class ImpostorRenderer {
  private pipeline: GPURenderPipeline;
  private uniform: GPUBuffer;
  private group: GPUBindGroup;
  private buf: GPUBuffer;
  private cap = 0;
  private data = new Float32Array(0);
  private count = 0;
  private t0 = performance.now();

  constructor(private device: GPUDevice, format: GPUTextureFormat) {
    const module = device.createShaderModule({ code: SHADER });
    const bgl = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
    this.pipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: FLOATS * 4, stepMode: 'instance', attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x4' }, { shaderLocation: 1, offset: 16, format: 'float32x4' },
      ] }] },
      fragment: { module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' },
      multisample: { count: sampleCountFor(format) },
    });
    this.uniform = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.group = device.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: { buffer: this.uniform } }] });
    this.buf = this.grow(64);
  }

  private grow(n: number): GPUBuffer {
    this.buf?.destroy();
    this.cap = n;
    this.data = new Float32Array(n * FLOATS);
    this.buf = this.device.createBuffer({ size: n * FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    return this.buf;
  }

  /** This frame's impostors: feet position, height, tone (0..1 rgb), stride rate (radians per second; 0 standing). */
  set(list: { feet: ArrayLike<number>; height: number; tone: readonly number[]; rate: number }[]): void {
    if (list.length > this.cap) this.grow(Math.max(list.length, this.cap * 2));
    list.forEach((it, i) => this.data.set([it.feet[0], it.feet[1], it.feet[2], it.height, it.tone[0], it.tone[1], it.tone[2], it.rate], i * FLOATS));
    this.count = list.length;
    if (this.count) this.device.queue.writeBuffer(this.buf, 0, this.data, 0, this.count * FLOATS);
  }

  draw(f: FrameContext): void {
    if (!this.count) return;
    const vp = f.viewProj;
    // the camera's horizontal right vector from the view-projection's first row (direction only)
    const rx = vp[0], rz = vp[8], len = Math.hypot(rx, rz) || 1;
    const u = new Float32Array(28);
    u.set(vp, 0);
    u.set([f.eye[0], f.eye[1], f.eye[2], scene.features?.values.linear ? 1 : 0], 16);
    u.set([rx / len, 0, rz / len, 0], 20);
    u.set([(performance.now() - this.t0) / 1000, 0, 0, 0], 24);
    this.device.queue.writeBuffer(this.uniform, 0, u);
    f.pass.setPipeline(this.pipeline);
    f.pass.setBindGroup(0, this.group);
    f.pass.setVertexBuffer(0, this.buf);
    f.pass.draw(6, this.count);
    f.stats.drawCalls++; f.stats.triangles += this.count * 2;
  }

  dispose(): void { this.buf.destroy(); this.uniform.destroy(); }
}

/** A character's impostor tone from its id: dark clothes, a little variety. */
export function impostorTone(id: number): [number, number, number] {
  const h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  const v = 0.12 + ((h & 0xff) / 255) * 0.18;
  const tint = ((h >>> 8) & 0xff) / 255;
  return [v * (0.9 + tint * 0.2), v, v * (1.1 - tint * 0.2)];
}
