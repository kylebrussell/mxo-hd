import { describe, expect, it } from 'vitest';
import { cookedChunks, parseCodf, transportSpaces } from '../src/formats/codf';
import { ObjectIndex, type StaticObject } from '../src/world/objects';
import { PANEL_GOID } from '../src/net/session';

// A CODF chunk built from the layout in src/formats/codf.ts.
function codf(classes: { name: string; props: [string, number][]; rows: (number | number[] | string)[][] }[]): Uint8Array {
  const out: number[] = [];
  const u16 = (v: number) => out.push(v & 0xff, v >> 8);
  const u32 = (v: number) => out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  const tag = (s: string) => { for (const c of s) out.push(c.charCodeAt(0)); };
  tag('CODF'); for (let i = 4; i < 0x20; i++) out.push(0);
  tag('CMLC'); u32(0); u32(classes.length);
  for (const c of classes) {
    tag('CODM'); u32(0); u32(2);
    tag('CMDC'); u32(0); u32(0x80000000); u16(c.name.length); tag(c.name); u16(c.props.length);
    for (const [n, t] of c.props) { u32(t); tag(n); }
    tag('CILC'); u32(0); u32(c.rows.length);
    for (const r of c.rows) {
      const fields = r.map((v, i) => {
        const t = c.props[i][1], b: number[] = [];
        const w32 = (x: number) => b.push(x & 0xff, (x >>> 8) & 0xff, (x >>> 16) & 0xff, (x >>> 24) & 0xff);
        if (t === 1) w32(v as number);
        else if (t === 2) for (const x of v as number[]) b.push(...new Uint8Array(new Float32Array([x]).buffer));
        else if (t === 3) { for (const ch of v as string) b.push(ch.charCodeAt(0)); b.push(0); }
        return b;
      });
      const data = fields.flat();
      tag('CODI'); u32(0); u32(0x80000000); u16(fields.length); u32(data.length);
      let o = 0;
      for (let i = 0; i < fields.length - 1; i++) { o += fields[i].length; u16(o); }
      out.push(...data);
    }
  }
  return new Uint8Array(out);
}

const TS: [string, number][] = [['TSID', 1], ['TSGI', 1], ['TSSI', 1], ['TSPI', 1], ['TSRP', 2]];
const chunk = (rows: number[][]) => codf([{ name: 'Note', props: [['NAME', 3]], rows: [['x']] }, { name: 'TransportSpace', props: TS, rows: rows.map((r) => [...r.slice(0, 4), [0, r[4], 0]]) }]);

describe('cooked_cod', () => {
  it('splits chunks and reads TransportSpace instances', () => {
    const a = chunk([[1, 0, 1, 26, 400], [0, 0, 0, 25, 0]]);
    const b = chunk([]);
    // cooked framing: magic + u32 length + chunk, per sector
    const frame = (c: Uint8Array) => [0x43, 0x4f, 0x4f, 0x4b, c.length & 0xff, (c.length >> 8) & 0xff, 0, 0, ...c];
    const file = new Uint8Array([...frame(a), ...frame(b)]);
    const chunks = cookedChunks(file);
    expect(chunks.length).toBe(2);
    const spaces = transportSpaces(parseCodf(chunks[0]));
    expect(spaces).toEqual([
      { id: 0, group: 0, floor: 0, region: 25, rel: [0, 0, 0] },
      { id: 1, group: 0, floor: 1, region: 26, rel: [0, 400, 0] },
    ]);
    expect(parseCodf(chunks[1]).get('Note')?.instances[0].NAME).toBe('x');
  });

  it("gives each panel its shaft's floors (k-th panel by static id = TransportSpace k)", () => {
    const idx = new ObjectIndex();
    const panel = (staticId: number, y: number, x = 0): StaticObject => ({
      key: 's' + staticId, mxoId: (3 << 20) | staticId, sector: 3, staticId, goid: PANEL_GOID, pos: [x, y, 0], quat: [0, 0, 0, 1], yaw: 0, source: 'sector', door: false,
    });
    // two shafts; ids out of height order, as in the Slums (underground shafts number from the top)
    idx.addStatics(3, [panel(0x11, 400), panel(0x0d, 800), panel(0x15, 0), panel(0x20, 0, 900)]);
    idx.setTransportSpaces(3, [
      { id: 0, group: 0, floor: 2, region: 30, rel: [0, 800, 0] },
      { id: 1, group: 0, floor: 1, region: 31, rel: [0, 400, 0] },
      { id: 2, group: 0, floor: 0, region: 32, rel: [0, 0, 0] },
      { id: 3, group: 1, floor: 0, region: 40, rel: [0, 0, 0] },
    ]);
    const shaft = idx.elevatorShaft(idx.statics[0]);
    expect(shaft.map((f) => [f.panel.staticId, f.button, f.region])).toEqual([[0x15, 1, 32], [0x11, 2, 31], [0x0d, 3, 30]]);
    expect(idx.elevatorShaft(idx.statics[3]).map((f) => f.button)).toEqual([1]);
    // without cooked data: by height
    const bare = new ObjectIndex();
    bare.addStatics(3, [panel(1, 400), panel(2, 0)]);
    expect(bare.elevatorShaft(bare.statics[0]).map((f) => [f.panel.staticId, f.button, f.region])).toEqual([[2, 1, null], [1, 2, null]]);
  });
});
