/**
 * A new character's look, as the creation screen picks it and as margin 0c carries it.
 *
 * **Margin 0c** (mxo-hd `CharacterCreation.TryParse`/`TryResolve`, HeadlessClient `CharacterCreationWire`):
 * 77-byte fixed body, `0c`, sixteen u32 appearance fields at body+1+4i, u32 TraitID at +65, four u16 string offsets
 * at +69 (first, last, background, a fourth unused string), then the sized NUL-terminated strings. The fields:
 *
 *   0 skin tone (0-31)          4 hair colour (0-31)            8 hat GOID      12 coat GOID
 *   1 BODY descriptor           5 tattoo (0-7)                  9 glasses GOID  13 pants GOID (required)
 *   2 HEAD descriptor (+9)      6 FACIAL_HAIR descriptor (0 ok)  10 shirt GOID   14 tights GOID (female only)
 *   3 HAIR descriptor (0 ok)    7 facial detail colour (0-7)    11 gloves GOID  15 shoes GOID (required)
 *
 * Descriptors are library.rsia component / body ids (`newRSIID`: 106 small_male, 103 Male Head 1, ...); clothing is
 * a GOID from StartingCharacterData.xml, 0 for none. The native printer (mxo-hd CHARACTER-CREATION-PERSONALITY.md)
 * puts HeadID at body+9, FacialHairID at +25 and FacialHairColorID at +29, which is this order. The server turns the
 * fields into the rsivalues row (`serverRsiRow` below is a port of that), and the row packs into the RSIDescription
 * (src/game/rsi-pack.ts).
 *
 * **The look as RSI values** (`CreationCatalog.rsiValues`): the native client packs a descriptor as its position in
 * the sex's library list (mxo-hd source evidence: pack 62686bc7 "scans ID and writes ordinal"), and a clothing GOID as
 * its GOB record's Clothing/RSIArticleID position in the RSICategoryID list plus Clothing/RSIColorID. The server
 * resolves the same fields through its own CSVs (data/newrsiIDs.csv, mxoClothing.csv), which agree with the install
 * for most but not all choices (tools/probe-starting.ts lists the differences; docs/STAGE8-WORLD.md).
 */
import { RSI_FIELDS, encodeRsi, type RsiValues } from '../formats/rsil';
import type { StartingData } from '../formats/starting-data';
import { RSI_KEYS, packRsi } from './rsi-pack';

export type Sex = 'male' | 'female';
export const CLOTHING_SLOTS = ['hat', 'glasses', 'shirt', 'gloves', 'coat', 'pants', 'tights', 'shoes'] as const;
export type ClothingSlot = (typeof CLOTHING_SLOTS)[number];

export interface Appearance {
  sex: Sex;
  /** BODY descriptor (library.rsia BODS id). */
  body: number;
  /** HEAD descriptor (HEAD component id). */
  head: number;
  /** HAIR descriptor (HAIR component id); 0 is the first hair. */
  hair: number;
  hairColor: number;
  skinTone: number;
  tattoo: number;
  /** FACIAL_HAIR (male) / make-up (female) ordinal in the preview and packed RSI. */
  facialDetail: number;
  facialDetailColor: number;
  /** GOIDs, 0 for none. */
  clothes: Record<ClothingSlot, number>;
}

/** Margin 0c's sixteen appearance fields, in wire order. */
export const MARGIN_FIELDS = ['skinTone', 'body', 'head', 'hair', 'hairColor', 'tattoo', 'facialDetail', 'facialDetailColor',
  'hat', 'glasses', 'shirt', 'gloves', 'coat', 'pants', 'tights', 'shoes'] as const;

/** The 16 u32 appearance fields of margin 0c (the proxy's `create.appearance`). */
export function marginFields(a: Appearance, catalog: CreationCatalog): number[] {
  // Margin resolves a descriptor back to the packed ordinal. Zero means no detail.
  const descriptor = catalog.facialDescriptor(a);
  if (descriptor == null) throw new Error('Choose a valid facial detail.');
  return MARGIN_FIELDS.map((f) => f === 'facialDetail' ? descriptor : ((CLOTHING_SLOTS as readonly string[]).includes(f) ? a.clothes[f as ClothingSlot] : a[f as Exclude<typeof f, ClothingSlot>]) >>> 0);
}

