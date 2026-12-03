import { describe, expect, it } from 'vitest';
import { affordable, otherDistrict, persistedDiff, problemsSince, type Persisted } from '../src/e2e/firsthour-lib';

describe('firsthour: problems per step', () => {
  it('counts only what a step added, and all of a new client', () => {
    const a = {}, b = {};
    const first = problemsSince(null, a, ['x']);
    expect(first.problems).toEqual(['x']);
    expect(problemsSince(first.mark, a, ['x']).problems).toEqual([]);
    expect(problemsSince(first.mark, a, ['x', 'y']).problems).toEqual(['y']);
    // after the relog: a new client's list starts again
    expect(problemsSince(first.mark, b, ['z']).problems).toEqual(['z']);
    // a capped history that shrank does not skip the new ones
    expect(problemsSince({ owner: a, seen: 9 }, a, ['p']).problems).toEqual([]);
  });
});

describe('firsthour: travel and vendor picks', () => {
  it('goes from Richland to Downtown and from anywhere else to Richland', () => {
    expect(otherDistrict(1)).toEqual({ logical: 2, hardline: 7 });
    expect(otherDistrict(2)).toEqual({ logical: 1, hardline: 152 });
    expect(otherDistrict(null)).toEqual({ logical: 1, hardline: 152 });
  });
  it('lists what we can pay for, cheapest first, ties by GOID', () => {
    const stock = [{ goid: 5, price: 300 }, { goid: 3, price: 100 }, { goid: 2, price: 100 }, { goid: 9, price: 0 }, { goid: 1, price: 900 }];
    expect(affordable(stock, 500).map((s) => s.goid)).toEqual([2, 3, 5]);
    expect(affordable(stock, 50)).toEqual([]);
  });
});

describe('firsthour: what a relog keeps', () => {
  const base: Persisted = { district: 2, pos: [100, 50, -20], items: ['1:44010:1', '101:47260:1'], info: 900, exp: 1200, level: 2, mission: 'Delivery' };
  it('passes an identical character, and a position within the tolerance', () => {
    expect(persistedDiff(base, { ...base })).toEqual([]);
    expect(persistedDiff(base, { ...base, pos: [100.5, 50, -20] })).toEqual([]);
  });
  it('names each difference', () => {
    const d = persistedDiff(base, { ...base, district: 1, pos: [300, 50, -20], items: ['1:44010:1'], info: 800, mission: null });
    expect(d).toEqual(['district 2 -> 1', 'position moved 200.0', 'items -[101:47260:1] +[]', 'info 900 -> 800', 'mission Delivery -> null']);
    expect(persistedDiff(base, { ...base, pos: null })).toEqual(['no position']);
  });
});
