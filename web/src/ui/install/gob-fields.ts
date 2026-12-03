/**
 * Named game-object fields beyond the HUD's Info fields (gob.ts): an ability's memory cost, level cap, prerequisites,
 * upgrade cost inputs and recast time, read from the same GOB attribute tables the server's catalog was extracted
 * from (mxo-hd data/ability_catalog.json, "MxO 7.6005 gameobjects.gob"). Read-only; nothing is cached outside memory.
 *
 * Attribute table row: `u32 len, name, u32 type, u32 offset, u32 flag`; a record stores each field at its row's
 * offset in its storage (see gob.ts). A type's width is the smallest gap between consecutive field offsets of that
 * type over all tables (as mxo-hd research/abilities/extract_catalog.py derives it: 1 → 4, 3 → 1, 4 → 2, 8 → 4, 13 → 1,
 * 30 → 4 …); type 1 is f32, types 6/7/8 are signed, the rest unsigned. tools/probe-gob-fields.ts checks every value
 * against the server's catalog.
 */
import type { ByteSource } from '../../vfs';
import { GOB_START, abilityKey, type Gob } from './gob';

/**
 * The ability fields the inventory/ability windows and the buff bar use (names as in the GOB and the server's
 * catalog). The buff bar reads AbilityClass, HideFromBuffedUI and StatusCategory (src/ui/combat.ts buffBarAbility).
 */
export const ABILITY_FIELDS = [
  'Ability/InventoryMemCost', 'Ability/AbilityLevelCap', 'Ability/LevelingCost', 'Ability/UpgradeCostMultiplier',
  'Ability/AbilityInnerStrengthCost', 'Ability/RecastTime', 'Ability/AbilityClass', 'Ability/MasteryAbility',
  'Ability/MasteryBaseAbility', 'Ability/DisciplineBelongsTo', 'Ability/AbilityRank', 'Ability/CastWhatHow',
  'Ability/CastValidTarget', 'Ability/HideFromBuffedUI', 'Ability/StatusCategory',
  'Ability/MouseOverTextAddition', 'Ability/ValueType', 'Ability/IsDiscipline',
] as const;

/**
 * Item & tool GOB fields read by `client.dll` `0x621eea70` (`InfoPanel.uia` Details stats) and `viewinventory.cpp`
 * (`0x620c0306` / `0x625d98c0` / `0x625da0d0` right-click menu predicates). Shared with `ABILITY_FIELDS` in the
 * same single-pass attribute table walk so opening Details never re-reads the 44 MB attribute tables.
 */
export const ITEM_FIELDS = [
  'Tool/BaseDamage', 'BaseDamage',
  'Tool/DeltaDamage', 'DeltaDamage',
  'Tool/IsArmorPiercing',
  'Tool/Range',
  'Tool/Charges', 'CodeObj/Charges', 'Charges',
  'Tool/ActivatedAbility', 'InvItem/ActivatedAbility', 'ActivatedAbility',
  'Tool/ActivatedAbilityRequiresEquip', 'InvItem/ActivatedAbilityRequiresEquip', 'ActivatedAbilityRequiresEquip',
  'InvItem/NonTradeable', 'NonTradeable',
  'InvItem/NonSellable', 'NonSellable',
  'InvItem/CantBeRepaired', 'CantBeRepaired',
  'InvItem/PurityCantDecay', 'PurityCantDecay',
  'InvItem/StabilityCantDecay', 'StabilityCantDecay',
  'InvItem/Singleton',
  'InvItem/Complexity', 'Complexity',
  'InvItem/VendorPrice', 'VendorPrice',
  'Info/StoryLayoutType', 'StoryLayoutType',
  // client.dll IsStackable (0x625d9f90): IsAConsumable (0x625d9d10), a CodeFragment component (0x625d93e0) or IsStackable
  'InvItem/IsStackable', 'CodeObj/IsStackable', 'IsStackable', 'InvItem/IsAConsumable', 'IsAConsumable', 'CodeFragment/FragmentType',
  // [parity] #27 a mission ticket: client.dll 0x625d9920 tests the GoldenTicketRule string (64 bytes, type 16); 1 when set
  'Info/GoldenTicketRule', 'GoldenTicketRule',
] as const;
/** String fields read as a flag (1 when the string is set, else 0) instead of being skipped. */
export const STRING_FLAG_FIELDS: ReadonlySet<string> = new Set(['Info/GoldenTicketRule', 'GoldenTicketRule']);

export const ALL_GOB_FIELDS = [...ABILITY_FIELDS, ...ITEM_FIELDS] as const;
/**
 * Prerequisite fields live in components of type 39 under many names (AbilityPrerequisite, AblReq_Awakened,
 * AblReq_HyperDodge …, 60+ of them): they are matched by suffix (AbilityPrerequisites.Parse in mxo-hd).
 */
export const PREREQ_SUFFIXES = ['/ReqAbilityID', '/ReqAbilityLevel', '/ReqCharLevel'] as const;
export type AbilityField = (typeof ABILITY_FIELDS)[number];

/** The f32 type (RecastTime, UpgradeCostMultiplier) and the signed integer types. */
export const FLOAT_TYPE = 1;
export const SIGNED_TYPES = new Set([6, 7, 8]);

export interface FieldDef { type: number; offset: number; width: number }
export type FieldTable = Map<string, FieldDef>;

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);

