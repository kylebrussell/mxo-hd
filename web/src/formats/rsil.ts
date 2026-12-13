import { Reader } from './bin';
import { Chunk, find, parseChunkFile } from './chunk';
import { str32 } from './lithobj';
import { MoaNode, MoaPart, readMoaNode, readPart } from './moa';

/**
 * resource/characters/RSI/library.rsia (rid 0x3a00020e): the player appearance ("RSI") library. A chunk file
 * (RSIL header + 0xdabeef02), all 1,314 component records parse to the byte.
 *
 *   ALOC
 *     BODS  BCNT(u32 3)  MALE{ BODY... }  FMAL{ BODY... }
 *           BODY leaf: u16 body id, u16 len, name (small_male ...), embedded .moa node (skeleton, animation groups)
 *     CLTH  MALE / FMAL:
 *           BCNT leaf: 21 x u32 bit widths of the RSI fields after sex and body (see RSI_FIELDS)
 *           CATS { CATE x 11 { ARTI leaf: u16 component id, u16 len, name } }   position in the list = RSI value
 *   CATS { CATE { INFO(u32 index, u16 len, name: HAT HEAD SHIRT COAT PANTS SHOES HANDS GLASSES HAIR LEGGINGS
 *                      FACIAL_HAIR)
 *                 CMPS { COMP { INFO(u16 component id)
 *                               BODS { BODY { INFO(u16 body id)
 *                                             COPS { COPT leaf per colour value: u32 11, u8 0, material record }
 *                                             DATA leaf (zero padded):
 *                                               u32 0x0100000a, s32 name, u32 ?, s32 tag, u32 n, n x variant
 *                                               variant: u32 0x0100000a, s32 name, s32 condition, u32 n, n x part
 *                                               part:    u32 0x0100000b, .moa part record, u32 flags, u16 ? } } } } } }
 *
 * s32 = u32 length + chars. A condition is "" (default) or e.g. "COAT= coat_open_1 OR  COAT= coat_open_collars",
 * "HAT= NinjaMask_1 AND  FACIAL_HAIR= makeup1": category names compared with the other chosen components' tags.
 * Part flag bit 1 (2) marks pieces that take the category's colour option (COPT), bit 2 (4) skin pieces.
 */
export interface RsiBody { id: number; name: string; model: MoaNode }
export interface RsiItem { id: number; name: string }
export interface RsiPart extends MoaPart { flags: number; extra: number }
export interface RsiVariant { name: string; condition: string; parts: RsiPart[] }
export interface RsiComponent { id: number; body: number; name: string; tag: string; variants: RsiVariant[]; colors: MoaPart[] }
export interface RsiCategory { index: number; name: string; components: RsiComponent[] }
export interface RsiSex { bodies: RsiBody[]; bitWidths: number[]; items: RsiItem[][] }
export interface RsiLibrary { male: RsiSex; female: RsiSex; categories: RsiCategory[] }

export const RSI_LIBRARY_RID = 0x3a00020e;

/** The 21 fields after sex (1 bit) and body (2 bits), in wire order. The first 11 select items per category. */
export const RSI_FIELDS = [
  'hat', 'face', 'shirt', 'coat', 'pants', 'shoes', 'gloves', 'glasses', 'hair', 'leggings', 'facialdetail',
  'shirtcolor', 'pantscolor', 'coatcolor', 'shoecolor', 'glassescolor', 'haircolor', 'skintone', 'leggingscolor',
  'tattoo', 'facialdetailcolor',
] as const;
export type RsiField = (typeof RSI_FIELDS)[number];
export type RsiValues = { sex: number; body: number } & Record<RsiField, number>;
/** Which colour field picks each category's colour option (COPT index). */
export const CATEGORY_COLOR: Record<string, RsiField> = {
  SHIRT: 'shirtcolor', COAT: 'coatcolor', PANTS: 'pantscolor', SHOES: 'shoecolor', GLASSES: 'glassescolor', HAIR: 'haircolor', FACIAL_HAIR: 'facialdetailcolor',
};

const u16At = (d: Uint8Array, c: Chunk, o = 0) => d[c.offset + o] | (d[c.offset + o + 1] << 8);
const latin = (b: Uint8Array) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return s; };

