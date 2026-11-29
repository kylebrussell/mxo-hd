/**
 * Sky and environment from the time-of-day file (.tsec) named by the server's environment (RPC 06, e.g. bluesky2):
 * sets the renderer's clear colour, fog, sun and ambient each frame, and draws the sky meshes
 * (resource/environment/skybox/*.txb) centred on the camera behind everything (see src/formats/sky.ts).
 *
 *   cloud_dome_7day <- SKYBOX_7DAY_TEX (the sky picture)    sky_dome <- DOME1 clouds   sky_pan <- DOME2 clouds
 *   fog_geom        <- SKYBOX_FOGRIM_TEX tinted by FOGRIM_COLOR (horizon band)
 *   sky_dome        <- SKYBOX_STARS_TEX at SKYBOX_STARS_ALPHA (night; drawn first, under the sky picture)
 * plus the sun and moon billboards (src/world/sky-bodies.ts). Draw order, back to front:
 *   stars, sky picture, sun (additive), moon, DOME1 clouds, DOME2 clouds, fog rim.
 * Why: the night picture is translucent (SKYBOX_7DAY_ALPHA ~0.38 at midnight in the blue skies, over a black clear
 * colour), so the stars belong beneath it; the day picture is near opaque (~0.87), so the sun and moon go over it,
 * and the clouds and the horizon fog pass in front of them. The stars' mesh and order are inferred (medium-low): the
 * star texture is opaque black with point stars (alpha 1 everywhere), which only reads right beneath the picture,
 * and the tiling sky_dome uvs (+-1.8) keep the stars round where the 0..1 picture dome would stretch them 4:1.
 *
 * Time: `clock` pins a time (the viewer's ?time=); otherwise the sky follows `gameClock` (src/world/game-clock.ts,
 * the page's shared clock by default: wall clock or the server's sim time, ?time= / ?daylength= overrides).
 */
import type { Drawable, FrameContext, Renderer } from '../render/renderer';
import { DEPTH_FORMAT, FRAME_WGSL } from '../render/renderer';
import { sampleCountFor } from '../render/post/contract';
import { RGB, SkyState, Tsec, skyAt } from '../formats/sky';
import type { StaticMesh } from '../formats/mesh';
import type { Executor } from '../workers/pool';
import type { SkyAssets } from '../workers/protocol';
import { SkyBodies } from './sky-bodies';
import { GameClock, defaultGameClock, isNight } from './game-clock';

const SHADER = FRAME_WGSL + /* wgsl */ `
struct Layer { tint: vec4f, uv: vec4f }; // tint rgb * alpha in a; uv.xy scroll offset, uv.z eye height
@group(1) @binding(0) var tex: texture_2d<f32>;
@group(1) @binding(1) var<uniform> layer: Layer;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f) -> VOut {
  var o: VOut;
  // The meshes' lowest rings sit ~2450 units above their origin (v = 0 of the sky picture): put that at eye level.
  // layer.uv.z is the layer's own eye height in mesh units (SKY_EYE / FOG_RIM_EYE).
  let w = f.viewProj * vec4f(p + f.eye.xyz - vec3f(0.0, layer.uv.z, 0.0), 1.0);
  o.pos = vec4f(w.xy, 0.0, w.w); // on the far plane (reversed Z: depth 0)
  o.uv = uv + layer.uv.xy;
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let c = textureSample(tex, samp, i.uv);
  return vec4f(c.rgb * toScene(layer.tint.rgb), c.a * layer.tint.a);
}`;

/** Eye height in the dome meshes: their lowest rings (v = 0 of the sky picture) sit ~2450 above the mesh origin. */
export const SKY_EYE = 2450;
/**
 * Eye height in fog_geom.txb. The rim is a ring from y 2540 (radius 2447, v 0) to 4755 (radius 2201, v 0.97) closed
 * by a flat disc at 2540; fog_texture's alpha is 1 for v < 0.375 and fades to 0 by v 0.75 (tools/probe-sky-bodies.ts).
 * At SKY_EYE the disc sat 90 units above the eye and covered the whole sky with fog (no sky picture, no sun); just
 * above the disc it is the horizon band the texture describes: opaque at the horizon, clear from ~30 degrees up.
 */
export const FOG_RIM_EYE = 2560;

