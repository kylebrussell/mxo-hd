/**
 * Margin character data: the 10 replies the margin server sends for a character load (mxo-hd
 * hds/margin/MarginClient.cs loadCharacter / SendMarginCharData), forwarded raw by the proxy as
 * `{t:"margin", records:[{type, name, hex}]}`. One block per data type; this decodes the ones the HUD uses.
 * All little-endian. Layouts name their source in mxo-hd (read-only reference).
 */
import { unhex } from './protocol';

export interface MarginRecord { type: number; name: string; bytes: Uint8Array }

/** Data types (MarginClient.loadCharacter). */
export const MARGIN = {
  background: 0x02, inventory: 0x05, loadedAbilities: 0x06, knownAbilities: 0x07, hardlines: 0x08,
  recipes: 0x0a, contacts: 0x0b, ui: 0x0c, motd: 0x0d,
} as const;

export function marginRecords(records: { type: number; name?: string; hex: string }[] | undefined): Map<number, MarginRecord> {
  const m = new Map<number, MarginRecord>();
  for (const r of records ?? []) m.set(r.type, { type: r.type, name: r.name ?? `type${r.type}`, bytes: unhex(r.hex) });
  return m;
}

const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
function fixedString(b: Uint8Array, at: number, len: number) {
  let s = '';
  for (let i = at; i < at + len && i < b.length && b[i] !== 0; i++) s += String.fromCharCode(b[i]);
  return s;
}

/** Attribute ids (hds PlayerProgression: CharacterAttributes.All, AttributeBundle). */
export const ATTRIBUTE_NAMES: Record<number, string> = { 0x4e: 'Focus', 0x4f: 'Perception', 0x51: 'Reason', 0x52: 'Belief', 0x54: 'Vitality' };
/** Personality traits 299..308 (CharacterPersonality); 299 is the legacy default. */
export const isTrait = (v: number) => v >= 299 && v <= 308;

export interface Background {
  returning: boolean;
  /** The Loading Area preview: skin, body, head, hair, hair colour, tattoo, facial detail, its colour (u32 each). */
  appearance: number[] | null;
  trait: number;
  firstName: string; lastName: string; background: string;
  exp: number; cash: number; cq: number; changed: number;
  /** Cypherites, Machines, Merovingian, Niobe, EPN, Zion, GM (signed, in client.dll's read order). */
  reputation: { cypherites: number; machines: number; merovingian: number; niobe: number; epn: number; zion: number; gm: number };
  storyContactMask: number;
  inWorld: boolean;
  /** Spent attribute points: attribute id → points. */
  spent: Map<number, number>;
}

/**
 * Data type 02 (MarginClient.loadBackgroundInfo, CharacterPersonality.BackgroundPrefix):
 * `[appearance 8×u32 if returning] <trait u32> <first 32> <last 32> <background 1024> <exp u32> <cash u32> 01
 *  <cq u32> <changed u32> <7 × i16 reputation> <story contact mask u8> <in world u8> <16 fixed bytes>
 *  <count u8> {<attribute u8> 00 00 00 <spent u16>}`. A newly created character has no appearance block.
 */
export function decodeBackground(b: Uint8Array): Background | null {
  if (b.length < 4 + 32 + 32 + 1024 + 39) return null;
  const v = dv(b);
  const returning = !isTrait(v.getUint32(0, true)) && b.length >= 32 + 4 + 32 + 32 + 1024 + 39 && isTrait(v.getUint32(32, true));
  let o = returning ? 32 : 0;
  const appearance = returning ? Array.from({ length: 8 }, (_, i) => v.getUint32(i * 4, true)) : null;
  const trait = v.getUint32(o, true); o += 4;
  const firstName = fixedString(b, o, 32); o += 32;
  const lastName = fixedString(b, o, 32); o += 32;
  const background = fixedString(b, o, 1024); o += 1024;
  const exp = v.getUint32(o, true); o += 4;
  const cash = v.getUint32(o, true); o += 4;
  o += 1; // flag, always 1
  const cq = v.getUint32(o, true); o += 4;
  const changed = v.getUint32(o, true); o += 4;
  const rep = Array.from({ length: 7 }, (_, i) => v.getInt16(o + i * 2, true)); o += 14;
  const storyContactMask = b[o++];
  const inWorld = b[o++] === 1;
  o += 16;
  const spent = new Map<number, number>();
  if (o < b.length) {
    const n = b[o++];
    for (let i = 0; i < n && o + 6 <= b.length; i++, o += 6) spent.set(b[o], v.getUint16(o + 4, true));
  }
  const [cypherites, machines, merovingian, niobe, epn, zion, gm] = rep;
  return { returning, appearance, trait, firstName, lastName, background, exp, cash, cq, changed,
    reputation: { cypherites, machines, merovingian, niobe, epn, zion, gm }, storyContactMask, inWorld, spent };
}

export interface AbilityEntry { slot: number; descriptor: number; id: number; level: number }

