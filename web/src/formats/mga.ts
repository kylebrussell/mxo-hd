import { Reader } from './bin';
import { readObjHeader } from './lithobj';

/**
 * .mga mesh piece (2,989 files; all parse to the byte).
 *
 *   object header (version 17, flags 0x4000)
 *   u8 lodCount
 *   per LOD:
 *     u8 kind, u8 0xff|0, f32 switch distance (1500, 2500, 6000, 12000, 24000 ...)
 *       kind 0xff: empty slot, no further bytes (the list may also simply end at EOF)
 *     u32 byteSize, then byteSize bytes:
 *       u32 nv, u32 nt, u32 a, u32 b
 *       kind 5 (skinned) only: u8 palette flag
 *       u32 vertex format: 0x13 = 1 uv set, 0x33 = 2, 0x73 = 3
 *       12 zero bytes
 *       kind 4 (rigid):   u32 bone              whole piece follows one skeleton bone (heads, hair, hats)
 *       kind 5:           u8 palette flag again; if 1: u32 0, u32 maxIndex, u32 count, count x u32 bone
 *       nv vertices:
 *         f32 pos[3]
 *         skinned: (w-1) x f32 weights, the last weight is 1 - sum (w = b if palette flag else a)
 *         palette flag: u8 bone[4], indices into the palette
 *         f32 normal[3], uvSets x f32 uv[2]
 *       nt x u16[3] triangle list
 *       kind 5 without palette: u32 groupCount, groups of 12 bytes
 *         u16 firstVertex, u16 vertexCount, u8 bone[4] (0xff = unused), u32 index end (cumulative, in u16 units)
 *         every vertex of a group is weighted over the group's bones, in order.
 *
 * Bones are skeleton bone indices. Coordinates are model space in the bind pose.
 */
export interface MgaLod {
  kind: number;
  distance: number;
  format: number;
  uvSets: number;
  vertexCount: number;
  positions: Float32Array; // 3 per vertex
  normals: Float32Array; // 3 per vertex
  uvs: Float32Array; // 2 per vertex (first set)
  /** Second uv set (decals), or a copy of the first when the mesh has one set. */
  uvs2: Float32Array;
  /** 4 skeleton bone indices per vertex. */
  joints: Uint16Array;
  /** 4 weights per vertex, summing to 1. */
  weights: Float32Array;
  indices: Uint16Array;
  /** Skeleton bones used by this LOD (palette, rigid bone or union of groups). */
  bones: number[];
}
export interface Mga { lods: MgaLod[] }

export const MGA_EMPTY_LOD = 0xff;

export function parseMga(bytes: Uint8Array): Mga {
  const r = new Reader(bytes);
  readObjHeader(r, 'mga', 17);
  const count = r.u8();
  const lods: MgaLod[] = [];
  for (let l = 0; l < count && r.remaining > 0; l++) {
    const kind = r.u8();
    r.u8();
    const distance = r.f32();
    if (kind === MGA_EMPTY_LOD) continue;
    const size = r.u32();
    const end = r.pos + size;
    if (end > bytes.length) throw new Error(`mga: LOD ${l} overruns the file`);
    lods.push(parseLod(new Reader(bytes.subarray(r.pos, end)), kind, distance));
    r.pos = end;
  }
  if (r.remaining) throw new Error(`mga: ${r.remaining} trailing bytes`);
  return { lods };
}

