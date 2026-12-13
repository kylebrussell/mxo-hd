/**
 * What the creation screen reads from the install, at runtime or once on the host: StartingCharacterData.xml,
 * library.rsia, stringtable_client (labels, item and trait names) and the clothing GOIDs' gameobjects.gob records.
 *
 * GOB clothing records (7.6005; tools/probe-starting.ts checks every starting GOID): the record's table has rows
 *   Clothing/RSIArticleID   (type 24) u16: the article's component id in library.rsia (e.g. 108 shirt long collar1)
 *   Clothing/RSICategoryID  (type 25) u32: the library category index (0 HAT 2 SHIRT 3 COAT 4 PANTS 5 SHOES 6 HANDS
 *                                          7 GLASSES 9 LEGGINGS)
 *   Clothing/RSIColorID     (type 26) u32: the colour option
 *   InvItem/GOCategoryID    (type 34) u32: the server's ClothesType (1750286665 shirts, ...)
 * stored at their row offsets in the record's storage (src/ui/install/gob.ts has the record layout).
 */
import type { AssetStore } from '../assets';
import { parseRsiLibrary, RSI_LIBRARY_RID, type RsiLibrary } from '../formats/rsil';
import { parseStartingData, STARTING_DATA_PATH, type StartingData } from '../formats/starting-data';
import { reportAsset } from '../platform/asset-health';
import { GOB_PACK, GOB_START, abilityKey, parseGobHeader, parseGobIndex, parseGobRecord, type InfoFields } from '../ui/install/gob';
import { loadSta, STA } from '../ui/install/sta';
import type { ByteSource } from '../vfs';
import { CreationCatalog, type CatalogLibrary, type ClothingInfo } from './appearance';

/** Per GOB attribute table: storage offsets of the clothing fields (-1 when absent). */
export interface ClothingFields { article: number; category: number; color: number; goCategory: number }

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);

/** One pass over the attribute tables: the Info fields (as gob.ts) and the clothing fields of each table. */
export function parseGobFields(b: Uint8Array): { info: InfoFields[]; clothing: ClothingFields[] } {
  const want: Record<string, [0 | 1, string]> = {
    'Info/InfoID': [0, 'info'], 'Info/IconID': [0, 'icon'], 'Info/MoreInfoID': [0, 'more'],
    'Clothing/RSIArticleID': [1, 'article'], 'Clothing/RSICategoryID': [1, 'category'], 'Clothing/RSIColorID': [1, 'color'], 'InvItem/GOCategoryID': [1, 'goCategory'],
  };
  const lens = new Set(Object.keys(want).map((k) => k.length));
  const n = u32(b, 0);
  const info: InfoFields[] = [], clothing: ClothingFields[] = [];
  let p = 4;
  for (let t = 0; t < n; t++) {
    const rows = u16(b, p); p += 2;
    const f: InfoFields = { info: -1, icon: -1, more: -1 };
    const c: ClothingFields = { article: -1, category: -1, color: -1, goCategory: -1 };
    for (let r = 0; r < rows; r++) {
      const len = u32(b, p); p += 4;
      if (lens.has(len)) {
        let s = '';
        for (let i = 0; i < len; i++) s += String.fromCharCode(b[p + i]);
        const w = want[s];
        if (w) (w[0] ? c : f)[w[1] as never] = u32(b, p + len + 4) as never;
      }
      p += len + 12;
      if (p > b.length) throw new Error('gob: attribute tables overrun');
    }
    info.push(f); clothing.push(c);
  }
  return { info, clothing };
}