/**
 * The whole margin 0c body (for checks; the proxy builds it with HeadlessClient's CharacterCreationWire.Create, the
 * same layout). Strings are ASCII with a NUL, each preceded by its u16 size including the NUL.
 */
export function creationBody(trait: number, first: string, last: string, background: string, appearance: number[], fourth = ''): Uint8Array {
  if (appearance.length !== 16) throw new Error('creation: 16 appearance fields');
  const strings = [first, last, background, fourth].map((s) => Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 0x7f).concat(0)));
  const out = new Uint8Array(77 + strings.reduce((n, s) => n + 2 + s.length, 0));
  const v = new DataView(out.buffer);
  out[0] = 0x0c;
  appearance.forEach((x, i) => v.setUint32(1 + 4 * i, x >>> 0, true));
  v.setUint32(65, trait >>> 0, true);
  let at = 77;
  strings.forEach((s, i) => { v.setUint16(69 + 2 * i, at, true); v.setUint16(at, s.length, true); out.set(s, at + 2); at += 2 + s.length; });
  return out;
}

// ---------------------------------------------------------------- the catalog (what the creation screen offers)

/** The parts of library.rsia the catalog needs (src/formats/rsil.ts RsiLibrary has them all). */
export interface CatalogLibrary {
  male: { bodies: { id: number; name: string }[]; bitWidths: number[]; items: { id: number; name: string }[][] };
  female: { bodies: { id: number; name: string }[]; bitWidths: number[]; items: { id: number; name: string }[][] };
  categories: { index: number; name: string; components: { id: number; body: number; colors: { readonly length: number } }[] }[];
}

/** A clothing GOID's GOB record (src/game/creation-data.ts reads it): Clothing/RSI* and InvItem/GOCategoryID. */
export interface ClothingInfo {
  goid: number;
  /** The GOB record name, e.g. Fclothing_Shirt_A5_C6. */
  name: string;
  /** Display name (Info/InfoID in stringtable_client), if known. */
  label?: string;
  /** InvItem/GOCategoryID (the server's ClothesType). */
  goCategory: number;
  /** Clothing/RSICategoryID: the library.rsia category index (0 HAT, 2 SHIRT, ... 9 LEGGINGS). */
  category: number;
  /** Clothing/RSIArticleID: the component id in that category. */
  article: number;
  /** Clothing/RSIColorID: the colour option. */
  color: number;
}

/** Per slot: the library category, the server's ClothesType, the inventory slot, the rsivalues columns. */
export const SLOT_INFO: Record<ClothingSlot, { category: string; goCategory: number; inventory: number; row: (typeof RSI_KEYS)[number]; color: (typeof RSI_KEYS)[number] | null; xml: string }> = {
  hat: { category: 'HAT', goCategory: 1950892361, inventory: 97, row: 'hat', color: null, xml: 'HAT' },
  glasses: { category: 'GLASSES', goCategory: 2001027401, inventory: 98, row: 'glasses', color: 'glassescolor', xml: 'GLASSES' },
  shirt: { category: 'SHIRT', goCategory: 1750286665, inventory: 99, row: 'shirt', color: 'shirtcolor', xml: 'SHIRT' },
  gloves: { category: 'HANDS', goCategory: 1816609097, inventory: 100, row: 'gloves', color: null, xml: 'GLOVES' },
  coat: { category: 'COAT', goCategory: 2001682761, inventory: 101, row: 'coat', color: 'coatcolor', xml: 'COAT' },
  pants: { category: 'PANTS', goCategory: 1397768521, inventory: 102, row: 'pants', color: 'pantscolor', xml: 'PANTS' },
  tights: { category: 'LEGGINGS', goCategory: 1733050697, inventory: 103, row: 'leggins', color: null, xml: 'TIGHTS' },
  shoes: { category: 'SHOES', goCategory: 2001092937, inventory: 104, row: 'shoes', color: 'shoecolor', xml: 'SHOES' },
};

