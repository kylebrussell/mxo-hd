/**
 * Sun and moon: camera-facing billboards at infinity along their .tsec angles (SUN_ANGLE_EW / _NS, MOON_ANGLE_*),
 * drawn by the Sky between its domes (see src/world/sky.ts for the order).
 *
 * What the original does, from the install (tools/probe-sky-bodies.ts, read-only):
 * - Render styles: skybox/rs_sun.rsa is additive (LithTech blend 9 = src-alpha, one), colour = texture x diffuse,
 *   alpha = diffuse only (sun_texture.txa has an all-zero alpha channel), no z. rs_moon.rsa is an alpha blend
 *   (src-alpha, 1 - src-alpha), colour and alpha = texture x diffuse, no z. So the sun adds SUN_COLOR x texture x
 *   SUN_ALPHA, the moon blends MOON_COLOR x texture with alpha texture.a x MOON_ALPHA. Confidence: high (decoded).
 * - Size: client.dll registers WR_SkyBox_Base_Sprite_Dist = 5000 and WR_SkyBox_Base_Sprite_Size = 1000. Read as a
 *   sprite of width 1000 x *_SCALE at distance 5000, a scale-1 body spans 2 * atan(0.1) = 11.4 degrees (the sun
 *   texture's bright disc is ~0.6 of that, the moon's disc ~0.5). *_SCALE runs 0..2 (sun) and 0..3 (moon) over the
 *   43 .tsec files; the default sky's noon sun is 1.0, 1.25 at dawn / dusk, 0 at midnight; the moon 1.0 at midnight.
 *   Whether 1000 is the full width or the half width is not proven (medium confidence: full width, since half width
 *   would make the night moon's disc 11 degrees wide).
 * - Direction: d = (cos EW, sin EW * sin NS, sin EW * cos NS) (Y up, src/formats/sky.ts); EW 0 = rising, 90 = the
 *   top of the arc, 180 = setting. The default sky's sun tilts by NS 110 and the directional light by NS 135, so by
 *   day the billboard and the light share an azimuth side but differ by ~25 degrees in elevation, as authored.
 *
 * Colour spaces: in Classic (gamma) the maths is the original's on encoded values. In HDR the texture is sampled
 * through its sRGB view, the tint goes through toScene() and the sun's bright core is lifted above 1 (emissive()
 * plus SUN_HDR_GAIN) so bloom catches it; Classic gets none.
 */
import type { FrameContext, Renderer } from '../render/renderer';
import { DEPTH_FORMAT, FRAME_WGSL } from '../render/renderer';
import { sampleCountFor } from '../render/post/contract';
import type { RGB, SkyState } from '../formats/sky';

export type V3 = [number, number, number];

/** WR_SkyBox_Base_Sprite_Dist (client.dll default). */
export const SPRITE_DIST = 5000;
/** WR_SkyBox_Base_Sprite_Size (client.dll default): the sprite's width at scale 1. */
export const SPRITE_SIZE = 1000;
/** Extra linear gain on the sun in HDR (on top of emissive()), so its core blooms. */
export const SUN_HDR_GAIN = 1.6;

/** Unit direction towards a sky body for its tsec angles (degrees). */
export function bodyDirection(ewDeg: number, nsDeg: number): V3 {
  const ew = (ewDeg * Math.PI) / 180, ns = (nsDeg * Math.PI) / 180;
  const d: V3 = [Math.cos(ew), Math.sin(ew) * Math.sin(ns), Math.sin(ew) * Math.cos(ns)];
  const l = Math.hypot(...d) || 1;
  return [d[0] / l, d[1] / l, d[2] / l];
}

/** Elevation above the horizon, as the sine (the direction's y). */
export const bodyElevation = (ewDeg: number, nsDeg: number): number => bodyDirection(ewDeg, nsDeg)[1];

/** Half the billboard's angular width as a tangent, for a tsec *_SCALE. */
export function spriteHalfTan(scale: number): number {
  return (0.5 * SPRITE_SIZE * Math.max(0, scale)) / SPRITE_DIST;
}

const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/**
 * Right and up vectors of a billboard facing back along `dir` (towards the viewer at the origin), kept upright:
 * `up` is world up projected onto the billboard plane (world +z near the zenith, where that is degenerate). The
 * frame is left-handed like LithTech's (right = up x forward).
 */
export function billboardBasis(dir: V3): { right: V3; up: V3 } {
  const f = norm(dir);
  const ref: V3 = Math.abs(f[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0];
  const right = norm(cross(ref, f));
  const up = norm(cross(f, right));
  return { right, up };
}

/** The four corner directions (unnormalised: dir + (+-right +-up) * halfTan), in the order of the quad's uvs. */
export function billboardCorners(dir: V3, scale: number): V3[] {
  const { right, up } = billboardBasis(dir);
  const h = spriteHalfTan(scale);
  return ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([x, y]) =>
    [dir[0] + (right[0] * x + up[0] * y) * h, dir[1] + (right[1] * x + up[1] * y) * h, dir[2] + (right[2] * x + up[2] * y) * h] as V3);
}

