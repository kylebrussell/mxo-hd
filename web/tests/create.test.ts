import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssetStore } from '../src/assets';
import { parseStartingData, parseXml } from '../src/formats/starting-data';
import { decodeRsi } from '../src/formats/rsil';
import {
  CLOTHING_SLOTS, CreationCatalog, SLOT_INFO, creationBody, marginFields, rowDiff, rowFromValues, serverRsi, serverRsiRow, serverRowValues, startingClothes,
  type Appearance, type CatalogLibrary, type ClothingInfo, type ServerTables, type Sex,
} from '../src/game/appearance';
import { creationSource, LABELS, loadCreator, parseGobFields, readClothingRecord, TRAITS, type CreationSnapshot } from '../src/game/creation-data';
import { W } from './synth';

// ---------------------------------------------------------------- SYNTHETIC fixtures (made up here, no game data)

const XML = '﻿<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n<!-- slots: 97 hat ... -->\n<STARTING_CHARACTER_DATA>\n' +
  '<STARTING_PERSONAL_INVENTORY>\n' +
  ' <MALE_HAT_OPTIONS selection_required="no"><INVENTORY_ITEM name="M hat"><GOID>11</GOID><STABILITY>0</STABILITY><PURITY>3</PURITY><INVENTORY_SLOT>97</INVENTORY_SLOT></INVENTORY_ITEM></MALE_HAT_OPTIONS>\n' +
  ' <MALE_SHIRT_OPTIONS selection_required="yes"><INVENTORY_ITEM name="M shirt a"><GOID>21</GOID><INVENTORY_SLOT>99</INVENTORY_SLOT></INVENTORY_ITEM>' +
  '   <INVENTORY_ITEM name="M shirt b"><GOID>22</GOID><INVENTORY_SLOT>99</INVENTORY_SLOT></INVENTORY_ITEM></MALE_SHIRT_OPTIONS>\n' +
  ' <MALE_PANTS_OPTIONS selection_required="yes"><INVENTORY_ITEM name="M pants"><GOID>31</GOID><INVENTORY_SLOT>102</INVENTORY_SLOT></INVENTORY_ITEM></MALE_PANTS_OPTIONS>\n' +
  ' <MALE_SHOES_OPTIONS selection_required="yes"><INVENTORY_ITEM name="M shoes"><GOID>41</GOID><INVENTORY_SLOT>104</INVENTORY_SLOT></INVENTORY_ITEM></MALE_SHOES_OPTIONS>\n' +
  ' <FEMALE_GLASSES_OPTIONS selection_required="no"><INVENTORY_ITEM name="label swapped on purpose"><GOID>51</GOID><INVENTORY_SLOT>98</INVENTORY_SLOT></INVENTORY_ITEM></FEMALE_GLASSES_OPTIONS>\n' +
  ' <FEMALE_SHIRT_OPTIONS selection_required="yes"><INVENTORY_ITEM name="F shirt"><GOID>61</GOID><INVENTORY_SLOT>99</INVENTORY_SLOT></INVENTORY_ITEM></FEMALE_SHIRT_OPTIONS>\n' +
  ' <FEMALE_PANTS_OPTIONS selection_required="yes"><INVENTORY_ITEM name="F skirt"><GOID>71</GOID><INVENTORY_SLOT>102</INVENTORY_SLOT></INVENTORY_ITEM></FEMALE_PANTS_OPTIONS>\n' +
  ' <FEMALE_TIGHTS_OPTIONS selection_required="no"><INVENTORY_ITEM name="F tights"><GOID>81</GOID><INVENTORY_SLOT>103</INVENTORY_SLOT></INVENTORY_ITEM></FEMALE_TIGHTS_OPTIONS>\n' +
  ' <FEMALE_SHOES_OPTIONS selection_required="yes"><INVENTORY_ITEM name="F boots"><GOID>91</GOID><INVENTORY_SLOT>104</INVENTORY_SLOT></INVENTORY_ITEM></FEMALE_SHOES_OPTIONS>\n' +
  ' <!-- <WEAPONS><INVENTORY_ITEM name="Gun"><GOID>9999</GOID></INVENTORY_ITEM></WEAPONS> -->\n' +
  ' <TOOLS><INVENTORY_ITEM name="Tool &amp; kit"><GOID>5</GOID><INVENTORY_SLOT>0</INVENTORY_SLOT></INVENTORY_ITEM></TOOLS>\n' +
  '</STARTING_PERSONAL_INVENTORY>\n' +
  '<STARTING_CENTRAL_STORAGE><ABILITY_CODES><ABILITY_CODE name="First"><ABILITY_ID>2</ABILITY_ID><ABILITY_LEVEL>1</ABILITY_LEVEL><STORAGE_SLOT>0</STORAGE_SLOT>' +
  '<ABILITY_CODE_EQUIPPED>yes</ABILITY_CODE_EQUIPPED></ABILITY_CODE></ABILITY_CODES></STARTING_CENTRAL_STORAGE>\n' +
  '<STARTING_EXPERIENCE>0</STARTING_EXPERIENCE><STARTING_INFORMATION>1000</STARTING_INFORMATION>\n</STARTING_CHARACTER_DATA>\n';

