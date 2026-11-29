import { describe, expect, it } from 'vitest';
import { packRing, unpackRing } from '../src/workers/handler';
import { decodeBundle, encodeBundle, type SectorBundle } from '../src/world/bundle';

describe('near-ring cache file (docs/PERF.md)', () => {
  it('round-trips parts at 4-byte aligned offsets', () => {
    const parts: [string, Uint8Array][] = [['a', new Uint8Array([1, 2, 3])], ['tex-1-bc', new Uint8Array([9])], ['b', new Uint8Array(0)]];
    const out = unpackRing(packRing(parts));
    expect(out.map(([k]) => k)).toEqual(['a', 'tex-1-bc', 'b']);
    expect(out.map(([, b]) => [...b])).toEqual([[1, 2, 3], [9], []]);
    for (const [, b] of out) expect(b.byteOffset % 4).toBe(0);
  });

  it('keeps a bundle decodable from its view into the file', () => {
    const b: SectorBundle = {
      sector: 7, layer: 'ext', tier: 0, batches: [], styles: [], min: [0, 0, 0], max: [1, 1, 1], stats: { buildMs: 1 } as SectorBundle['stats'],
      vertices: new Float32Array([1, 2, 3]), indices: new Uint32Array([0, 1, 2]), lmVertices: new Float32Array(0), lmIndices: new Uint32Array(0),
    };
    const [[, part]] = unpackRing(packRing([['odd', new Uint8Array(5)], ['x', encodeBundle(b)]]).subarray(0)).slice(1);
    const d = decodeBundle(part);
    expect(d.sector).toBe(7);
    expect([...d.vertices]).toEqual([1, 2, 3]);
    expect([...d.indices]).toEqual([0, 1, 2]);
  });
});
