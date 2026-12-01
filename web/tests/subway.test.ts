import { describe, expect, it } from 'vitest';
import { connectorNear, findNets, parseSubwayNets, subwayWorldOfMetr, type SubwayLine } from '../src/formats/nets';
import * as W from '../src/net/subway';
import { SubwayMap, isStation, MISSED_TEXT } from '../src/ui/parity/subway-model';
import { layoutStations, lineColour, shortStationName } from '../src/ui/parity/subway-window';

// ---------------------------------------------------------------- a synthetic .metr NETS chunk (docs/WORLD-DATA.md)
type Conn = { name: number; pos: [number, number, number]; link?: number; map?: [number, number] };
function chunk(tag: string, info: number, body: number[]): number[] {
  const out = [...tag].map((c) => c.charCodeAt(0));
  const u32 = (v: number) => out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  u32(body.length); u32(info);
  return out.concat(body);
}
const le = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
function connector(c: Conn): number[] {
  const f = new Float32Array([1, 0, 0, 0]);
  return [...le(0x32000519), ...le(c.name), ...le(c.pos[0]), ...le(c.pos[1]), ...le(c.pos[2]), ...new Uint8Array(f.buffer), ...le(c.map?.[0] ?? 0), ...le(c.map?.[1] ?? 0), ...le(c.link ?? 0), ...le(0)];
}
function cnet(lineName: number, conns: Conn[], tracks: [number, number][]): number[] {
  const kids = [
    chunk('NDAT', 0x80000008, [...le(0x32000518), ...le(lineName)]),
    chunk('CORS', 0x80000000, [...le(conns.length), ...conns.flatMap(connector)]),
    chunk('CTNS', 0x80000000, [...le(tracks.length), ...tracks.flatMap(([a, b]) => [...le(a), ...le(b)])]),
  ];
  return chunk('CNET', 0x01000003, kids.flat());
}
/** Some sector bytes (with a stray "NETS" that isn't a container), then NETS: a test line, a Red Line and a Yellow Line with a link. */
function metr(): Uint8Array {
  const junk = [...'METR....NETS'].map((c) => c.charCodeAt(0)).concat([0xff, 0xff, 0xff, 0x7f, 0, 0, 0, 0x80]);
  const nets = chunk('NETS', 0x01000003, [
    ...cnet(0, [{ name: 0, pos: [26300, 5000, -81400] }], []),
    ...cnet(0x32000000, [
      { name: 0x32000016, pos: [103000, -804, 13600], map: [0, 1] },
      { name: 0x32000014, pos: [68400, -800, 47500], map: [1, 1] },
      { name: 0x32000015, pos: [112500, -1401, -55600] },
    ], [[0, 1], [1, 2]]),
    ...cnet(0x32000004, [
      { name: 0x32000030, pos: [56500, -705, -160600] },
      { name: 0x32000031, pos: [53000, -705, 101000], link: 7 },
      { name: 0x32000032, pos: [80400, -705, 48500], link: 12 },
    ], [[0, 1], [0, 2]]),
  ]);
  return new Uint8Array([...junk, ...nets, ...[...'POI1'].map((c) => c.charCodeAt(0))]);
}