/** Walks the attribute tables and keeps, per table, the rows whose names are in `names`. */
export function parseFieldTables(b: Uint8Array, names: readonly string[], suffixes: readonly string[] = []): FieldTable[] {
  const want = new Set(names);
  const lengths = new Set(names.map((n) => n.length));
  const minSuffix = Math.min(...suffixes.map((x) => x.length));
  const n = u32(b, 0);
  const out: FieldTable[] = [];
  const widths = new Map<number, number>();
  let p = 4;
  for (let t = 0; t < n; t++) {
    const rows = u16(b, p); p += 2;
    const m: FieldTable = new Map();
    const all: { type: number; offset: number }[] = [];
    for (let r = 0; r < rows; r++) {
      const len = u32(b, p); p += 4;
      const type = u32(b, p + len), offset = u32(b, p + len + 4);
      all.push({ type, offset });
      // 'q' / 'D' / 'l' end the suffixes ('…ReqAbilityID', '…ReqCharLevel', '…ReqAbilityLevel'): a cheap pre-filter.
      const last = b[p + len - 1];
      if (lengths.has(len) || (suffixes.length && len > minSuffix && (last === 0x44 || last === 0x6c))) {
        let s = '';
        for (let i = 0; i < len; i++) s += String.fromCharCode(b[p + i]);
        if (want.has(s) || suffixes.some((x) => s.endsWith(x))) m.set(s, { type, offset, width: 0 });
      }
      p += len + 12;
      if (p > b.length) throw new Error('gob: attribute tables overrun');
    }
    // A type's width: the smallest gap from one of its offsets to the next distinct offset in the table.
    const offs = [...new Set(all.map((r) => r.offset))].sort((x, y) => x - y);
    const next = new Map(offs.slice(0, -1).map((o, i) => [o, offs[i + 1]]));
    for (const r of all) { const nx = next.get(r.offset); if (nx !== undefined) widths.set(r.type, Math.min(widths.get(r.type) ?? Infinity, nx - r.offset)); }
    out.push(m);
  }
  for (const m of out) for (const f of m.values()) f.width = widths.get(f.type) ?? 4;
  return out;
}

/** The named fields of one record (its bytes as stored in the GOB): name → number (integers of the type's width, or f32). */
export function readRecordFields(b: Uint8Array, tables: FieldTable[]): Record<string, number> {
  const nameLen = u32(b, 0);
  let p = 4 + nameLen;
  const ncomp = u32(b, p + 8);
  p += 16 + ncomp * 5;
  const table = u16(b, p + 6);
  const stored = u32(b, p + 12);
  const storage = p + 16;
  const out: Record<string, number> = {};
  const t = tables[table];
  if (!t) return out;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (const [name, f] of t) {
    const at = storage + f.offset, w = f.width;
    if (STRING_FLAG_FIELDS.has(name)) { out[name] = f.offset < stored && at < b.length && b[at] !== 0 ? 1 : 0; continue; }
    if (f.offset + w > stored || at + w > b.length || ![1, 2, 4].includes(w)) continue;
    const signed = SIGNED_TYPES.has(f.type);
    out[name] = f.type === FLOAT_TYPE && w === 4 ? +dv.getFloat32(at, true).toFixed(6)
      : w === 1 ? (signed ? dv.getInt8(at) : b[at]) : w === 2 ? (signed ? dv.getInt16(at, true) : dv.getUint16(at, true))
      : signed ? dv.getInt32(at, true) : dv.getUint32(at, true);
  }
  return out;
}

/** Lazy reader of ability fields over an open Gob: the tables are walked once (about 44 MB), records on demand. */
export class AbilityFields {
  private tables: Promise<FieldTable[]> | null = null;
  private cache = new Map<number, Promise<Record<string, number>>>();
  private goidCache = new Map<number, Promise<Record<string, number>>>();
  constructor(private src: ByteSource, private gob: Gob) {}

  private load() {
    return (this.tables ??= this.src.read(GOB_START + this.gob.header.attrsAt, this.gob.header.componentsAt - this.gob.header.attrsAt).then((b) => parseFieldTables(b, ALL_GOB_FIELDS, PREREQ_SUFFIXES)));
  }

  /** The fields of ability `id` (empty when the GOB has no such template). */
  of(id: number): Promise<Record<string, number>> {
    let p = this.cache.get(id);
    if (!p) {
      const e = this.gob.index.get(abilityKey(id));
      p = e ? this.load().then(async (t) => readRecordFields(await this.src.read(GOB_START + e.offset, e.size), t)) : Promise.resolve({});
      this.cache.set(id, p);
    }
    return p;
  }

  /** The fields of any game object `goid` (items, tools, weapons; empty when absent). */
  ofGoid(goid: number): Promise<Record<string, number>> {
    let p = this.goidCache.get(goid);
    if (!p) {
      const e = this.gob.index.get(goid >>> 0);
      p = e ? this.load().then(async (t) => readRecordFields(await this.src.read(GOB_START + e.offset, e.size), t)) : Promise.resolve({});
      this.goidCache.set(goid, p);
    }
    return p;
  }
}

/**
 * An ability's prerequisites from its fields: every `<component>/ReqAbilityID` (an ability descriptor) with the
 * same component's ReqAbilityLevel (the highest per ability), and the character level (`…/ReqCharLevel`).
 */
export function prerequisites(f: Record<string, number>): { abilities: Map<number, number>; charLevel: number } {
  const abilities = new Map<number, number>();
  let charLevel = 0;
  for (const [k, v] of Object.entries(f)) {
    if (k.endsWith('/ReqCharLevel')) charLevel = Math.max(charLevel, v & 0xff);
    if (!k.endsWith('/ReqAbilityID') || ((v >>> 0) & 0xfc000000) >>> 0 !== 0x80000000) continue;
    const id = (v >>> 10) & 0xfff;
    if (!id) continue;
    const level = f[k.slice(0, -'ReqAbilityID'.length) + 'ReqAbilityLevel'] ?? 0;
    abilities.set(id, Math.max(abilities.get(id) ?? 0, level));
  }
  return { abilities, charLevel };
}
