import { describe, expect, it } from 'vitest';
import {
  buildInterior,
  buildInteriorIndex,
  buildInteriorPart,
  createBuildContext,
  interiorNear,
  interiorNearBox,
  packInteriorBoxes,
} from '../src/world/sector-build';
import { World } from '../src/world/world';
import { createHandler } from '../src/workers/handler';
import type { DerivedStore } from '../src/cache/opfs';
import type { SectorInfo } from '../src/formats/metr';
import type { InteriorInstance } from '../src/formats/sidi';
import type { Iprf } from '../src/formats/iprf';
import type { Job, JobResult } from '../src/workers/protocol';
import type { SectorBundle } from '../src/world/bundle';

// docs/PERF.md frame round 16: per-placement interior buffers keep still-in-reach placements resident across camera-cell
// steps instead of rebuilding and re-uploading the sector's whole interior bundle.

function makeSector(index = 42, minX = 10000, minZ = 20000, sidi = 0x1234): SectorInfo {
  return {
    index,
    name: `sec_${index}`,
    path: `sectors/sec_${index}`,
    min: [minX, -500, minZ],
    max: [minX + 10000, 5000, minZ + 10000],
    sid: 0x1000 + index,
    sidi,
  } as SectorInfo;
}

function makePlacement(rid: number, boxMin: [number, number, number], boxMax: [number, number, number]): InteriorInstance {
  return {
    rid,
    pivot: boxMin,
    boxMin,
    boxMax,
    rotation: 0,
    imap: 0,
    flags: 0,
    gameObjects: [],
    props: [],
    rooms: [{ tokens: [''], kind: 0, instanceId: 1, properties: new Uint8Array(0) }],
    tokens: [''],
    boxes: [],
    trailingProperties: [],
  };
}

function makeIprf(offset: number): Iprf {
  const vertices = new Float32Array([
    offset + 0, 0, 0, 0, 1, 0, 0, 0,
    offset + 100, 0, 0, 0, 1, 0, 1, 0,
    offset + 0, 0, 100, 0, 1, 0, 0, 1,
  ]);
  return {
    meshes: [{
      room: 0,
      slot: 0,
      vertices,
      vertexCount: 3,
      indices: new Uint32Array([0, 1, 2]),
      lightmapUv: null,
    }],
    rooms: [{ lightmaps: [] }],
  } as unknown as Iprf;
}

describe('packInteriorBoxes & interiorNearBox', () => {
  it('matches interiorNear identically across 200 boxes, negative coords, and exact boundaries', () => {
    const s = makeSector(1, -20000, 15000);
    let seed = 0x9e3779b9;
    const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
    const insts: { boxMin: [number, number, number]; boxMax: [number, number, number] }[] = [
      // exact boundary cases
      { boxMin: [0, 0, 0], boxMax: [1000, 400, 1000] },
      { boxMin: [-500, -1200, -500], boxMax: [500, 1200, 500] },
    ];
    for (let i = 0; i < 198; i++) {
      const x0 = Math.round((rand() - 0.2) * 12000);
      const y0 = Math.round((rand() - 0.5) * 4000);
      const z0 = Math.round((rand() - 0.2) * 12000);
      insts.push({
        boxMin: [x0, y0, z0],
        boxMax: [x0 + 100 + Math.round(rand() * 2000), y0 + 100 + Math.round(rand() * 800), z0 + 100 + Math.round(rand() * 2000)],
      });
    }
    const packed = packInteriorBoxes(insts);
    expect(packed.length).toBe(insts.length * 6);
    const cameras: [number, number, number][] = [
      [-19000, 0, 16000],
      [-15000, 400, 20000],
      [-18000, -1200, 15000],
    ];
    for (const c of cameras) {
      for (const r of [0, 1000, 3500, 6000]) {
        for (let i = 0; i < insts.length; i++) {
          expect(interiorNearBox(packed, i * 6, s, c, r, 1200)).toBe(interiorNear(insts[i], s, c, r, 1200));
        }
      }
    }
  });
});

