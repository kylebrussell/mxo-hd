import { describe, expect, it } from 'vitest';
import { aabbClassify, aabbVisible, frustumPlanes, mul4, perspectiveReversedLH, viewLH } from '../src/render/math';
import { clipPlanesZ01 } from '../src/render/post/shadows';
import { boxDistanceXZ } from '../src/world/quality';
import { DRAW_CLUSTER_SIDE, World, groupIntoClusters, maxBoxDistanceXZ } from '../src/world/world';
import type { SectorInfo } from '../src/formats/metr';
import type { SectorBundle } from '../src/world/bundle';
import type { Job, JobResult } from '../src/workers/protocol';

// docs/PERF.md frame round 17: 2x2 spatial sector clusters cull out-of-frustum groups in one AABB test and skip
// per-bundle / per-batch frustum checks for clusters wholly inside the frustum.

describe('aabbClassify', () => {
  it('matches aabbVisible and is sound for sub-boxes across 500 perspective and orthographic tests', () => {
    let seed = 0x517cc1b7;
    const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
    const proj = perspectiveReversedLH(Math.PI / 3, 16 / 9, 10);
    const vp = mul4(proj, viewLH({ pos: [20000, 500, 20000], yaw: 0.7, pitch: -0.05 }));
    const perspPlanes = frustumPlanes(vp);
    // Simple orthographic matrix covering [-10000..10000] x [-5000..5000] x [0..20000]
    const ortho = new Float32Array([
      1 / 10000, 0, 0, 0,
      0, 1 / 5000, 0, 0,
      0, 0, 1 / 20000, 0,
      0, 0, 0, 1,
    ]);
    const orthoPlanes = clipPlanesZ01(ortho);

    for (const planes of [perspPlanes, orthoPlanes]) {
      let nOut = 0, nInt = 0, nIn = 0;
      for (let i = 0; i < 250; i++) {
        const x0 = (rand() - 0.3) * 80000;
        const y0 = (rand() - 0.5) * 4000;
        const z0 = (rand() - 0.3) * 80000;
        const dx = 1000 + rand() * 8000;
        const dy = 200 + rand() * 1500;
        const dz = 1000 + rand() * 8000;
        const min = [x0, y0, z0], max = [x0 + dx, y0 + dy, z0 + dz];
        const cls = aabbClassify(planes, min, max);
        expect(cls !== 0).toBe(aabbVisible(planes, min, max));
        if (cls === 0) nOut++; else if (cls === 1) nInt++; else nIn++;
        // Any sub-box inside [min..max] must agree with 0 (outside) and 2 (wholly inside)
        if (cls === 0 || cls === 2) {
          for (let s = 0; s < 4; s++) {
            const sx0 = x0 + rand() * dx * 0.5, sy0 = y0 + rand() * dy * 0.5, sz0 = z0 + rand() * dz * 0.5;
            const smin = [sx0, sy0, sz0];
            const smax = [sx0 + rand() * (x0 + dx - sx0), sy0 + rand() * (y0 + dy - sy0), sz0 + rand() * (z0 + dz - sz0)];
            expect(aabbVisible(planes, smin, smax)).toBe(cls === 2);
            expect(aabbClassify(planes, smin, smax)).toBe(cls);
          }
        }
      }
      expect(nOut).toBeGreaterThan(20);
      expect(nIn).toBeGreaterThan(5);
    }
  });
});

describe('groupIntoClusters & maxBoxDistanceXZ', () => {
  it('partitions sectors into 2x2 cells with conservative distance bounds', () => {
    const sectors: { info: Pick<SectorInfo, 'min' | 'max'> }[] = [];
    for (let gx = -4; gx < 6; gx++) {
      for (let gz = -4; gz < 6; gz++) {
        sectors.push({
          info: {
            min: [gx * 10000, -100, gz * 10000],
            max: [(gx + 1) * 10000, 4000, (gz + 1) * 10000],
          },
        });
      }
    }
    const clusters = groupIntoClusters(sectors, DRAW_CLUSTER_SIDE);
    expect(clusters.length).toBe(25);
    expect(clusters.reduce((n, cl) => n + cl.sectors.length, 0)).toBe(100);
    const pts: [number, number, number][] = [[0, 0, 0], [17320, 500, 2693], [-32000, 0, 41000]];
    for (const p of pts) {
      for (const cl of clusters) {
        const lo = boxDistanceXZ(p, cl.infoMin, cl.infoMax);
        const hi = maxBoxDistanceXZ(p, cl.infoMin, cl.infoMax);
        for (const s of cl.sectors) {
          const d = boxDistanceXZ(p, s.info.min, s.info.max);
          expect(d).toBeGreaterThanOrEqual(lo - 1e-6);
          expect(d).toBeLessThanOrEqual(hi + 1e-6);
        }
      }
    }
  });
});