describe('.metr NETS (subway networks)', () => {
  it('reads lines, connectors and tracks in file order', () => {
    const b = metr();
    expect(findNets(b)).toBeGreaterThan(12); // skips the stray tag
    const lines = parseSubwayNets(b);
    expect(lines.map((l) => [l.index, l.nameId, l.connectors.length])).toEqual([[0, 0, 1], [1, 0x32000000, 3], [2, 0x32000004, 3]]);
    expect(lines[1].connectors[1]).toEqual({ index: 1, nameId: 0x32000014, pos: [68400, -800, 47500], mapA: 1, mapB: 1, link: 0 });
    expect(lines[1].tracks).toEqual([[0, 1], [1, 2]]);
    expect(lines[2].connectors[1].link).toBe(7);
    expect(parseSubwayNets(new Uint8Array(64))).toEqual([]);
  });

  it('finds the connector within 2000 units, as the client does for 81 3a', () => {
    const lines = parseSubwayNets(metr());
    expect(connectorNear(lines, [68400, -705, 47900])).toMatchObject({ line: { index: 1 }, connector: { index: 1 } });
    expect(connectorNear(lines, [80300, -705, 48500])).toMatchObject({ line: { index: 2 }, connector: { index: 2 } });
    expect(connectorNear(lines, [0, 0, 0])).toBeNull();
  });

  it('knows the cities by .metr and their universe ids', () => {
    expect(subwayWorldOfMetr('resource/worlds/final_world/slums_barrens_full.metr')?.world).toBe(12);
    expect(subwayWorldOfMetr('resource\\worlds\\final_world\\downtown\\dt_world.metr')?.world).toBe(7);
    expect(subwayWorldOfMetr('resource/worlds/final_world/international/it.metr')?.world).toBe(169);
    expect(subwayWorldOfMetr('resource/worlds/loading_area/la.metr')).toBeNull();
  });

  it('stations are named lines, not links to another district (SubwayStation.IsStation)', () => {
    const [test, red, yellow] = parseSubwayNets(metr());
    expect(isStation(test, test.connectors[0], 12)).toBe(false);
    expect(isStation(red, red.connectors[0], 12)).toBe(true);
    expect(isStation(yellow, yellow.connectors[1], 12)).toBe(false); // "Downtown"
    expect(isStation(yellow, yellow.connectors[2], 12)).toBe(true); // names its own world
  });
});

describe('subway records (SubwayPackets)', () => {
  it('builds the client records', () => {
    expect([...W.subwayCarUseRecord(0x1234, 3)]).toEqual([0x80, 0xc7, 0x34, 0x12, 0x03, 0x00, 0x02, 0x00]);
    expect([...W.subwayMapOpenRecord()]).toEqual([0x81, 0x3d]);
    expect([...W.subwayCancelRecord()]).toEqual([0x81, 0x3b]);
    expect([...W.subwayPickRecord(7, 2, 0)]).toEqual([0x81, 0x3c, 7, 0, 2, 0, 0, 0]);
    expect([...W.subwayPickRecord(169, 1, 2)]).toEqual([0x81, 0x3c, 169, 0, 1, 0, 2, 0]);
  });

  it('parses the server records', () => {
    const open = new Uint8Array(26); open[0] = 0x81; open[1] = 0x3a;
    const dv = new DataView(open.buffer); dv.setFloat64(2, 68400, true); dv.setFloat64(10, -800, true); dv.setFloat64(18, 47500, true);
    expect(W.parseSubwayOpen(open)).toEqual([68400, -800, 47500]);
    expect(W.parseSubwayOpen(open.subarray(0, 20))).toBeNull();
    expect(W.parseSubwayCountdown(new Uint8Array([0x81, 0x3e, 59]))).toBe(59);
    expect(W.parseSubwayCountdown(new Uint8Array([0x81, 0x3f, 59]))).toBeNull();
    expect(W.fmtDeparture(60)).toBe('1:00');
    expect(W.fmtDeparture(9)).toBe('0:09');
  });
});

