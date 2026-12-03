import { describe, expect, it } from 'vitest';
import * as I from '../src/net/player-info';
import { PlayerInfoModel } from '../src/ui/parity/player-info';
import { runCommand, type CommandHost } from '../src/ui/s8social/commands';

// Ports of the server's builders (PlayerPackets.BuildPlayerDetails / NotFound / SendPlayerBackground /
// sendGetBackgroundMessage / SendBackgroundSaveResult) and parsers (TryParsePlayerDetailsRequest, ReadInlineBackground,
// BackgroundChunkUpload) as the oracle.
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const lat = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const u16 = (n: number) => [n & 0xff, n >>> 8];
const u32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
const sized = (s: string) => [...u16(s.length + 1), ...lat(s), 0];
function details(o: { id: number; handle: string; first: string; last: string; trait: number; alignment: number; crew?: string; faction?: string; cq: number }) {
  const h = 29, f = h + o.handle.length + 3, l = f + o.first.length + 3;
  let next = l + o.last.length + 3, crew = 0, fac = 0;
  if (o.crew) { crew = next; next = crew + o.crew.length + 3; }
  if (o.faction) fac = next;
  return new Uint8Array([0x81, 0x93, ...u32(o.id), ...u16(h), ...u32(0), ...u16(f), ...u16(l), ...u32(o.trait), o.alignment, ...u16(crew), ...u16(fac), ...u32(o.cq),
    ...sized(o.handle), ...sized(o.first), ...sized(o.last), ...(o.crew ? sized(o.crew) : []), ...(o.faction ? sized(o.faction) : [])]);
}
const notFound = (handle: string) => new Uint8Array([0x81, 0x93, ...u32(0), ...u16(29), ...u32(0x0c0001f6), 0, 0, 0, 0, ...u32(0x1000), 0, 0, 0, 0, 0, ...u32(0), ...sized(handle)]);
const publicBg = (t: string) => new Uint8Array([0x81, 0x98, ...u16(5), 1, ...sized(t)]);
const ownBg = (t: string) => new Uint8Array([0x81, 0x95, 5, ...u16(0), ...sized(t)]);
const saved = (ok: boolean) => new Uint8Array([0x81, 0x97, ...u32(ok ? 0 : 1)]);

/** PlayerHandler.TryParsePlayerDetailsRequest over the record after its opcode. */
function parseDetailsRequest(rec: Uint8Array) {
  const d = rec.subarray(2), v = new DataView(d.buffer, d.byteOffset);
  const id = v.getUint32(0, true), off = v.getUint16(4, true);
  if (off === 0) return d.length === 6 ? { id, handle: '' } : null;
  const size = v.getUint16(6, true);
  return off === 8 && d.length === 8 + size && d[8 + size - 1] === 0 ? { id, handle: String.fromCharCode(...d.subarray(8, 8 + size - 1)) } : null;
}
/** The server's two save paths: ReadInlineBackground, and BackgroundChunkUpload (Start / Append / ReadIfComplete). */
function serverSave(recs: Uint8Array[]): string | null {
  let bytes: number[] | null = null, want = 0;
  for (const r of recs) {
    const d = r.subarray(2), v = new DataView(d.buffer, d.byteOffset);
    if (r[1] === 0xab) { const len = v.getUint32(0, true), w = v.getUint32(4, true); bytes = d.length === 11 && w === 300 && len >= 300 && len <= 1024 && !d[8] && !d[9] && !d[10] ? [] : null; want = len; }
    else if (r[1] === 0xac) {
      if (!bytes) return null;
      const next = Math.min(300, want - bytes.length);
      if (d.length !== next + 4 || v.getUint16(0, true) !== 4 || v.getUint16(2, true) !== next || d.subarray(4).includes(0)) return null;
      bytes.push(...d.subarray(4));
    } else if (r[1] === 0x96) {
      if (d.length === 3 && d[0] === 0 && d[1] === 0 && d[2] === 1) return bytes && bytes.length === want ? String.fromCharCode(...bytes) : null;
      if (d.length < 6 || d[0] !== 5 || d[1] || d[2]) return null;
      const n = v.getUint16(3, true) - 1;
      return d.length === n + 6 && d[d.length - 1] === 0 ? String.fromCharCode(...d.subarray(5, 5 + n)) : null;
    }
  }
  return null;
}

