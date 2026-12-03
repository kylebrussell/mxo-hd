import { afterEach, describe, expect, it } from 'vitest';
import { isStaOptEnabled, loadSta, parseSta, parseStaLegacy, setStaOptEnabled, type StaStore } from '../src/ui/install/sta';

function buildSta(entries: { id: number; codes: number[]; extraOddByte?: boolean }[]): Uint8Array {
  let total = 4;
  for (const e of entries) total += 8 + e.codes.length * 2 + (e.extraOddByte ? 1 : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 1, true);
  let p = 4;
  for (const e of entries) {
    const byteLen = e.codes.length * 2 + (e.extraOddByte ? 1 : 0);
    dv.setUint32(p, e.id >>> 0, true);
    dv.setUint32(p + 4, byteLen, true);
    p += 8;
    for (let i = 0; i < e.codes.length; i++) dv.setUint16(p + i * 2, e.codes[i], true);
    if (e.extraOddByte) out[p + byteLen - 1] = 0x7f;
    p += byteLen;
  }
  return out;
}

const codesOf = (s: string, nul = true): number[] => {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  if (nul) out.push(0);
  return out;
};

describe('STA TextDecoder parseSta and per-store loadSta cache (frame round 23)', () => {
  afterEach(() => setStaOptEnabled(true));

  it('matches parseStaLegacy across ASCII, Unicode, leading BOM, embedded NUL, odd lengths, and high uint32 IDs', () => {
    const raw = buildSta([
      { id: 0x010003dd, codes: codesOf('Area') },
      { id: 0x80000001, codes: [0] }, // empty string
      { id: 0x80000002, codes: [] }, // zero-length record
      { id: 0x02001234, codes: [0xfeff, ...codesOf('BOM-prefixed')] }, // leading BOM preserved
      { id: 0x02001235, codes: [...codesOf('before', true), ...codesOf('after', true)] }, // stops at first NUL
      { id: 0x02001236, codes: codesOf('café — Ω', false), extraOddByte: true }, // odd length, no trailing NUL
      { id: 0xc60020b4, codes: codesOf('You need %4I more Inner Strength.') },
    ]);
    // Also test non-zero byteOffset view
    const padded = new Uint8Array(raw.length + 3);
    padded.set(raw, 3);
    const view = padded.subarray(3);

    const fast = parseSta(view);
    const legacy = parseStaLegacy(view);
    expect(fast).toEqual(legacy);
    expect(fast.get(0x010003dd)).toBe('Area');
    expect(fast.get(0x80000001)).toBe('');
    expect(fast.get(0x80000002)).toBe('');
    expect(fast.get(0x02001234)).toBe('\ufeffBOM-prefixed');
    expect(fast.get(0x02001235)).toBe('before');
    expect(fast.get(0x02001236)).toBe('café — Ω');
    expect(fast.get(0xc60020b4)).toBe('You need %4I more Inner Strength.');
  });

  it('deduplicates concurrent and sequential loadSta calls per store, retries after error, and respects setStaOptEnabled(false)', async () => {
    const payload = buildSta([{ id: 7, codes: codesOf('Shared') }]);
    let readsA = 0, readsB = 0;
    const storeA: StaStore = { read: async () => { readsA++; return payload; } };
    const storeB: StaStore = { read: async () => { readsB++; return payload; } };

    const [m1, m2] = await Promise.all([loadSta(storeA, 0x02000016), loadSta(storeA, 0x02000016)]);
    const m3 = await loadSta(storeA, 0x02000016);
    const mB = await loadSta(storeB, 0x02000016);

    expect(readsA).toBe(1);
    expect(readsB).toBe(1);
    expect(m1).toBe(m2);
    expect(m1).toBe(m3);
    expect(m1).not.toBe(mB);
    expect(m1.get(7)).toBe('Shared');

    // Rejected read is not pinned in the cache
    let failOnce = true;
    const flaky: StaStore = {
      read: async () => {
        if (failOnce) { failOnce = false; throw new Error('transient'); }
        return payload;
      },
    };
    await expect(loadSta(flaky, 1)).rejects.toThrow('transient');
    expect((await loadSta(flaky, 1)).get(7)).toBe('Shared');

    // &stacache=0 bypasses cache and uses legacy decoder
    setStaOptEnabled(false);
    expect(isStaOptEnabled()).toBe(false);
    const mOff1 = await loadSta(storeA, 0x02000016);
    const mOff2 = await loadSta(storeA, 0x02000016);
    expect(readsA).toBe(3);
    expect(mOff1).not.toBe(mOff2);
    expect(mOff1.get(7)).toBe('Shared');
  });
});