const CATS = ['HAT', 'HEAD', 'SHIRT', 'COAT', 'PANTS', 'SHOES', 'HANDS', 'GLASSES', 'HAIR', 'LEGGINGS', 'FACIAL_HAIR'];
const MALE_BITS = [6, 5, 6, 6, 5, 6, 5, 5, 5, 0, 4, 6, 5, 5, 4, 4, 5, 5, 0, 5, 3];
const FEMALE_BITS = [6, 5, 6, 5, 5, 5, 6, 5, 5, 4, 4, 6, 5, 5, 4, 4, 5, 5, 0, 5, 3];
/** Item lists per category: ids in a deliberately unsorted order, padded with 0 (the position is the RSI value). */
const list = (ids: number[], len: number) => Array.from({ length: len }, (_, i) => ({ id: ids[i] ?? 0, name: ids[i] ? `item ${ids[i]}` : '' }));
function library(): CatalogLibrary {
  const male = { bodies: [{ id: 206, name: 'small_male' }, { id: 201, name: 'big_male' }, { id: 203, name: 'muscular_male' }, { id: 0, name: '' }],
    bitWidths: MALE_BITS, items: [list([300, 305, 301], 64), list([403, 409, 404], 32), list([500, 512, 507], 64), list([600], 64), list([700, 711], 32), list([800, 811], 64),
      list([900], 32), list([1000], 32), list([1105, 1106, 1107], 32), [], list([1202, 1201], 16)] };
  const female = { bodies: [{ id: 300, name: 'big_female' }, { id: 302, name: 'muscular_female' }, { id: 305, name: 'small_female' }],
    bitWidths: FEMALE_BITS, items: [list([310], 64), list([410, 412, 411], 32), list([510, 515, 518, 513, 514, 519], 64), list([610], 32), list([710, 716, 717], 32), list([810, 819, 813], 32),
      list([910], 64), list([1010, 1014, 1013, 1016], 32), list([1110, 1111], 32), list([1310, 1311, 1312], 16), list([1210, 1211], 16)] };
  const colors = (n: number) => Array.from({ length: n }, () => ({}));
  const comps = (cat: number) => [male, female].flatMap((s) => s.items[cat].filter((x) => x.id).flatMap((x) => s.bodies.filter((b) => b.id).map((b) => ({ id: x.id, body: b.id, colors: colors(cat === 8 ? 24 : 8) }))));
  return { male, female, categories: CATS.map((name, index) => ({ index, name, components: comps(index) })) };
}
/** GOB clothing records: GOID -> category, article, colour (article = a component id of the list above). */
function clothing(): Map<number, ClothingInfo> {
  const c = (goid: number, sex: 'M' | 'F', slot: keyof typeof SLOT_INFO, article: number, color: number): [number, ClothingInfo] =>
    [goid, { goid, name: `${sex}clothing_${slot}_${goid}`, label: `${slot} ${goid}`, goCategory: SLOT_INFO[slot].goCategory, category: CATS.indexOf(SLOT_INFO[slot].category), article, color }];
  return new Map([c(11, 'M', 'hat', 301, 0), c(21, 'M', 'shirt', 507, 12), c(22, 'M', 'shirt', 512, 3), c(31, 'M', 'pants', 711, 9), c(41, 'M', 'shoes', 811, 0),
    c(51, 'F', 'glasses', 1013, 3), c(61, 'F', 'shirt', 514, 5), c(71, 'F', 'pants', 717, 16), c(81, 'F', 'tights', 1312, 0), c(91, 'F', 'shoes', 813, 1)]);
}
const catalog = () => new CreationCatalog(library(), parseStartingData(XML), clothing());
/** The server's tables as they should be: internalId = the install ordinal, ModelId = the article ordinal. */
function serverTables(cat: CreationCatalog): ServerTables {
  return {
    facialDetails: [[1202, 1201], [1210, 1211]],
    part(type, id) {
      for (const sex of ['male', 'female'] as Sex[]) {
        const o = cat.options(sex);
        const l = type === 'BODY' ? o.bodies : type === 'HEAD' ? o.heads : o.hairs;
        const c = l.find((x) => x.value === id);
        if (c) return { internalId: c.ordinal, gender: sex === 'female' ? 1 : 0 };
      }
      return null;
    },
    apparel(goid) {
      const info = cat.clothing.get(goid);
      if (!info) return null;
      const sex: Sex = info.name.startsWith('F') ? 'female' : 'male';
      return { id: goid, category: String(info.goCategory), name: info.name, model: cat.articleOrdinal(sex, info)!, color: info.color };
    },
    startingClothes: startingClothes(cat.starting),
  };
}

