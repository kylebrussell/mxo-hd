import { Reader } from './bin';
import { GameObjectStatic, PropInstance, Quat, Vec3, osidBuffers, readPropRecord } from './sid';

/**
 * Interior prefab instances (IPI): buffer 0 of a sector's .sidi (OSID container, see sid.ts).
 * Buffers 1..9 are empty in every .sidi of the 7.6005 install (parseInteriorInstances checks it).
 *
 * Buffer 0: u32 count, then count records. This walk is byte-exact on all 2,802 .sidi of tutorial, Slums, Downtown,
 * International, DataMine and Sati (tools/probe-iprf.ts):
 *   u32 prefab rid (.iprf)
 *   i16 pivot[3], boxMin[3], boxMax[3]          (tens of units, sector-local; the pivot is a box corner)
 *   u16 rotation (quarter turns about Y), u16 0
 *   u32 companion .imap rid (the client copies it to IPI+0xdc)
 *   u16 flags (the client stores it at IPI+0x9c; meaning unknown)
 *   u32 n, n x 74-byte game-object static        (same record as .sid buffer 3; positions prefab-local)
 *   u32 a, a x 26 bytes                           (unknown: u32 id, 6 bytes, f32[4] x/z extents?)
 *   u32 c, u32 (unknown), c x prop record         (sid.ts readPropRecord; positions prefab-local)
 *   u32 m, m x 8 bytes                            (seen: u16 0, u16 0xffff, u32 0xffffffff)
 *   u32 k, k x u16                                (seen: zeros)
 *   u32 r, r x room (r == the iprf's room count in every placement checked):
 *       char[4] material token[16]               (per iprf material slot of this room's meshes; "" = unused)
 *       u8 kind, u16 0, u16 instance id (unique within the .sidi), u16 0xffff
 *       ISHD property block: 'ISHD' u32 0x101, u32 size, u32 -1, size bytes (one ISPI block; in the tutorial its
 *       last 4 bytes are area tags such as "TDoj")
 *   u32 b, i16 xMin[b], xMax[b], yMin[b], yMax[b], zMin[b], zMax[b]   (hundreds of units, sector-local)
 *   u32 t, t x ISHD property block               (usually 0)
 */
export interface InteriorRoomInstance {
  /** Material tokens for this room's mesh slots (alt/environment material names). */
  tokens: string[];
  kind: number;
  instanceId: number;
  /** ISHD payload (after the 16-byte header). */
  properties: Uint8Array;
}

export interface InteriorBox { min: Vec3; max: Vec3 }

export interface InteriorInstance {
  rid: number;
  /** World units (i16 * 10), sector-local. */
  pivot: Vec3;
  boxMin: Vec3;
  boxMax: Vec3;
  /** Quarter turns: local (x, z) -> 0 (x, z), 1 (z, -x), 2 (-x, -z), 3 (-z, x). */
  rotation: number;
  /** Companion .imap resource id. */
  imap: number;
  flags: number;
  gameObjects: GameObjectStatic[];
  props: PropInstance[];
  /** One entry per iprf room, in room order: that room's material tokens and properties. */
  rooms: InteriorRoomInstance[];
  /** rooms[0]?.tokens ?? [] (for single-room prefabs, the placement's tokens). */
  tokens: string[];
  /** Boxes in world units (i16 * 100), sector-local (look like the iprf IRBH room boxes, placed). */
  boxes: InteriorBox[];
  /** Trailing ISHD payloads (usually none). */
  trailingProperties: Uint8Array[];
}

function token(r: Reader): string {
  const b = r.bytesAt(4);
  if (b[0] === 0 && b[1] === 0 && b[2] === 0 && b[3] === 0) return '';
  return String.fromCharCode(b[0], b[1], b[2], b[3]);
}

function readGameObject(r: Reader): GameObjectStatic {
  const start = r.pos;
  const goid = r.u32();
  const staticId = r.u32();
  const position = r.f32s(3) as Vec3;
  const rotation = r.f32s(4) as Quat;
  r.pos = start + 74;
  return { goid, staticId, position, rotation };
}

/** A count whose minimal payload would overrun the buffer means the walk has desynchronised. */
function count(r: Reader, unit: number, what: string, i: number): number {
  const n = r.u32();
  if (n * unit > r.remaining) throw new Error(`sidi: IPI ${i}: ${what} count ${n} at 0x${(r.pos - 4).toString(16)} overruns the buffer`);
  return n;
}

/** 'ISHD' u32 0x101, u32 size, u32 0xffffffff, then size bytes. */
function ishd(r: Reader, where: string): Uint8Array {
  const at = r.pos;
  if (r.remaining < 16 || r.tag() !== 'ISHD') throw new Error(`sidi: ${where}: expected ISHD at 0x${at.toString(16)}`);
  r.u32();
  const size = r.u32();
  r.u32();
  if (size > r.remaining) throw new Error(`sidi: ${where}: ISHD size ${size} overruns the buffer`);
  return r.bytesAt(size);
}