export function parseRsiLibrary(bytes: Uint8Array): RsiLibrary {
  const roots = parseChunkFile(bytes);
  const aloc = find(roots, 'ALOC'), cats = find(roots, 'CATS');
  if (!aloc || !cats) throw new Error('rsia: missing ALOC/CATS');
  const bods = find(aloc.children, 'BODS'), clth = find(aloc.children, 'CLTH');
  if (!bods || !clth) throw new Error('rsia: missing BODS/CLTH');
  const sex = (tag: string): RsiSex => {
    const bodies: RsiBody[] = [];
    for (const b of find(bods.children, tag)?.children ?? []) {
      const r = new Reader(bytes.subarray(b.offset, b.offset + b.size));
      const id = r.u16(), len = r.u16();
      const name = latin(r.bytesAt(len));
      const model = readMoaNode(r);
      bodies.push({ id, name, model });
    }
    const c = find(clth.children, tag);
    if (!c) throw new Error(`rsia: no CLTH ${tag}`);
    const bcnt = find(c.children, 'BCNT')!;
    const bw = new Reader(bytes.subarray(bcnt.offset, bcnt.offset + bcnt.size));
    const bitWidths: number[] = [];
    while (bw.remaining >= 4) bitWidths.push(bw.u32());
    const items = (find(c.children, 'CATS')?.children ?? []).map((cate) => cate.children.map((a) => {
      const len = u16At(bytes, a, 2);
      return { id: u16At(bytes, a), name: latin(bytes.subarray(a.offset + 4, a.offset + 4 + len)) };
    }));
    return { bodies, bitWidths, items };
  };
  const categories: RsiCategory[] = cats.children.map((cate) => {
    const info = find(cate.children, 'INFO')!;
    const ir = new Reader(bytes.subarray(info.offset, info.offset + info.size));
    const index = ir.u32();
    const name = latin(ir.bytesAt(ir.u16()));
    const components: RsiComponent[] = [];
    for (const comp of find(cate.children, 'CMPS')?.children ?? []) {
      const id = u16At(bytes, find(comp.children, 'INFO')!);
      for (const body of find(comp.children, 'BODS')?.children ?? []) {
        const bodyId = u16At(bytes, find(body.children, 'INFO')!);
        const colors = (find(body.children, 'COPS')?.children ?? []).map((c) => {
          const r = new Reader(bytes.subarray(c.offset, c.offset + c.size));
          r.u32(); r.u8();
          return readPart(r, false);
        });
        const data = find(body.children, 'DATA')!;
        let rec; try { rec = readComponentData(bytes.subarray(data.offset, data.offset + data.size)); } catch (e) { throw new Error(`rsia: ${name} component ${id} body ${bodyId}: ${(e as Error).message}`); }
        components.push({ id, body: bodyId, colors, ...rec });
      }
    }
    return { index, name, components };
  });
  return { male: sex('MALE'), female: sex('FMAL'), categories };
}

function readComponentData(b: Uint8Array): { name: string; tag: string; variants: RsiVariant[] } {
  const r = new Reader(b);
  if (r.u32() !== 0x0100000a) throw new Error('rsia: component record tag');
  const name = str32(r);
  r.u32();
  const tag = str32(r);
  const nv = r.u32();
  const variants: RsiVariant[] = [];
  for (let v = 0; v < nv; v++) {
    if (r.u32() !== 0x0100000a) throw new Error('rsia: variant record tag');
    const vname = str32(r), condition = str32(r);
    const np = r.u32();
    const parts: RsiPart[] = [];
    for (let i = 0; i < np; i++) {
      if (r.u32() !== 0x0100000b) throw new Error('rsia: part record tag');
      const p = readPart(r);
      parts.push({ ...p, flags: r.u32(), extra: r.u16() });
    }
    variants.push({ name: vname, condition, parts });
  }
  for (let i = r.pos; i < b.length; i++) if (b[i]) throw new Error('rsia: non-zero bytes after a component record');
  return { name, tag, variants };
}

// ---------------------------------------------------------------- RSI bits

/** Default bit widths (from the 7.6005 BCNT leaves; also hds PacketsUtils.getRSIBytes). */
export const RSI_BITS_MALE = [6, 5, 6, 6, 5, 6, 5, 5, 5, 0, 4, 6, 5, 5, 4, 4, 5, 5, 0, 5, 3];
export const RSI_BITS_FEMALE = [6, 5, 6, 5, 5, 5, 6, 5, 5, 4, 4, 6, 5, 5, 4, 4, 5, 5, 0, 5, 3];

/**
 * Decode the player RSI attribute (RSIDescription, 13 bytes): MSB-first bit fields
 * sex(1) body(2) then the 21 fields with the sex's widths. hds packs it the same way (getRSIBytes), writing a
 * leading 0 bit before a 5-bit shirt and "00" before a 3-bit tattoo, which are the client's 6- and 5-bit fields.
 */
export function decodeRsi(bytes: Uint8Array, widths?: { male: number[]; female: number[] }): RsiValues {
  let bit = 0;
  const take = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++, bit++) {
      const b = bytes[bit >> 3] ?? 0;
      v = (v << 1) | ((b >> (7 - (bit & 7))) & 1);
    }
    return v;
  };
  const sex = take(1), body = take(2);
  const w = sex ? widths?.female ?? RSI_BITS_FEMALE : widths?.male ?? RSI_BITS_MALE;
  const out = { sex, body } as RsiValues;
  RSI_FIELDS.forEach((f, i) => { out[f] = take(w[i] ?? 0); });
  return out;
}

export function encodeRsi(v: Partial<RsiValues>, widths?: { male: number[]; female: number[] }): Uint8Array {
  const bits: number[] = [];
  const put = (x: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((x >> i) & 1); };
  const sex = v.sex ?? 0;
  put(sex, 1); put(v.body ?? 0, 2);
  const w = sex ? widths?.female ?? RSI_BITS_FEMALE : widths?.male ?? RSI_BITS_MALE;
  RSI_FIELDS.forEach((f, i) => put(v[f] ?? 0, w[i] ?? 0));
  const out = new Uint8Array(Math.ceil(bits.length / 8) || 1);
  bits.forEach((b, i) => { if (b) out[i >> 3] |= 0x80 >> (i & 7); });
  return out;
}

/** Evaluate RSI variant conditions. NOT_ negates one tag comparison, and AND binds tighter than OR. */
export function conditionHolds(cond: string, chosen: Record<string, string>): boolean {
  const c = cond.trim();
  if (!c) return true;
  return c.split(/\s+OR\s+/).some((conj) => conj.split(/\s+AND\s+/).every((term) => {
    const m = /^\s*(NOT_)?([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(term);
    if (!m) return false;
    const [, negate, category, tag] = m;
    const selected = chosen[category];
    // A missing component can't establish coverage. Keep the fallback leg mesh if PANTS failed to resolve.
    if (selected === undefined) return false;
    const matches = selected.toLowerCase() === tag.toLowerCase();
    return negate ? !matches : matches;
  }));
}
