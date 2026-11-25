/**
 * Vendor NPCs (mxo-hd PR 1184), the idle lists they loop, and the character preview's framing. Every fixture is
 * SYNTHETIC, built here from the documented layouts (src/world/objects.ts parseDesignerStatics, src/formats/rlb.ts,
 * src/ui/s8social/vendor-npcs.ts); no game data is used.
 */
import { describe, expect, it } from 'vitest';
import { W } from './synth';
import { parseDesignerStatics, parseModelFields, readLook, sectorStatics, ObjectIndex } from '../src/world/objects';
import { parseRlb } from '../src/formats/rlb';
import { VendorNpcs, vendorLabel } from '../src/ui/s8social/vendor-npcs';
import { useVendorRecord } from '../src/ui/s8social/mount';
import { frameModel } from '../src/game/character-preview';
import type { SectorInfo } from '../src/formats/metr';

const sector: SectorInfo = { index: 847, path: 'x/s.sid', name: 's', min: [-72000, 0, 12000], max: [-64000, 8000, 20000], ssr: 0, sid: 0, sidi: 0, sidg: 3, nav: 0, cod: 0 };

function goRecord(w: W, goid: number, id: number, pos: number[], quat = [0, 0, 0, 1]) {
  w.u32(goid).u32(id); pos.forEach((v) => w.f32(v)); quat.forEach((v) => w.f32(v));
  for (let i = 0; i < 6; i++) w.f32(0);
  w.u32(0xffffffff).u16(0x13).u32(0xffffffff).u16(0xffff).u16(0);
}
/** A .sidgo: 'SIDG' header, a DSHD chunk (opaque schema body), then k = 0 ISHD blocks and the statics. */
function sidgFile(statics: [number, number, number[], number[]?][]): Uint8Array {
  const schema = new W().tag('DSST').u32(1).u32(4).u32(0xffffffff).u32(0).bytes(); // any body: only its size is used
  const w = new W().tag('SIDG').u32(0x101).u32(0).u32(0);
  w.tag('DSHD').u32(0x101).u32(schema.length).u32(0xffffffff).raw(schema);
  w.u32(0).u32(statics.length);
  for (const [goid, id, pos, q] of statics) goRecord(w, goid, id, pos, q);
  return w.bytes();
}

describe('designer statics (.sidgo)', () => {
  it('reads the statics after the schema chunk, in sector coordinates', () => {
    const b = sidgFile([[46555, 0x89a, [7500, 0, 6100]], [7068, 0x89b, [6905.1, 0, 7105.1], [0, 0.946, 0, 0.326]], [339, 0x89c, [5100, 0, 4910]]]);
    const raw = parseDesignerStatics(b);
    expect(raw.map((g) => [g.goid, g.staticId])).toEqual([[46555, 0x89a], [7068, 0x89b], [339, 0x89c]]);
    const st = sectorStatics(sector, null, null, b);
    const m = st.find((o) => o.goid === 7068)!;
    expect(m.source).toBe('designer');
    expect(m.mxoId).toBe(0x34f0089b); // sector 847 << 20 | 0x89b: the server's vendor id
    expect(m.pos[0]).toBeCloseTo(-65094.9, 1);
    expect(m.pos[2]).toBeCloseTo(19105.1, 1);
    expect(m.yaw).toBeCloseTo(2.48, 2);
    const idx = new ObjectIndex();
    idx.addStatics(847, st);
    expect(idx.byId.get(0x34f0089b)?.[0].goid).toBe(7068);
  });
  it('rejects what is not a .sidgo, and a list that does not end with the file', () => {
    expect(parseDesignerStatics(new Uint8Array(0))).toEqual([]);
    const b = sidgFile([[1, 1, [0, 0, 0]]]);
    const bad = b.slice(); bad[0] = 0x58;
    expect(() => parseDesignerStatics(bad)).toThrow(/SIDG/);
    expect(() => parseDesignerStatics(new Uint8Array([...b, 0]))).toThrow(/bytes for/);
  });
  it('reads the looping idle list and the Vendor component from the gob tables', () => {
    const row = (w: W, name: string, type: number, offset: number) => { w.u32(name.length).str(name).u32(type).u32(offset).u32(0); };
    const t = new W().u32(1).u16(3);
    row(t, 'Model/DescriptionID', 19, 0);
    row(t, 'Model/AutoAnimLoopedRezListID', 19, 4);
    row(t, 'Vendor/VendorWelcomeAnimID', 19, 8);
    const tables = parseModelFields(t.bytes());
    const name = '1-10_Mara_ItemMerchant';
    const rec = new W().u32(name.length).str(name).u32(0).u32(0).u32(1).u32(0).u8(1).u32(5);
    const stored = new W().u32(0xc6000049).u32(0xc600002e).u32(0x50000624);
    rec.u32(0).u16(0).u16(0).u16(0).u16(0).u32(stored.length).raw(stored.bytes());
    expect(readLook(6608, rec.bytes(), tables)).toMatchObject({ model: 0xc6000049, loopList: 0xc600002e, welcome: 0x50000624 });
  });
});