function parseLod(r: Reader, kind: number, distance: number): MgaLod {
  if (kind !== 4 && kind !== 5) throw new Error(`mga: unknown LOD kind ${kind}`);
  const nv = r.u32(), nt = r.u32(), a = r.u32(), b = r.u32();
  const flag = kind === 5 ? r.u8() : 0;
  const format = r.u32();
  const uvSets = format === 0x13 ? 1 : format === 0x33 ? 2 : format === 0x73 ? 3 : 0;
  if (!uvSets) throw new Error(`mga: unknown vertex format 0x${format.toString(16)}`);
  r.skip(12);
  let palette: number[] = [];
  if (kind === 4) palette = [r.u32()];
  else {
    const flag2 = r.u8();
    if (flag2 !== flag) throw new Error('mga: palette flags disagree');
    if (flag) {
      r.u32(); r.u32();
      const n = r.u32();
      if (n > 256) throw new Error(`mga: palette of ${n}`);
      for (let i = 0; i < n; i++) palette.push(r.u32());
    }
  }
  const nw = kind === 4 ? 0 : (flag ? b : a) - 1;
  if (nw < 0 || nw > 3) throw new Error(`mga: ${nw + 1} influences`);
  const positions = new Float32Array(nv * 3), normals = new Float32Array(nv * 3), uvs = new Float32Array(nv * 2), uvs2 = new Float32Array(nv * 2);
  const joints = new Uint16Array(nv * 4), weights = new Float32Array(nv * 4);
  const local = new Uint8Array(nv * 4);
  for (let v = 0; v < nv; v++) {
    positions[v * 3] = r.f32(); positions[v * 3 + 1] = r.f32(); positions[v * 3 + 2] = r.f32();
    let sum = 0;
    for (let k = 0; k < nw; k++) { const w = r.f32(); weights[v * 4 + k] = w; sum += w; }
    weights[v * 4 + nw] = Math.max(0, 1 - sum);
    if (flag) for (let k = 0; k < 4; k++) local[v * 4 + k] = r.u8();
    normals[v * 3] = r.f32(); normals[v * 3 + 1] = r.f32(); normals[v * 3 + 2] = r.f32();
    uvs[v * 2] = r.f32(); uvs[v * 2 + 1] = r.f32();
    if (uvSets > 1) { uvs2[v * 2] = r.f32(); uvs2[v * 2 + 1] = r.f32(); } else { uvs2[v * 2] = uvs[v * 2]; uvs2[v * 2 + 1] = uvs[v * 2 + 1]; }
    r.skip(Math.max(0, uvSets - 2) * 8);
  }
  const indices = new Uint16Array(nt * 3);
  for (let i = 0; i < nt * 3; i++) {
    indices[i] = r.u16();
    if (indices[i] >= nv) throw new Error(`mga: index ${indices[i]} >= ${nv}`);
  }
  const used = new Set<number>();
  if (kind === 4) {
    joints.fill(palette[0]);
    for (let v = 0; v < nv; v++) { weights.fill(0, v * 4, v * 4 + 4); weights[v * 4] = 1; }
    used.add(palette[0]);
  } else if (flag) {
    for (let i = 0; i < nv * 4; i++) {
      if (i % 4 > nw) { joints[i] = joints[i - (i % 4)]; weights[i] = 0; continue; }
      const p = local[i];
      if (p >= palette.length) throw new Error(`mga: palette index ${p} >= ${palette.length}`);
      joints[i] = palette[p];
      if (weights[i] > 0) used.add(palette[p]);
    }
  } else {
    const groups = r.u32();
    let covered = 0;
    for (let g = 0; g < groups; g++) {
      const first = r.u16(), n = r.u16();
      const bones = [r.u8(), r.u8(), r.u8(), r.u8()];
      r.u32();
      if (first + n > nv) throw new Error('mga: vertex group overruns');
      covered += n;
      for (let v = first; v < first + n; v++) {
        for (let k = 0; k < 4; k++) {
          const bone = bones[k];
          if (bone === 0xff || k > nw) { joints[v * 4 + k] = bones[0] === 0xff ? 0 : bones[0]; weights[v * 4 + k] = 0; }
          else { joints[v * 4 + k] = bone; if (weights[v * 4 + k] > 0) used.add(bone); }
        }
      }
    }
    if (covered !== nv) throw new Error(`mga: vertex groups cover ${covered} of ${nv}`);
  }
  if (r.remaining) throw new Error(`mga: LOD has ${r.remaining} trailing bytes`);
  return { kind, distance, format, uvSets, vertexCount: nv, positions, normals, uvs, uvs2, joints, weights, indices, bones: [...used].sort((x, y) => x - y) };
}
