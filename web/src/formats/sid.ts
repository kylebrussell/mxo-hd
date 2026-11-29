import { Reader } from './bin';

/**
 * Sector static-instance files: .sid (exterior), .sidi (interior), share the OSID container.
 *   'OSID' u32 version (0x115) u32 u32, u32 @0x0c = offset of the first buffer, a DSHD property schema,
 *   then 10 buffers chained as (u32 length, u32 offset = this + 8, bytes).
 * .sid buffers used here:
 *   [1] exterior prefab instances (EPI): u32 count, records (below)
 *   [3] game-object statics (74-byte records, already used by the server's static-object CSVs)
 *   [6] exterior prop instances: u32 count, u32 (unknown), prop records
 * .sidi buffer [0] holds interior prefab instances (IPI); not decoded here.
 *
 * EPI record (byte-exact walk validated on 400/400 random .sid files):
 *   u32 prefab rid (.eprf), i16 pivot[3], i16 boxMin[3], i16 boxMax[3]   (tens of units, sector-local)
 *   u16 rotation (quarter turns about Y), u16 0, u32 (unknown), u16 instance id
 *   char[4] material tokens[16]  (material names in alt_materials.mla, per prefab material slot; "" = unused)
 *   u32 m, m x 8 bytes;  u32 n, n x 74-byte game object;  u32 c, u32 (unknown), c x prop record
 *   u32 d, d x 12 bytes; an ISHD property block (16-byte header with size); u32 0
 * Prop record (80 + 72 n bytes):
 *   u32 prop rid, f32 pos[3], f32 quat[4] (x, y, z, w), f32 bboxMin[3], f32 bboxMax[3],
 *   char[4] tokens[4] (per TEXT slot), u32 kind, u32 n, n x baked triangle (3 x {f32 pos[3], u32 rgba, f32 uv[2]})
 */
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface PropInstance {
  rid: number;
  position: Vec3;
  rotation: Quat;
  bboxMin: Vec3;
  bboxMax: Vec3;
  tokens: string[];
  kind: number;
  bakedTriangles: number;
}

export interface GameObjectStatic {
  goid: number;
  staticId: number;
  position: Vec3;
  rotation: Quat;
}

export interface PrefabInstance {
  rid: number;
  /** Pivot in world units (i16 * 10), sector-local. */
  pivot: Vec3;
  boxMin: Vec3;
  boxMax: Vec3;
  /** Quarter turns: local (x, z) -> 0 (x, z), 1 (z, -x), 2 (-x, -z), 3 (-z, x). */
  rotation: number;
  instanceId: number;
  tokens: string[];
  gameObjects: GameObjectStatic[];
  props: PropInstance[];
}

export function osidBuffers(bytes: Uint8Array): Uint8Array[] {
  const r = new Reader(bytes);
  const tag = r.tag();
  if (tag !== 'OSID') throw new Error(`sid: expected OSID, got ${JSON.stringify(tag)}`);
  r.pos = 12;
  let p = r.u32();
  const out: Uint8Array[] = [];
  for (let i = 0; i < 10; i++) {
    const h = new Reader(bytes, p);
    const n = h.u32();
    const o = h.u32();
    if (o !== p + 8 || o + n > bytes.length) throw new Error(`sid: bad buffer ${i} header at 0x${p.toString(16)}`);
    out.push(bytes.subarray(o, o + n));
    p = o + n;
  }
  if (p !== bytes.length) throw new Error('sid: trailing bytes after buffer 9');
  return out;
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

export function readPropRecord(r: Reader): PropInstance {
  const rid = r.u32();
  const position = r.f32s(3) as Vec3;
  const rotation = r.f32s(4) as Quat;
  const bboxMin = r.f32s(3) as Vec3;
  const bboxMax = r.f32s(3) as Vec3;
  const tokens = [token(r), token(r), token(r), token(r)];
  const kind = r.u32();
  const n = r.u32();
  r.skip(n * 72);
  return { rid, position, rotation, bboxMin, bboxMax, tokens, kind, bakedTriangles: n };
}

export function parsePrefabInstances(buf: Uint8Array): PrefabInstance[] {
  const r = new Reader(buf);
  const count = r.u32();
  const out: PrefabInstance[] = [];
  for (let i = 0; i < count; i++) {
    const rid = r.u32();
    const s = [r.i16(), r.i16(), r.i16(), r.i16(), r.i16(), r.i16(), r.i16(), r.i16(), r.i16()];
    const rotation = r.u16();
    r.u16();
    r.u32();
    const instanceId = r.u16();
    const tokens: string[] = [];
    for (let k = 0; k < 16; k++) tokens.push(token(r));
    const m = r.u32();
    r.skip(m * 8);
    const n = r.u32();
    const gameObjects: GameObjectStatic[] = [];
    for (let k = 0; k < n; k++) gameObjects.push(readGameObject(r));
    const c = r.u32();
    r.u32();
    const props: PropInstance[] = [];
    for (let k = 0; k < c; k++) props.push(readPropRecord(r));
    const d = r.u32();
    r.skip(d * 12);
    if (r.tag() !== 'ISHD') throw new Error(`sid: EPI ${i}: expected ISHD at 0x${(r.pos - 4).toString(16)}`);
    r.skip(4);
    const ishd = r.u32();
    r.skip(4 + ishd);
    const tail = r.u32();
    if (tail !== 0) throw new Error(`sid: EPI ${i}: unexpected tail ${tail}`);
    out.push({
      rid,
      pivot: [s[0] * 10, s[1] * 10, s[2] * 10],
      boxMin: [s[3] * 10, s[4] * 10, s[5] * 10],
      boxMax: [s[6] * 10, s[7] * 10, s[8] * 10],
      rotation,
      instanceId,
      tokens,
      gameObjects,
      props,
    });
  }
  if (r.pos !== buf.length) throw new Error(`sid: ${buf.length - r.pos} bytes left after ${count} EPI records`);
  return out;
}

export function parsePropInstances(buf: Uint8Array): PropInstance[] {
  if (buf.length === 0) return [];
  const r = new Reader(buf);
  const count = r.u32();
  r.u32();
  const out: PropInstance[] = [];
  for (let i = 0; i < count; i++) out.push(readPropRecord(r));
  if (r.pos !== buf.length) throw new Error(`sid: ${buf.length - r.pos} bytes left after ${count} prop records`);
  return out;
}

export interface SectorStatics { prefabs: PrefabInstance[]; props: PropInstance[] }

export function parseSid(bytes: Uint8Array): SectorStatics {
  const b = osidBuffers(bytes);
  return { prefabs: parsePrefabInstances(b[1]), props: parsePropInstances(b[6]) };
}

/** Quarter-turn about +Y as used by the client for prefab placement (client.dll 0x62111670). */
export function quarterTurn(x: number, z: number, rotation: number): [number, number] {
  switch (rotation & 3) {
    case 1: return [z, -x];
    case 2: return [-x, -z];
    case 3: return [-z, x];
    default: return [x, z];
  }
}