// ---------------------------------------------------------------- tests

describe('StartingCharacterData.xml', () => {
  it('reads the option groups, tools, ability codes and totals; comments are skipped', () => {
    const d = parseStartingData(XML);
    expect(d.options.map((o) => `${o.sex} ${o.kind} ${o.required ? 'req' : 'opt'} ${o.items.map((i) => i.goid).join(',')}`)).toEqual([
      'male HAT opt 11', 'male SHIRT req 21,22', 'male PANTS req 31', 'male SHOES req 41',
      'female GLASSES opt 51', 'female SHIRT req 61', 'female PANTS req 71', 'female TIGHTS opt 81', 'female SHOES req 91',
    ]);
    expect(d.options[0].items[0]).toEqual({ name: 'M hat', goid: 11, stability: 0, purity: 3, slot: 97 });
    expect(d.tools).toEqual([{ name: 'Tool & kit', goid: 5, stability: 0, purity: 0, slot: 0 }]);
    expect(d.abilities).toEqual([{ name: 'First', id: 2, level: 1, slot: 0, equipped: true }]);
    expect([d.experience, d.information]).toEqual([0, 1000]);
    expect(startingClothes(d).get(1103)).toEqual([81]);
    expect(startingClothes(d).get(99)).toEqual([21, 22]);
  });
  it('refuses bad nesting', () => {
    expect(() => parseXml('<a><b></a></b>')).toThrow();
    expect(() => parseXml('<a>')).toThrow();
    expect(parseXml('<a x="1" y=\'2\'/>').children[0].attrs).toEqual({ x: '1', y: '2' });
  });
});