export interface Choice { value: number; ordinal: number; name: string }
export interface ClothingChoice extends Choice { goid: number; label: string; color: number; info: ClothingInfo }
export interface SlotOptions { required: boolean; items: ClothingChoice[] }
export interface SexOptions {
  sex: Sex;
  /** Slender, Athletic, Heavy order (small, muscular, big). */
  bodies: Choice[];
  heads: Choice[];
  hairs: Choice[];
  facial: Choice[];
  clothing: Record<ClothingSlot, SlotOptions>;
  /** Clothing GOIDs the XML offers that could not be resolved (no GOB record, wrong category or sex). */
  unresolved: { slot: ClothingSlot; goid: number; why: string }[];
}

/** Skin tones offered (16 "RSI Pill: ... Skin Tone N" strings; the server accepts 0-31). */
export const SKIN_TONES = 16;
/** Tattoos offered (8 "RSI Pill: ... Tattoo N" strings; the server accepts 0-7). */
export const TATTOOS = 8;
const BODY_ORDER = ['small', 'muscular', 'big'];
export const BODY_LABELS: Record<string, string> = { small: 'Slender', muscular: 'Athletic', big: 'Heavy' };

const cat = (lib: CatalogLibrary, name: string) => lib.categories.findIndex((c) => c.name === name);

/** What creation offers, from library.rsia, StartingCharacterData.xml and the clothing GOB records. */
export class CreationCatalog {
  readonly male: SexOptions;
  readonly female: SexOptions;

  constructor(readonly lib: CatalogLibrary, readonly starting: StartingData, readonly clothing: Map<number, ClothingInfo>) {
    this.male = this.build('male');
    this.female = this.build('female');
  }

  options(sex: Sex): SexOptions { return sex === 'male' ? this.male : this.female; }

  private build(sex: Sex): SexOptions {
    const s = this.lib[sex];
    const list = (category: string): Choice[] => (s.items[cat(this.lib, category)] ?? []).map((it, ordinal) => ({ value: it.id, ordinal, name: it.name })).filter((c) => c.value);
    const bodies = s.bodies.filter((b) => b.id).map((b, ordinal) => ({ value: b.id, ordinal, name: b.name }))
      .sort((a, b) => BODY_ORDER.findIndex((k) => a.name.startsWith(k)) - BODY_ORDER.findIndex((k) => b.name.startsWith(k)));
    const clothing = {} as Record<ClothingSlot, SlotOptions>;
    const unresolved: SexOptions['unresolved'] = [];
    for (const slot of CLOTHING_SLOTS) {
      const group = this.starting.options.find((o) => o.sex === sex && o.kind === SLOT_INFO[slot].xml);
      const items: ClothingChoice[] = [];
      for (const it of group?.items ?? []) {
        const info = this.clothing.get(it.goid);
        const why = this.clothingProblem(sex, slot, info);
        if (why) { unresolved.push({ slot, goid: it.goid, why }); continue; }
        const ordinal = this.articleOrdinal(sex, info!)!;
        items.push({ goid: it.goid, value: it.goid, ordinal, name: info!.name, label: info!.label ?? info!.name, color: info!.color, info: info! });
      }
      clothing[slot] = { required: !!group?.required, items };
    }
    return { sex, bodies, heads: list('HEAD'), hairs: list('HAIR'), facial: list('FACIAL_HAIR').map((c) => ({ ...c, value: c.ordinal })), clothing, unresolved };
  }

  /** The position of a clothing record's article in its category list (the RSI value), or null. */
  articleOrdinal(sex: Sex, info: ClothingInfo): number | null {
    const i = (this.lib[sex].items[info.category] ?? []).findIndex((x) => x.id === info.article);
    return i < 0 ? null : i;
  }