describe('World cluster culling parity', () => {
  function makeBundle(sector: number, x0: number, z0: number, empty = false): SectorBundle {
    if (empty) {
      return {
        sector, layer: 'ext', tier: 0,
        vertices: new Float32Array(0), indices: new Uint32Array(0),
        lmVertices: new Float32Array(0), lmIndices: new Uint32Array(0),
        batches: [], styles: [], min: [0, 0, 0], max: [0, 0, 0],
        stats: { prefabs: 0, props: 0, interiors: 0, missing: 0, triangles: 0, vertices: 0, buildMs: 0, bytesRead: 0 },
      };
    }
    return {
      sector, layer: 'ext', tier: 0,
      vertices: new Float32Array([
        x0 + 1000, 0, z0 + 1000, 0, 1, 0, 0, 0,
        x0 + 9000, 0, z0 + 1000, 0, 1, 0, 1, 0,
        x0 + 1000, 500, z0 + 9000, 0, 1, 0, 0, 1,
      ]),
      indices: new Uint32Array([0, 1, 2]),
      lmVertices: new Float32Array(0), lmIndices: new Uint32Array(0),
      batches: [{
        layout: 0, texture: 0, env: 0, lightmap: '', style: 0,
        firstIndex: 0, indexCount: 3, baseVertex: 0,
        min: [x0 + 1000, 0, z0 + 1000], max: [x0 + 9000, 500, z0 + 9000],
      }],
      styles: [{
        blend: 'opaque', src: 0, dst: 0, cull: 'back', depthWrite: true, depthTest: true,
        alphaTest: false, alphaRef: 0, env: false, fullbright: false,
      }],
      min: [x0 + 1000, 0, z0 + 1000], max: [x0 + 9000, 500, z0 + 9000],
      stats: { prefabs: 1, props: 0, interiors: 0, missing: 0, triangles: 1, vertices: 3, buildMs: 0, bytesRead: 0 },
    };
  }

  it('draws identical scene and shadow calls/triangles with clusterCull on vs off, and skips empty bundles', async () => {
    (globalThis as any).GPUBufferUsage ??= { VERTEX: 0x20, INDEX: 0x10, COPY_DST: 0x08, UNIFORM: 0x40 };
    const infos: SectorInfo[] = [];
    let idx = 0;
    for (let gx = 10; gx < 16; gx++) {
      for (let gz = 10; gz < 16; gz++) {
        infos.push({
          index: idx++,
          name: `s_${gx}_${gz}`,
          path: `sectors/s_${gx}_${gz}`,
          min: [gx * 10000, 0, gz * 10000],
          max: [(gx + 1) * 10000, 2000, (gz + 1) * 10000],
          sid: 1000 + idx,
          sidi: 0,
        } as SectorInfo);
      }
    }

    const exec = {
      size: 1, queued: 0, running: 0,
      submit: async (_k: string, job: Job): Promise<JobResult> => {
        if (job.type === 'slodIndex') return { type: 'slodIndex', index: [] };
        if (job.type === 'sky') return { type: 'sky', sky: { tsecRid: 0, tsec: null, meshes: {} } };
        if (job.type === 'ext') {
          // Make every 5th sector empty (min/max [0,0,0]..[0,0,0]) to ensure cluster AABBs aren't stretched to origin
          return { type: 'bundle', bundle: makeBundle(job.sector.index, job.sector.min[0], job.sector.min[2], job.sector.index % 5 === 0) };
        }
        return { type: 'bundle', bundle: makeBundle(0, 0, 0, true) };
      },
      cancel: () => {}, reprioritise: () => {}, cancelQueued: () => {}, dispose: () => {},
    } as any;

    const fakePipe = {};
    const fakeGroup = {};
    const fakeEnc = () => ({
      setBindGroup: () => {}, setPipeline: () => {}, setVertexBuffer: () => {}, setIndexBuffer: () => {},
      drawIndexed: () => {}, finish: () => ({}),
    });
    const renderer = {
      supportsBC: false, gpuBytes: 0, bufferBytes: 0,
      settings: { settings: { cityHorizon: false, lodFade: false, farTextures: false, otherDistricts: false, gpuCulling: false, worldBundles: false, shadowDecals: true } },
      textures: { bytes: 0, count: 0, epoch: 0, version: 0, has: () => true, add: () => {}, retain: () => {}, release: () => {}, evict: () => false },
      device: {
        createBuffer: () => ({ size: 64, destroy: () => {} }),
        createRenderBundleEncoder: fakeEnc,
        queue: { writeBuffer: () => {} },
      },
      sceneBundleKey: () => 'k',
      sceneBundleDescriptor: () => ({}),
      worldPipelineAsync: () => fakePipe,
      casterPipeline: () => fakePipe,
      materialGroup: () => ({ group: fakeGroup, complete: true }),
      lightmapGroup: () => ({ group: fakeGroup, complete: true }),
      addDrawable: () => {}, removeDrawable: () => {}, pruneGroups: () => {},
    } as any;

    const w = await World.create(renderer, {} as any, 'test.metr', {
      infos,
      executor: exec,
      quality: { near: 120000, mid: 120000, far: 120000, slod: 120000, interior: 0, lightmaps: false, lodBias: 1, uploadMBPerFrame: 64, textureBudgetMB: 64 },
    });
    w.reuseDraw = false;
    w.reuseShadow = false;

    const eye: [number, number, number] = [130000, 500, 130000];
    w.update(eye);
    await new Promise((r) => setTimeout(r, 0));
    w.update(eye);

    const proj = perspectiveReversedLH(Math.PI / 3, 16 / 9, 10);
    const fakePass = { setBindGroup: () => {}, executeBundles: () => {} } as any;

    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const vp = mul4(proj, viewLH({ pos: eye, yaw, pitch: -0.05 }));
      const planes = frustumPlanes(vp);
      const frame = (stats: { drawCalls: number; triangles: number }) => ({
        pass: fakePass, frameGroup: fakeGroup, viewProjNoJitter: vp, planes, eye, stats,
      }) as any;

      w.clusterCull = true;
      const onStats = { drawCalls: 0, triangles: 0 };
      w.draw(frame(onStats));

      w.clusterCull = false;
      const offStats = { drawCalls: 0, triangles: 0 };
      w.draw(frame(offStats));

      expect(onStats).toEqual(offStats);
      expect(onStats.drawCalls).toBeGreaterThan(0);

      // Shadow pass parity using a cascade box centered near [120000..145000]
      const cx = eye[0] + Math.sin(yaw) * 15000, cz = eye[2] + Math.cos(yaw) * 15000;
      const svp = new Float32Array([
        1 / 12000, 0, 0, 0,
        0, 1 / 5000, 0, 0,
        0, 0, 1 / 12000, 0,
        -cx / 12000, 0, -cz / 12000, 1,
      ]);
      const sPlanes = clipPlanesZ01(svp);
      const sctx = (stats: { drawCalls: number; triangles: number }) => ({
        pass: fakePass, cascade: 0, viewProj: svp, planes: sPlanes, group: fakeGroup,
        visible: (mn: number[], mx: number[]) => aabbVisible(sPlanes, mn, mx), stats,
      }) as any;

      w.clusterCull = true;
      const sOn = { drawCalls: 0, triangles: 0 };
      w.drawShadow(sctx(sOn));

      w.clusterCull = false;
      const sOff = { drawCalls: 0, triangles: 0 };
      w.drawShadow(sctx(sOff));

      expect(sOn).toEqual(sOff);
    }

    expect(w.clusterCullStats.sceneCulled).toBeGreaterThan(0);
    expect(w.clusterCullStats.shadowCulled).toBeGreaterThan(0);

    // Move out of range so some sectors unload and verify incremental swap-remove keeps parity
    w.setQuality({ near: 25000, mid: 25000, far: 25000, slod: 25000, interior: 0, lightmaps: false, lodBias: 1, uploadMBPerFrame: 64, textureBudgetMB: 64 });
    w.update([100000, 500, 100000]);
    const vp2 = mul4(proj, viewLH({ pos: [100000, 500, 100000], yaw: 0.7, pitch: -0.05 }));
    const planes2 = frustumPlanes(vp2);
    const on2 = { drawCalls: 0, triangles: 0 }, off2 = { drawCalls: 0, triangles: 0 };
    w.clusterCull = true;
    w.draw({ pass: fakePass, frameGroup: fakeGroup, viewProjNoJitter: vp2, planes: planes2, eye: [100000, 500, 100000], stats: on2 } as any);
    w.clusterCull = false;
    w.draw({ pass: fakePass, frameGroup: fakeGroup, viewProjNoJitter: vp2, planes: planes2, eye: [100000, 500, 100000], stats: off2 } as any);
    expect(on2).toEqual(off2);
    expect(w.stats().clusterCull!.activeScene).toBeLessThan(9);

    w.dispose();
  });
});
