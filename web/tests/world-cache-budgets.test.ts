import { describe, expect, it } from 'vitest';
import type { SectorInfo } from '../src/formats/metr';
import { WORLD_CACHE_TIERS, worldCacheBudgets, type AdapterFacts } from '../src/render/gpu-class';
import { LAYOUT_PNT, type SectorBundle } from '../src/world/bundle';
import { World } from '../src/world/world';
import type { Job, JobResult } from '../src/workers/protocol';

const MiB = 2 ** 20;
const gpu = (vendor: string, architecture = '', description = '', fallback = false): AdapterFacts => ({ vendor, architecture, description, fallback });

function makeBundle(layer: 'ext' | 'int', sector: number, minX: number): SectorBundle {
  const vertices = new Float32Array([
    minX, 0, 0, 0, 1, 0, 0, 0,
    minX + 100, 0, 0, 0, 1, 0, 1, 0,
    minX, 0, 100, 0, 1, 0, 0, 1,
  ]);
  const indices = new Uint32Array([0, 1, 2]);
  return {
    sector, layer, tier: 0, vertices, indices,
    lmVertices: new Float32Array(0), lmIndices: new Uint32Array(0),
    styles: [{ blend: 'opaque', cull: 'none', depthWrite: true, depthTest: true, alphaTest: false, alphaRef: 0, flat: false, decal: false, uvScroll: [0, 0] } as any],
    batches: [{
      layout: LAYOUT_PNT, style: 0, texture: 0, env: 0, bump: 0, lightmap: '',
      firstIndex: 0, indexCount: 3, baseVertex: 0,
      min: [minX, 0, 0], max: [minX + 100, 100, 100],
    }],
    min: [minX, 0, 0], max: [minX + 100, 100, 100],
    stats: { triangles: 1, vertices: 3, prefabs: 1, props: 0, interiors: layer === 'int' ? 1 : 0, missing: 0, buildMs: 1, bytesRead: 0, cached: false, hash: '1234567890abcdef' },
  };
}

