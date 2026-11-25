import { Reader } from './bin';
import { mat4Row, readObjHeader, str8 } from './lithobj';

/**
 * .ska skeleton (318 files, all parse with zero trailing bytes).
 *
 *   object header (version 13, flags 0x2000)
 *   u8 0, str8 name ("skeleton")
 *   u32 ?                         0, 0xffffffff or 0x00010001
 *   u16 boneCount
 *   per bone:
 *     str8 name, u16 index (== position), u16 parent (0xffff = root)
 *     mat4 bindGlobal               model-space bind transform, row-major, translation in row 3
 *     mat4 inverseBind              its inverse
 *     u32 n, n x (u32 skeleton rid, mat4 offset)
 *                                   retarget offsets to another skeleton (always the shared animation skeleton
 *                                   resource/characters/pre_production/skeleton.ska, 0x240000dd). The offset is an
 *                                   identity rotation plus the difference of the bone's local (parent-space)
 *                                   translation from that skeleton's: animations authored on pre_production are
 *                                   played on this body by adding it.
 *     u16 childCount, childCount x u16 child index
 *
 * Coordinates: LithTech model space, Y up, ~1 unit = 1 cm; the root ("translation") sits at hip height, feet at ~-85.
 */
export interface SkaBone {
  name: string;
  index: number;
  parent: number;
  bindGlobal: Float32Array;
  inverseBind: Float32Array;
  retarget: { skeleton: number; offset: Float32Array }[];
  children: number[];
}
export interface Skeleton { name: string; flags: number; bones: SkaBone[] }

export function parseSkeleton(bytes: Uint8Array): Skeleton {
  const r = new Reader(bytes);
  readObjHeader(r, 'ska', 13);
  r.u8();
  const name = str8(r);
  const flags = r.u32();
  const n = r.u16();
  const bones: SkaBone[] = [];
  for (let i = 0; i < n; i++) {
    const bname = str8(r);
    const index = r.u16();
    const parentRaw = r.u16();
    if (index !== i) throw new Error(`ska: bone ${i} has index ${index}`);
    const bindGlobal = mat4Row(r);
    const inverseBind = mat4Row(r);
    const nr = r.u32();
    const retarget: SkaBone['retarget'] = [];
    for (let k = 0; k < nr; k++) retarget.push({ skeleton: r.u32(), offset: mat4Row(r) });
    const nc = r.u16();
    const children: number[] = [];
    for (let k = 0; k < nc; k++) children.push(r.u16());
    const parent = parentRaw === 0xffff ? -1 : parentRaw;
    if (parent >= i) throw new Error(`ska: bone ${i} parent ${parent} is not earlier`);
    bones.push({ name: bname, index, parent, bindGlobal, inverseBind, retarget, children });
  }
  if (r.remaining) throw new Error(`ska: ${r.remaining} trailing bytes`);
  return { name, flags, bones };
}