describe('margin 0c appearance fields', () => {
  it('orders the 16 fields as the server reads them, at the native printer offsets', () => {
    const a: Appearance = { sex: 'female', skinTone: 1, body: 2, head: 3, hair: 4, hairColor: 5, tattoo: 6, facialDetail: 1, facialDetailColor: 0,
      clothes: { hat: 8, glasses: 9, shirt: 10, gloves: 11, coat: 12, pants: 13, tights: 14, shoes: 15 } };
    const f = marginFields(a, catalog());
    expect(f).toEqual([1, 2, 3, 4, 5, 6, 1211, 0, 8, 9, 10, 11, 12, 13, 14, 15]);
    const body = creationBody(304, 'Web', 'Client', 'bg', f);
    const v = new DataView(body.buffer);
    expect(body[0]).toBe(0x0c);
    expect(v.getUint32(9, true)).toBe(3); // HeadID at body+9
    expect(v.getUint32(25, true)).toBe(1211); // FacialHairID at +25
    expect(v.getUint32(29, true)).toBe(0); // FacialHairColorID at +29
    expect(v.getUint32(57, true)).toBe(14); // StartingTights at +57
    expect(v.getUint32(65, true)).toBe(304); // TraitID at +65
    expect([0, 1, 2, 3].map((i) => v.getUint16(69 + 2 * i, true))).toEqual([77, 77 + 2 + 4, 77 + 6 + 2 + 7, 77 + 15 + 2 + 3]);
    expect(v.getUint16(77, true)).toBe(4);
    expect(String.fromCharCode(...body.subarray(79, 82))).toBe('Web');
    expect(body.length).toBe(77 + 6 + 9 + 5 + 3);
  });
});