/** A clothing record's fields (null when its table has no Clothing/RSIArticleID). */
export function readClothingRecord(goid: number, b: Uint8Array, info: InfoFields[], clothing: ClothingFields[], strings?: Map<number, string>): ClothingInfo | null {
  const rec = parseGobRecord(goid, b, info);
  const nameLen = u32(b, 0);
  let p = 4 + nameLen;
  const ncomp = u32(b, p + 8);
  p += 16 + ncomp * 5;
  const stored = u32(b, p + 12), storage = p + 16;
  const f = clothing[rec.table];
  if (!f || f.article < 0 || f.category < 0) return null;
  const at = (o: number, size: 2 | 4) => (o >= 0 && o + size <= stored && storage + o + size <= b.length ? (size === 2 ? u16(b, storage + o) : u32(b, storage + o)) : 0);
  return {
    goid, name: rec.name, label: rec.infoId ? strings?.get(rec.infoId >>> 0) : undefined,
    goCategory: at(f.goCategory, 4), category: at(f.category, 4), article: at(f.article, 2), color: at(f.color, 4),
  };
}

/** The GOB pieces the creation screen needs: clothing records for some GOIDs, and names of ability templates. */
export async function readCreationGob(src: ByteSource, goids: number[], abilities: number[], strings?: Map<number, string>) {
  const header = parseGobHeader(await src.read(GOB_START, 0x28));
  const index = parseGobIndex(await src.read(GOB_START + 0x28, header.count * 12), header.count);
  const { info, clothing } = parseGobFields(await src.read(GOB_START + header.attrsAt, header.componentsAt - header.attrsAt));
  const clothes = new Map<number, ClothingInfo>();
  for (const g of goids) {
    const e = index.get(g >>> 0);
    if (!e) continue;
    const c = readClothingRecord(g, await src.read(GOB_START + e.offset, e.size), info, clothing, strings);
    if (c) clothes.set(g, c);
  }
  const named = new Map<number, { name: string; label?: string; description?: string }>();
  for (const id of abilities) {
    const e = index.get(abilityKey(id));
    if (!e) continue;
    const r = parseGobRecord(abilityKey(id), await src.read(GOB_START + e.offset, e.size), info);
    named.set(id, { name: r.name, label: r.infoId ? strings?.get(r.infoId >>> 0) : undefined, description: r.moreInfoId ? strings?.get(r.moreInfoId >>> 0) : undefined });
  }
  return { clothes, abilities: named };
}

/** Personality traits as the creation screen orders them (CHARACTER-CREATION-PERSONALITY.md: UI index -> TraitID). */
export const TRAITS = [308, 304, 303, 306, 305, 302, 307, 299, 301, 300];

/** Creation screen labels: stringtable_client ids (7.6005) and the English fallback. */
export const LABELS = {
  name: [0x02000060, 'NAME YOUR CHARACTER'], handle: [0x0200005b, 'Handle'], first: [0x0200005c, 'First Name'], last: [0x0200005d, 'Last Name'],
  trait: [0x2800003f, 'Trait:'], background: [0x28000074, 'Background'],
  gender: [0x010003ac, 'SELECT A GENDER'], male: [0x010003ad, 'MALE'], female: [0x010003ae, 'FEMALE'],
  body: [0x010003af, 'SELECT A BODY TYPE'], small: [0x010003b0, 'Slender'], muscular: [0x010003b1, 'Athletic'], big: [0x010003b2, 'Heavy'],
  face: [0x010003b3, 'SELECT A FACE'], head: [0x010002e4, 'Head'], skin: [0x010002e2, 'Skin Tone'], hair: [0x010002e5, 'Hair Style'], hairColor: [0x02000049, 'Hair Color'],
  tattoo: [0x02000051, 'Tattoos'], facialHair: [0x02000022, 'Facial Hair Style'], facialHairColor: [0x02000053, 'Facial Hair Color'],
  facialDetails: [0x28000063, 'Facial Details'], facialDetailsColor: [0x28000064, 'Facial Details Color'],
  apparel: [0x01000364, 'Apparel'], hat: [0x01000365, 'Hats'], glasses: [0x01000366, 'Eyewear'], coat: [0x01000367, 'Outerwear'], shirt: [0x01000368, 'Shirts and Dresses'],
  gloves: [0x01000369, 'Gloves'], pants: [0x0100036a, 'Pants and Skirts'], tights: [0x0100036b, 'Leggings'], shoes: [0x0100036c, 'Footwear'],
  random: [0x010003cb, 'Random'], reset: [0x010003b4, 'Reset'], accept: [0x0100000b, 'Accept'], cancel: [0x01000023, 'Cancel'], previous: [0x02000021, 'Previous'], next: [0x02000020, 'Next'],
} as const satisfies Record<string, readonly [number, string]>;
export type LabelKey = keyof typeof LABELS;

