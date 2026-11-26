import { describe, expect, it } from 'vitest';
import { districtOf, otherDistricts, placement } from '../src/world/districts';
import { mergeSilhouettes } from '../src/world/hlod';
import type { SectorBundle } from '../src/world/bundle';

describe('other districts on the horizon (docs/PERF.md, [lod])', () => {
  it('names the three districts by their .metr and places the others', () => {
    expect(districtOf('resource/worlds/final_world/slums_barrens_full.metr')).toBe('slums');
    expect(districtOf('resource/worlds/loading_area/la.metr')).toBeNull();
    expect(otherDistricts('resource/worlds/final_world/slums_barrens_full.metr').map((o) => o.key)).toEqual(['downtown', 'international']);
  });
  it('composes placements through the city frame (and back)', () => {
    const t = { a: { x: 100, z: 0, yaw: 90 }, b: { x: 0, z: 0, yaw: 0 } } as never;
    const p = placement('a' as never, 'b' as never, t);
    // b's origin is at city (0,0); a's frame has its origin at city (100,0) turned 90 degrees
    expect(p.yaw).toBeCloseTo(-Math.PI / 2);
    expect(Math.hypot(p.x, p.z)).toBeCloseTo(100);
  });
  it('merges silhouettes into one batch with indices rebased and the placement applied', () => {
    const part = (x: number): SectorBundle => ({
      sector: 1, layer: 'slod', tier: 0, styles: [{ flat: true } as never], min: [0, 0, 0], max: [1, 1, 1],
      batches: [{ layout: 0, texture: 0, env: 0, lightmap: '', style: 0, firstIndex: 0, indexCount: 3, baseVertex: 0, min: [0, 0, 0], max: [1, 1, 1] }],
      vertices: new Float32Array([x, 0, 0, 0, 1, 0, 0, 0, x + 1, 0, 0, 0, 1, 0, 0, 0, x, 1, 0, 0, 1, 0, 0, 0]), indices: new Uint32Array([0, 1, 2]),
      lmVertices: new Float32Array(0), lmIndices: new Uint32Array(0), stats: {} as never,
    });
    const m = mergeSilhouettes([part(0), part(10)], -1, { x: 5, z: 0, yaw: 0 });
    expect(m.batches).toHaveLength(1);
    expect([...m.indices]).toEqual([0, 1, 2, 3, 4, 5]);
    expect(m.min[0]).toBe(5);
    expect(m.max[0]).toBe(16);
  });
});