describe('hosted creation catalog', () => {
  const store = { record: (id: number) => ({ pack: 'test', offset: id, size: 42 }) } as AssetStore;
  const snapshot = (): CreationSnapshot => ({
    version: 1, source: creationSource(store), library: library(), starting: parseStartingData(XML),
    strings: [[LABELS.name[0], 'Pick your name']], clothing: [...clothing().values()],
    traits: TRAITS.map((id) => ({ id, name: String(id), label: 'Trait ' + id })),
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('opens with one request and no model or game-object reads, preserving labels, choices and preview bytes', async () => {
    const get = vi.fn(async () => Response.json(snapshot()));
    vi.stubGlobal('fetch', get);
    const assets = vi.fn(() => { throw new Error('unexpected install read'); });
    const data = await loadCreator(store, '/creator.json', assets);
    expect(get).toHaveBeenCalledTimes(1);
    expect(assets).not.toHaveBeenCalled();
    expect(data.label('name')).toBe('Pick your name');
    expect(data.label('handle')).toBe(LABELS.handle[1]);
    expect(data.traits.map((t) => t.id)).toEqual(TRAITS);
    const original = catalog();
    for (const sex of ['male', 'female'] as const) {
      expect(data.catalog[sex]).toEqual(original[sex]);
      expect(data.catalog.rsi(data.catalog.defaults(sex))).toEqual(original.rsi(original.defaults(sex)));
    }
  });

  it('falls back to the install if absent, invalid, stale, or missing a required choice', async () => {
    const get = vi.fn().mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(new Response('<html>'))
      .mockResolvedValueOnce(Response.json({ ...snapshot(), source: 'another install' }))
      .mockResolvedValueOnce(Response.json({ ...snapshot(), clothing: [] }));
    vi.stubGlobal('fetch', get);
    const assets = vi.fn(() => { throw new Error('reading install'); });
    for (const path of [undefined, '/missing', '/bad', '/stale', '/incomplete']) {
      await expect(loadCreator(store, path, assets)).rejects.toThrow('reading install');
    }
    expect(assets).toHaveBeenCalledTimes(5);
    expect(get).toHaveBeenCalledTimes(4);
  });

  it('abandons a stalled catalog request so the install loader can proceed', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (_: string, { signal }: RequestInit) => new Promise((_, reject) => {
      signal!.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const result = loadCreator(store, '/slow', () => { throw new Error('reading install'); });
    const check = expect(result).rejects.toThrow('reading install');
    await vi.advanceTimersByTimeAsync(4000);
    await check;
  });
});

describe('creation catalog', () => {
  it('offers the bodies in Slender, Athletic, Heavy order with their library ordinals', () => {
    const c = catalog();
    expect(c.male.bodies.map((b) => [b.value, b.ordinal])).toEqual([[206, 0], [203, 2], [201, 1]]);
    expect(c.female.bodies.map((b) => [b.value, b.ordinal])).toEqual([[305, 2], [302, 1], [300, 0]]);
    expect(c.female.heads.map((h) => h.value)).toEqual([410, 412, 411]);
    expect(c.male.facial.map((f) => f.value)).toEqual([0, 1]);
    expect(c.female.clothing.tights).toMatchObject({ required: false, items: [{ goid: 81, ordinal: 2 }] });
    expect(c.male.clothing.tights.items).toEqual([]);
    expect(c.female.unresolved).toEqual([]);
  });
  it('refuses clothing of the wrong sex or category, and missing records', () => {
    const cl = clothing();
    cl.set(61, { ...cl.get(61)!, name: 'Mclothing_wrong' });
    cl.delete(91);
    const c = new CreationCatalog(library(), parseStartingData(XML), cl);
    expect(c.female.unresolved.map((u) => `${u.slot} ${u.goid}`)).toEqual(['shirt 61', 'shoes 91']);
  });
  it('defaults: valid, and HeadlessClient-like for male', () => {
    const c = catalog();
    const m = c.defaults('male'), f = c.defaults('female');
    expect(c.validate(m)).toEqual([]);
    expect(c.validate(f)).toEqual([]);
    expect(marginFields(f, c)).toEqual([0, 305, 410, 1110, 0, 0, 0, 0, 0, 0, 61, 0, 0, 71, 0, 91]);
    expect(c.validate({ ...f, clothes: { ...f.clothes, shirt: 0 } })).toEqual(['shirt is required']);
    expect(c.validate({ ...m, clothes: { ...m.clothes, tights: 81 } })).toEqual(['tights 81 is not a male starting choice']);
    expect(c.validate({ ...f, head: 403 })).toEqual(['head 403 is not a female head']);
  });
  it('colour counts come from the chosen component on the chosen body', () => {
    const c = catalog();
    expect(c.hairColors(c.defaults('female'))).toBe(24);
    expect(c.facialColors(c.defaults('male'))).toBe(8);
  });
});

describe('0c fields -> the server row -> RSIDescription equals the look encoded for the preview', () => {
  const looks = (c: CreationCatalog): Appearance[] => {
    const f = c.defaults('female'), m = c.defaults('male');
    return [m, f,
      { ...m, body: 203, head: 409, hair: 1107, hairColor: 17, skinTone: 9, tattoo: 7, facialDetail: 1, facialDetailColor: 5, clothes: { ...m.clothes, hat: 11, shirt: 22 } },
      { ...m, hair: 0 },
      { ...f, body: 300, head: 411, hair: 1111, hairColor: 31, skinTone: 15, tattoo: 3, facialDetail: 1, facialDetailColor: 7, clothes: { ...f.clothes, glasses: 51, tights: 81 } },
      { ...f, body: 302, head: 412 },
    ];
  };
  it('every look packs the same 13 bytes both ways, and decodes back', () => {
    const c = catalog(), t = serverTables(c);
    for (const a of looks(c)) {
      expect(c.validate(a)).toEqual([]);
      const r = serverRsiRow(marginFields(a, c), t);
      if ('error' in r) throw new Error(r.error);
      const viaServer = serverRsi(r.row);
      expect(viaServer.length).toBe(15);
      expect(Array.from(viaServer.subarray(0, 13))).toEqual(Array.from(c.rsi(a)));
      expect(serverRowValues(r.row)).toEqual(rowFromValues(c.rsiValues(a)));
      expect(rowDiff(rowFromValues(c.rsiValues(a)), serverRowValues(r.row))).toEqual([]);
      const back = decodeRsi(c.rsi(a), { male: MALE_BITS, female: FEMALE_BITS });
      expect(back).toEqual(c.rsiValues(a));
    }
  });
  it('the female look carries sex 1, body, leggings and colours where the bits say', () => {
    const c = catalog();
    const a = looks(c)[4];
    const v = c.rsiValues(a);
    expect([v.sex, v.body, v.face, v.hair, v.glasses, v.glassescolor, v.leggings, v.pants, v.pantscolor, v.shoes, v.shoecolor, v.haircolor, v.skintone, v.tattoo])
      .toEqual([1, 0, 2, 1, 2, 3, 2, 2, 16, 2, 1, 31, 15, 3]);
    expect(c.rsi(a)[0] >> 7).toBe(1);
  });
  it('the server refuses what the native screen cannot send', () => {
    const c = catalog(), t = serverTables(c);
    const f = c.defaults('female'), m = c.defaults('male');
    const err = (a: Appearance) => { const r = serverRsiRow(marginFields(a, c), t); return 'error' in r ? r.error : null; };
    expect(err({ ...f, clothes: { ...f.clothes, shoes: 0 } })).toBe('shoes required');
    expect(err({ ...m, clothes: { ...m.clothes, tights: 81 } })).toMatch(/tights 81 not a starting choice/);
    for (const facialDetail of [2, 16]) {
      expect(c.validate({ ...m, facialDetail })).toContain('facial detail out of range');
      expect(() => marginFields({ ...m, facialDetail }, c)).toThrow(/facial detail/);
    }
    const fields = marginFields({ ...m, facialDetail: 1 }, c);
    expect(fields[6]).toBe(1201);
    for (const invalid of [1, 1211]) {
      fields[6] = invalid;
      expect(serverRsiRow(fields, t)).toHaveProperty('error');
    }
    expect(err({ ...f, head: 403 })).toMatch(/HEAD 403/);
    expect(err({ ...m, clothes: { ...m.clothes, shirt: 61 } })).toMatch(/not a starting choice/);
  });
  it('a server table that disagrees shows up as a row difference', () => {
    const c = catalog(), t = serverTables(c);
    const wrong: ServerTables = { ...t, part: (type, id) => (type === 'BODY' && id === 305 ? { internalId: 1, gender: 1 } : t.part(type, id)) };
    const a = c.defaults('female');
    const r = serverRsiRow(marginFields(a, c), wrong);
    if ('error' in r) throw new Error(r.error);
    expect(rowDiff(rowFromValues(c.rsiValues(a)), serverRowValues(r.row))).toEqual([{ field: 'body', expected: 2, actual: 1 }]);
  });
});

describe('GOB clothing fields', () => {
  it('finds the Clothing/RSI* and GOCategoryID rows per table and reads a record', () => {
    const rows: [string, number, number][] = [['Model/AnimationID0', 19, 0], ['Info/InfoID', 20, 4], ['InvItem/GOCategoryID', 34, 8], ['Clothing/RSIArticleID', 24, 12],
      ['RSIArticleID', 24, 12], ['Clothing/RSICategoryID', 25, 14], ['Clothing/RSIColorID', 26, 18]];
    const at = new W().u32(2).u16(1).u32(5).str('Other').u32(1).u32(0).u32(0).u16(rows.length);
    for (const [n, type, off] of rows) at.u32(n.length).str(n).u32(type).u32(off).u32(0);
    const { info, clothing: cl } = parseGobFields(at.bytes());
    expect(cl[0]).toEqual({ article: -1, category: -1, color: -1, goCategory: -1 });
    expect(cl[1]).toEqual({ article: 12, category: 14, color: 18, goCategory: 8 });
    expect(info[1].info).toBe(4);
    const storage = new W().u32(7).u32(0x55).u32(1750286665).u16(108).u32(2).u32(5).bytes();
    const name = 'Fclothing_Shirt_X';
    const rec = new W().u32(name.length).str(name).u32(1).u32(0).u32(1).u32(0).raw([0, 0, 0, 0, 0]).u32(storage.length).u16(0).u16(1).u16(0).u16(0).u32(storage.length).raw(storage).bytes();
    expect(readClothingRecord(842, rec, info, cl, new Map([[0x55, 'Green Shirt']]))).toEqual({ goid: 842, name, label: 'Green Shirt', goCategory: 1750286665, category: 2, article: 108, color: 5 });
  });
});

it('CLOTHING_SLOTS follow the margin field order', () => {
  expect(CLOTHING_SLOTS.map((s) => SLOT_INFO[s].inventory)).toEqual([97, 98, 99, 100, 101, 102, 103, 104]);
});