  private clothingProblem(sex: Sex, slot: ClothingSlot, info: ClothingInfo | undefined): string | null {
    if (!info) return 'no GOB record';
    if (info.goCategory !== SLOT_INFO[slot].goCategory) return `GOCategoryID ${info.goCategory}, not ${SLOT_INFO[slot].category}`;
    if (cat(this.lib, SLOT_INFO[slot].category) !== info.category) return `RSICategoryID ${info.category}, not ${SLOT_INFO[slot].category}`;
    if (!info.name.toUpperCase().startsWith(sex === 'male' ? 'M' : 'F')) return `record ${info.name} is not ${sex}`;
    if (this.articleOrdinal(sex, info) == null) return `article ${info.article} not in the ${sex} ${SLOT_INFO[slot].category} list`;
    return null;
  }

  /** Colour options of a component on a body (its COPT count), at least 1. */
  colorCount(category: string, component: number, body: number): number {
    const c = this.lib.categories[cat(this.lib, category)]?.components.find((x) => x.id === component && x.body === body);
    return Math.max(1, c?.colors.length ?? 0);
  }
  hairColors(a: Appearance): number {
    const o = this.options(a.sex);
    return Math.min(32, this.colorCount('HAIR', a.hair || o.hairs[0]?.value || 0, a.body));
  }
  facialDescriptor(a: Appearance): number | undefined {
    if (a.facialDetail === 0) return 0;
    if (a.facialDetail > 15) return undefined;
    return this.lib[a.sex].items[cat(this.lib, 'FACIAL_HAIR')]?.[a.facialDetail]?.id || undefined;
  }

  facialColors(a: Appearance): number {
    const id = this.lib[a.sex].items[cat(this.lib, 'FACIAL_HAIR')]?.[a.facialDetail]?.id ?? 0;
    return Math.min(8, this.colorCount('FACIAL_HAIR', id, a.body));
  }

  /** A valid default look: HeadlessClient's for male; the first body, head, hair and required clothes otherwise. */
  defaults(sex: Sex): Appearance {
    const o = this.options(sex);
    const pick = (slot: ClothingSlot, goid?: number) => {
      const items = o.clothing[slot].items;
      if (goid !== undefined && items.some((i) => i.goid === goid)) return goid;
      return o.clothing[slot].required ? items[0]?.goid ?? 0 : 0;
    };
    if (sex === 'male') {
      // HeadlessClient CharacterCreationWire.MaleAppearance: {0,106,103,105,0,0,0,0,1030,987,5907,6727,922,6386,0,1258}
      const has = (l: Choice[], v: number) => l.some((c) => c.value === v);
      return {
        sex, body: has(o.bodies, 106) ? 106 : o.bodies[0]?.value ?? 0, head: has(o.heads, 103) ? 103 : o.heads[0]?.value ?? 0,
        hair: has(o.hairs, 105) ? 105 : o.hairs[0]?.value ?? 0, hairColor: 0, skinTone: 0, tattoo: 0, facialDetail: 0, facialDetailColor: 0,
        clothes: { hat: pick('hat', 1030), glasses: pick('glasses', 987), shirt: pick('shirt', 5907), gloves: pick('gloves', 6727), coat: pick('coat', 922), pants: pick('pants', 6386), tights: 0, shoes: pick('shoes', 1258) },
      };
    }
    return {
      sex, body: o.bodies[0]?.value ?? 0, head: o.heads[0]?.value ?? 0, hair: o.hairs[0]?.value ?? 0, hairColor: 0, skinTone: 0, tattoo: 0, facialDetail: 0, facialDetailColor: 0,
      clothes: Object.fromEntries(CLOTHING_SLOTS.map((s) => [s, pick(s)])) as Record<ClothingSlot, number>,
    };
  }

  /** Problems that would make the server refuse the look (empty when it is valid). */
  validate(a: Appearance): string[] {
    const o = this.options(a.sex), out: string[] = [];
    if (!o.bodies.some((c) => c.value === a.body)) out.push(`body ${a.body} is not a ${a.sex} body`);
    if (!o.heads.some((c) => c.value === a.head)) out.push(`head ${a.head} is not a ${a.sex} head`);
    if (a.hair !== 0 && !o.hairs.some((c) => c.value === a.hair)) out.push(`hair ${a.hair} is not a ${a.sex} hair`);
    if (!(a.skinTone >= 0 && a.skinTone <= 31)) out.push('skin tone 0-31');
    if (!(a.hairColor >= 0 && a.hairColor <= 31)) out.push('hair colour 0-31');
    if (!(a.tattoo >= 0 && a.tattoo <= 7)) out.push('tattoo 0-7');
    if (this.facialDescriptor(a) == null) out.push('facial detail out of range');
    if (!(a.facialDetailColor >= 0 && a.facialDetailColor <= 7)) out.push('facial detail colour 0-7');
    for (const slot of CLOTHING_SLOTS) {
      const g = a.clothes[slot], so = o.clothing[slot];
      if (!g) { if (so.required) out.push(`${slot} is required`); continue; }
      if (!so.items.some((i) => i.goid === g)) out.push(`${slot} ${g} is not a ${a.sex} starting choice`);
    }
    return out;
  }

