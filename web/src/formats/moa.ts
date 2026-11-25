import { Reader } from './bin';
import { readObjHeader, str8 } from './lithobj';

/**
 * .moa model assembly (4,281 files; all parse to the byte). An NPC's RSI is the rid of its .moa.
 *
 *   node:
 *     object header (version 18, flags 0x1000)
 *     str8 name (often empty at the root; "LHand"/"RHand"/"Head" on attached children)
 *     u8 n, n x u32 animation group rid    folders in animations.tbl, searched in order, then "shared"
 *     u32 skeleton rid (.ska), u32 animation table rid (.tbl, usually resource/Characters/animations.tbl)
 *     i32 parent bone                       -1 at the root; children attach to this bone of the parent skeleton
 *     f32 pos[3], f32 quat[4] (x,y,z,w), f32 [6] (zero in practice)    attachment offset
 *     u8 partCount, parts:
 *       u32 mesh rid (.mga), u32 material library rid (resource/characters/shared/main_character_library.mla)
 *       char[4] material (token in that library: SKIN, DEFA, LEAT, ALPH, SCMO, PCMS ... -> a render style)
 *       u8 n, n x (char[4] slot BASE/SPEC/BUMP/CMAP/DECL/DCL2, u32 texture rid or 0)
 *       u32 n, n x (char[4] name CMC1/CMC2/DIFU/DCOL..., u8 type (3), f32[4] rgba)   colour parameters
 *     u8 childCount, childCount x node      (hands and heads with their own skeletons)
 */
export interface MoaPart {
  mesh: number;
  library: number;
  material: string;
  textures: Record<string, number>;
  params: Record<string, [number, number, number, number]>;
}
export interface MoaNode {
  name: string;
  animGroups: number[];
  skeleton: number;
  animTable: number;
  parentBone: number;
  position: [number, number, number];
  rotation: [number, number, number, number];
  parts: MoaPart[];
  children: MoaNode[];
}

export function parseMoa(bytes: Uint8Array): MoaNode {
  const r = new Reader(bytes);
  const n = readMoaNode(r);
  if (r.remaining) throw new Error(`moa: ${r.remaining} trailing bytes`);
  return n;
}

/** Read one model node at the reader's position (also embedded in library.rsia BODY records). */
export function readMoaNode(r: Reader, depth = 0): MoaNode {
  if (depth > 8) throw new Error('moa: nesting too deep');
  readObjHeader(r, 'moa', 18);
  const name = str8(r);
  const ng = r.u8();
  const animGroups: number[] = [];
  for (let i = 0; i < ng; i++) animGroups.push(r.u32());
  const skeleton = r.u32(), animTable = r.u32(), parentBone = r.i32();
  const position: [number, number, number] = [r.f32(), r.f32(), r.f32()];
  const rotation: [number, number, number, number] = [r.f32(), r.f32(), r.f32(), r.f32()];
  r.skip(24);
  const np = r.u8();
  const parts: MoaPart[] = [];
  for (let i = 0; i < np; i++) parts.push(readPart(r));
  const nc = r.u8();
  const children: MoaNode[] = [];
  for (let i = 0; i < nc; i++) children.push(readMoaNode(r, depth + 1));
  return { name, animGroups, skeleton, animTable, parentBone, position, rotation, parts, children };
}

/** mesh, library, material and its textures/params: the part record shared by .moa and library.rsia. */
export function readPart(r: Reader, withMesh = true): MoaPart {
  const mesh = withMesh ? r.u32() : 0;
  const library = r.u32();
  const material = r.tag();
  const textures: Record<string, number> = {};
  const nt = r.u8();
  for (let t = 0; t < nt; t++) { const slot = r.tag(); textures[slot] = r.u32(); }
  const params: MoaPart['params'] = {};
  const np = r.u32();
  if (np > 64) throw new Error(`moa: ${np} material params`);
  for (let t = 0; t < np; t++) {
    const key = r.tag();
    r.u8(); // type: 3 in every .moa; a few library.rsia records carry 0 with the same 16 bytes
    params[key] = [r.f32(), r.f32(), r.f32(), r.f32()];
  }
  return { mesh, library, material, textures, params };
}

/** Every mesh rid of a model tree, depth-first. */
export function moaMeshes(n: MoaNode): number[] {
  return [...n.parts.map((p) => p.mesh), ...n.children.flatMap(moaMeshes)];
}