function openRec(x: number, y: number, z: number) {
  const b = new Uint8Array(26); b[0] = 0x81; b[1] = 0x3a;
  const dv = new DataView(b.buffer); dv.setFloat64(2, x, true); dv.setFloat64(10, y, true); dv.setFloat64(18, z, true);
  return b;
}
function harness(world: number | null = 12) {
  const sent: string[] = [], sys: string[] = [];
  const all = parseSubwayNets(metr());
  // Downtown: an unnamed test line, then a Yellow Line whose first connector is a link back to Richland.
  const downtown: SubwayLine[] = [
    { index: 0, nameId: 0, connectors: [], tracks: [] },
    { index: 1, nameId: 0x32000004, connectors: [{ index: 0, nameId: 0x40, pos: [-178500, 0, -63500], mapA: 0, mapB: 0, link: 0 }, { index: 1, nameId: 0x41, pos: [-100560, 0, -189560], mapA: 0, mapB: 0, link: 12 }], tracks: [[0, 1]] },
  ];
  const m = new SubwayMap({
    send: (b) => sent.push([...b].map((x) => x.toString(16).padStart(2, '0')).join(' ')),
    world: () => world, lines: async (w) => (w === 12 ? all : w === 7 ? downtown : []), sys: (t) => sys.push(t),
  });
  return { m, sent, sys };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the subway map (stock behaviour)', () => {
  it('opens at the connector near 81 3a and answers 81 3d; stays shut with none', async () => {
    const { m, sent } = harness();
    m.onRpc(openRec(0, 0, 0)); await flush();
    expect(m.isOpen).toBe(false);
    expect(m.refused).toMatch(/no subway connector/);
    m.onRpc(openRec(68400, -800, 47500)); await flush();
    expect(m.isOpen).toBe(true);
    expect(m.here).toEqual({ world: 12, line: 1, connector: 1 });
    expect(sent).toEqual(['81 3d']);
    const outside = harness(null);
    outside.m.onRpc(openRec(68400, -800, 47500)); await flush();
    expect(outside.m.isOpen).toBe(false);
  });

  it('counts down only to lower values; at 0 says the train left, sends 81 3b and closes', async () => {
    const { m, sent, sys } = harness();
    m.onRpc(openRec(68400, -800, 47500)); await flush();
    m.onRpc(new Uint8Array([0x81, 0x3e, 60])); m.onRpc(new Uint8Array([0x81, 0x3e, 42])); m.onRpc(new Uint8Array([0x81, 0x3e, 50]));
    expect(m.countdown).toBe(42);
    m.onRpc(new Uint8Array([0x81, 0x3e, 0]));
    expect(sys).toEqual([MISSED_TEXT]);
    expect(sent).toEqual(['81 3d', '81 3b']);
    expect(m.isOpen).toBe(false);
  });

  it('selects a station but not your own, switches districts on a link, Back returns, Accept sends 81 3c', async () => {
    const { m, sent } = harness();
    m.onRpc(openRec(68400, -800, 47500)); await flush();
    await m.pick(1, 1);
    expect(m.selected).toBeNull(); // our own station
    expect(m.go()).toBe(false);
    await m.pick(0, 0);
    expect(m.selected).toBeNull(); // the test line has no stations
    await m.pick(2, 1); // "Downtown": the map switches to Downtown's line of the same name
    expect(m.view?.world).toBe(7);
    expect(m.view?.focusLine).toBe(1);
    expect(m.history).toHaveLength(1);
    m.back();
    expect(m.view?.world).toBe(12);
    await m.pick(2, 1);
    await m.pick(1, 0);
    expect(m.selected).toEqual({ world: 7, line: 1, connector: 0 });
    expect(m.go()).toBe(true);
    expect(sent).toEqual(['81 3d', '81 3c 07 00 01 00 00 00']);
    expect(m.isOpen).toBe(false);
  });

  it('Cancel sends 81 3b; a world reset closes the map without a record', async () => {
    const { m, sent } = harness();
    m.onRpc(openRec(68400, -800, 47500)); await flush();
    m.cancel();
    expect(sent).toEqual(['81 3d', '81 3b']);
    m.onRpc(openRec(68400, -800, 47500)); await flush();
    m.onRpc(new Uint8Array([0x81, 0x07]));
    expect(m.isOpen).toBe(false);
    expect(sent).toEqual(['81 3d', '81 3b', '81 3d']);
  });
});

describe('the subway map drawing', () => {
  it('lays the named lines out in the box, x right and z up', () => {
    const pts = layoutStations(parseSubwayNets(metr()), 512, 40);
    expect(pts).toHaveLength(6); // the test line is left out
    for (const p of pts) { expect(p.x).toBeGreaterThanOrEqual(40 - 1e-6); expect(p.x).toBeLessThanOrEqual(472 + 1e-6); expect(p.y).toBeGreaterThanOrEqual(40 - 1e-6); expect(p.y).toBeLessThanOrEqual(472 + 1e-6); }
    const north = pts.find((p) => p.line === 2 && p.connector === 1)!, south = pts.find((p) => p.line === 2 && p.connector === 0)!;
    expect(north.y).toBeLessThan(south.y);
    expect(north.link).toBe(true);
  });
  it('names and colours', () => {
    expect(shortStationName('Richland - Tabor Park [ Red Line ]')).toBe('Tabor Park');
    expect(shortStationName('Downtown - Lamar [Orange Line]')).toBe('Lamar');
    expect(shortStationName('International District')).toBe('International District');
    expect(lineColour('Yellow Line')).toBe('#f5d33a');
    expect(lineColour(undefined)).toBe('#b0b0b0');
  });
});
