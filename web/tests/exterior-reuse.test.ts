import { describe, expect, it } from 'vitest';
import { bundleBytes, bundleContentHash, type SectorBundle, type StyleDesc } from '../src/world/bundle';
import { World, sameExterior } from '../src/world/world';
import type { SectorInfo } from '../src/formats/metr';
import type { Job, JobResult } from '../src/workers/protocol';

// docs/PERF.md frame round 18: exterior bundles with identical geometry across detail tiers are kept without
// re-uploading, and recently unloaded exterior bundles are parked in a bounded GPU LRU for zero-upload re-entry.

const baseStyle: StyleDesc = {
  blend: 'opaque', src: 0, dst: 0, cull: 'back', depthWrite: true, depthTest: true,
  alphaTest: false, alphaRef: 0, env: false, fullbright: false,
};

function makeExtBundle(sector: number, tier: number, x0 = 1000, tex = 42, style: StyleDesc = baseStyle): SectorBundle {
  const b: SectorBundle = {
    sector, layer: 'ext', tier,
    vertices: new Float32Array([
      x0, 0, 0, 0, 1, 0, 0, 0,
      x0 + 500, 0, 0, 0, 1, 0, 1, 0,
      x0, 500, 500, 0, 1, 0, 0, 1,
    ]),
    indices: new Uint32Array([0, 1, 2]),
    lmVertices: new Float32Array(0),
    lmIndices: new Uint32Array(0),
    batches: [{
      layout: 0, texture: tex, env: 0, lightmap: '', style: 0,
      firstIndex: 0, indexCount: 3, baseVertex: 0,
      min: [x0, 0, 0], max: [x0 + 500, 500, 500],
    }],
    styles: [style],
    min: [x0, 0, 0], max: [x0 + 500, 500, 500],
    stats: { prefabs: 1, props: 0, interiors: 0, missing: 0, triangles: 1, vertices: 3, buildMs: 1, bytesRead: 0 },
  };
  b.stats.hash = bundleContentHash(b);
  return b;
}

describe('bundleContentHash & sameExterior', () => {
  it('produces identical hashes across tiers with identical geometry and detects vertex, texture, and style changes', () => {
    const t0 = makeExtBundle(7, 0);
    const t1 = makeExtBundle(7, 1);
    expect(t0.stats.hash).toHaveLength(16);
    expect(t1.stats.hash).toBe(t0.stats.hash);

    const diffVert = makeExtBundle(7, 1, 1001);
    const diffTex = makeExtBundle(7, 1, 1000, 99);
    const diffStyle = makeExtBundle(7, 1, 1000, 42, { ...baseStyle, alphaTest: true, alphaRef: 0.5 });
    expect(diffVert.stats.hash).not.toBe(t0.stats.hash);
    expect(diffTex.stats.hash).not.toBe(t0.stats.hash);
    expect(diffStyle.stats.hash).not.toBe(t0.stats.hash);
  });

  it('matches shown or staged only when hash, bytes, and batch count all match', () => {
    const g = (hash?: string, bytes = 108, n = 1) => ({ hash, bytes, batches: Array.from({ length: n }) });
    const shown = g('abcdef0123456789', 108, 1);
    expect(sameExterior({ shown }, 'abcdef0123456789', 108, 1)).toBe(shown);
    expect(sameExterior({ shown }, 'abcdef0123456789', 112, 1)).toBeUndefined();
    expect(sameExterior({ shown }, 'abcdef0123456789', 108, 2)).toBeUndefined();
    expect(sameExterior({ shown }, undefined, 108, 1)).toBeUndefined();

    const staged = g('1111111122222222', 108, 1);
    expect(sameExterior({ shown, staged }, '1111111122222222', 108, 1)).toBe(staged);
    expect(sameExterior({ shown, staged }, 'abcdef0123456789', 108, 1)).toBeUndefined();
  });
});