describe('buildInteriorIndex & buildInteriorPart parity', () => {
  it('splits a sector into per-placement bundles with identical total geometry to buildInterior', async () => {
    const s = makeSector(7, 10000, 20000, 0x5555);
    const insts = [
      makePlacement(101, [0, 0, 0], [500, 300, 500]),
      makePlacement(102, [2000, 0, 0], [2500, 300, 500]),
      makePlacement(103, [8000, 0, 8000], [8500, 300, 8500]),
    ];
    const store = {
      bytesRead: 0,
      has: (rid: number) => rid === s.sidi || rid === 101 || rid === 102 || rid === 103,
      read: async () => new Uint8Array(0),
    } as any;
    const ctx = createBuildContext(store, new Map(), null);
    ctx.sidis.set(s.sidi!, Promise.resolve(insts));
    ctx.iprfs.set(101, Promise.resolve(makeIprf(0)));
    ctx.iprfs.set(102, Promise.resolve(makeIprf(10)));
    ctx.iprfs.set(103, Promise.resolve(makeIprf(20)));

    const boxes = await buildInteriorIndex(ctx, s);
    expect(boxes.length).toBe(18);
    expect([...boxes.slice(0, 6)]).toEqual([0, 0, 0, 500, 300, 500]);
    expect([...boxes.slice(6, 12)]).toEqual([2000, 0, 0, 2500, 300, 500]);

    const centre: [number, number, number] = [11000, 0, 20200];
    const radius = 2500;
    const combined = await buildInterior(ctx, s, { lightmaps: true, props: true, centre, radius, vradius: 1200 });
    expect(combined.stats.interiors).toBe(2); // placements 0 and 1, not 2

    const parts: SectorBundle[] = [];
    for (let i = 0; i < insts.length; i++) {
      if (interiorNearBox(boxes, i * 6, s, centre, radius, 1200)) {
        parts.push(await buildInteriorPart(ctx, s, i, { lightmaps: true, props: true }));
      }
    }
    expect(parts.length).toBe(2);
    expect(parts.reduce((a, b) => a + b.stats.triangles, 0)).toBe(combined.stats.triangles);
    expect(parts.reduce((a, b) => a + b.stats.vertices, 0)).toBe(combined.stats.vertices);
    expect(parts[0].min[0]).toBeLessThan(parts[1].min[0]); // tight per-placement AABBs
  });
});