describe('resource lists (.rlb)', () => {
  it('reads the ids', () => {
    expect(parseRlb(new W().u16(1).raw([0x2a, 0x2a]).u32(1).u32(0x500005f9).bytes())).toEqual([0x500005f9]);
    expect(parseRlb(new W().u16(1).raw([0x2a, 0x2a]).u32(2).u32(1).u32(2).bytes())).toEqual([1, 2]);
    expect(() => parseRlb(new W().u16(2).raw([0x2a, 0x2a]).u32(0).bytes())).toThrow(/not a resource list/);
    expect(() => parseRlb(new W().u16(1).raw([0x2a, 0x2a]).u32(3).u32(1).bytes())).toThrow(/bytes for/);
  });
});

describe('vendor NPCs', () => {
  it('reads the nameplate string', () => {
    expect(vendorLabel('Alsaud\r\n<Item Vendor>')).toEqual({ name: 'Alsaud', label: 'Alsaud <Item Vendor>' });
    expect(vendorLabel('Archivist Broker\r\n<Archive Key Vendor>')?.label).toBe('Archivist Broker <Archive Key Vendor>');
    expect(vendorLabel('Alsaud')).toBeNull();
    expect(vendorLabel('Some NPC\r\n<Informant>')).toBeNull();
    expect(vendorLabel(undefined)).toBeNull();
  });
  it('finds the vendors among the designer statics and the one to use', async () => {
    const strings: Record<number, string> = { 1: 'Alsaud\r\n<Item Vendor>', 2: 'Pidgey Flock', 3: 'Helu\r\n<Weapon Vendor>' };
    const recs: Record<number, { name: string; moreInfoId: number }> = { 6608: { name: '1-10_Mara_ItemMerchant', moreInfoId: 1 }, 339: { name: 'Pidgey Flock', moreInfoId: 2 }, 6607: { name: '1-10_Mara_AbilityMerchant', moreInfoId: 3 } };
    const statics = [
      { mxoId: 0x0d1004d4, goid: 6608, pos: [23555, 400, 11995] as [number, number, number], source: 'designer' },
      { mxoId: 0x0d1004d5, goid: 339, pos: [23600, 400, 11995] as [number, number, number], source: 'designer' },
      { mxoId: 0x393001f0, goid: 6607, pos: [16995, 400, 195] as [number, number, number], source: 'designer' },
      // a vendor GO as a prefab static is left out (the server's ids are the designer statics')
      { mxoId: 0x39300001, goid: 6607, pos: [16995, 400, 195] as [number, number, number], source: 'prefab' },
    ];
    const v = new VendorNpcs(() => statics, { record: async (g) => recs[g] ?? null, str: (id) => (id ? strings[id] : undefined) });
    const all = await v.settled();
    expect(all.map((x) => [x.mxoId, x.label])).toEqual([[0x0d1004d4, 'Alsaud <Item Vendor>'], [0x393001f0, 'Helu <Weapon Vendor>']]);
    expect(v.near([17100, 495, 300], 400).map((x) => x.mxoId)).toEqual([0x393001f0]);
    expect(v.near([17100, 495, 300], 100)).toEqual([]);
    expect(v.byId(0x0d1004d4)?.name).toBe('Alsaud');
    // E on it: CLIENT_OBJECTINTERACTION_STATIC with HUMAN_NPC (02)
    expect(Array.from(useVendorRecord(0x393001f0))).toEqual([0x80, 0xc8, 0xf0, 0x01, 0x30, 0x39, 0x02, 0x00]);
  });
});

describe('character preview framing', () => {
  it('fits the whole body in either aspect, the camera facing +Z at mid height', () => {
    const min = [-40, -90, -20], max = [40, 90, 20];
    const tall = frameModel(min, max, 192 / 258), wide = frameModel(min, max, 2);
    expect(tall.pos[1]).toBe(90);
    expect(tall.pos[0]).toBe(0);
    expect(tall.pos[2]).toBeLessThan(0);
    // half the height fits the vertical field of view at that distance
    const t = Math.tan(0.25);
    expect(90 / (-wide.pos[2] - 40)).toBeLessThanOrEqual(t + 1e-9);
    // a narrow canvas pulls the camera back for the width
    expect(frameModel([-200, -90, -20], [200, 90, 20], 0.5).pos[2]).toBeLessThan(tall.pos[2]);
  });
});
