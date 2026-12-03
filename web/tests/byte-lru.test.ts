import { describe, expect, it } from 'vitest';
import { ByteLru, cachedBy, estimateBytes } from '../src/world/byte-lru';

// docs/PERF.md frame round 27: the asset workers' build caches, bounded in bytes.

describe('estimateBytes', () => {
  it('counts typed-array stores once and grows with the graph', () => {
    const verts = new Float32Array(1000);
    const mesh = { vertices: verts, indices: new Uint16Array(300), slot: 1 };
    const one = estimateBytes(mesh);
    expect(one).toBeGreaterThan(4000 + 600);
    expect(estimateBytes({ a: mesh, b: mesh })).toBeLessThan(one + 100); // shared, counted once
    expect(estimateBytes({ v: verts, w: verts.subarray(10, 20) })).toBeLessThan(4000 + 300); // same buffer
    const many = Array.from({ length: 1000 }, (_, i) => ({ pos: [i + 0.5, 2.5, 3.5], id: i }));
    expect(estimateBytes(many)).toBeGreaterThan(1000 * 60);
    expect(estimateBytes(null) + estimateBytes(7) + estimateBytes(undefined)).toBe(0);
  });
});

describe('ByteLru', () => {
  it('evicts the oldest sized entries over the budget and always keeps the newest', () => {
    const c = new ByteLru<number, string>(100);
    c.set(1, 'a'); c.size(1, 40);
    c.set(2, 'b'); c.size(2, 40);
    expect(c.get(1)).toBe('a'); // 1 is now the newest
    c.set(3, 'c'); c.size(3, 40); // 120 > 100: 2 (oldest) goes
    expect([c.has(1), c.has(2), c.has(3), c.bytes]).toEqual([true, false, true, 80]);
    c.set(4, 'd'); c.size(4, 500); // bigger than the budget: everything else goes, it stays
    expect([c.length, c.has(4), c.bytes]).toEqual([1, true, 500]);
    expect(c.stats).toMatchObject({ evicted: 3, hits: 1, entries: 1, bytes: 500 });
  });

  it('never evicts an entry still loading (unsized)', () => {
    const c = new ByteLru<number, string>(10);
    c.set(1, 'loading');
    c.set(2, 'b'); c.size(2, 50);
    expect([c.has(1), c.has(2)]).toEqual([true, true]);
  });

  it('maxEntries caps by count (the &workercache=count A/B)', () => {
    const c = new ByteLru<number, number>(Infinity, 2);
    for (let i = 0; i < 5; i++) { c.set(i, i); c.size(i, 1e6); }
    expect([c.length, c.has(3), c.has(4), c.stats.evicted]).toEqual([2, true, true, 3]);
  });

  it('cachedBy shares the load, sizes it on settle and keeps failures as null', async () => {
    const c = new ByteLru<number, Promise<{ data: Float32Array } | null>>(1 << 20);
    let loads = 0;
    const load = async () => { loads++; return { data: new Float32Array(1024) }; };
    const [a, b] = await Promise.all([cachedBy(c, 7, load), cachedBy(c, 7, load)]);
    expect(a).toBe(b);
    expect(loads).toBe(1);
    await Promise.resolve();
    expect(c.bytes).toBeGreaterThan(4096);
    expect(await cachedBy(c, 8, async () => { throw new Error('missing'); })).toBeNull();
    expect(c.has(8)).toBe(true);
    // a replaced entry is not sized by the old promise
    const slow = cachedBy(c, 9, () => new Promise((r) => setTimeout(() => r({ data: new Float32Array(1 << 16) }), 5)));
    c.set(9, Promise.resolve(null));
    await slow;
    expect(c.bytes).toBeLessThan(1 << 18);
  });
});
