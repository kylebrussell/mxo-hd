import { describe, expect, it } from 'vitest';
import { decodeValue, encodeValue, valueTransfer } from '../src/cache/value-pack';
import { packSky, unpackSky } from '../src/workers/handler';

describe('value pack (docs/PERF.md "Hosted load")', () => {
  it('round-trips objects, typed arrays, Maps and non-finite numbers', () => {
    const v = {
      a: 1, s: 'x', n: null, list: [1, 'two', { three: 3 }], inf: Infinity, nan: NaN, neg: -Infinity,
      f: new Float32Array([1.5, -2]), u16: new Uint16Array([1, 2, 3]), u8: new Uint8Array([9]),
      m: new Map<number, string>([[1, 'a'], [2, 'b']]),
    };
    const d = decodeValue<typeof v>(encodeValue(v));
    expect(d.a).toBe(1); expect(d.s).toBe('x'); expect(d.n).toBeNull();
    expect(d.list).toEqual([1, 'two', { three: 3 }]);
    expect(d.inf).toBe(Infinity); expect(d.neg).toBe(-Infinity); expect(Number.isNaN(d.nan)).toBe(true);
    expect(d.f).toBeInstanceOf(Float32Array); expect([...d.f]).toEqual([1.5, -2]);
    expect([...d.u16]).toEqual([1, 2, 3]); expect([...d.u8]).toEqual([9]);
    expect(d.m).toBeInstanceOf(Map); expect([...d.m]).toEqual([[1, 'a'], [2, 'b']]);
    // every typed array is a view into one buffer, aligned for its element size
    expect(valueTransfer(d)).toHaveLength(1);
    for (const t of [d.f, d.u16]) expect(t.byteOffset % t.BYTES_PER_ELEMENT).toBe(0);
  });

  it('decodes from an unaligned view into a larger buffer', () => {
    const enc = encodeValue({ f: new Float32Array([3, 4]) });
    const big = new Uint8Array(enc.length + 3);
    big.set(enc, 3);
    expect([...decodeValue<{ f: Float32Array }>(big.subarray(3)).f]).toEqual([3, 4]);
  });

  it('keeps the sky and rebuilds its tsec index', () => {
    const prop = { name: 'FogColour', code: 'FOGC', type: 1, param: '', keys: [0], values: new Float32Array([0.5]) };
    const sky = { tsecRid: 7, tsec: { days: 1, slotStep: 1, slots: 1, properties: [prop], byName: new Map([[prop.name, prop]]) }, meshes: { dome: { slot: 0, vertexCount: 1, triangleCount: 0, vertices: new Float32Array(8), indices: new Uint16Array(0) }, moon: null } };
    const d = unpackSky(packSky(sky as any));
    expect(d.tsecRid).toBe(7);
    expect(d.tsec!.byName.get('FogColour')).toBe(d.tsec!.properties[0]);
    expect([...(d.tsec!.properties[0].values)]).toEqual([0.5]);
    expect(d.meshes.dome!.vertices).toBeInstanceOf(Float32Array);
    expect(d.meshes.moon).toBeNull();
  });
});