  /** The look as RSI values, the way the client packs it (library ordinals, GOB article ordinals and colours). */
  rsiValues(a: Appearance): RsiValues {
    const o = this.options(a.sex);
    const ord = (l: Choice[], v: number) => l.find((c) => c.value === v)?.ordinal ?? 0;
    const v = Object.fromEntries(RSI_FIELDS.map((f) => [f, 0])) as RsiValues;
    v.sex = a.sex === 'female' ? 1 : 0;
    v.body = ord(o.bodies, a.body);
    v.face = ord(o.heads, a.head);
    v.hair = a.hair ? ord(o.hairs, a.hair) : 0;
    v.haircolor = a.hairColor; v.skintone = a.skinTone; v.tattoo = a.tattoo;
    v.facialdetail = a.facialDetail; v.facialdetailcolor = a.facialDetailColor;
    for (const slot of CLOTHING_SLOTS) {
      const c = o.clothing[slot].items.find((i) => i.goid === a.clothes[slot]);
      const field = SLOT_INFO[slot].row === 'leggins' ? 'leggings' : SLOT_INFO[slot].row;
      (v as Record<string, number>)[field] = c?.ordinal ?? 0;
      const color = SLOT_INFO[slot].color;
      if (color) (v as Record<string, number>)[color] = c?.color ?? 0;
    }
    return v;
  }

  /** The 13 RSIDescription bytes of the look (Stage 3 layout: sex, body, 21 fields with the library's widths). */
  rsi(a: Appearance): Uint8Array {
    return encodeRsi(this.rsiValues(a), { male: this.lib.male.bitWidths, female: this.lib.female.bitWidths });
  }
}

/** rsil RsiValues -> the rsivalues row order of rsi-pack.ts (for comparing with /dev/rsi rows). */
export function rowFromValues(v: RsiValues): number[] {
  return RSI_KEYS.map((k) => (k === 'leggins' ? v.leggings : (v as Record<string, number>)[k]) | 0);
}

/** The rsivalues fields that differ between two rows (e.g. the expected look and the server's row). */
export function rowDiff(expected: readonly number[], actual: readonly number[]): { field: string; expected: number; actual: number }[] {
  return RSI_KEYS.flatMap((k, i) => ((expected[i] | 0) === (actual[i] | 0) ? [] : [{ field: k, expected: expected[i] | 0, actual: actual[i] | 0 }]));
}

// ---------------------------------------------------------------- the server's side (port of TryResolve)

/** What the server looks up (hds DataLoader: newrsiIDs.csv rows, mxoClothing.csv rows). */
export interface ServerTables {
  /** CharacterAppearance.FacialDetailOrdinal tables, indexed by gender. */
  facialDetails: readonly [readonly number[], readonly number[]];
  /** newRSIItemsDb: (type BODY/HEAD/HAIR, newRSIID) -> internalId and gender, when exactly one row matches. */
  part(type: 'BODY' | 'HEAD' | 'HAIR', id: number): { internalId: number; gender: number } | null;
  /** getItemValues: GOID -> ClothesType (string of the GOCategoryID), ShortName, ModelId, ColorId. */
  apparel(goid: number): { id: number; category: string; name: string; model: number; color: number } | null;
  /** StartingClothes, keyed gender * 1000 + inventory slot. */
  startingClothes: Map<number, number[]>;
}