export function parseInteriorInstanceBuffer(buf: Uint8Array): InteriorInstance[] {
  if (buf.length === 0) return [];
  const r = new Reader(buf);
  const n = r.u32();
  const out: InteriorInstance[] = [];
  for (let i = 0; i < n; i++) {
    const at = r.pos;
    const rid = r.u32();
    const s = [r.i16(), r.i16(), r.i16(), r.i16(), r.i16(), r.i16(), r.i16(), r.i16(), r.i16()];
    const rotation = r.u16();
    const zero = r.u16();
    if (rotation > 3 || zero !== 0) throw new Error(`sidi: IPI ${i} at 0x${at.toString(16)}: bad rotation ${rotation}/${zero}`);
    const imap = r.u32();
    const flags = r.u16();
    const ngo = count(r, 74, 'game object', i);
    const gameObjects: GameObjectStatic[] = [];
    for (let k = 0; k < ngo; k++) gameObjects.push(readGameObject(r));
    r.skip(count(r, 26, '26-byte entry', i) * 26);
    const c = count(r, 80, 'prop', i);
    r.u32();
    const props: PropInstance[] = [];
    for (let k = 0; k < c; k++) props.push(readPropRecord(r));
    r.skip(count(r, 8, '8-byte entry', i) * 8);
    r.skip(count(r, 2, 'u16 entry', i) * 2);
    const nr = count(r, 87, 'room', i);
    const rooms: InteriorRoomInstance[] = [];
    for (let k = 0; k < nr; k++) {
      const tokens: string[] = [];
      for (let t = 0; t < 16; t++) tokens.push(token(r));
      const kind = r.u8();
      r.u16();
      const instanceId = r.u16();
      r.u16();
      rooms.push({ tokens, kind, instanceId, properties: ishd(r, `IPI ${i} room ${k}`) });
    }
    const nb = count(r, 12, 'box', i);
    const v = Array.from({ length: nb * 6 }, () => r.i16() * 100);
    const boxes: InteriorBox[] = [];
    for (let k = 0; k < nb; k++) boxes.push({ min: [v[k], v[2 * nb + k], v[4 * nb + k]], max: [v[nb + k], v[3 * nb + k], v[5 * nb + k]] });
    const nt = count(r, 16, 'trailing ISHD', i);
    const trailingProperties: Uint8Array[] = [];
    for (let k = 0; k < nt; k++) trailingProperties.push(ishd(r, `IPI ${i} trailing block ${k}`));
    out.push({
      rid,
      pivot: [s[0] * 10, s[1] * 10, s[2] * 10],
      boxMin: [s[3] * 10, s[4] * 10, s[5] * 10],
      boxMax: [s[6] * 10, s[7] * 10, s[8] * 10],
      rotation, imap, flags, gameObjects, props, rooms, tokens: rooms[0]?.tokens ?? [], boxes, trailingProperties,
    });
  }
  if (r.pos !== buf.length) throw new Error(`sidi: ${buf.length - r.pos} bytes left after ${n} IPI records`);
  return out;
}

/** Parse a whole .sidi file. Throws if any of buffers 1..9 is non-empty (never seen; would need decoding). */
export function parseInteriorInstances(sidi: Uint8Array): InteriorInstance[] {
  const b = osidBuffers(sidi);
  for (let i = 1; i < 10; i++) if (b[i].length) throw new Error(`sidi: buffer ${i} is not empty (${b[i].length} bytes)`);
  return parseInteriorInstanceBuffer(b[0]);
}

/**
 * Placement of an interior: world = quarterTurn(local, rotation) + pivot + (sector min x, 0, sector min z), the same
 * transform as exterior prefabs (client.dll 0x6246b0c0). 3x4 row-major, same layout as world/district.ts Mat34.
 * Verified: placed iprf meshes fill the sidi box (26,805 / 26,817 Slums placements within 10 units, all of Downtown),
 * and INAV floor heights land on the meshes' floor vertices (1,146,881 / 1,146,941 Slums polygons within 1 unit).
 */
export function interiorMatrix(ii: Pick<InteriorInstance, 'pivot' | 'rotation'>, sectorMin: Vec3): Float32Array {
  const R = [
    [1, 0, 0, 0, 1, 0, 0, 0, 1],
    [0, 0, 1, 0, 1, 0, -1, 0, 0],
    [-1, 0, 0, 0, 1, 0, 0, 0, -1],
    [0, 0, -1, 0, 1, 0, 1, 0, 0],
  ][ii.rotation & 3];
  const t = [ii.pivot[0] + sectorMin[0], ii.pivot[1], ii.pivot[2] + sectorMin[2]];
  return new Float32Array([R[0], R[1], R[2], t[0], R[3], R[4], R[5], t[1], R[6], R[7], R[8], t[2]]);
}

/** Material token for a mesh of iprf room `room` with material slot `slot` (every used slot has one in the install). */
export function interiorToken(ii: InteriorInstance, room: number, slot: number): string {
  return ii.rooms[room]?.tokens[slot] ?? '';
}
