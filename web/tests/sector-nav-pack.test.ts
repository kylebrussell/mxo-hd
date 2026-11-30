import { describe, expect, it } from 'vitest';
import { buildSectorNavPack, navPackKey, packSectorNav, unpackSectorNav, type SectorNavPack } from '../src/world/sector-nav-pack';

/** docs/PERF.md "Hosted load": a sector's nav and statics as one derived entry. */
describe('sector nav pack', () => {
  it('round-trips regions and statics', () => {
    const p: SectorNavPack = {
      regions: [[{ a: 0, b: 1, c: 0, d: -400, edges: [{ region: 0xffff, polygon: 0, nx: 1, nz: 0, x: 10.5, z: -3 }], minX: 0, minZ: -3, maxX: 10.5, maxZ: 4, winding: 1 }], []],
      outdoorRegions: 1,
      statics: [{ key: 's1', mxoId: 7, sector: 915, staticId: 3, goid: 645, pos: [1, 2, 3], quat: [0, 0, 0, 1], yaw: 0.5, source: 'prefab', door: true } as any],
    };
    const d = unpackSectorNav(packSectorNav(p));
    expect(d).toEqual(p);
  });

  it('keys by world and sector, versioned', () => {
    expect(navPackKey('resource/worlds/final_world/slums_barrens_full.metr', 915)).toBe('navpack-ource_worlds_final_world_slums_barrens_full_metr-915-v2' /* last 48 chars, as bundle keys */);
  });

  it('asks for the sector records together and fails without a .nav', async () => {
    const asked: number[] = [];
    const src = { has: () => true, read: (rid: number) => { asked.push(rid); return Promise.reject(new Error('missing')); } };
    await expect(buildSectorNavPack(src, { index: 1, nav: 11, sid: 12, sidi: 13, sidg: 14 } as any, new Map())).rejects.toThrow();
    expect(asked.sort()).toEqual([11, 12, 13, 14]);
  });
});
