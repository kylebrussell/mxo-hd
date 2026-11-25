/**
 * Sky and environment from the time-of-day file (.tsec) named by the server's environment (RPC 06, e.g. bluesky2):
 * sets the renderer's clear colour, fog, sun and ambient each frame, and draws the sky meshes
 * (resource/environment/skybox/*.txb) centred on the camera behind everything (see src/formats/sky.ts).
 *
 *   cloud_dome_7day <- SKYBOX_7DAY_TEX (the sky picture)    sky_dome <- DOME1 clouds   sky_pan <- DOME2 clouds
 *   fog_geom        <- SKYBOX_FOGRIM_TEX tinted by FOGRIM_COLOR (horizon band)
 */
import type { Drawable, FrameContext, Renderer } from '../render/renderer';
import { DEPTH_FORMAT, FRAME_WGSL } from '../render/renderer';
import { sampleCountFor } from '../render/post/contract';
import { RGB, SkyState, Tsec, skyAt } from '../formats/sky';
import type { StaticMesh } from '../formats/mesh';
import type { Executor } from '../workers/pool';
import type { SkyAssets } from '../workers/protocol';

const SHADER = FRAME_WGSL + /* wgsl */ `
struct Layer { tint: vec4f, uv: vec4f }; // tint rgb * alpha in a; uv.xy scroll offset
@group(1) @binding(0) var tex: texture_2d<f32>;
@group(1) @binding(1) var<uniform> layer: Layer;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f) -> VOut {
  var o: VOut;
  // The meshes' lowest rings sit ~2450 units above their origin (v = 0 of the sky picture): put that at eye level.
  let w = f.viewProj * vec4f(p + f.eye.xyz - vec3f(0.0, 2450.0, 0.0), 1.0);
  o.pos = vec4f(w.xy, 0.0, w.w); // on the far plane (reversed Z: depth 0)
  o.uv = uv + layer.uv.xy;
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let c = textureSample(tex, samp, i.uv);
  return vec4f(c.rgb * toScene(layer.tint.rgb), c.a * layer.tint.a);
}`;

type LayerName = 'cloudDome' | 'skyDome' | 'skyPan' | 'fogRim';
interface GpuLayer { mesh: StaticMesh; vbuf: GPUBuffer; ibuf: GPUBuffer; ubuf: GPUBuffer; texture: number; group?: GPUBindGroup; groupFor?: number; ver?: number }

export interface SkyClock {
  /** Day index into multi-day calendars. */
  day: number;
  /** 0 = midnight, 0.5 = noon. */
  fraction: number;
}

export class Sky implements Drawable {
  readonly order = -100;
  tsec: Tsec | null = null;
  tsecRid = 0;
  state: SkyState | null = null;
  /** Fixed time of day, or null to follow the local clock. */
  clock: SkyClock | null = { day: 0, fraction: 0.5 };
  /** World units the tsec fog fractions are relative to (the far clip). */
  fogDistance = 60000;
  private layers = new Map<LayerName, GpuLayer>();
  private pipeline?: GPURenderPipeline;
  private layout?: GPUBindGroupLayout;
  private wantTextures = new Set<number>();

  private constructor(private r: Renderer) {}

  static async create(r: Renderer, exec: Executor, env: string): Promise<Sky> {
    const s = new Sky(r);
    const res = await exec.submit('sky', { type: 'sky', env }, -1);
    if (res.type === 'sky') s.setAssets(res.sky);
    return s;
  }

