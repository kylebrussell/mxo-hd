import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANY_DISCIPLINE, ANY_ORG, TF_FALLBACK, TF_STR, TeamFindModel, advancedSearch, defaultSearch, findRecord, parseSeekers, seekRecord } from '../src/ui/parity/team-find';

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');

/** An 80 93 as hds SocialPackets.SeekerResults writes it. */
function results(rows: { id: number; handle: string; level: number; disc: number }[]) {
  const out = [0x80, 0x93, 4, 0, rows.length & 0xff, rows.length >> 8];
  for (const r of rows) {
    const h = new Array(32).fill(0);
    [...r.handle].forEach((c, i) => { h[i] = c.charCodeAt(0); });
    out.push(0, r.id & 0xff, (r.id >> 8) & 0xff, (r.id >> 16) & 0xff, r.id >>> 24, ...h, r.level, 0, r.disc & 0xff, (r.disc >> 8) & 0xff, (r.disc >> 16) & 0xff, r.disc >>> 24, ...new Array(20).fill(0));
  }
  return new Uint8Array(out);
}

describe('looking for team (80 91, 80 92, 80 93)', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('writes Seek and the search as the server reads them', () => {
    expect(hex(seekRecord(false))).toBe('80 91 00 07 00 09 00 00 00 00 00');
    expect(hex(seekRecord(true))).toBe('80 91 01 07 00 09 00 00 00 00 00');
    expect(hex(findRecord({ min: 5, max: 15, myFactionOnly: false, disciplines: [], orgs: [] }))).toBe('80 92 05 0f 00 09 00 0b 00 00 00 00 00');
    expect(hex(findRecord({ min: 1, max: 50, myFactionOnly: true, disciplines: [0x1234], orgs: [2] }))).toBe('80 92 01 32 01 09 00 0f 00 01 00 34 12 00 00 01 00 02');
  });

  it('reads 80 93 rows (63 bytes each)', () => {
    const rows = parseSeekers(results([{ id: 0x01020304, handle: 'SocialBot', level: 12, disc: 0xa5 }, { id: 7, handle: 'WebScout', level: 3, disc: 0 }]))!;
    expect(rows).toEqual([
      { charId: 0x01020304, handle: 'SocialBot', level: 12, flag: 0, discipline: 0xa5 },
      { charId: 7, handle: 'WebScout', level: 3, flag: 0, discipline: 0 },
    ]);
    expect(parseSeekers(results([]))).toEqual([]);
    expect(parseSeekers(new Uint8Array([0x80, 0x94, 0, 0]))).toBeNull();
  });

  it("searches your level ± 5 inside 1..50 when the Find window opens (client.dll 0x620db1e0)", () => {
    expect(defaultSearch(1)).toMatchObject({ min: 1, max: 6 });
    expect(defaultSearch(6)).toMatchObject({ min: 1, max: 11 });
    expect(defaultSearch(7)).toMatchObject({ min: 2, max: 12 });
    expect(defaultSearch(45)).toMatchObject({ min: 40, max: 50 });
    expect(defaultSearch(50)).toMatchObject({ min: 45, max: 50 });
  });

  it('checks Advanced Find as the client does: 1 ≤ Min ≤ Max ≤ 50, "Any" adds nothing', () => {
    expect(advancedSearch('0', '50', false, ANY_DISCIPLINE, ANY_ORG)).toBeNull();
    expect(advancedSearch('10', '51', false, ANY_DISCIPLINE, ANY_ORG)).toBeNull();
    expect(advancedSearch('20', '10', false, ANY_DISCIPLINE, ANY_ORG)).toBeNull();
    expect(advancedSearch('x', '10', false, ANY_DISCIPLINE, ANY_ORG)).toBeNull();
    expect(advancedSearch('10', '10', true, ANY_DISCIPLINE, ANY_ORG)).toEqual({ min: 10, max: 10, myFactionOnly: true, disciplines: [], orgs: [] });
    expect(advancedSearch('1', '50', false, 0x55, 1)).toEqual({ min: 1, max: 50, myFactionOnly: false, disciplines: [0x55], orgs: [1] });
  });

  it('Seek flips the flag with the client lines; a search waits for its rows', () => {
    const sent: string[] = [], lines: string[] = [];
    const m = new TeamFindModel({ send: (b) => sent.push(hex(b).slice(0, 8)), sys: (t) => lines.push(t), str: (id) => TF_FALLBACK[id], level: () => 8, changed: () => {} });
    m.toggleSeek(); m.toggleSeek();
    expect(lines).toEqual([TF_FALLBACK[TF_STR.seekOn], TF_FALLBACK[TF_STR.seekOff]]);
    expect(sent).toEqual(['80 91 00', '80 91 01']);
    m.find();
    expect(m.search).toMatchObject({ min: 3, max: 13 });
    expect([m.pending, m.results]).toEqual([true, []]);
    expect(m.onRpc(results([{ id: 9, handle: 'SocialBot', level: 8, disc: 0 }]))).toBe(true);
    expect([m.pending, m.results!.length]).toEqual([false, 1]);
    m.select(10);
    expect(m.selectedSeeker()).toBeNull();
    m.select(9);
    expect(m.selectedSeeker()?.handle).toBe('SocialBot');
  });

  it('stops waiting when the server does not answer', () => {
    vi.useFakeTimers();
    try {
      const lines: string[] = [];
      const m = new TeamFindModel({ send: () => {}, sys: (t) => lines.push(t), str: (id) => TF_FALLBACK[id], level: () => 8, changed: () => {} });
      m.find();
      expect(m.onRpc(results([{ id: 9, handle: 'SocialBot', level: 8, disc: 0 }]))).toBe(true);
      vi.advanceTimersByTime(20000);
      expect(m.pending).toBe(false);
      expect(lines).toEqual([]);
      expect(m.results).toHaveLength(1);

      m.find();
      vi.advanceTimersByTime(10000);
      m.find();
      vi.advanceTimersByTime(10000);
      expect(m.pending).toBe(true);
      expect(m.results).toEqual([]);
      vi.advanceTimersByTime(10000);
      expect(m.pending).toBe(false);
      expect(m.results).toEqual([]);
      expect(lines).toEqual(['The search did not finish.']);
    } finally {
      vi.useRealTimers();
    }
  });
});
