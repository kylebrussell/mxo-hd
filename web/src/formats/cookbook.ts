/**
 * resource/GameObjects/Cookbook.cbb: every recipe the 7.6005 client knows (38,663 in 2,053,348 bytes; mxo-hd
 * docs/CRAFTING.md, which exports the same file to its data/recipes.csv). Little-endian, parses exactly to its end:
 *
 *   u32 version (1), u32 count, count × { u32 0, u32 level, char[4] type (ICP0 pill, FCC0 class fragment …),
 *                                         u32 field A, u32 field B, u32 n, u32 result goid, n × u32 ingredient goid }
 *
 * Ability codes are `0x80000000 | ability << 10`; an ingredient listed twice is needed twice.
 */
export const COOKBOOK_PATH = 'resource/GameObjects/Cookbook.cbb';

export interface Recipe { result: number; level: number; type: string; ingredients: number[] }

export function parseCookbook(b: Uint8Array): Map<number, Recipe> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 8) throw new Error('cookbook: too short');
  const version = v.getUint32(0, true), count = v.getUint32(4, true);
  if (version !== 1) throw new Error(`cookbook: version ${version}`);
  const out = new Map<number, Recipe>();
  let o = 8;
  for (let i = 0; i < count; i++) {
    if (o + 28 > b.length) throw new Error(`cookbook: recipe ${i} runs past the end`);
    const level = v.getUint32(o + 4, true);
    const type = String.fromCharCode(b[o + 8], b[o + 9], b[o + 10], b[o + 11]).replace(/\0/g, '');
    const n = v.getUint32(o + 20, true), result = v.getUint32(o + 24, true);
    if (n > 64 || o + 28 + n * 4 > b.length) throw new Error(`cookbook: recipe ${i} has ${n} ingredients`);
    const ingredients: number[] = [];
    for (let k = 0; k < n; k++) ingredients.push(v.getUint32(o + 28 + k * 4, true));
    if (!out.has(result)) out.set(result, { result, level, type, ingredients });
    o += 28 + n * 4;
  }
  if (o !== b.length) throw new Error(`cookbook: ${b.length - o} trailing bytes`);
  return out;
}