describe('device-aware GPU LRU cache budgets (PERF.md round 21)', () => {
  it('sizes exterior and interior caps to adapter class, deviceMemory, and quality preset', () => {
    // Discrete 8 GiB on high -> full 48 + 64 = 112 MiB
    expect(worldCacheBudgets(gpu('nvidia', 'ampere'), 8, 'high')).toMatchObject({
      tier: 'discrete', gpuClass: 'discrete', extBytes: 48 * MiB, intBytes: 64 * MiB,
    });
    // Discrete on 4 GiB RAM -> stepped down to 24 + 32 = 56 MiB
    expect(worldCacheBudgets(gpu('nvidia', 'ampere'), 4, 'high')).toMatchObject({
      tier: 'integrated', gpuClass: 'discrete', extBytes: 24 * MiB, intBytes: 32 * MiB,
    });
    // Integrated 8 GiB (Intel / Apple / AMD APU) -> 24 + 32 = 56 MiB (half discrete)
    expect(worldCacheBudgets(gpu('intel', 'xe-lpg'), 8, 'high')).toMatchObject({
      tier: 'integrated', gpuClass: 'integrated', extBytes: 24 * MiB, intBytes: 32 * MiB,
    });
    expect(worldCacheBudgets(gpu('apple', 'metal-3'), null, 'high')).toMatchObject({
      tier: 'integrated', gpuClass: 'integrated', extBytes: 24 * MiB, intBytes: 32 * MiB,
    });
    // Integrated 4 GiB -> 12 + 16 = 28 MiB
    expect(worldCacheBudgets(gpu('intel', 'gen-12lp'), 4, 'high')).toMatchObject({
      tier: 'integrated-4g', gpuClass: 'integrated', extBytes: 12 * MiB, intBytes: 16 * MiB,
    });
    // Unknown adapter (e.g. AMD without APU description): conservative 32 + 40 on 8 GiB, 16 + 24 on 4 GiB
    expect(worldCacheBudgets(gpu('amd', 'rdna-3'), 8, 'high')).toMatchObject({
      tier: 'unknown', gpuClass: 'unknown', extBytes: 32 * MiB, intBytes: 40 * MiB,
    });
    expect(worldCacheBudgets(gpu('amd', 'rdna-3'), 4, 'high')).toMatchObject({
      tier: 'integrated-4g', gpuClass: 'unknown', extBytes: 16 * MiB, intBytes: 24 * MiB,
    });
    // Software / fallback or <= 2 GiB RAM -> 0 + 0 (no parking)
    expect(worldCacheBudgets(gpu('google', 'swiftshader', '', true), 8, 'high')).toMatchObject({
      tier: 'fallback', extBytes: 0, intBytes: 0,
    });
    expect(worldCacheBudgets(gpu('nvidia', 'ampere'), 2, 'high')).toMatchObject({
      tier: 'low-memory', extBytes: 0, intBytes: 0,
    });
    // Quality preset clamps: low clamps ext <= 16 MiB and int = 0; medium clamps <= 32 / 40 MiB
    expect(worldCacheBudgets(gpu('nvidia', 'ampere'), 8, 'low')).toMatchObject({
      extBytes: 16 * MiB, intBytes: 0,
    });
    expect(worldCacheBudgets(gpu('nvidia', 'ampere'), 8, 'medium')).toMatchObject({
      extBytes: 32 * MiB, intBytes: 40 * MiB,
    });
    // Explicit overrideTier bypasses hardware detection (&cachetier= / &cachebudget=0)
    expect(worldCacheBudgets(gpu('intel', 'gen-12lp'), 4, 'low', 'fixed')).toMatchObject({
      tier: 'fixed', ...WORLD_CACHE_TIERS.fixed,
    });
    expect(worldCacheBudgets(gpu('nvidia', 'ampere'), 8, 'high', 'integrated')).toMatchObject({
      tier: 'integrated', ...WORLD_CACHE_TIERS.integrated,
    });
  });

  it('applies adapter caps in World, trims cached entries when tier shrinks, and disables parking on fallback adapters', async () => {
    (globalThis as any).GPUBufferUsage ??= { VERTEX: 0x20, INDEX: 0x10, COPY_DST: 0x08, UNIFORM: 0x40 };
    const s: SectorInfo = {
      index: 7, name: 'sec_7', path: 'sectors/sec_7',
      min: [0, 0, 0], max: [10000, 2000, 10000], sid: 0x2000, sidi: 0x3000,
    } as SectorInfo;
    const boxes = new Float32Array([900, 0, 900, 1100, 300, 1100]);
    const destroyed: unknown[] = [];

    const exec = {
      size: 1, queued: 0, running: 0,
      submit: async (_k: string, job: Job): Promise<JobResult> => {
        if (job.type === 'slodIndex') return { type: 'slodIndex', index: [] };
        if (job.type === 'sky') return { type: 'sky', sky: { tsecRid: 0, tsec: null, meshes: {} } };
        if (job.type === 'intIndex') return { type: 'intIndex', boxes };
        if (job.type === 'intPart') return { type: 'bundle', bundle: makeBundle('int', job.sector.index, 900) };
        return { type: 'bundle', bundle: makeBundle('ext', s.index, 0) };
      },
      cancel: () => {}, reprioritise: () => {}, cancelQueued: () => {}, dispose: () => {},
    } as any;

    const renderer = {
      adapter: gpu('intel', 'xe-lpg'),
      supportsBC: false, gpuBytes: 0, bufferBytes: 0,
      settings: { settings: { cityHorizon: false, lodFade: false, farTextures: false, otherDistricts: false, gpuCulling: false } },
      textures: { bytes: 0, count: 0, epoch: 0, version: 0, has: () => true, add: () => {}, retain: () => {}, release: () => {}, evict: () => false },
      device: {
        createBuffer: () => { const b = { size: 128, destroy: () => destroyed.push(b) }; return b; },
        queue: { writeBuffer: () => {} },
      },
      worldPipelineAsync: () => ({}),
      addDrawable: () => {}, removeDrawable: () => {}, pruneGroups: () => {},
    } as any;

    const w = await World.create(renderer, {} as any, 'test.metr', {
      infos: [s],
      executor: exec,
      quality: { name: 'high', near: 5000, mid: 10000, far: 15000, slod: 0, interior: 4000, lightmaps: true, lodBias: 1, uploadMBPerFrame: 64, textureBudgetMB: 1024 },
    });
    const flush = () => new Promise((r) => setTimeout(r, 0));

    // Integrated GPU picks 24 + 32 = 56 MiB
    expect(w.stats().cacheBudget).toMatchObject({
      tier: 'integrated', gpuClass: 'integrated', extCapBytes: 24 * MiB, intCapBytes: 32 * MiB, totalCapBytes: 56 * MiB,
    });

    // Load ext + intPart, then move out of range so both park
    w.update([1000, 100, 1000]);
    await flush();
    await flush();
    w.update([1000, 100, 1000]);
    expect(w.stats().resident.ext).toEqual([1, 0, 0]);
    expect(w.stats().intParts!.resident).toBe(1);

    w.update([50000, 100, 1000]);
    expect(w.stats().extReuse!.cached).toBe(1);
    expect(w.stats().intParts!.cached).toBe(1);
    expect(destroyed.length).toBe(0);

    // Shrinking tier to 'fallback' (0 / 0) immediately evicts and destroys both parked entries
    w.setCacheTier('fallback');
    expect(w.stats().extReuse!.cached).toBe(0);
    expect(w.stats().intParts!.cached).toBe(0);
    expect(w.stats().cacheBudget!.totalCapBytes).toBe(0);
    expect(destroyed.length).toBe(4); // vbuf+ibuf x 2 bundles

    w.dispose();
  });
});