export interface CreationData {
  catalog: CreationCatalog;
  /** Prebuilt catalogs retain just the creation labels. Item and trait text is already resolved. */
  strings: Map<number, string>;
  traits: { id: number; name: string; label: string; description?: string }[];
  label(k: LabelKey): string;
  ms: number;
}

/** Menu metadata only. The avatar renderer still loads its own models, materials and animations. */
export interface CreationSnapshot {
  version: 1;
  source: string;
  library: CatalogLibrary;
  starting: StartingData;
  clothing: ClothingInfo[];
  strings: [number, string][];
  traits: CreationData['traits'];
}

/** Check the install's existing index without any extra network reads. Hosts rebuild on install changes. */
export function creationSource(store: AssetStore): string {
  return [RSI_LIBRARY_RID, STA.client].map((id) => {
    const { pack, offset, size } = store.record(id);
    return [pack, offset, size].join(':');
  }).join('/');
}

function creationResult(catalog: CreationCatalog, strings: Map<number, string>, traits: CreationData['traits'], t0: number): CreationData {
  return { catalog, strings, traits, label: (k) => strings.get(LABELS[k][0]) ?? LABELS[k][1], ms: Math.round(performance.now() - t0) };
}

export function readCreationSnapshot(snapshot: CreationSnapshot, source: string, t0 = performance.now()): CreationData {
  if (snapshot.version !== 1 || snapshot.source !== source) throw new Error('Incompatible creation catalog');
  const { library, starting, clothing, traits, strings } = snapshot;
  if (traits.length !== TRAITS.length || traits.some((t, i) => t.id !== TRAITS[i] || !t.label)) throw new Error('Invalid starter traits');
  const catalog = new CreationCatalog(library, starting, new Map(clothing.map((c) => [c.goid, c])));
  for (const sex of ['male', 'female'] as const) {
    const look = catalog.defaults(sex);
    if (catalog[sex].unresolved.length || !look.clothes.shirt || !look.clothes.pants || !look.clothes.shoes ||
        catalog.validate(look).length || catalog.rsi(look).length !== 13) throw new Error('Incomplete creation catalog');
  }
  return creationResult(catalog, new Map(strings), traits, t0);
}

/** Keep the large GOB, string table and model library off the path to the name form. */
export async function loadCreator(store: AssetStore, url: string | undefined, library: () => Promise<RsiLibrary>): Promise<CreationData> {
  if (url) {
    const start = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return readCreationSnapshot(await response.json(), creationSource(store), start);
    } catch (e) { reportAsset('fallback', 'creation catalog', e); }
    finally { clearTimeout(timer); }
  }
  return loadCreationData(store, library());
}

/** Everything the creation screen shows, from the install. `lib` may come from the avatars' CharacterLibrary. */
export async function loadCreationData(store: AssetStore, lib?: RsiLibrary | Promise<RsiLibrary>): Promise<CreationData> {
  const t0 = performance.now();
  const [library, starting, strings] = await Promise.all([
    lib ?? store.read(RSI_LIBRARY_RID).then(parseRsiLibrary),
    store.readPath(STARTING_DATA_PATH).then((b): StartingData => parseStartingData(b)),
    loadSta(store, STA.client).catch(() => new Map<number, string>()),
  ]);
  const goids = [...new Set(starting.options.flatMap((o) => o.items.map((i) => i.goid)))];
  const gob = await readCreationGob(await store.fs.open(GOB_PACK), goids, TRAITS, strings);
  const catalog = new CreationCatalog(library, starting, gob.clothes);
  const traits = TRAITS.map((id, i) => {
    const a = gob.abilities.get(id);
    return { id, name: a?.name ?? `trait ${id}`, label: a?.label ?? `${i + 1} (${id})`, description: a?.description };
  });
  return creationResult(catalog, strings, traits, t0);
}
