import { describe, expect, it } from 'vitest';
import { placeBundle } from '../src/world/hlod';
import type { SectorBundle } from '../src/world/bundle';

function bundle(): SectorBundle {
  // one triangle (layout PNT, 8 floats per vertex), normal +x
  const v = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 100, 0, 0, 1, 0, 0, 0, 0, 0, 50, 200, 1, 0, 0, 0, 0]);
  return {
    sector: 1, layer: 'ext', tier: 2, vertices: v, indices: new Uint32Array([0, 1, 2]), lmVertices: new Float32Array(0), lmIndices: new Uint32Array(0),
    batches: [{ layout: 0, texture: 0, env: 0, lightmap: '', style: 0, firstIndex: 0, indexCount: 3, baseVertex: 0, min: [0, 0, 0], max: [100, 50, 200] }],
    styles: [], min: [0, 0, 0], max: [100, 50, 200], stats: {} as SectorBundle['stats'],
  };
}

describe('placeBundle', () => {
  it('moves positions and boxes by the offset with no yaw', () => {
    const b = placeBundle(bundle(), { x: 1000, z: -500, yaw: 0 });
    expect(Array.from(b.vertices.subarray(0, 3))).toEqual([1000, 0, -500]);
    expect(b.min).toEqual([1000, 0, -500]);
    expect(b.max).toEqual([1100, 50, -300]);
    expect(b.batches[0].min).toEqual([1000, 0, -500]);
  });
  it('turns positions and normals by the yaw', () => {
    const b = placeBundle(bundle(), { x: 0, z: 0, yaw: Math.PI / 2 });
    // (100, 0) -> (0, 100); normal +x -> +z
    expect(b.vertices[8]).toBeCloseTo(0);
    expect(b.vertices[10]).toBeCloseTo(100);
    expect(b.vertices[3]).toBeCloseTo(0);
    expect(b.vertices[5]).toBeCloseTo(1);
    expect(b.min[0]).toBeCloseTo(-200);
    expect(b.max[2]).toBeCloseTo(100);
  });
});
