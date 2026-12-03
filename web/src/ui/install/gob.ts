/**
 * gameobjects.gob: the client's game object database (abilities, items, NPC classes), read from the user's install
 * at runtime for display names and icons. It sits inside packmaps/gameobjects.pkb with no rezmap.ltb record; these are
 * the 7.6005 bounds (mxo-hd research/abilities/extract_catalog.py, mxo-research tools/client-data/gob.py).
 *
 *   0x00 16-byte hash   0x10 u32 version (7), attrsAt, componentsAt, layoutsAt, typesAt, count
 *   0x28 count × (u32 key, u32 offset, u32 size): key < 0x80000000 a goid; 0x80000000 | id << 10 an ability template
 *   attrsAt: u32 n tables, each u16 rows × (u32 len, name, u32 type, u32 offset, u32 flag)  (~44 MB, 4342 tables)
 *   record:  u32 len + name, u32 kind, u32, u32 ncomp, u32, ncomp × 5 bytes,
 *            u32 storage size, u16 layout, u16 table, u16 component, u16, u32 stored size, stored bytes
 * A field is stored at its table row's offset in the record's storage. The HUD needs only Info/InfoID (the name's
 * string id in stringtable_client), Info/IconID (a rezmap rid of a .txa icon) and Info/MoreInfoID (description).
 */
import type { ByteSource } from '../../vfs';

export const GOB_PACK = 'packmaps/gameobjects.pkb';
export const GOB_START = 0x8af9d1;
export const GOB_END = 0x476488a;
export const abilityKey = (id: number) => (0x80000000 | (id << 10)) >>> 0;

export interface GobHeader { version: number; attrsAt: number; componentsAt: number; layoutsAt: number; typesAt: number; count: number }
/** Per table: storage offsets of the fields the HUD reads (-1 when the table has no such field). */
export interface InfoFields { info: number; icon: number; more: number; /** [s8social] InvItem/VendorPrice, InvItem/Complexity */ price?: number; complexity?: number; /** Tool/Range (int16 metres, client.dll 0x621d0450). */ range?: number; /** InvItem/GOCategoryID (u32 FourCC, e.g. 'IWHg', client.dll 0x621d0640). */ category?: number }
export interface GobRecordInfo { key: number; name: string; table: number; infoId?: number; iconId?: number; moreInfoId?: number; price?: number; complexity?: number; range?: number; category?: number }

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const s16 = (b: Uint8Array, o: number) => ((b[o] | (b[o + 1] << 8)) << 16) >> 16;

export function parseGobHeader(b: Uint8Array): GobHeader {
  const [version, attrsAt, componentsAt, layoutsAt, typesAt, count] = [0, 1, 2, 3, 4, 5].map((i) => u32(b, 0x10 + i * 4));
  if (version !== 7 || count > 200000) throw new Error(`gob: unexpected header (version ${version}, count ${count})`);
  return { version, attrsAt, componentsAt, layoutsAt, typesAt, count };
}

export function parseGobIndex(b: Uint8Array, count: number): Map<number, { offset: number; size: number }> {
  const m = new Map<number, { offset: number; size: number }>();
  for (let i = 0; i < count; i++) {
    const o = i * 12;
    m.set(u32(b, o), { offset: u32(b, o + 4), size: u32(b, o + 8) });
  }
  return m;
}

/** Walks the attribute tables (the section at attrsAt) and keeps the Info field offsets of each. */
export function parseInfoFields(b: Uint8Array): InfoFields[] {
  const n = u32(b, 0);
  const out: InfoFields[] = [];
  let p = 4;
  const want = { 'Info/InfoID': 'info', 'Info/IconID': 'icon', 'Info/MoreInfoID': 'more', 'InvItem/VendorPrice': 'price', 'InvItem/Complexity': 'complexity', 'Tool/Range': 'range', 'InvItem/GOCategoryID': 'category' } as const;
  for (let t = 0; t < n; t++) {
    const rows = u16(b, p); p += 2;
    const f: InfoFields = { info: -1, icon: -1, more: -1 };
    for (let r = 0; r < rows; r++) {
      const len = u32(b, p); p += 4;
      // only names of the right length can match: avoids building every string
      if (len === 10 || len === 11 || len === 15 || len === 18 || len === 19 || len === 20) {
        let s = '';
        for (let i = 0; i < len; i++) s += String.fromCharCode(b[p + i]);
        const k = want[s as keyof typeof want];
        if (k) f[k] = u32(b, p + len + 4);
      }
      p += len + 12;
      if (p > b.length) throw new Error('gob: attribute tables overrun');
    }
    out.push(f);
  }
  return out;
}

/** Decodes one record's header and its Info fields (4-byte values). */
export function parseGobRecord(key: number, b: Uint8Array, tables: InfoFields[]): GobRecordInfo {
  const nameLen = u32(b, 0);
  let name = '';
  for (let i = 0; i < nameLen; i++) name += String.fromCharCode(b[4 + i]);
  let p = 4 + nameLen;
  const ncomp = u32(b, p + 8);
  p += 16 + ncomp * 5;
  const table = u16(b, p + 6);
  const stored = u32(b, p + 12);
  const storage = p + 16;
  const rec: GobRecordInfo = { key, name, table };
  const f = tables[table];
  const field = (at: number) => (at >= 0 && at + 4 <= stored && storage + at + 4 <= b.length ? u32(b, storage + at) : undefined);
  const field16 = (at: number) => (at >= 0 && at + 2 <= stored && storage + at + 2 <= b.length ? s16(b, storage + at) : undefined);
  if (f) {
    rec.infoId = field(f.info); rec.iconId = field(f.icon); rec.moreInfoId = field(f.more);
    if (f.price !== undefined) rec.price = field(f.price);
    if (f.complexity !== undefined) { const c = field(f.complexity); if (c !== undefined) rec.complexity = c & 0xff; } // a 1-byte field (2399 Health Pill: 1, as crafting_rules.json)
    if (f.range !== undefined) rec.range = field16(f.range); // Tool/Range: int16 metres (e.g. Revolver0/Revolver2 = 16)
    if (f.category !== undefined) rec.category = field(f.category); // InvItem/GOCategoryID: FourCC (e.g. 'IWHg', 'IWRf')
  }
  return rec;
}

/** Ranged reader over the GOB inside its pack: the index up front, the 44 MB tables once, records on demand. */
export class Gob {
  private cache = new Map<number, Promise<GobRecordInfo | null>>();
  private constructor(private src: ByteSource, readonly header: GobHeader, readonly index: Map<number, { offset: number; size: number }>, readonly tables: InfoFields[]) {}

  static async open(src: ByteSource, cachedTables?: InfoFields[] | null): Promise<Gob> {
    if (src.size < GOB_END) throw new Error('gameobjects.pkb is smaller than the 7.6005 GOB bounds');
    const header = parseGobHeader(await src.read(GOB_START, 0x28));
    const index = parseGobIndex(await src.read(GOB_START + 0x28, header.count * 12), header.count);
    const tables = cachedTables ?? parseInfoFields(await src.read(GOB_START + header.attrsAt, header.componentsAt - header.attrsAt));
    return new Gob(src, header, index, tables);
  }

  has(key: number) { return this.index.has(key >>> 0); }

  record(key: number): Promise<GobRecordInfo | null> {
    key >>>= 0;
    let p = this.cache.get(key);
    if (!p) {
      const e = this.index.get(key);
      p = e ? this.src.read(GOB_START + e.offset, e.size).then((b) => parseGobRecord(key, b, this.tables)) : Promise.resolve(null);
      this.cache.set(key, p);
    }
    return p;
  }
}