describe('World per-placement interior streaming lifecycle', () => {
  function dummyBundle(sector: number, x0: number): SectorBundle {
    return {
      sector,
      layer: 'int',
      tier: 0,
      vertices: new Float32Array([x0, 0, 0, 0, 1, 0, 0, 0, x0 + 10, 0, 0, 0, 1, 0, 1, 0, x0, 0, 10, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      lmVertices: new Float32Array(0),
      lmIndices: new Uint32Array(0),
      batches: [{
        layout: 0, texture: 0, env: 0, lightmap: '', style: 0,
        firstIndex: 0, indexCount: 3, baseVertex: 0,
        min: [x0, 0, 0], max: [x0 + 10, 1, 10],
      }],
      styles: [{
        blend: 'opaque', src: 0, dst: 0, cull: 'back', depthWrite: true, depthTest: true,
        alphaTest: false, alphaRef: 0, env: false, fullbright: false,
      }],
      min: [x0, 0, 0],
      max: [x0 + 10, 1, 10],
      stats: { prefabs: 0, props: 0, interiors: 1, missing: 0, triangles: 1, vertices: 3, buildMs: 1, bytesRead: 0 },
    };
  }

  it('keeps still-in-reach placements across cell crossings and only uploads newly-in-reach ones', async () => {
    (globalThis as any).GPUBufferUsage ??= { VERTEX: 0x20, INDEX: 0x10, COPY_DST: 0x08, UNIFORM: 0x40 };
    const s = makeSector(10, 0, 0, 0x7777);
    // 3 placements along X inside sector [0..10000]:
    //   p0 at x=0..400, p1 at x=3000..3400, p2 at x=6000..6400
    const boxes = packInteriorBoxes([
      { boxMin: [0, 0, 0], boxMax: [400, 300, 400] },
      { boxMin: [3000, 0, 0], boxMax: [3400, 300, 400] },
      { boxMin: [6000, 0, 0], boxMax: [6400, 300, 400] },
    ]);

    const submitted: Job[] = [];
    const destroyedBuffers: unknown[] = [];
    const exec = {
      size: 1,
      queued: 0,
      running: 0,
      submit: async (_key: string, job: Job): Promise<JobResult> => {
        submitted.push(job);
        if (job.type === 'slodIndex') return { type: 'slodIndex', index: [] };
        if (job.type === 'sky') return { type: 'sky', sky: { tsecRid: 0, tsec: null, meshes: {} } };
        if (job.type === 'intIndex') return { type: 'intIndex', boxes: new Float32Array(boxes) };
        if (job.type === 'intPart') return { type: 'bundle', bundle: dummyBundle(job.sector.index, job.index * 3000) };
        if (job.type === 'int') return { type: 'bundle', bundle: dummyBundle(job.sector.index, 0) };
        return { type: 'bundle', bundle: { ...dummyBundle(s.index, 0), layer: 'ext', batches: [], vertices: new Float32Array(0), indices: new Uint32Array(0) } };
      },
      cancel: () => {},
      reprioritise: () => {},
      cancelQueued: () => {},
      dispose: () => {},
    } as any;

    const renderer = {
      supportsBC: false,
      gpuBytes: 0,
      bufferBytes: 0,
      settings: { settings: { cityHorizon: false, lodFade: false, farTextures: false, otherDistricts: false, gpuCulling: false } },
      textures: {
        bytes: 0, count: 0, epoch: 0, version: 0,
        has: () => true, add: () => {}, retain: () => {}, release: () => {}, evict: () => false,
      },
      device: {
        createBuffer: () => {
          const buf = { size: 128, destroy: () => destroyedBuffers.push(buf) };
          return buf;
        },
        queue: { writeBuffer: () => {} },
      },
      worldPipelineAsync: () => ({}),
      addDrawable: () => {},
      removeDrawable: () => {},
      pruneGroups: () => {},
    } as any;

    // quality.interior = 2000:
    //   at x=1500 (cell 1, centre x=1500): p0 (d=1100<=2000) & p1 (d=1500<=2000) are in reach; p2 (d=4500) is not
    //   at x=4500 (cell 3, centre x=4500): p1 (d=1100<=2000) & p2 (d=1500<=2000) are in reach; p0 (d=4100) is not
    const w = await World.create(renderer, {} as any, 'test.metr', {
      infos: [s],
      executor: exec,
      quality: { near: 0, mid: 0, far: 0, slod: 0, interior: 2000, lightmaps: true, lodBias: 1, uploadMBPerFrame: 64, textureBudgetMB: 64 },
    });

    const flush = () => new Promise((r) => setTimeout(r, 0));

    // Step 1: camera at cell x=1500 -> loads intIndex + p0 + p1
    w.update([1500, 0, 200]);
    await flush(); // intIndex resolves and submits p0, p1
    await flush(); // p0, p1 resolve into readyBundles
    w.update([1500, 0, 200]); // uploads and promotes p0, p1

    const partJobs1 = submitted.filter((j) => j.type === 'intPart').map((j) => (j as any).index).sort();
    expect(partJobs1).toEqual([0, 1]);
    expect(w.stats().uploads!.intCount).toBe(2);
    expect(w.stats().intParts!.resident).toBe(2);
    expect(w.stats().intParts!.indexReads).toBe(1);

    // Step 2: camera moves to cell x=4500 -> p0 unloads, p1 stays resident (0 re-upload!), ONLY p2 loads
    w.update([4500, 0, 200]);
    await flush(); // p2 resolves
    w.update([4500, 0, 200]); // uploads and promotes p2

    const partJobs2 = submitted.filter((j) => j.type === 'intPart').map((j) => (j as any).index);
    expect(partJobs2).toEqual([0, 1, 2]); // p1 was NEVER requested a second time!
    expect(w.stats().uploads!.intCount).toBe(3);
    expect(w.stats().intParts).toMatchObject({ resident: 2, kept: 1, uploaded: 3, unloaded: 1, indexReads: 1, parked: 1, cached: 1 });
    expect(destroyedBuffers.length).toBe(0); // p0 is parked in the interior-part GPU LRU (round 20)

    // Step 3: camera leaves interior reach (x=50000) -> p1 & p2 unload, intIndex stays cached
    w.update([50000, 0, 200]);
    expect(w.stats().intParts!.resident).toBe(0);
    expect(w.stats().intParts!.unloaded).toBe(3);

    // Step 4: returning to x=1500 reuses cached intBoxes without a second intIndex job
    w.update([1500, 0, 200]);
    await flush();
    w.update([1500, 0, 200]);
    expect(w.stats().intParts!.indexReads).toBe(1);
    expect(w.stats().intParts!.resident).toBe(2);

    // Step 5: switching to legacy mode (&intparts=0) cleanly clears intParts and submits monolithic 'int' job
    w.perPlacementInteriors = false;
    w.update([1700, 0, 200]); // >150 moved triggers plan
    await flush();
    w.update([1700, 0, 200]);
    expect(w.stats().intParts!.resident).toBe(0);
    expect(submitted.some((j) => j.type === 'int')).toBe(true);

    w.dispose();
  });

  it('caches intIndex packed boxes in DerivedStore with aligned Float32Array roundtrip', async () => {
    const store = new Map<string, Uint8Array>();
    const cache: DerivedStore = {
      get: async (k) => store.get(k) ?? null,
      put: async (k, b) => { store.set(k, b); },
    };
    const s = makeSector(99, 0, 0, 0); // no .sidi -> 0 boxes
    const h = await createHandler({ fs: {} as any, supportsBC: false, cache, lazy: true });
    // First call hits cache directly when pre-seeded with unaligned subarray view
    const raw = new Uint8Array(1 + 24);
    const view = new Float32Array([10, 20, 30, 40, 50, 60]);
    raw.set(new Uint8Array(view.buffer), 1);
    const key = 'test_metr-99-int0-idx';
    store.set(key, raw.subarray(1)); // byteOffset === 1 (unaligned)
    const r = await h.run({ type: 'intIndex', sector: s, metr: 'test.metr' });
    expect(r.result.type).toBe('intIndex');
    if (r.result.type === 'intIndex') {
      expect([...r.result.boxes]).toEqual([10, 20, 30, 40, 50, 60]);
    }
    // Empty cache entry (0 placements) also hits cleanly
    store.set(key, new Uint8Array(0));
    const r0 = await h.run({ type: 'intIndex', sector: s, metr: 'test.metr' });
    expect(r0.result.type).toBe('intIndex');
    if (r0.result.type === 'intIndex') {
      expect(r0.result.boxes.length).toBe(0);
    }
  });
});
