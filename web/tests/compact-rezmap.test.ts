import { afterEach, describe, expect, it } from 'vitest';
import { RezMap, REZ_FLAG_LOOSE, REZ_FLAG_PACKED, isCompactRezMapEnabled, setCompactRezMapEnabled } from '../src/formats/rezmap';
import { AssetStore } from '../src/assets';
import { MemoryFS } from '../src/vfs';
import * as S from './synth';

afterEach(() => setCompactRezMapEnabled(true));

describe('compact RezMap (frame round 24)', () => {
  it('matches parseLegacy across packed, loose, high-uint32, and missing records', () => {
    const bytes = S.rezmapFile(
      [
        { rid: 0x28000549, pack: 'textures_5.pkb', offset: 100, size: 50, type: 0x100 },
        { rid: 0x80000549, pack: 'props.pkb', offset: 0, size: 9, type: 0x1e00 }, // same bucket (0x149), high bit set
        { rid: 0xffffffff, pack: 'worlds_5d.pkb', offset: 4096, size: 1234, type: 0x20200 },
      ],
      [
        { rid: 0x36000400, path: 'resource/music/test.wav' },
        { rid: 0x96000400, path: 'environment/calendar/clearday.tsec' },
      ],
    );
    // Test with a non-zero byteOffset view as well.
    const padded = new Uint8Array(bytes.length + 17);
    padded.set(bytes, 13);
    const slice = padded.subarray(13, 13 + bytes.length);

    const legacy = RezMap.parseLegacy(slice);
    const compact = RezMap.parseCompact(slice);

    expect(compact.version).toBe(legacy.version);
    expect(compact.size).toBe(legacy.size);
    expect(compact.strings).toEqual(legacy.strings);
    for (const [rid, exp] of legacy.records) {
      expect(compact.has(rid)).toBe(true);
      expect(compact.get(rid)).toEqual(exp);
    }
    // Negative signed int32 wraps to uint32 via >>> 0.
    expect(compact.has(-1)).toBe(true);
    expect(compact.get(-1)).toEqual(legacy.get(0xffffffff));
    expect(compact.has(0x12345678)).toBe(false);
    expect(compact.get(0x12345678)).toBeUndefined();
    // Does not materialize `_records` until `.records` is explicitly read.
    expect((compact as any)._records).toBeUndefined();
    expect(compact.records).toEqual(legacy.records);
    expect((compact as any)._records).toBeInstanceOf(Map);
  });

  it('handles out-of-bucket records and duplicate rids with Map last-wins parity', () => {
    const bytes = S.rezmapFile([
      { rid: 0x00000001, pack: 'a.pkb', offset: 10, size: 20 },
      { rid: 0x00000001, pack: 'b.pkb', offset: 30, size: 40 },
    ]);
    // Corrupt the rid inside bucket 1 so it belongs to a different bucket hash (forces unbucketed fallback).
    const mutated = bytes.slice();
    const dv = new DataView(mutated.buffer);
    const offBytes = dv.getUint32(0x14, true);
    const blobBytes = dv.getUint32(0x18, true);
    const recBase = 0x20 + offBytes + blobBytes + 1024 * 8;
    dv.setUint32(recBase, 0x00000002, true);
    dv.setUint32(recBase + 56, 0x00000002, true);

    const legacy = RezMap.parseLegacy(mutated);
    const compact = RezMap.parseCompact(mutated);
    expect(compact.has(2)).toBe(true);
    expect(compact.get(2)).toEqual(legacy.get(2));
    expect(compact.get(2)?.pack).toBe('b.pkb');
    expect(compact.get(2)?.offset).toBe(30);
    expect(compact.has(1)).toBe(false);
  });

  it('handles non-packed, non-loose records and empty packed string indices identically', () => {
    const bytes = S.rezmapFile([{ rid: 0x42, pack: 'a.pkb', offset: 7, size: 8 }]);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const recBase = 0x20 + dv.getUint32(0x14, true) + dv.getUint32(0x18, true) + 1024 * 8;

    // Neither packed nor loose
    const other = bytes.slice();
    new DataView(other.buffer).setUint32(recBase + 4, 0, true);
    expect(RezMap.parseCompact(other).get(0x42)).toEqual(RezMap.parseLegacy(other).get(0x42));
    expect('pack' in RezMap.parseCompact(other).get(0x42)!).toBe(false);
    expect('path' in RezMap.parseCompact(other).get(0x42)!).toBe(false);

    // Packed with string index 0
    const noPack = bytes.slice();
    new DataView(noPack.buffer).setUint32(recBase + 4, REZ_FLAG_PACKED, true);
    new DataView(noPack.buffer).setUint32(recBase + 8, 0, true);
    expect(RezMap.parseCompact(noPack).get(0x42)).toEqual(RezMap.parseLegacy(noPack).get(0x42));

    // Loose with no components
    const emptyLoose = bytes.slice();
    new DataView(emptyLoose.buffer).setUint32(recBase + 4, REZ_FLAG_LOOSE, true);
    new DataView(emptyLoose.buffer).setUint32(recBase + 8, 0, true);
    expect(RezMap.parseCompact(emptyLoose).get(0x42)).toEqual(RezMap.parseLegacy(emptyLoose).get(0x42));
  });

  it('honors setCompactRezMapEnabled(false) for &compactrez=0 A/B and works with AssetStore.has()', async () => {
    const p = S.pack('p.pkb', [{ rid: 0x1001, data: new Uint8Array([1, 2, 3, 4]) }]);
    const fs = new MemoryFS().set('rezmap.ltb', S.rezmapFile(p.res)).set('packmaps/p.pkb', p.bytes);

    expect(isCompactRezMapEnabled()).toBe(true);
    const compactStore = await AssetStore.open(fs);
    expect((compactStore.rez as any)._records).toBeUndefined();
    expect(compactStore.has(0x1001)).toBe(true);
    expect(compactStore.has(0x9999)).toBe(false);
    expect(await compactStore.read(0x1001)).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect((compactStore.rez as any)._records).toBeUndefined();

    setCompactRezMapEnabled(false);
    expect(isCompactRezMapEnabled()).toBe(false);
    const legacyStore = await AssetStore.open(fs);
    expect((legacyStore.rez as any)._records).toBeInstanceOf(Map);
    expect(legacyStore.has(0x1001)).toBe(true);
    expect(await legacyStore.read(0x1001)).toEqual(new Uint8Array([1, 2, 3, 4]));
  });
});
