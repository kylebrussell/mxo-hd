import { describe, expect, it } from 'vitest';
import { packRsi } from '../src/game/rsi-pack';
import { hex } from '../src/net/protocol';

/** The fields read back MSB first, for checking a packing independently of packRsi's tables. */
function readBits(b: Uint8Array, widths: number[]) {
  const bits = Array.from(b.subarray(0, 13), (x) => x.toString(2).padStart(8, '0')).join('');
  let p = 0;
  return widths.map((w) => { const v = parseInt(bits.slice(p, p + w), 2); p += w; return v; });
}

describe('rsivalues -> RSIDescription (PacketsUtils.getRSIBytes)', () => {
  it('packs a male row in the server order and widths', () => {
    //            sex body hat face shirt coat pants shoes gloves glasses hair fdet shc pc cc sc gc hc skin tat fdc leg
    const row = [0, 2, 33, 17, 9, 40, 21, 50, 3, 7, 19, 5, 44, 11, 12, 9, 6, 22, 30, 5, 6, 0];
    const b = packRsi(row);
    expect(b.length).toBe(15);
    expect(b[13]).toBe(0); expect(b[14]).toBe(0);
    const w = [1, 2, 6, 5, 1, 5, 6, 5, 6, 5, 5, 5, 4, 6, 5, 5, 4, 4, 5, 5, 2, 3, 3, 6];
    expect(w.reduce((a, x) => a + x, 0)).toBe(104);
    expect(readBits(b, w)).toEqual([0, 2, 33, 17, 0, 9, 40, 21, 50, 3, 7, 19, 5, 44, 11, 12, 9, 6, 22, 30, 0, 5, 6, 0]);
  });

  it('packs a female row (leggings after hair, gloves 6 bits)', () => {
    const row = [1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 1, 2, 3, 4, 5, 9];
    const w = [1, 2, 6, 5, 1, 5, 5, 5, 5, 6, 5, 5, 4, 4, 6, 5, 5, 4, 4, 5, 5, 2, 3, 3, 3];
    expect(w.reduce((a, x) => a + x, 0)).toBe(104);
    expect(readBits(packRsi(row), w)).toEqual([1, 1, 2, 3, 0, 4, 5, 6, 7, 8, 9, 10, 9, 11, 12, 13, 14, 15, 1, 2, 3, 0, 4, 5, 0]);
  });

  it('all zeros is all zeros; short rows are refused', () => {
    expect(hex(packRsi(new Array(22).fill(0)))).toBe('00'.repeat(15));
    expect(() => packRsi([0, 1])).toThrow();
  });
});