  private setAssets(a: SkyAssets) {
    this.tsec = a.tsec; this.tsecRid = a.tsecRid;
    const d = this.r.device;
    this.layout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
    ] });
    const module = this.r.shaderModule(SHADER);
    this.pipeline = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.r.frameLayout, this.layout] }),
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: 32, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }, { shaderLocation: 2, offset: 24, format: 'float32x2' },
      ] }] },
      fragment: { module, entryPoint: 'fs', targets: [{ format: this.r.format, blend: {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      } }, ...(this.r.motionFormat ? [{ format: this.r.motionFormat, writeMask: 0 }] : [])] }, // no motion output: the sky is at infinity
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always' },
      multisample: { count: sampleCountFor(this.r.format) }, // [render] the scene's MSAA
    });
    for (const name of ['cloudDome', 'skyDome', 'skyPan', 'fogRim'] as LayerName[]) {
      const mesh = a.meshes[name];
      if (!mesh) continue;
      const vbuf = d.createBuffer({ size: mesh.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      const idx = new Uint32Array(mesh.indices);
      const ibuf = d.createBuffer({ size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(vbuf, 0, mesh.vertices);
      d.queue.writeBuffer(ibuf, 0, idx);
      const ubuf = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.layers.set(name, { mesh, vbuf, ibuf, ubuf, texture: 0 });
    }
  }

  /** Frees the layers' GPU buffers (the World disposes its sky with it). */
  dispose(): void {
    for (const l of this.layers.values()) { l.vbuf.destroy(); l.ibuf.destroy(); l.ubuf.destroy(); }
    this.layers.clear();
  }

  /** Texture rids the sky needs now (the World loads them through its texture queue). */
  neededTextures(): number[] { return [...this.wantTextures]; }

  /** Sample the tsec for the current clock and push lighting + fog into the renderer. */
  update(): void {
    if (!this.tsec) return;
    let { day, fraction } = this.clock ?? (() => {
      const n = new Date();
      return { day: 0, fraction: (n.getHours() * 3600 + n.getMinutes() * 60 + n.getSeconds()) / 86400 };
    })();
    const s = skyAt(this.tsec, day, fraction);
    this.state = s;
    const L = this.r.lighting;
    L.clearColor = s.clearColor;
    L.fogColor = s.fog.color;
    L.fogEnabled = s.fog.enabled;
    L.fogNear = Math.max(0, s.fog.near) * this.fogDistance;
    L.fogFar = Math.max(L.fogNear + 1000, Math.max(0.05, s.fog.far) * this.fogDistance);
    L.ambient = s.ambient;
    L.sunColor = s.sunLightColor;
    L.interiorAmbient = brighten(s.interiorAmbient, 0.12);
    // [world8] prop shadow decals: the time of day's shadow colour and strength (0 at night)
    L.shadowColor = s.shadow.color; L.shadowAlpha = s.shadow.alpha;
    const [ew, ns] = s.sunLightAngles.map((a) => (a * Math.PI) / 180);
    const dir: RGB = [Math.cos(ew), Math.sin(ew) * Math.sin(ns), Math.sin(ew) * Math.cos(ns)];
    if (dir[1] < 0.15) dir[1] = 0.15; // keep some top light when the sun is at the horizon
    const l = Math.hypot(...dir) || 1;
    L.sunDir = [dir[0] / l, dir[1] / l, dir[2] / l];
    const want = new Set<number>();
    const set = (name: LayerName, tex: number, tint: RGB, alpha: number, scroll: [number, number]) => {
      const g = this.layers.get(name);
      if (!g) return;
      g.texture = tex;
      if (tex) want.add(tex);
      this.r.device.queue.writeBuffer(g.ubuf, 0, new Float32Array([...tint, alpha, scroll[0], scroll[1], 0, 0]));
    };
    const t = performance.now() / 1000;
    const pan = (deg = 0, speed = 0): [number, number] => {
      const a = (deg * Math.PI) / 180;
      return [Math.cos(a) * speed * t * 0.02, Math.sin(a) * speed * t * 0.02];
    };
    set('cloudDome', s.sevenDay.texture, [1, 1, 1], s.sevenDay.alpha || 1, [0, 0]);
    set('skyDome', s.dome1.texture, [1, 1, 1], s.dome1.alpha, pan(s.dome1.pan, s.dome1.speed));
    set('skyPan', s.dome2.texture, [1, 1, 1], s.dome2.alpha, pan(s.dome2.pan, s.dome2.speed));
    set('fogRim', s.fogRim.texture, s.fogRim.color, 1, [0, 0]);
    this.wantTextures = want;
  }

  drawBackground(f: FrameContext): void {
    if (!this.pipeline || !this.layout) return;
    f.pass.setPipeline(this.pipeline);
    f.pass.setBindGroup(0, f.frameGroup);
    for (const name of ['cloudDome', 'skyDome', 'skyPan', 'fogRim'] as LayerName[]) {
      const g = this.layers.get(name);
      if (!g || !g.texture) continue;
      const view = this.r.textures.view(g.texture);
      if (!view) continue;
      if (!g.group || g.groupFor !== g.texture || g.ver !== this.r.textures.epoch) {
        g.group = this.r.device.createBindGroup({ layout: this.layout, entries: [{ binding: 0, resource: view }, { binding: 1, resource: { buffer: g.ubuf } }] });
        g.groupFor = g.texture; g.ver = this.r.textures.epoch;
      }
      f.pass.setBindGroup(1, g.group);
      f.pass.setVertexBuffer(0, g.vbuf);
      f.pass.setIndexBuffer(g.ibuf, 'uint32');
      f.pass.drawIndexed(g.mesh.indices.length);
      f.stats.drawCalls++; f.stats.triangles += g.mesh.triangleCount;
    }
  }
}

function brighten(c: RGB, min: number): RGB {
  return c.map((v) => Math.max(v, min)) as RGB;
}