describe('World exterior reuse lifecycle', () => {
  it('skips GPU re-upload on identical-content tier flip, restores unloaded exteriors from GPU LRU, and frees on dispose', async () => {
    (globalThis as any).GPUBufferUsage ??= { VERTEX: 0x20, INDEX: 0x10, COPY_DST: 0x08, UNIFORM: 0x40 };
    const s: SectorInfo = {
      index: 12, name: 'sec_12', path: 'sectors/sec_12',
      min: [0, 0, 0], max: [10000, 2000, 10000], sid: 0x2000, sidi: 0,
    } as SectorInfo;

    const extJobs: { sector: number; tier: number }[] = [];
    const destroyed: unknown[] = [];
    const exec = {
      size: 1, queued: 0, running: 0,
      submit: async (_k: string, job: Job): Promise<JobResult> => {
        if (job.type === 'slodIndex') return { type: 'slodIndex', index: [] };
        if (job.type === 'sky') return { type: 'sky', sky: { tsecRid: 0, tsec: null, meshes: {} } };
        if (job.type === 'ext') {
          extJobs.push({ sector: job.sector.index, tier: job.tier });
          // Tier 0 and Tier 1 have identical geometry; Tier 2 is simpler (different vertex)
          return { type: 'bundle', bundle: makeExtBundle(job.sector.index, job.tier, job.tier === 2 ? 2000 : 1000) };
        }
        return { type: 'bundle', bundle: makeExtBundle(0, 0) };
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

    // near=5000, mid=15000, far=25000 (distances from [0..10000] box)
    const w = await World.create(renderer, {} as any, 'test.metr', {
      infos: [s],
      executor: exec,
      quality: { near: 5000, mid: 15000, far: 25000, slod: 0, interior: 0, lightmaps: false, lodBias: 1, uploadMBPerFrame: 64, textureBudgetMB: 64 },
    });
    const flush = () => new Promise((r) => setTimeout(r, 0));

    // 1. Inside sector (d=0) -> loads Tier 0 (1 GPU upload)
    w.update([5000, 0, 5000]);
    await flush();
    w.update([5000, 0, 5000]);
    expect(w.stats().uploads!.extCount).toBe(1);
    expect(w.stats().resident.ext).toEqual([1, 0, 0]);
    expect(destroyed.length).toBe(0);

    // 2. Move to d=10000 (Tier 1 wanted; identical geometry to Tier 0) -> kept without GPU upload!
    w.update([20000, 0, 5000]);
    await flush();
    w.update([20000, 0, 5000]);
    expect(w.stats().uploads!.extCount).toBe(1);
    expect(w.stats().resident.ext).toEqual([0, 1, 0]);
    expect(w.stats().extReuse!.tierSame).toBe(1);
    expect(destroyed.length).toBe(0);

    // 3. Move out of far range (d=40000) -> Tier 1 parked in extCache (not destroyed!)
    w.update([50000, 0, 5000]);
    expect(w.stats().resident.ext).toEqual([0, 0, 0]);
    expect(w.stats().extReuse!.parked).toBe(1);
    expect(w.stats().extReuse!.cached).toBe(1);
    expect(destroyed.length).toBe(0);

    // 4. Return to d=10000 (Tier 1 wanted) -> hits extCache with ZERO worker job and ZERO GPU upload!
    const jobsBeforeReturn = extJobs.length;
    w.update([20000, 0, 5000]);
    expect(extJobs.length).toBe(jobsBeforeReturn); // no worker job submitted!
    expect(w.stats().uploads!.extCount).toBe(1);   // still 1 total GPU upload!
    expect(w.stats().resident.ext).toEqual([0, 1, 0]);
    expect(w.stats().extReuse!.cacheHit).toBe(1);
    expect(w.stats().extReuse!.cached).toBe(0);

    // 5. Move to d=20000 (Tier 2 wanted; different geometry) -> uploads Tier 2, parks Tier 1
    w.update([30000, 0, 5000]);
    await flush();
    w.update([30000, 0, 5000]);
    expect(w.stats().uploads!.extCount).toBe(2);
    expect(w.stats().resident.ext).toEqual([0, 0, 1]);
    expect(w.stats().extReuse!.cached).toBe(1); // Tier 1 parked
    expect(bundleBytes(makeExtBundle(12, 1))).toBeGreaterThan(0);

    // 6. dispose() destroys both shown Tier 2 and parked Tier 1 cleanly
    w.dispose();
    expect(destroyed.length).toBe(4); // 2 buffers (vbuf+ibuf) x 2 bundles
  });
});
