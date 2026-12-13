import { describe, expect, it } from 'vitest';
import { ARCHIVE_SLOTS, COMPILE_PENDING_GRACE_MS, COMPILE_RESULTS, NOT_ENOUGH_INFO, archiveCode, compilePendingExpired, compileSeconds, fillName, parseCompileDone, storedCompileRecord, writerRecord } from '../src/net/compile';
import { SocialModel } from '../src/ui/s8social/model';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const model = () => new SocialModel({ rpcs: [], on: () => () => {} } as any, () => ({ charId: 4101, name: 'WebRunner' }));

describe("the Compile window's 60 / 61 (client.dll 0x620836b0, 0x62083820)", () => {
  it('sends 60 <GOID u32> <archive slot u16> 00 <tool slot u8> 01', () => {
    expect(hex(storedCompileRecord(2399, 400, 3))).toBe('60 5f 09 00 00 90 01 00 03 01');
    expect(storedCompileRecord(2399, 400, 3).length).toBe(10); // hds ParseStoredCompile wants a 9-byte body
  });

  it('reads 61 <ResultCode>', () => {
    expect(parseCompileDone(new Uint8Array([0x61, 0x00]))).toBe(0);
    expect(parseCompileDone(new Uint8Array([0x61, 0x04]))).toBe(4);
    expect(parseCompileDone(new Uint8Array([0x60, 0x00]))).toBeNull();
  });

  it('shows the stock strings per result (jump table 0x62082e30), nothing for 2', () => {
    expect(COMPILE_RESULTS[0]).toEqual({ announce: 0x5e0000af, text: 0x5e0000ae });
    expect(COMPILE_RESULTS[1]).toEqual({ announce: 0xaa00007c, text: 0x5e0000b2 });
    expect(COMPILE_RESULTS[2]).toBeNull();
    expect(COMPILE_RESULTS[3]).toEqual({ announce: 0xaa00007c, text: 0x5e0000b7 });
    expect(COMPILE_RESULTS[NOT_ENOUGH_INFO]).toEqual({ announce: 0xaa00007c, text: 0x5e0000d5 });
    expect(COMPILE_RESULTS[5]).toEqual({ announce: 0xaa00007c, text: 0x80000088 });
    expect(fillName('You have failed to Compile %s', 'Health Pill 1.0')).toBe('You have failed to Compile Health Pill 1.0');
  });

  it('reads archive entries as the Compile button does: written codes, stored codes, not abilities', () => {
    expect(archiveCode(400, (2399 << 7) | 10)).toEqual({ slot: 400, goid: 2399, charges: 10, stored: false });
    expect(archiveCode(12, (0x84000000 | (2565 << 7) | 4) >>> 0)).toEqual({ slot: 12, goid: 2565, charges: 5, stored: true });
    expect(archiveCode(3, (0x80000000 | (277 << 10)) >>> 0)).toBeNull();
    expect(archiveCode(3, 2399 << 7)).toBeNull(); // no charges left
    expect(archiveCode(ARCHIVE_SLOTS, (2399 << 7) | 1)).toBeNull();
  });

  it('estimates the timer with the native formula (hds OrdinaryItemCode.Seconds), 3 to 50 seconds', () => {
    expect(compileSeconds(10)).toBe(22);
    expect(compileSeconds(0)).toBe(3);
    expect(compileSeconds(200)).toBe(50);
    expect(compileSeconds(10, 12)).toBe(10);
  });

  it('keeps waiting for 61 until the estimate plus 15s, then one millisecond later gives up', () => {
    expect(COMPILE_PENDING_GRACE_MS).toBe(15000);
    const at = 5000, seconds = 22, edge = at + seconds * 1000 + 15000;
    expect(compilePendingExpired(at, seconds, edge)).toBe(false);
    expect(compilePendingExpired(at, seconds, edge + 1)).toBe(true);
  });

  it('builds the Writer 81 2e with one bag row per ingredient (hds CraftingRequests.ParseCompile, writer)', () => {
    const r = writerRecord(2399, 2, [{ slot: 4, goid: 2435 }, { slot: 5, goid: 2438 }]);
    expect(hex(r.subarray(0, 11))).toBe('81 2e 80 af 04 00 09 00 02 02 00');
    expect(hex(r.subarray(11, 19))).toBe('00 80 04 00 83 09 00 00');
    expect(r.length).toBe(11 + 2 * 8);
  });
});

describe('the social model keeps the code archive and the 61s', () => {
  it('seeds from the margin once, then follows 5e / 69 00 / 5f, and records 61', () => {
    const m = model();
    const margin = {};
    m.syncArchive(margin, [{ slot: 400, descriptor: (2399 << 7) | 10 }, { slot: 1, descriptor: (0x80000000 | (2 << 10)) >>> 0 }]);
    expect([...m.archive.keys()]).toEqual([400]);
    m.onRpc(new Uint8Array([0x69, 0x00, 0x90, 0x01, ...new Uint8Array(new Uint32Array([(2399 << 7) | 9]).buffer), 0, 0]), 0);
    expect(m.archive.get(400)?.charges).toBe(9);
    m.syncArchive(margin, []); // the same margin: kept
    expect(m.archive.get(400)?.charges).toBe(9);
    m.onRpc(new Uint8Array([0x5e, 0x91, 0x01, 0, 0, 0, 0, ...new Uint8Array(new Uint32Array([(2565 << 7) | 3]).buffer), 0]), 0);
    expect(m.archive.get(401)).toEqual({ slot: 401, goid: 2565, charges: 3, stored: false });
    m.onRpc(new Uint8Array([0x5f, 0x90, 0x01, 0x00]), 0);
    expect(m.archive.has(400)).toBe(false);
    m.onRpc(new Uint8Array([0x61, 0x01]), 5);
    expect(m.compileDone).toEqual([{ at: 5, result: 1 }]);
  });
});
