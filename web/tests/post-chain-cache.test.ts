import { describe, expect, it } from 'vitest';
import { PostChain } from '../src/render/post/chain';
import { ShadowMaps } from '../src/render/post/shadows';
import { defaultSettings, type RenderSettings } from '../src/render/settings';

// WebGPU constants the chain reads at module level or in constructors (node has no WebGPU)
const g = globalThis as Record<string, unknown>;
g.GPUBufferUsage ??= { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

/** A recording stand-in for a GPUDevice: counts the objects the code creates. */
function fakeDevice() {
  const count = { bindGroups: 0, views: 0, textures: 0 };
  const any = (): any => new Proxy(() => any(), { get: (_t, k) => (k === 'then' ? undefined : any()), apply: () => any() });
  const texture = (d: GPUTextureDescriptor) => {
    count.textures++;
    const [w, h, l] = Array.isArray(d.size) ? [...d.size as number[], 1, 1] : [1, 1, 1];
    return { width: w, height: h, depthOrArrayLayers: l ?? 1, format: d.format, sampleCount: d.sampleCount ?? 1, destroy() {}, createView: () => { count.views++; return { view: count.views }; } };
  };
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    features: new Set<string>(),
    queue: { writeBuffer() {}, writeTexture() {}, submit() {}, onSubmittedWorkDone: async () => {} },
    createBuffer: () => ({ destroy() {}, mapAsync: async () => {}, getMappedRange: () => new ArrayBuffer(8), unmap() {} }),
    createSampler: () => ({ sampler: 1 }),
    createTexture: texture,
    createBindGroupLayout: () => ({ layout: 1 }),
    createShaderModule: () => ({ module: 1 }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({ layout: 1 }) }),
    createBindGroup: () => { count.bindGroups++; return { group: count.bindGroups }; },
    createQuerySet: () => ({ destroy() {} }),
  };
  const encoder = () => ({ beginRenderPass: () => any(), finish: () => ({}) });
  return { device: device as unknown as GPUDevice, count, encoder, texture };
}

const view = { view: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), proj: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 10, 0]), eye: [0, 0, 0], near: 10, sunDir: [0, 1, 0], fogColor: [0.1, 0.1, 0.1], linear: true, time: 0 };

function frames(s: RenderSettings, n: number, size: [number, number] = [1600, 900]) {
  const f = fakeDevice();
  const chain = new PostChain(f.device, 'bgra8unorm', s);
  const perFrame: { bindGroups: number; views: number }[] = [];
  for (let i = 0; i < n; i++) {
    const before = { ...f.count };
    const setup = chain.begin(size[0], size[1], 16, s);
    const canvas = f.texture({ size: [size[0], size[1]], format: 'bgra8unorm', usage: 0 }) as unknown as GPUTexture;
    chain.end(f.encoder() as unknown as GPUCommandEncoder, setup, view as never, [], canvas);
    perFrame.push({ bindGroups: f.count.bindGroups - before.bindGroups, views: f.count.views - before.views });
  }
  return { perFrame, chain, f };
}

describe('post chain: views and bind groups are made once (docs/PERF.md frame round 2)', () => {
  it('a steady frame creates no bind groups and only the canvas view', () => {
    for (const preset of ['high', 'remastered', 'medium', 'low', 'classic'] as const) {
      const s = { ...defaultSettings(preset), dynamicResolution: false };
      const { perFrame } = frames(s, 6);
      expect(perFrame[0].bindGroups, preset).toBeGreaterThan(0);
      // TAA ping-pongs two history textures: the second frame makes the other parity's groups, then nothing
      for (const fr of perFrame.slice(2)) {
        expect(fr.bindGroups, preset).toBe(0);
        expect(fr.views, preset).toBe(1); // the swap chain texture is new every frame
      }
    }
  });
  it('a resize reallocates the targets and makes new groups once', () => {
    const s = { ...defaultSettings('high'), dynamicResolution: false };
    const f = fakeDevice();
    const chain = new PostChain(f.device, 'bgra8unorm', s);
    const one = (w: number, h: number) => {
      const b = f.count.bindGroups;
      const setup = chain.begin(w, h, 16, s);
      chain.end(f.encoder() as unknown as GPUCommandEncoder, setup, view as never, [], f.texture({ size: [w, h], format: 'bgra8unorm', usage: 0 }) as unknown as GPUTexture);
      return f.count.bindGroups - b;
    };
    one(1600, 900); one(1600, 900); expect(one(1600, 900)).toBe(0);
    expect(one(1920, 1080)).toBeGreaterThan(0);
    one(1920, 1080);
    expect(one(1920, 1080)).toBe(0);
  });
});

describe('shadow maps: cascade views are made once per texture', () => {
  it('encoding cascades every frame creates no views after the first', () => {
    const f = fakeDevice();
    const sm = new ShadowMaps(f.device);
    sm.configure({ cascades: 3, size: 1024, distance: 6000 });
    sm.update({ eye: [0, 0, 0], forward: [0, 0, 1], fovY: 1, aspect: 1.6, near: 10, sunDir: [0.3, 0.8, 0.2] });
    const enc = f.encoder() as unknown as GPUCommandEncoder;
    sm.encode(enc, () => {});
    void sm.arrayView;
    const v = f.count.views;
    for (let i = 0; i < 5; i++) { sm.encode(enc, () => {}); void sm.arrayView; }
    expect(f.count.views).toBe(v);
    sm.configure({ cascades: 4, size: 2048, distance: 16000 });
    sm.update({ eye: [0, 0, 0], forward: [0, 0, 1], fovY: 1, aspect: 1.6, near: 10, sunDir: [0.3, 0.8, 0.2] });
    sm.encode(enc, () => {});
    expect(f.count.views).toBeGreaterThan(v); // a new shadow texture gets its own views
  });
});