type LayerName = 'stars' | 'cloudDome' | 'skyDome' | 'skyPan' | 'fogRim';
/** Which .txb mesh each layer draws on. */
const LAYER_MESH: Record<LayerName, 'cloudDome' | 'skyDome' | 'skyPan' | 'fogRim'> = {
  stars: 'skyDome', cloudDome: 'cloudDome', skyDome: 'skyDome', skyPan: 'skyPan', fogRim: 'fogRim',
};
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
  /** Fixed time (the viewer's ?time=), or null to follow `gameClock`. */
  clock: SkyClock | null = null;
  /** The game clock the sky follows when `clock` is null (default: the page's shared clock). */
  gameClock: GameClock = defaultGameClock();
  /** Draw the sun, moon and stars (off: the Stage 1 sky). */
  bodiesEnabled = true;
  /** World units the tsec fog fractions are relative to (the far clip). */
  fogDistance = 60000;
  private layers = new Map<LayerName, GpuLayer>();
  private pipeline?: GPURenderPipeline;
  private layout?: GPUBindGroupLayout;
  private wantTextures = new Set<number>();
  private bodies?: SkyBodies;
  /** Day and time of day of the last update. */
  reading: SkyClock = { day: 0, fraction: 0.5 };

  /** Night for gameplay (music, lights): see isNight in game-clock.ts. */
  get night(): boolean { return isNight(this.state); }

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
    for (const name of ['cloudDome', 'skyDome', 'skyPan', 'fogRim'] as const) {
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
    // stars: the sky dome's buffers with their own tint / texture
    const dome = this.layers.get(LAYER_MESH.stars);
    if (dome) this.layers.set('stars', { ...dome, ubuf: d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), texture: 0, group: undefined });
    this.bodies = new SkyBodies(this.r);
  }

  /** Frees the layers' GPU buffers (the World disposes its sky with it). */
  dispose(): void {
    for (const [name, l] of this.layers) { if (LAYER_MESH[name] === name) { l.vbuf.destroy(); l.ibuf.destroy(); } l.ubuf.destroy(); }
    this.layers.clear();
    this.bodies?.dispose(); this.bodies = undefined;
  }

  /** Texture rids the sky needs now (the World loads them through its texture queue). */
  neededTextures(): number[] { return [...this.wantTextures]; }

  /** Sample the tsec for the current clock and push lighting + fog into the renderer. */
  update(): void {
    if (!this.tsec) return;
    const { day, fraction } = this.clock ?? this.gameClock.read(this.tsec.days);
    this.reading = { day, fraction };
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
      this.r.device.queue.writeBuffer(g.ubuf, 0, new Float32Array([...tint, alpha, scroll[0], scroll[1], name === 'fogRim' ? FOG_RIM_EYE : SKY_EYE, 0]));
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
    const stars = this.bodiesEnabled && s.stars.alpha > 0.002 ? s.stars.texture : 0;
    set('stars', stars, [1, 1, 1], s.stars.alpha, [0, 0]);
    if (this.bodies && this.bodiesEnabled) this.bodies.update(s, want);
    this.wantTextures = want;
  }

  drawBackground(f: FrameContext): void {
    if (!this.pipeline || !this.layout) return;
    const bodies = this.bodiesEnabled ? this.bodies : undefined;
    for (const name of ['stars', 'cloudDome', 'sun', 'moon', 'skyDome', 'skyPan', 'fogRim'] as const) {
      if (name === 'sun' || name === 'moon') {
        if (bodies) { if (name === 'sun') bodies.drawSun(f); else bodies.drawMoon(f); }
        continue;
      }
      const g = this.layers.get(name);
      if (!g || !g.texture) continue;
      const view = this.r.textures.view(g.texture);
      if (!view) continue;
      if (!g.group || g.groupFor !== g.texture || g.ver !== this.r.textures.epoch) {
        g.group = this.r.device.createBindGroup({ layout: this.layout, entries: [{ binding: 0, resource: view }, { binding: 1, resource: { buffer: g.ubuf } }] });
        g.groupFor = g.texture; g.ver = this.r.textures.epoch;
      }
      f.pass.setPipeline(this.pipeline);
      f.pass.setBindGroup(0, f.frameGroup);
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
