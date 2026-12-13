import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Renderer } from '../src/render/renderer';
import type { Executor } from '../src/workers/pool';
import { FarAtlas, type BakeSource } from '../src/world/far-atlas';

// WebGPU constants the constructor and the save path read (node has no WebGPU).
const g = globalThis as Record<string, any>;
g.GPUBufferUsage ??= { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
g.GPUMapMode ??= { READ: 1, WRITE: 2 };

interface Readback { destroyed: boolean }

function fakeTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
}

/** A FarAtlas whose readback mapAsync never settles unless a test replaces it. */
function harness() {
  const readbacks: Readback[] = [];
  let maps = 0;
  const device = {
    createBindGroupLayout: () => ({}),
    createSampler: () => ({}),
    createTexture: () => ({ destroy() {} }),
    createBindGroup: () => ({}),
    createBuffer: (desc: { usage: number }) => {
      const b = {
        destroyed: false,
        destroy() { b.destroyed = true; },
        mapAsync: () => { maps++; return new Promise<void>(() => {}); },
        getMappedRange: () => new ArrayBuffer(8),
        unmap() {},
      };
      if (desc.usage & g.GPUBufferUsage.MAP_READ) readbacks.push(b);
      return b;
    },
    createCommandEncoder: () => ({ copyTextureToBuffer() {}, finish: () => ({}) }),
    queue: { writeTexture() {}, writeBuffer() {}, submit() {} },
  };
  const exec = {
    submit: () => Promise.resolve({ type: 'blob' as const, bytes: null }),
  } as unknown as Executor;
  const atlas = new FarAtlas({ device, textures: { adopt() {} } } as unknown as Renderer, exec, 'w', 1000, [0.4, 0.4, 0.42], { tile: 1 });
  const bake = () => atlas.bake({ batches: [] } as BakeSource, [0, 0, 0], [100, 10, 100], 0, true);
  return { atlas, readbacks, bake, maps: () => maps };
}

describe('FarAtlas save reentrancy', () => {
  let atlas: FarAtlas | undefined;
  afterEach(() => {
    atlas?.dispose();
    atlas = undefined;
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('does not start a second readback while one mapAsync is in flight', () => {
    fakeTimers();
    const h = harness();
    atlas = h.atlas;
    expect(h.bake()).toBe(true);
    vi.advanceTimersByTime(10000);
    expect(h.maps()).toBe(1);
    // the next interval lands while that readback is still the in-flight save
    vi.advanceTimersByTime(10000);
    expect(h.maps()).toBe(1);
    expect(h.readbacks).toHaveLength(1);
  });

  it('destroys a timed-out readback and retries on a later interval', async () => {
    fakeTimers();
    const h = harness();
    atlas = h.atlas;
    expect(h.bake()).toBe(true);
    vi.advanceTimersByTime(10000);
    expect(h.maps()).toBe(1);
    await vi.advanceTimersByTimeAsync(8000);
    expect(h.readbacks[0].destroyed).toBe(true);
    expect(h.maps()).toBe(1);
    // timeout is 8s into the 10s interval, so the next tick is 2s later — a new pass, not an overlap
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.maps()).toBe(2);
    expect(h.readbacks).toHaveLength(2);
    expect(h.readbacks[0].destroyed).toBe(true);
  });

  it('dispose during a save does not start a second mapAsync', () => {
    fakeTimers();
    const h = harness();
    atlas = h.atlas;
    expect(h.bake()).toBe(true);
    vi.advanceTimersByTime(10000);
    expect(h.maps()).toBe(1);
    h.atlas.dispose();
    expect(h.maps()).toBe(1);
    expect(h.readbacks).toHaveLength(1);
  });
});