describe('player info records', () => {
  it('parses details, backgrounds and save results', () => {
    const r = I.parsePlayerInfo(details({ id: 4102, handle: 'WebScout', first: 'Ada', last: 'Vance', trait: 308, alignment: 1, crew: 'QALongCrewNameTest', faction: 'QAFac', cq: 12 }));
    expect(r).toEqual({ kind: 'details', details: { charId: 4102, status: 0, handle: 'WebScout', first: 'Ada', last: 'Vance', trait: 308, alignment: 1, crew: 'QALongCrewNameTest', faction: 'QAFac', conquest: 12 } });
    expect(I.parsePlayerInfo(details({ id: 1, handle: 'X', first: 'A', last: 'B', trait: 299, alignment: 0, cq: 0 }))).toMatchObject({ details: { crew: null, faction: null } });
    expect(I.parsePlayerInfo(notFound('Nobody'))).toMatchObject({ kind: 'details', details: { status: I.DETAILS_NOT_FOUND, handle: 'Nobody' } });
    expect(I.parsePlayerInfo(publicBg('From Mara.'))).toEqual({ kind: 'publicBackground', text: 'From Mara.' });
    expect(I.parsePlayerInfo(ownBg('Mine'))).toEqual({ kind: 'ownBackground', text: 'Mine' });
    expect(I.parsePlayerInfo(saved(true))).toEqual({ kind: 'saved', ok: true, status: 0 });
    expect(I.parsePlayerInfo(saved(false))).toEqual({ kind: 'saved', ok: false, status: 1 });
  });

  it('builds the requests as the server parses them', () => {
    expect(parseDetailsRequest(I.detailsRecord('WebScout'))).toEqual({ id: 0, handle: 'WebScout' });
    expect(hex(I.getBackgroundRecord())).toBe('81 94');
    const short = 'A short background.';
    expect(I.setBackgroundRecords(short)).toHaveLength(1);
    expect(serverSave(I.setBackgroundRecords(short))).toBe(short);
    const long = 'LONG BG START ' + 'x'.repeat(590) + ' LONG BG END'; // 619 bytes: chunks of 300, 300, 19
    const recs = I.setBackgroundRecords(long);
    expect(recs.map((r) => r[1].toString(16))).toEqual(['ab', 'ac', 'ac', 'ac', '96']);
    expect(serverSave(recs)).toBe(long);
    expect(I.backgroundBytes('a—b\0c').length).toBe(4); // non-Latin-1 becomes '?', NUL dropped
    expect(I.backgroundBytes('y'.repeat(2000)).length).toBe(1024);
  });
});

describe('player info model and commands', () => {
  function model() {
    const sent: string[] = [], said: string[] = [];
    const m = new PlayerInfoModel({ send: (b, note) => sent.push(note), sys: (t) => said.push(t), str: () => undefined });
    return { m, sent, said };
  }
  it('asks, shows, refuses an unknown player, prints and saves backgrounds', () => {
    const { m, sent, said } = model();
    m.ask('WebScout');
    m.onRpc(details({ id: 4102, handle: 'WebScout', first: 'Ada', last: 'Vance', trait: 308, alignment: 2, cq: 3 }));
    m.onRpc(publicBg('Hello'));
    expect([m.details?.handle, m.background]).toEqual(['WebScout', 'Hello']);
    m.ask('Nobody');
    m.onRpc(notFound('Nobody'));
    expect(m.details).toBeNull();
    m.fetchOwn('chat');
    m.onRpc(ownBg('My story'));
    let ok: boolean | null = null; m.onSaved = (x) => { ok = x; };
    expect(m.save('New story')).toBe(true);
    expect(m.save('again')).toBe(false); // waiting for 81 97
    m.onRpc(saved(true));
    m.save('x');
    m.onRpc(saved(false));
    expect(ok).toBe(false);
    expect(said).toEqual(['There is no one called Nobody.', 'Retrieving background information...', 'Background\n----------------\nMy story', 'Background updated successfully.', 'Background update failed.']);
    expect(sent).toEqual(['81 92 details WebScout', '81 92 details Nobody', '81 94 own background', '81 96 save 9 bytes (0 upload record(s))', '81 96 save 1 bytes (0 upload record(s))']);
  });

  it('routes /details (always your own, client.dll 0x6225a08f), /setbackground and /getbackground; no /r', () => {
    const calls: [string, string][] = [], said: string[] = [];
    let target: { view: number; spawn: number; name: string; kind: string } | null = null;
    const h = { sys: (t: string) => said.push(t), str: () => undefined, target: () => target, selfName: () => 'WebRunner', lastTeller: () => 'WebScout', tell: () => calls.push(['tell', '']), playerInfo: (c: string, a: string) => calls.push([c, a]), afk: { on: false } } as unknown as CommandHost;
    runCommand('/details WebScout', h);
    runCommand('/details', h);
    target = { view: 9, spawn: 1, name: 'QAFriend', kind: 'player' };
    runCommand('/details', h);
    runCommand('/setbackground', h);
    runCommand('/getbackground', h);
    runCommand('/r hi', h);
    runCommand('/reply hi', h);
    expect(calls).toEqual([['details', 'WebRunner'], ['details', 'WebRunner'], ['details', 'WebRunner'], ['set', ''], ['get', '']]);
    expect(said).toEqual(['Unrecognized command.  Please try again.', 'Unrecognized command.  Please try again.']);
  });
});
