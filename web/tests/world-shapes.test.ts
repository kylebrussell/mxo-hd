import { describe, expect, it } from 'vitest';
import { newGpuBatch } from '../src/world/world';
import type { BundleBatch, StyleDesc } from '../src/world/bundle';

// docs/PERF.md frame round 11: every GPU batch has every field it ever gets from the start, in one order, so all batches
// share one object shape (World.draw's per-frame loop read them megamorphically before).

const batch = (o: Partial<BundleBatch> = {}): BundleBatch => ({
  layout: 1, texture: 5, env: 0, lightmap: '', style: 0, firstIndex: 0, indexCount: 6, baseVertex: 0, min: [0, 0, 0], max: [2, 4, 6], ...o,
});
const style = { blend: 'opaque', depthWrite: true } as unknown as StyleDesc;

describe('world batch shape', () => {
  it('batches with and without the optional fields have the same keys in the same order', () => {
    const a = newGpuBatch(batch(), style, false), b = newGpuBatch(batch({ bump: 7, lightmap: '1:2' }), style, true);
    expect(Object.keys(a)).toEqual(Object.keys(b));
    for (const k of ['pipeline', 'caster', 'mg', 'mgOk', 'mgEpoch', 'mgVer', 'lg', 'lgOk', 'lgEpoch', 'lgVer']) expect(Object.keys(a)).toContain(k);
  });

  it('keeps the batch fields and the centre of its box', () => {
    const x = batch({ bump: 7 }), g = newGpuBatch(x, style, true);
    expect(g).toMatchObject({ layout: 1, texture: 5, bump: 7, indexCount: 6, blended: true, desc: style, centre: [1, 2, 3] });
    expect(g.min).toBe(x.min);
  });
});