/** An ability descriptor: `0x80000000 | id << 10 | level` (PlayerProgression, AbilityCatalog.IdOf). */
export const abilityId = (descriptor: number) => ((descriptor >>> 0) & 0x80000000 ? ((descriptor & 0x7fffffff) >>> 10) : 0);
export const abilityLevel = (descriptor: number) => descriptor & 0x3ff;
export const abilityDescriptor = (id: number, level: number) => (0x80000000 | (id << 10) | (level & 0x3ff)) >>> 0;

/**
 * Data types 06 (loaded abilities) and 07 (known abilities): rows of `<slot u16> <descriptor u32>`
 * (MarginClient.loadEquippedAbilities / loadKnownAbilities; HeadlessClient AbilityMemoryUiFixture.Decode).
 */
export function decodeAbilities(b: Uint8Array): AbilityEntry[] {
  const out: AbilityEntry[] = [];
  const v = dv(b);
  for (let o = 0; o + 6 <= b.length; o += 6) {
    const descriptor = v.getUint32(o + 2, true);
    out.push({ slot: v.getUint16(o, true), descriptor, id: abilityId(descriptor), level: abilityLevel(descriptor) });
  }
  return out;
}

export interface InventoryEntry { slot: number; goid: number; count: number; purity: number; ability?: AbilityEntry }

/** Item 46 with an ability descriptor: a bought ability not uploaded yet (AbilityProgression.AbilityCodeItem). */
export const ABILITY_CODE_ITEM = 46;
/** Stack size byte: (count - 1) * 4 (ItemStacks.AmountByte). */
export const stackCount = (amountByte: number) => (amountByte >> 2) + 1;

/**
 * Data type 05 (MarginClient.loadInventory): rows of 9 bytes, `<slot u8> <goid u32> 00 00 <amount u8> <purity u8>`,
 * or `<slot u8> 2e000000 <ability descriptor u32>` for an ability code.
 */
export function decodeInventory(b: Uint8Array): InventoryEntry[] {
  const out: InventoryEntry[] = [];
  const v = dv(b);
  for (let o = 0; o + 9 <= b.length; o += 9) {
    const slot = b[o], goid = v.getUint32(o + 1, true);
    if (goid === ABILITY_CODE_ITEM) {
      const d = v.getUint32(o + 5, true);
      out.push({ slot, goid, count: 1, purity: 0, ability: { slot, descriptor: d, id: abilityId(d), level: abilityLevel(d) } });
    } else out.push({ slot, goid, count: stackCount(b[o + 7]), purity: b[o + 8] });
  }
  return out;
}

/** Data type 08 (HardlineRegistration.Cache): rows of `<district index + 1 u8> <hardline id u32>`. */
export function decodeHardlines(b: Uint8Array): { district: number; hardline: number }[] {
  const out: { district: number; hardline: number }[] = [];
  const v = dv(b);
  for (let o = 0; o + 5 <= b.length; o += 5) out.push({ district: b[o], hardline: v.getUint32(o + 1, true) });
  return out;
}

/** Data type 0a (Crafting.BuildKnownRecipesBlock): `<u32 4>` then u32 recipe ids. */
export function decodeRecipes(b: Uint8Array): number[] {
  const v = dv(b);
  const out: number[] = [];
  for (let o = 4; o + 4 <= b.length; o += 4) out.push(v.getUint32(o, true));
  return out;
}

/**
 * Data type 0b, contacts. The server sends a fixed block (MarginClient: "0700000001000800000000000a00000003000d…")
 * whose layout isn't documented server-side; this exposes it as u32 words and leaves the meaning open.
 */
export function decodeContacts(b: Uint8Array): { words: number[] } {
  const v = dv(b);
  const words: number[] = [];
  for (let o = 0; o + 4 <= b.length; o += 4) words.push(v.getUint32(o, true));
  return { words };
}

/** Data type 0d, message of the day (MarginClient): `<unix time u32> text`. */
export function decodeMotd(b: Uint8Array): { time: number; text: string } | null {
  if (b.length < 4) return null;
  return { time: dv(b).getUint32(0, true), text: fixedString(b, 4, b.length - 4) };
}

/** Everything the HUD reads from a margin load. */
export interface MarginCharacter {
  background: Background | null;
  inventory: InventoryEntry[];
  loaded: AbilityEntry[];
  known: AbilityEntry[];
  hardlines: { district: number; hardline: number }[];
  recipes: number[];
  motd: { time: number; text: string } | null;
  types: number[];
}

export function decodeMargin(records: Map<number, MarginRecord>): MarginCharacter {
  const get = (t: number) => records.get(t)?.bytes;
  const g = (t: number) => get(t) ?? new Uint8Array(0);
  return {
    background: get(MARGIN.background) ? decodeBackground(g(MARGIN.background)) : null,
    inventory: decodeInventory(g(MARGIN.inventory)),
    loaded: decodeAbilities(g(MARGIN.loadedAbilities)),
    known: decodeAbilities(g(MARGIN.knownAbilities)),
    hardlines: decodeHardlines(g(MARGIN.hardlines)),
    recipes: decodeRecipes(g(MARGIN.recipes)),
    motd: get(MARGIN.motd) ? decodeMotd(g(MARGIN.motd)) : null,
    types: [...records.keys()].sort((a, b) => a - b),
  };
}
