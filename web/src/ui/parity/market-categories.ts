/**
 * The marketplace's category tree and items' categories.
 *
 * The tree is the 7.6005 client's: its 66 category icons (resource/interface/icons/marketplace/01_items … 66_variable,
 * rids 0xc0000098 … 0xc00000c9 and 0x76000071 … 0x76000080) in that order, each leaf searched by its tag. The tags
 * are the ones client.dll compares against (0x5deb69 …: 'AA00' 'AC00' 'AO00' 'FCB0' 'FCC0' 'FFC0' 'FVC0' 'IWRf' …)
 * and the ones Cookbook.cbb and the server's data/recipes.csv give every craftable item. Names are the icons' (the
 * client's own name strings for this tree aren't in stringtable_client: its 0x01000363 list is an older tree).
 * Codes are the item tags with the top bit of the last byte set; the server searches both, so a Codes leaf finds the
 * same listings as its item leaf, as in the stock client.
 *
 * An item's category is its GOB `InvItem/GOCategoryID` (client.dll 0x517f9b reads `GOCategoryID`).
 */
import type { ByteSource } from '../../vfs';
import { GOB_START, type Gob } from '../install/gob';
import { parseFieldTables, readRecordFields, type FieldTable } from '../install/gob-fields';
import { tagOf } from '../../net/market';

export interface MarketCategory { name: string; icon: number; tag?: number; children?: MarketCategory[] }

const leaf = (name: string, icon: number, tag: string): MarketCategory => ({ name, icon, tag: tagOf(tag) });
const codeTag = (t: string) => (tagOf(t) | 0x80000000) >>> 0;
const items = (codes: boolean): MarketCategory[] => {
  const L = (name: string, icon: number, codeIcon: number, tag: string): MarketCategory => (codes ? { name, icon: codeIcon, tag: codeTag(tag) } : leaf(name, icon, tag));
  return [
    { name: 'Apparel', icon: codes ? 0xc00000b3 : 0xc0000099, children: [
      L('Hats', 0xc000009a, 0xc00000b4, 'IAHt'), L('Eyewear', 0xc000009b, 0xc00000b5, 'IAEw'), L('Outerwear', 0xc000009c, 0xc00000b6, 'IAOw'),
      L('Shirts', 0xc000009d, 0xc00000b7, 'IASh'), L('Gloves', 0xc000009e, 0xc00000b8, 'IAGl'), L('Pants', 0xc000009f, 0xc00000b9, 'IAPS'),
      L('Leggings', 0xc00000a0, 0xc00000ba, 'IALg'), L('Footwear', 0xc00000a1, 0xc00000bb, 'IAFw'),
    ] },
    { name: 'Tools', icon: codes ? 0xc00000bc : 0xc00000a2, children: [
      L('Lockpicks', 0xc00000a3, 0xc00000bd, 'ITLp'), L('Data Mining Tools', 0xc00000a4, 0xc00000be, 'ITDt'), L('Hacker Tools', 0xc00000a5, 0xc00000bf, 'ITHt'),
      L('Program Launchers', 0xc00000a6, 0xc00000c0, 'ITPl'), L('Other', 0xc00000a7, 0xc00000c1, 'ITOt'),
    ] },
    { name: 'Weapons', icon: codes ? 0xc00000c2 : 0xc00000a8, children: [
      L('Rifles', 0xc00000a9, 0xc00000c3, 'IWRf'), L('Submachine Guns', 0xc00000aa, 0xc00000c4, 'IWSm'), L('Handguns', 0xc00000ab, 0xc00000c5, 'IWHg'),
      L('Dual Handguns', 0xc00000ac, 0xc00000c6, 'IWDH'), L('Dual SMGs', 0xc00000ad, 0xc00000c7, 'IWDS'),
    ] },
    { name: 'Consumables', icon: codes ? 0xc00000c8 : 0xc00000ae, children: [
      L('Tools', 0xc00000af, 0xc00000c9, 'ICT0'), L('Pills', 0xc00000b0, 0x76000071, 'ICP0'),
    ] },
  ];
};
const abilities = (name: string, icon: number, cls: string): MarketCategory => ({ name, icon, children: [
  leaf('Offensive', 0x76000077, `A${cls}O0`), leaf('Passive', 0x76000078, `A${cls}P0`), leaf('Buff', 0x76000079, `A${cls}B0`),
  leaf('Debuff', 0x7600007a, `A${cls}D0`), leaf('Utility', 0x7600007b, `A${cls}U0`),
] });

export const MARKET_TREE: MarketCategory[] = [
  { name: 'Items', icon: 0xc0000098, children: items(false) },
  { name: 'Codes', icon: 0xc00000b1, children: [{ name: 'Item Codes', icon: 0xc00000b2, children: items(true) }] },
  { name: 'Ability Codes', icon: 0x76000072, children: [
    abilities('Hacker', 0x76000073, 'H'), abilities('Operative', 0x76000074, 'O'), abilities('Coder', 0x76000075, 'C'), abilities('Awakened', 0x76000076, 'A'),
  ] },
  { name: 'Code Fragments', icon: 0x7600007c, children: [
    leaf('Code Bit', 0x7600007d, 'FCB0'), leaf('Class', 0x7600007e, 'FCC0'), leaf('Function', 0x7600007f, 'FFC0'), leaf('Variable', 0x76000080, 'FVC0'),
  ] },
];

/** Every leaf with its path ("Items > Apparel > Pants"). */
export function leaves(tree = MARKET_TREE, path: string[] = []): { path: string[]; node: MarketCategory }[] {
  return tree.flatMap((n) => (n.children ? leaves(n.children, [...path, n.name]) : [{ path: [...path, n.name], node: n }]));
}
/** The leaf an item category belongs under (Items before Codes, as the bag holds items). */
export const leafOf = (tag: number) => leaves().find((l) => l.node.tag !== undefined && ((l.node.tag ^ tag) & 0x7fffffff) === 0) ?? null;

const FIELDS = ['InvItem/GOCategoryID', 'GOCategoryID'] as const;
/** Items' GOCategoryID from the GOB, lazily: the attribute tables are walked once, records on demand. */
export class ItemCategories {
  private tables: Promise<FieldTable[]> | null = null;
  private cache = new Map<number, Promise<number>>();
  constructor(private src: ByteSource, private gob: Gob) {}
  private load() {
    return (this.tables ??= this.src.read(GOB_START + this.gob.header.attrsAt, this.gob.header.componentsAt - this.gob.header.attrsAt).then((b) => parseFieldTables(b, FIELDS)));
  }
  /** The tag of a goid's category (0: none, so not for the marketplace). */
  of(goid: number): Promise<number> {
    let p = this.cache.get(goid);
    if (!p) {
      const e = this.gob.index.get(goid >>> 0);
      p = e ? this.load().then(async (t) => { const f = readRecordFields(await this.src.read(GOB_START + e.offset, e.size), t); return (f['InvItem/GOCategoryID'] ?? f.GOCategoryID ?? 0) >>> 0; }) : Promise.resolve(0);
      this.cache.set(goid, p);
    }
    return p;
  }
}