/** StartingClothes from the XML, as the server keys them (gender * 1000 + inventory slot). */
export function startingClothes(d: StartingData): Map<number, number[]> {
  const m = new Map<number, number[]>();
  for (const o of d.options) for (const it of o.items) {
    const k = (o.sex === 'female' ? 1000 : 0) + it.slot;
    m.set(k, [...(m.get(k) ?? []), it.goid]);
  }
  return m;
}

/**
 * mxo-hd CharacterCreation.TryResolve: the 16 fields -> the rsivalues columns, or why it refuses (the
 * server closes the margin connection then). Same checks in the same order.
 */
export function serverRsiRow(a: readonly number[], t: ServerTables): { row: Record<string, number>; clothes: Map<number, number> } | { error: string } {
  if (a.length !== 16) return { error: 'sixteen fields' };
  if (a.some((v) => v > 0xffff || v < 0)) return { error: 'a field above u16' };
  const body = t.part('BODY', a[1]);
  if (!body || body.gender > 1) return { error: `BODY ${a[1]} unknown` };
  const hair = a[3] === 0 ? { internalId: 0, gender: body.gender } : t.part('HAIR', a[3]);
  const head = t.part('HEAD', a[2]);
  if (!hair || !head || hair.gender !== body.gender || head.gender !== body.gender) return { error: `HEAD ${a[2]} / HAIR ${a[3]} unknown or the other sex` };
  const detail = a[6] === 0 ? 0 : t.facialDetails[body.gender].indexOf(a[6]);
  if (a[0] > 31 || a[4] > 31 || a[5] > 7 || detail < 0 || a[7] > 7) return { error: 'skin/hair colour/tattoo/facial out of range' };
  const row: Record<string, number> = { body: body.internalId, sex: body.gender, face: head.internalId, hair: hair.internalId, haircolor: a[4], tattoo: a[5], facialdetail: detail, facialdetailcolor: a[7], skintone: a[0] };
  const clothes = new Map<number, number>();
  for (let i = 0; i < CLOTHING_SLOTS.length; i++) {
    const slot = CLOTHING_SLOTS[i], id = a[8 + i], s = SLOT_INFO[slot];
    if (id === 0) {
      if (slot === 'shirt' || slot === 'pants' || slot === 'shoes') return { error: `${slot} required` };
      row[s.row] = 0; if (s.color) row[s.color] = 0; continue;
    }
    const choices = t.startingClothes.get(body.gender * 1000 + s.inventory);
    if (!choices || !choices.includes(id)) return { error: `${slot} ${id} not a starting choice` };
    const item = t.apparel(id);
    if (!item || item.id !== id || item.category !== String(s.goCategory)) return { error: `${slot} ${id}: wrong ClothesType` };
    if (!item.name || !item.name.toUpperCase().startsWith(body.gender === 0 ? 'M' : 'F')) return { error: `${slot} ${id}: wrong sex` };
    row[s.row] = item.model; if (s.color) row[s.color] = item.color; clothes.set(s.inventory, id);
  }
  const male = body.gender === 0;
  const widths: Record<string, number> = { body: 2, sex: 1, face: 5, hair: 5, haircolor: 5, skintone: 5, tattoo: 3, facialdetail: 4, facialdetailcolor: 3,
    leggins: male ? 0 : 4, hat: 6, glasses: 5, shirt: 5, gloves: male ? 5 : 6, coat: male ? 6 : 5, pants: 5, shoes: male ? 6 : 5,
    glassescolor: 4, shirtcolor: 6, coatcolor: 5, pantscolor: 5, shoecolor: 4 };
  for (const [k, v] of Object.entries(row)) if (v < 0 || v >= 2 ** widths[k]) return { error: `${k} ${v} wider than ${widths[k]} bits` };
  return { row, clothes };
}

/** A server row (column -> value) in rsi-pack's RSI_KEYS order. */
export function serverRowValues(row: Record<string, number>): number[] { return RSI_KEYS.map((k) => row[k] ?? 0); }

/** The RSIDescription the server will spawn the character with (15 bytes), from its resolved row. */
export function serverRsi(row: Record<string, number>): Uint8Array { return packRsi(serverRowValues(row)); }
