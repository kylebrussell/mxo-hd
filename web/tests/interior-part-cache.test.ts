import { describe, expect, it } from 'vitest';
import type { SectorInfo } from '../src/formats/metr';
import { LAYOUT_PNT, type SectorBundle } from '../src/world/bundle';
import { INT_CACHE_MAX_BYTES, World } from '../src/world/world';
import type { Job, JobResult } from '../src/workers/protocol';

function makeIntBundle(sector: number, partIndex: number, minX: number): SectorBundle {
  const vertices = new Float32Array([
    minX, 0, 0, 0, 1, 0, 0, 0,
    minX + 100, 0, 0, 0, 1, 0, 1, 0,
    minX, 0, 100, 0, 1, 0, 0, 1,
  ]);
  const indices = new Uint32Array([0, 1, 2]);
  return {
    sector,
    layer: 'int',
    tier: 0,
    vertices,
    indices,
    lmVertices: new Float32Array(0),
    lmIndices: new Uint32Array(0),
    styles: [{ blend: 'opaque', cull: 'none', depthWrite: true, depthTest: true, alphaTest: false, alphaRef: 0, flat: false, decal: false, uvScroll: [0, 0] } as any],
    batches: [{
      layout: LAYOUT_PNT, style: 0, texture: 0, env: 0, bump: 0, lightmap: '',
      firstIndex: 0, indexCount: 3, baseVertex: 0,
      min: [minX, 0, 0], max: [minX + 100, 100, 100],
    }],
    min: [minX, 0, 0],
    max: [minX + 100, 100, 100],
    stats: { triangles: 1, vertices: 3, prefabs: 1, props: 0, interiors: 1, missing: 0, buildMs: 1, bytesRead: 0, cached: false, picks: `p${partIndex}` },
  };
}

describe('World interior-placement GPU LRU cache (PERF.md round 20)', () => {
  it('parks unloaded interior placements and restores them on re-entry with zero worker jobs or GPU uploads, and frees on disable/dispose', async () => {
    (globalThis as any).GPUBufferUsage ??= { VERTEX: 0x20, INDEX: 0x10, COPY_DST: 0x08, UNIFORM: 0x40 };
    const s: SectorInfo = {
      index: 42, name: 'sec_42', path: 'sectors/sec_42',
      min: [0, 0, 0], max: [20000, 2000, 10000], sid: 0x2000, sidi: 0x3000,
    } as SectorInfo;
    // Two interior placements in sector 42: #0 near x=1000, #1 near x=15000 (separated > 2*interior radius)
    const boxes = new Float32Array([
      900, 0, 900, 1100, 300, 1100,
      14900, 0, 900, 15100, 300, 1100,
    ]);

    const intPartJobs: { sector: number; index: number }[] = [];
    const destroyed: unknown[] = [];
    const exec = {
      size: 1, queued: 0, running: 0,
      submit: async (_k: string, job: Job): Promise<JobResult> => {
        if (job.type === 'slodIndex') return { type: 'slodIndex', index: [] };
        if (job.type === 'sky') return { type: 'sky', sky: { tsecRid: 0, tsec: null, meshes: {} } };
        if (job.type === 'intIndex') return { type: 'intIndex', boxes };
        if (job.type === 'intPart') {
          intPartJobs.push({ sector: job.sector.index, index: job.index });
          return { type: 'bundle', bundle: makeIntBundle(job.sector.index, job.index, job.index === 0 ? 900 : 14900) };
        }
        return { type: 'bundle', bundle: { ...makeIntBundle(0, 0, 0), layer: 'ext', batches: [] } };
      },
      cancel: () => {}, reprioritise: () => {}, cancelQueued: () => {}, dispose: () => {},
    } as any;

    const renderer = {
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
      quality: { near: 0, mid: 0, far: 0, slod: 0, interior: 4000, lightmaps: true, lodBias: 1, uploadMBPerFrame: 64, textureBudgetMB: 64 },
    });
    const flush = () => new Promise((r) => setTimeout(r, 0));

    // 1. Stand near placement #0 (x=1000) -> loads intIndex + placement #0 (1 GPU upload)
    w.update([1000, 100, 1000]);
    await flush(); // intIndex resolves and submits intPart #0
    await flush(); // intPart #0 resolves
    w.update([1000, 100, 1000]); // uploads and promotes #0
    expect(intPartJobs).toEqual([{ sector: 42, index: 0 }]);
    expect(w.stats().uploads!.intCount).toBe(1);
    expect(w.stats().intParts!.resident).toBe(1);
    expect(destroyed.length).toBe(0);

    // 2. Move near placement #1 (x=15000) -> placement #0 unloads into intPartCache (not destroyed!), #1 loads
    w.update([15000, 100, 1000]);
    await flush();
    w.update([15000, 100, 1000]);
    expect(intPartJobs).toEqual([{ sector: 42, index: 0 }, { sector: 42, index: 1 }]);
    expect(w.stats().uploads!.intCount).toBe(2);
    expect(w.stats().intParts!.resident).toBe(1);
    expect(w.stats().intParts!.parked).toBe(1);
    expect(w.stats().intParts!.cached).toBe(1);
    expect(destroyed.length).toBe(0);

    // 3. Return to placement #0 (x=1000) -> restores #0 from intPartCache with ZERO worker job & ZERO upload, parks #1!
    const jobsBefore = intPartJobs.length;
    w.update([1000, 100, 1000]);
    expect(intPartJobs.length).toBe(jobsBefore);
    expect(w.stats().uploads!.intCount).toBe(2);
    expect(w.stats().intParts!.resident).toBe(1);
    expect(w.stats().intParts!.cacheHit).toBe(1);
    expect(w.stats().intParts!.bytesSaved).toBeGreaterThan(0);
    expect(w.stats().intParts!.cached).toBe(1); // #1 parked
    expect(destroyed.length).toBe(0);

    // 4. Leave sector completely (x=50000) -> clearInteriorParts parks #0 too (both #0 and #1 cached, 0 destroyed)
    w.update([50000, 100, 1000]);
    expect(w.stats().intParts!.resident).toBe(0);
    expect(w.stats().intParts!.cached).toBe(2);
    expect(destroyed.length).toBe(0);

    // 5. Disabling reuseInteriorParts (&intcache=0) clears and destroys parked buffers on next plan
    w.reuseInteriorParts = false;
    w.update([51000, 100, 1000]);
    expect(w.stats().intParts!.cached).toBe(0);
    expect(w.stats().intParts!.cacheBytes).toBe(0);
    expect(destroyed.length).toBe(4); // vbuf+ibuf x 2 parked placements
    expect(INT_CACHE_MAX_BYTES).toBe(64 * 2 ** 20);

    w.dispose();
  });
});