/** Uniform floats for one body: dir.xyz + halfTan, right, up, tint rgb + alpha, mode (x: 1 = sun). */
export function bodyUniform(angles: [number, number], scale: number, color: RGB, alpha: number, sun: boolean): Float32Array {
  const d = bodyDirection(angles[0], angles[1]);
  const { right, up } = billboardBasis(d);
  return new Float32Array([...d, spriteHalfTan(scale), ...right, 0, ...up, 0, ...color, Math.min(1, Math.max(0, alpha)), sun ? 1 : 0, SUN_HDR_GAIN, 0, 0]);
}

/** Whether a body contributes anything (texture, size, alpha and, for the additive sun, colour). */
export function bodyVisible(b: { texture: number; scale: number; alpha: number; color: RGB }, additive: boolean): boolean {
  return !!b.texture && b.scale > 0 && b.alpha > 0.002 && (!additive || Math.max(...b.color) > 0.002);
}

const SHADER = FRAME_WGSL + /* wgsl */ `
struct Body { dir: vec4f, right: vec4f, up: vec4f, tint: vec4f, mode: vec4f };
@group(1) @binding(0) var tex: texture_2d<f32>;
@group(1) @binding(1) var<uniform> body: Body;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VOut {
  var c = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
  let k = c[vi];
  let d = body.dir.xyz + (body.right.xyz * k.x + body.up.xyz * k.y) * body.dir.w;
  let w = f.viewProj * vec4f(f.eye.xyz + d * 1000.0, 1.0);
  var o: VOut;
  o.pos = vec4f(w.xy, 0.0, w.w); // on the far plane (reversed Z: depth 0), like the domes
  o.uv = vec2f(k.x * 0.5 + 0.5, 0.5 - k.y * 0.5);
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let t = textureSample(tex, samp, i.uv);
  var c = t.rgb * toScene(body.tint.rgb);
  if (body.mode.x > 0.5) {
    // rs_sun: colour = texture x diffuse, alpha = diffuse (src-alpha, one)
    if (isLinear()) { c = emissive(c) * body.mode.y; }
    return vec4f(c, body.tint.a);
  }
  // rs_moon: colour and alpha = texture x diffuse (src-alpha, 1 - src-alpha)
  return vec4f(c, t.a * body.tint.a);
}`;

interface GpuBody { ubuf: GPUBuffer; texture: number; visible: boolean; group?: GPUBindGroup; groupFor?: number; ver?: number }

export class SkyBodies {
  private layout: GPUBindGroupLayout;
  private sunPipe: GPURenderPipeline;
  private moonPipe: GPURenderPipeline;
  private sun: GpuBody;
  private moon: GpuBody;

  constructor(private r: Renderer) {
    const d = r.device;
    this.layout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
    ] });
    const module = r.shaderModule(SHADER);
    const layout = d.createPipelineLayout({ bindGroupLayouts: [r.frameLayout, this.layout] });
    const pipe = (blend: GPUBlendState) => d.createRenderPipeline({
      layout,
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: r.format, blend }, ...(r.motionFormat ? [{ format: r.motionFormat, writeMask: 0 }] : [])] }, // at infinity: no motion
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always' },
      multisample: { count: sampleCountFor(r.format) },
    });
    this.sunPipe = pipe({
      color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    });
    this.moonPipe = pipe({
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    });
    const mk = (): GpuBody => ({ ubuf: d.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), texture: 0, visible: false });
    this.sun = mk(); this.moon = mk();
  }

  /** Push this instant's sun and moon; adds the textures they need to `want`. */
  update(s: SkyState, want: Set<number>): void {
    const q = this.r.device.queue;
    const set = (g: GpuBody, b: { texture: number; scale: number; alpha: number; color: RGB; angles: [number, number] }, sun: boolean) => {
      g.texture = b.texture;
      g.visible = bodyVisible(b, sun);
      if (!g.visible) return;
      want.add(b.texture);
      q.writeBuffer(g.ubuf, 0, bodyUniform(b.angles, b.scale, b.color, b.alpha, sun));
    };
    set(this.sun, s.sun, true);
    set(this.moon, s.moon, false);
  }

  drawSun(f: FrameContext): void { this.draw(f, this.sun, this.sunPipe); }
  drawMoon(f: FrameContext): void { this.draw(f, this.moon, this.moonPipe); }

  private draw(f: FrameContext, g: GpuBody, pipe: GPURenderPipeline): void {
    if (!g.visible || !g.texture) return;
    const view = this.r.textures.view(g.texture);
    if (!view) return;
    if (!g.group || g.groupFor !== g.texture || g.ver !== this.r.textures.epoch) {
      g.group = this.r.device.createBindGroup({ layout: this.layout, entries: [{ binding: 0, resource: view }, { binding: 1, resource: { buffer: g.ubuf } }] });
      g.groupFor = g.texture; g.ver = this.r.textures.epoch;
    }
    f.pass.setPipeline(pipe);
    f.pass.setBindGroup(0, f.frameGroup);
    f.pass.setBindGroup(1, g.group);
    f.pass.draw(6);
    f.stats.drawCalls++; f.stats.triangles += 2;
  }

  dispose(): void { this.sun.ubuf.destroy(); this.moon.ubuf.destroy(); }
}
