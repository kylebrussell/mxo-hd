/**
 * World objects: doors, hardline booths, subway cars, computers… The static ones come from the sector files
 * (.sid / .sidi game-object statics), the live ones from the server's object views (src/net/views.ts, classes from
 * src/net/schemas.ts OBJECT_GOIDS). Doors are drawn closed from their statics; when the server spawns a door's view
 * (after the use RPC below) its CurrentState drives the door's animation and the nav gate.
 *
 * How the server handles doors (mxo-hd, read-only: ObjectInteractionHandler, DoorLifecycle):
 *   client 80 c8 <static id u32> <use u8> 00   (CLIENT_OBJECTINTERACTION_STATIC; use 03 = open a door)
 *   server 03 creation 08 <goid> <static id u32> … Orientation, Position, CurrentState 0x0834 (open)
 *          after 20 s: <view> 01 80 02 <0x0838 closing>; after 21 s (or 25 s for class 365): 0x0835 closed;
 *          after 26 s: a reset update (indices 0-8, CurrentState closed) and the view's delete.
 * The static id is the server's mxoId: (sector index << 20) | the record's static id (data/staticObjects_*.csv,
 * e.g. Slums sector 915 static 1 = 0x39300001), little-endian on the wire.
 *
 * Statics (the 74-byte record of sid.ts / sidi.ts: u32 goid, u32 static id, f32 position[3], f32 quaternion[4],
 * f32 box min[3], max[3], …) sit in three places, each in its own frame:
 *   - in an exterior prefab instance (.sid buffer 1, EPI): prefab-local, placed by the EPI's pivot and quarter turn;
 *   - in .sid buffer 3 (after its ISHD property blocks): sector-local;
 *   - in an interior prefab instance (.sidi buffer 0, IPI): prefab-local, placed like the interior.
 * World position = quarterTurn(local x, z) + pivot + sector min x / z, y = local y + pivot y (the client's prefab
 * transform, as for meshes; checked against the server's CSV positions by tools/probe-statics.ts).
 *
 * Models (gameobjects.gob, read at runtime from the user's install, src/ui/install/gob.ts layout): a goid's
 * `Model/DescriptionID` field holds its model rid (a .moa for doors, booths, computers: e.g. goid 645 "Door EX SL
 * Knob Metalgreen" -> resource/GameObjects/Doors/Rotating/single_push/ex_sl_knob_metalgreen.moa), and
 * `Model/AnimationID0..3` its clips (goid 645: 0 closing.ana, 1 opening.ana). Doors have no Model component in their
 * component list; the fields are still stored (tools/probe-gob-object.ts).
 */
import type { AssetStore } from '../assets';
import { Reader } from '../formats/bin';
import type { SectorInfo } from '../formats/metr';
import { osidBuffers, parseSid, quarterTurn, type GameObjectStatic } from '../formats/sid';
import { parseInteriorInstances } from '../formats/sidi';
import { parseAna } from '../formats/ana';
import { bindClip, type Clip } from '../character/animation';
import { Character } from '../character/character';
import { CharacterLibrary, type CharacterModel } from '../character/library';
import { CharacterRenderer } from '../render/skinned';
import type { Drawable, FrameContext } from '../render/renderer';
import type { MotionContext } from '../render/post/contract';
import type { ShadowContext } from '../render/post/shadows';
import type { Entity } from '../game/entities';
import { attrPosition, objectClass } from '../net/views';
import { GOB_PACK, GOB_START, parseGobHeader, parseGobIndex } from '../ui/install/gob';
import { gobTables } from '../ui/install/gob-tables';
import type { ByteSource } from '../vfs';
import type { NavHit } from './nav';
import { BOOTH_GOID, PANEL_GOID } from '../net/session';
import type { TransportSpace } from '../formats/codf';

export type V3 = [number, number, number];
export type Quat = [number, number, number, number];

/** The door classes (AttributeClass363/364/365): CurrentState at update index 8 (DoorLifecycle). */
export const DOOR_CLASSES = new Set([363, 364, 365]);
/** CurrentState event ids of a door (the gob's StateMachine fields of goid 645, the same in every door checked). */
export const DOOR_STATE = { open: 0x834, closed: 0x835, locked: 0x836, closing: 0x838, trapped: 0x839, disarmed: 0x83a, triggered: 0x83b, reopened: 0x842 } as const;
export const doorStateName = (s: number | null | undefined) =>
  s == null ? 'none' : (Object.entries(DOOR_STATE).find(([, v]) => v === s)?.[0] ?? '0x' + s.toString(16));
/** How far above its static record's origin the server stands a door (its CSV position: 145 in every Slums door). */
export const DOOR_ABOVE_RECORD = 145;
/** States a walker can pass a door in. */
export const PASSABLE = new Set<number>([DOOR_STATE.open, DOOR_STATE.reopened]);

/** While pushing into the jamb of an open door, slide the next manual
 * step toward the opening. The adjusted step still goes through NavWorld.move. */
export function doorwayStep(from: V3, to: V3, door: Pick<StaticObject, 'pos' | 'yaw'>, state: number | null): V3 {
  if (!PASSABLE.has(state ?? -1) || Math.abs(from[1] - 95 - door.pos[1]) > 120) return to;
  const nx = Math.sin(door.yaw), nz = Math.cos(door.yaw);
  const x = door.pos[0] - from[0], z = door.pos[2] - from[2];
  const gap = x * nx + z * nz, side = x * nz - z * nx;
  const dx = to[0] - from[0], dz = to[2] - from[2], length = Math.hypot(dx, dz);
  const across = dx * nx + dz * nz;
  // Never attract passers-by, pull someone back through a door, or
  // override a strafe. Only help a near head-on push at the threshold.
  if (!length || gap * across <= 0 || Math.abs(gap) > 80 || Math.abs(across) < length * .93 ||
      Math.abs(side) < 55 || Math.abs(side) > 135) return to;
  const shift = Math.min(length * .75, Math.abs(side) - 35) * Math.sign(side);
  const forward = Math.sqrt(length * length - shift * shift) * Math.sign(across);
  return [from[0] + nx * forward + nz * shift, from[1], from[2] + nz * forward - nx * shift];
}

/** CLIENT_OBJECTINTERACTION_STATIC: 80 c8 <static id u32> <use u8> 00 (use 03 = open a door, 04 / 05 booths). */
export function staticUseRecord(mxoId: number, use = 3): Uint8Array {
  return new Uint8Array([0x80, 0xc8, mxoId & 0xff, (mxoId >>> 8) & 0xff, (mxoId >>> 16) & 0xff, (mxoId >>> 24) & 0xff, use, 0x00]);
}

/**
 * CLIENT_OBJECTINTERACTION_DYNAMIC: 80 c7 <view u16> <spawn u16> <use u8> 00 (hds processObjectDynamic). The use bytes
 * (src/net/mission.ts USE): 02 use (a street contact's list), 03 open, 04 hack, 05 take / loot, 08 put, 09 talk,
 * 0d get, 0e give. Mission NPCs and objects register with the shared use hook in ./interact.ts.
 */
export function dynamicUseRecord(view: number, spawn: number, use: number): Uint8Array {
  return new Uint8Array([0x80, 0xc7, view & 0xff, (view >> 8) & 0xff, spawn & 0xff, (spawn >> 8) & 0xff, use, 0x00]);
}

/**
 * Non-door statics drawn from their gob model: hardline booths (goid 592 Hardline_PhoneBooth, a .moa). Elevator panels
 * (6952) have no model of their own: they are part of the building mesh.
 */
export const DRAWN_GOIDS = new Set<number>([BOOTH_GOID]);

export const mxoIdOf = (sector: number, staticId: number) => ((sector << 20) | (staticId & 0xfffff)) >>> 0;

export interface StaticObject {
  /** Unique within the loaded world (static ids repeat between a sector's prefab and interior lists). */
  key: string;
  mxoId: number;
  sector: number;
  staticId: number;
  goid: number;
  /** World position (on the floor for doors: the record's own origin). */
  pos: V3;
  /** World orientation (x, y, z, w). */
  quat: Quat;
  /** Heading about +Y in radians, as the character renderer takes it. */
  yaw: number;
  source: 'prefab' | 'sector' | 'interior' | 'designer';
  door: boolean;
}

/** Quarter turns about +Y as a quaternion: turn k maps (x, z) -> quarterTurn(x, z, k), a rotation by k * 90 degrees. */
function turnQuat(k: number): Quat {
  const a = ((k & 3) * Math.PI) / 4; // half angle
  return [0, Math.sin(a), 0, Math.cos(a)];
}
function qmul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
/** Heading of a quaternion's +Z axis about +Y (0 = +Z, positive towards +X), as character.ts yaw. */
export function yawOf(q: Quat): number {
  const [x, y, z, w] = q;
  // rotated +Z = (2(xz + wy), ., 1 - 2(x^2 + y^2))
  return Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));
}

function place(g: GameObjectStatic, pivot: readonly number[], rotation: number, sector: SectorInfo, source: StaticObject['source']): StaticObject {
  const [x, z] = quarterTurn(g.position[0], g.position[2], rotation);
  const quat = qmul(turnQuat(rotation), g.rotation as Quat);
  const cls = objectClass(g.goid);
  return {
    key: '', mxoId: mxoIdOf(sector.index, g.staticId), sector: sector.index, staticId: g.staticId, goid: g.goid,
    pos: [x + pivot[0] + sector.min[0], g.position[1] + pivot[1], z + pivot[2] + sector.min[2]],
    quat, yaw: yawOf(quat), source, door: !!cls && DOOR_CLASSES.has(cls.id),
  };
}

/**
 * .sid buffer 3: u32 k, k x ISHD property block ('ISHD' u32 0x101, u32 size, u32 -1, size bytes; k = 0 in 1,483 of
 * the 1,493 Slums sectors), u32 count, count x 74-byte game-object statics (sector-local).
 */
export function parseSectorStatics(buf: Uint8Array): GameObjectStatic[] {
  if (buf.length < 8) return [];
  const r = new Reader(buf);
  const k = r.u32();
  for (let i = 0; i < k; i++) {
    if (r.tag() !== 'ISHD') throw new Error(`sid: buffer 3: expected ISHD at 0x${(r.pos - 4).toString(16)}`);
    r.u32();
    const size = r.u32();
    r.u32();
    r.skip(size);
  }
  const n = r.u32();
  if (n * 74 !== r.remaining) throw new Error(`sid: buffer 3: ${r.remaining} bytes for ${n} statics`);
  const out: GameObjectStatic[] = [];
  for (let i = 0; i < n; i++) {
    const at = r.pos;
    const goid = r.u32(), staticId = r.u32();
    const position = r.f32s(3) as V3, rotation = r.f32s(4) as Quat;
    r.pos = at + 74;
    out.push({ goid, staticId, position, rotation });
  }
  return out;
}

/**
 * [s8social vendors] A sector's `.sidgo` (the metr's SIDG reference): the designer-placed statics, among them the
 * merchant NPCs (Slums 847's static 0x89b, GO 7068 21_30_Stano_AbilityMerchant, is here and in no .sid / .sidi).
 * Layout: 'SIDG' u32 version, u32 size, u32; a DSHD chunk at 16 ('DSHD' u32 version, u32 body size, u32 -1, the
 * schema body); after it the same list as .sid buffer 3 (u32 k ISHD blocks, u32 count, count x 74-byte statics,
 * sector-local). Measured over every sector of the three districts by tools/probe-merchants.ts (mxo-hd reads the same
 * file the same way: research/world-data/static_objects_small03.py, 'designer').
 */
export function parseDesignerStatics(buf: Uint8Array): GameObjectStatic[] {
  if (buf.length < 32) return [];
  const tag = (o: number) => String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]);
  if (tag(0) !== 'SIDG') throw new Error('sidgo: no SIDG header');
  if (tag(16) !== 'DSHD') throw new Error('sidgo: no DSHD chunk at 16');
  const size = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(24, true);
  const end = 32 + size;
  if (end > buf.length) throw new Error('sidgo: DSHD overruns the file');
  return parseSectorStatics(buf.subarray(end));
}

/** Every game-object static of a sector, in world coordinates. */
export function sectorStatics(sector: SectorInfo, sid: Uint8Array | null, sidi: Uint8Array | null, sidg: Uint8Array | null = null): StaticObject[] {
  const out: StaticObject[] = [];
  if (sid) {
    for (const p of parseSid(sid).prefabs) for (const g of p.gameObjects) out.push(place(g, p.pivot, p.rotation, sector, 'prefab'));
    for (const g of parseSectorStatics(osidBuffers(sid)[3])) out.push(place(g, [0, 0, 0], 0, sector, 'sector'));
  }
  if (sidi) for (const ii of parseInteriorInstances(sidi)) for (const g of ii.gameObjects) out.push(place(g, ii.pivot, ii.rotation, sector, 'interior'));
  if (sidg) for (const g of parseDesignerStatics(sidg)) out.push(place(g, [0, 0, 0], 0, sector, 'designer'));
  out.forEach((o, i) => { o.key = `${sector.index}:${i}`; });
  return out;
}

// ---------------------------------------------------------------- models from gameobjects.gob

export interface ObjectLook {
  goid: number;
  name: string;
  /** Model/DescriptionID: the model rid (.moa or .prop), 0 if none. */
  model: number;
  /** Model/AnimationID0..3 (0 where unset). */
  anims: number[];
  halfExtents: V3 | null;
  /** [s8social vendors] Model/AutoAnimLoopedRezListID: the .rlb of looping idles (seated vendors: Male_SittingVendor_Looping), 0 if none. */
  loopList?: number;
  /** [s8social vendors] Vendor/VendorWelcomeAnimID: set on the GOs with a Vendor component (the merchants), 0 otherwise. */
  welcome?: number;
}

const FIELDS = ['Model/DescriptionID', 'Model/AnimationID0', 'Model/AnimationID1', 'Model/AnimationID2', 'Model/AnimationID3', 'Model/HalfExtents',
  'Model/AutoAnimLoopedRezListID', 'Vendor/VendorWelcomeAnimID'] as const;
const FIELD_LENGTHS = new Set(FIELDS.map((f) => f.length));

/** Per attribute table: the storage offsets of FIELDS (-1 if the table has none). */
export function parseModelFields(b: Uint8Array): Int32Array[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = dv.getUint32(0, true);
  const out: Int32Array[] = [];
  let p = 4;
  for (let t = 0; t < n; t++) {
    const rows = dv.getUint16(p, true); p += 2;
    const f = new Int32Array(FIELDS.length).fill(-1);
    for (let r = 0; r < rows; r++) {
      const len = dv.getUint32(p, true); p += 4;
      if (FIELD_LENGTHS.has(len) && (b[p] === 0x4d /* M */ || b[p] === 0x56 /* V */)) {
        let s = '';
        for (let i = 0; i < len; i++) s += String.fromCharCode(b[p + i]);
        const k = (FIELDS as readonly string[]).indexOf(s);
        if (k >= 0) f[k] = dv.getUint32(p + len + 4, true);
      }
      p += len + 12;
      if (p > b.length) throw new Error('gob: attribute tables overrun');
    }
    out.push(f);
  }
  return out;
}

/** A gob record's name, table and stored values (the layout of src/ui/install/gob.ts parseGobRecord). */
export function readLook(goid: number, b: Uint8Array, tables: Int32Array[]): ObjectLook {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const nameLen = dv.getUint32(0, true);
  let name = '';
  for (let i = 0; i < nameLen; i++) name += String.fromCharCode(b[4 + i]);
  let p = 4 + nameLen;
  const ncomp = dv.getUint32(p + 8, true);
  p += 16 + ncomp * 5;
  const table = dv.getUint16(p + 6, true), stored = dv.getUint32(p + 12, true), storage = p + 16;
  const f = tables[table];
  const u32 = (k: number) => (f && f[k] >= 0 && f[k] + 4 <= stored && storage + f[k] + 4 <= b.length ? dv.getUint32(storage + f[k], true) : 0);
  const he = f && f[5] >= 0 && f[5] + 12 <= stored ? [0, 1, 2].map((i) => dv.getFloat32(storage + f[5] + 4 * i, true)) as V3 : null;
  return { goid, name, model: u32(0), anims: [u32(1), u32(2), u32(3), u32(4)], halfExtents: he, loopList: u32(6), welcome: u32(7) };
}

/** Looks of goids, from the install's gameobjects.gob (tables read once, records on demand). */
export class ObjectCatalog {
  private looks = new Map<number, Promise<ObjectLook | null>>();
  private constructor(private src: ByteSource, private index: Map<number, { offset: number; size: number }>, private tables: Int32Array[]) {}

  static async open(store: AssetStore): Promise<ObjectCatalog> {
    const src = await store.fs.open(GOB_PACK);
    const h = parseGobHeader(await src.read(GOB_START, 0x28));
    const index = parseGobIndex(await src.read(GOB_START + 0x28, h.count * 12), h.count);
    // docs/PERF.md "Laptop load": the tables from an asset worker (src/ui/install/gob-tables.ts), else parsed here
    const tables = (await gobTables(store))?.model ?? parseModelFields(await src.read(GOB_START + h.attrsAt, h.componentsAt - h.attrsAt));
    return new ObjectCatalog(src, index, tables);
  }

  look(goid: number): Promise<ObjectLook | null> {
    let p = this.looks.get(goid);
    if (!p) {
      const e = this.index.get(goid);
      p = e ? this.src.read(GOB_START + e.offset, e.size).then((b) => readLook(goid, b, this.tables)) : Promise.resolve(null);
      this.looks.set(goid, p);
    }
    return p;
  }
}

// ---------------------------------------------------------------- the layer

interface DoorClips { opening?: Clip; closing?: Clip }

/** What the plan draws at a key: a static's entry is made once (drawableStatics), a view's each plan. */
export interface PlanEntry { goid: number; pos: V3; yaw: number; state: number | null }
/** A static WorldObjects draws (a door or a booth), with its plan key and entry, and the earlier ones it repeats. */
export interface DrawableStatic { o: StaticObject; key: string; entry: PlanEntry; dups: number[] }

/**
 * The statics WorldObjects draws, in order: doors and hardline booths, each with its plan key and entry made once,
 * and `dups`: the earlier ones of the same server id within 5 units (of statics one server id names at one spot, only
 * the first drawn one is drawn).
 */
export function drawableStatics(statics: readonly StaticObject[]): DrawableStatic[] {
  const list: DrawableStatic[] = [];
  const byId = new Map<number, number[]>();
  for (const o of statics) {
    if (!(o.door || DRAWN_GOIDS.has(o.goid))) continue;
    const i = list.length, same = byId.get(o.mxoId);
    const dups = same ? same.filter((j) => { const p = list[j].o.pos; return Math.hypot(p[0] - o.pos[0], p[1] - o.pos[1], p[2] - o.pos[2]) < 5; }) : [];
    if (same) same.push(i); else byId.set(o.mxoId, [i]);
    list.push({ o, key: 's' + o.key, entry: { goid: o.goid, pos: o.pos, yaw: o.yaw, state: null }, dups });
  }
  return list;
}

/**
 * One plan's statics into `want`: those in reach whose server id has no live view, the first of a spot's repeats
 * only. `passed` (one flag per drawable) is scratch; nothing is allocated.
 */
export function pickStatics(list: readonly DrawableStatic[], passed: Uint8Array, live: ReadonlySet<number>, near: (p: V3) => boolean, want: Map<string, PlanEntry>) {
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    passed[i] = 0;
    if (live.has(d.o.mxoId) || !near(d.o.pos)) continue;
    if (d.dups.length && d.dups.some((j) => passed[j])) continue;
    passed[i] = 1;
    want.set(d.key, d.entry);
  }
}

/**
 * docs/PERF.md frame round 9: pickStatics over `candidates` only (ascending indices: every drawable that can be near,
 * from StaticGrid), with the same result. `touched` holds the indices the last call passed; they are cleared first, so
 * a repeat checked against an index outside the candidates finds it unpassed, as the full scan would (out of reach).
 */
export function pickStaticsIn(list: readonly DrawableStatic[], candidates: readonly number[], passed: Uint8Array, touched: number[], live: ReadonlySet<number>, near: (p: V3) => boolean, want: Map<string, PlanEntry>) {
  for (const i of touched) passed[i] = 0;
  touched.length = 0;
  for (const i of candidates) {
    const d = list[i];
    passed[i] = 0;
    if (live.has(d.o.mxoId) || !near(d.o.pos)) continue;
    if (d.dups.length && d.dups.some((j) => passed[j])) continue;
    passed[i] = 1;
    touched.push(i);
    want.set(d.key, d.entry);
  }
}

/** docs/PERF.md frame round 9: drawable statics' indices by square XZ cell, made once per set of statics. */
export class StaticGrid {
  private cells = new Map<number, number[]>();
  constructor(list: readonly DrawableStatic[], readonly size = 1024) {
    list.forEach((d, i) => {
      const k = this.key(Math.floor(d.o.pos[0] / size), Math.floor(d.o.pos[2] / size));
      const c = this.cells.get(k);
      if (c) c.push(i); else this.cells.set(k, [i]);
    });
  }

  private key(cx: number, cz: number): number { return (cx + 32768) * 65536 + (cz + 32768); }

  /** Every index in a cell the square of half-side r around (x, z) touches, ascending, into `out`. */
  query(x: number, z: number, r: number, out: number[]): number[] {
    out.length = 0;
    const s = this.size, x0 = Math.floor((x - r) / s), x1 = Math.floor((x + r) / s), z0 = Math.floor((z - r) / s), z1 = Math.floor((z + r) / s);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const c = this.cells.get(this.key(cx, cz));
        if (c) for (const i of c) out.push(i);
      }
    }
    return out.sort((a, b) => a - b);
  }
}

interface Shown {
  key: string;
  character?: Character;
  clips?: DoorClips;
  /** The state whose animation was started. */
  playing?: number | null;
  failed?: string;
  loading?: Promise<void>;
}

export interface ObjectView {
  entity: Entity;
  /** The static it stands for (doors: the 08 creation's static id). */
  statik: StaticObject | null;
  state: number | null;
  /** Every state seen, with when (ms, performance.now()). */
  history: { state: number; at: number }[];
}

export interface WorldObjectsOptions {
  decodeBC?: (f: 1 | 2 | 3, d: Uint8Array, w: number, h: number) => Uint8Array;
  /** Statics drawn within this distance of the eye (doors are skinned models: keep the count bounded). */
  drawRadius?: number;
}

/**
 * Static doors (closed) near the eye, and the server's object views, as Stage 3 characters (.moa models with their
 * gob clips); the door gate for nav; door use through the static interaction RPC.
 */
/**
 * The GPU-free half: statics by sector and server id, the server's object views and their states, door lookups and
 * the nav gate. WorldObjects adds the drawing.
 */
export class ObjectIndex {
  /** Every loaded static; by server id (mxoId), which can name several statics of a sector (see WORLDOBJ.md). */
  readonly statics: StaticObject[] = [];
  private readonly doorsByFloor = new Map<number, StaticObject[]>();
  readonly byId = new Map<number, StaticObject[]>();
  protected bySector = new Map<number, StaticObject[]>();
  readonly views = new Map<number, ObjectView>();
  log: (s: string) => void = () => {};
  readonly stats = { sectors: 0, statics: 0, doors: 0, drawn: 0, views: 0, gateBlocks: 0, gatePasses: 0 };
  /** Bumped whenever `statics` changes (what's derived from it is made again). */
  protected staticsGen = 0;

  hasSector(index: number) { return this.bySector.has(index); }

  addStatics(sector: number, list: StaticObject[]): void {
    this.staticsGen++;
    this.bySector.set(sector, list);
    for (const o of list) {
      this.statics.push(o);
      if (o.door) {
        const floor = Math.floor(o.pos[1] / 400);
        const doors = this.doorsByFloor.get(floor);
        if (doors) doors.push(o); else this.doorsByFloor.set(floor, [o]);
      }
      const l = this.byId.get(o.mxoId);
      if (l) l.push(o); else this.byId.set(o.mxoId, [o]);
      if (o.door) this.stats.doors++;
    }
    this.stats.sectors++; this.stats.statics = this.statics.length;
    // Views that came before their sector's statics (a booth's view arrives with the spawn): match them now.
    for (const v of this.views.values()) if (!v.statik) v.statik = this.matchStatic(v.entity);
  }

  /** Forget everything (a world change: the next world's statics come in through addStatics). */
  resetIndex(): void {
    this.staticsGen++;
    this.statics.length = 0;
    this.doorsByFloor.clear();
    this.byId.clear(); this.bySector.clear(); this.views.clear(); this.createdStatic.clear();
    this.past.length = 0;
    Object.assign(this.stats, { sectors: 0, statics: 0, doors: 0, drawn: 0, views: 0, gateBlocks: 0, gatePasses: 0 });
  }

  /** A sector's statics from its records (once): WorldObjects.addSector, and the render worker's page-side index. */
  protected async readSector(store: AssetStore, s: SectorInfo, reader: (rid: number) => Promise<Uint8Array>): Promise<number> {
    if (this.bySector.has(s.index)) return 0;
    const mark: StaticObject[] = [];
    this.bySector.set(s.index, mark);
    const read = async (rid: number) => (rid && store.has(rid) ? reader(rid) : null);
    // docs/PERF.md "Hosted load": the three asked for together, not one after another
    const [sidgP, sidP, sidiP] = [read(s.sidg), read(s.sid), read(s.sidi)];
    sidP.catch(() => {}); sidiP.catch(() => {});
    // [s8social vendors] the designer statics (.sidgo) too: the merchant NPCs stand there. A bad .sidgo costs only them.
    const sidg = await sidgP.catch(() => null);
    let list: StaticObject[];
    try { list = sectorStatics(s, await sidP, await sidiP, sidg); } catch (e) {
      if (!sidg) throw e;
      this.log(`objects: sector ${s.index} .sidgo unreadable (${(e as Error).message}); without its designer statics`);
      list = sectorStatics(s, await read(s.sid), await read(s.sidi));
    }
    // reset() while reading (a world change): these are the old world's statics, not the next one's.
    if (this.bySector.get(s.index) !== mark) return 0;
    this.addStatics(s.index, list);
    return list.length;
  }

  /** docs/PERF.md "Hosted load": a sector's statics already read (from its nav pack, src/world/sector-nav-pack.ts). */
  addSectorStatics(s: SectorInfo, list: StaticObject[]): number {
    if (this.bySector.has(s.index)) return 0;
    this.bySector.set(s.index, []);
    this.addStatics(s.index, list);
    return list.length;
  }

  /**
   * Usable statics near a point (world x, z; feet height), nearest first: doors, hardline booths and elevator panels
   * (src/net/session.ts BOOTH_GOID / PANEL_GOID). One per server id.
   */
  usableNear(x: number, feet: number, z: number, radius = 250, height = 250): { o: StaticObject; kind: 'door' | 'booth' | 'panel'; d: number }[] {
    const out: { o: StaticObject; kind: 'door' | 'booth' | 'panel'; d: number }[] = [];
    const seen = new Set<number>();
    for (const o of this.statics) {
      const kind = o.door ? 'door' : o.goid === BOOTH_GOID ? 'booth' : o.goid === PANEL_GOID ? 'panel' : null;
      if (!kind || seen.has(o.mxoId) || Math.abs(o.pos[1] - feet) > height) continue;
      const d = Math.hypot(o.pos[0] - x, o.pos[2] - z);
      if (d <= radius) { out.push({ o, kind, d }); seen.add(o.mxoId); }
    }
    return out.sort((a, b) => a.d - b.d);
  }

  /**
   * [missions] A mission building's elevator doors (goids 417 / 419, MissionSites.ElevatorDoor1/2) near a point, nearest
   * first; with `feet`, only those on that storey. Using one (80 c8 <door> 03 00) is how a player rides to a generated
   * mission floor and back down (MissionStaging.OnElevator): the street door goes up, the mission floor's door down.
   */
  elevatorDoorsNear(x: number, z: number, radius = 3000, feet?: number): { o: StaticObject; d: number }[] {
    const out: { o: StaticObject; d: number }[] = [];
    const seen = new Set<number>();
    for (const o of this.statics) {
      if ((o.goid !== 417 && o.goid !== 419) || seen.has(o.mxoId)) continue;
      if (feet !== undefined && Math.abs(o.pos[1] - feet) > 200) continue;
      const d = Math.hypot(o.pos[0] - x, o.pos[2] - z);
      if (d <= radius) { out.push({ o, d }); seen.add(o.mxoId); }
    }
    return out.sort((a, b) => a.d - b.d);
  }

  /** Each sector's elevator floors from <world>.cooked_cod (src/formats/codf.ts), in TransportSpace order. */
  readonly transport = new Map<number, TransportSpace[]>();
  setTransportSpaces(sector: number, spaces: TransportSpace[]) { this.transport.set(sector, spaces); }

  /** A sector's elevator panels, one per static id, by static id (the k-th is TransportSpace k). */
  private sectorPanels(sector: number): StaticObject[] {
    const seen = new Set<number>();
    const out: StaticObject[] = [];
    for (const o of this.bySector.get(sector) ?? []) if (o.goid === PANEL_GOID && !seen.has(o.staticId)) { seen.add(o.staticId); out.push(o); }
    return out.sort((a, b) => a.staticId - b.staticId);
  }

  /**
   * A panel's floor and its shaft: from the cooked_cod (the k-th panel of a sector by static id is TransportSpace k;
   * its group is the shaft, its TSSI the floor, button = TSSI + 1, TSPI the region 81 3f sends: hds Elevators.cs).
   * Without cooked data (or when the counts disagree): the panels standing above each other, bottom first.
   */
  elevatorShaft(panel: StaticObject, tolerance = 40): { panel: StaticObject; button: number; region: number | null }[] {
    const panels = this.sectorPanels(panel.sector);
    const spaces = this.transport.get(panel.sector);
    if (spaces && spaces.length === panels.length) {
      const k = panels.findIndex((p) => p.staticId === panel.staticId);
      const me = spaces[k];
      if (me) {
        return panels.map((p, i) => ({ p, s: spaces[i] })).filter((x) => x.s.group === me.group)
          .sort((a, b) => a.s.floor - b.s.floor).map((x) => ({ panel: x.p, button: x.s.floor + 1, region: x.s.region }));
      }
    }
    return panels.filter((o) => Math.abs(o.pos[0] - panel.pos[0]) <= tolerance && Math.abs(o.pos[2] - panel.pos[2]) <= tolerance)
      .sort((a, b) => a.pos[1] - b.pos[1]).map((p, i) => ({ panel: p, button: i + 1, region: null }));
  }

  /** Doors near a point (world x, z; feet height), nearest first. */
  doorsNear(x: number, feet: number, z: number, radius = 300, height = 250): StaticObject[] {
    const out: StaticObject[] = [];
    for (const o of this.statics) {
      if (!o.door || Math.abs(o.pos[1] - feet) > height) continue;
      if (Math.hypot(o.pos[0] - x, o.pos[2] - z) <= radius) out.push(o);
    }
    return out.sort((a, b) => Math.hypot(a.pos[0] - x, a.pos[2] - z) - Math.hypot(b.pos[0] - x, b.pos[2] - z));
  }

  /**
   * The live view of a static (a door the server opened), if any. Matched by server id too: a door between a prefab
   * and an interior (or between two interior placements) is stored once per side with the same mxoId, and the server
   * spawns one view for it.
   */
  viewOf(o: StaticObject): ObjectView | undefined {
    for (const v of this.views.values()) if (v.statik === o) return v;
    for (const v of this.views.values()) if (v.statik && v.statik.mxoId === o.mxoId) return v;
    return undefined;
  }

  /** Views the server deleted (newest last, at most 20), with their state history, for checks. */
  readonly past: ObjectView[] = [];

  doorState(o: StaticObject): number | null { return this.viewOf(o)?.state ?? null; }

  /** Doors can lie within one nav polygon. Check their closed leaf, including rotated prefabs. */
  doorClearance = (from: V3, dx: number, dz: number, radius = 0): number => {
    const length = Math.hypot(dx, dz);
    let closest = 1;
    const floor = from[1] - 95;
    for (let i = Math.floor((floor - 150) / 400); i <= Math.floor((floor + 150) / 400); i++) {
      for (const door of this.doorsByFloor.get(i) ?? []) {
        const x = door.pos[0] - from[0], z = door.pos[2] - from[2];
        if (Math.abs(door.pos[1] - floor) > 150 || Math.abs(x) > length + 100 + radius || Math.abs(z) > length + 100 + radius) continue;
        const nx = Math.sin(door.yaw), nz = Math.cos(door.yaw);
        const dot = dx * nx + dz * nz;
        if (Math.abs(dot) < .001) continue;
        const gap = x * nx + z * nz;
        if (gap * dot <= 0) continue; // can always back away when a door shuts on us
        const t = Math.max(0, (Math.abs(gap) - radius) / Math.abs(dot));
        if (t >= closest || Math.abs((x - dx * t) * nz - (z - dz * t) * nx) > 100) continue;
        if (!PASSABLE.has(this.doorState(door) ?? -1)) closest = t;
      }
    }
    return length * closest;
  };

  /** Creations this client parsed (the 08 form names the static): call with each ingest's events. */
  noteCreations(events: readonly { type: string; view?: number; staticId?: number }[]): void {
    for (const ev of events) {
      if (ev.type !== 'create' || ev.staticId === undefined || ev.view === undefined) continue;
      this.createdStatic.set(ev.view, ev.staticId);
      // The static id the creation names beats the position match onEntity made without it.
      const v = this.views.get(ev.view);
      if (v) v.statik = this.resolve(ev.staticId, v.entity) ?? v.statik;
    }
  }
  protected createdStatic = new Map<number, number>();

  /** Of the statics a server id names, the one of the view's goid nearest the view. */
  private resolve(mxoId: number, e: Entity): StaticObject | null {
    const l = this.byId.get(mxoId);
    if (!l?.length) return null;
    const pos = e.pos ?? attrPosition(e.attrs.Position);
    const score = (o: StaticObject) => (o.goid === e.goid ? 0 : 1e6) + (pos ? Math.hypot(o.pos[0] - pos[0], o.pos[2] - pos[2]) : 0);
    return [...l].sort((a, b) => score(a) - score(b))[0];
  }

  /** The static a server view stands for: the 08 creation's static id, else the static at the same place. */
  private matchStatic(e: Entity): StaticObject | null {
    const pos = e.pos ?? attrPosition(e.attrs.Position);
    const sid = this.createdStatic.get(e.view);
    let statik = sid !== undefined ? this.resolve(sid, e) : null;
    // Without a static id: the static at the same place (x, z within 20; the server's door stands at its CSV
    // position, 145 above the record's floor-level origin), the same goid first, else another door for a door.
    if (!statik && pos) {
      const isDoor = DOOR_CLASSES.has(objectClass(e.goid)?.id ?? -1);
      let best = Infinity;
      for (const o of this.statics) {
        if (Math.abs(o.pos[1] - pos[1]) > 300 || !(o.goid === e.goid || (isDoor && o.door))) continue;
        // Height counts too: doors of one stairwell stand on top of each other (Slums 0x3930019d / 0x39300162).
        const d = Math.hypot(o.pos[0] - pos[0], o.pos[2] - pos[2]) + Math.abs(o.pos[1] + DOOR_ABOVE_RECORD - pos[1]) * 0.1 + (o.goid === e.goid ? 0 : 1);
        if (d < 20 && d < best) { best = d; statik = o; }
      }
    }
    return statik;
  }

  /**
   * The nav gate (NavWorld.gate): a crossing between outdoors and an interior, or between two interior meshes, is
   * shut where a door stands (within 120 units, same floor) unless the server has that door open.
   */
  gate = (x: number, feet: number, z: number, _from: NavHit, _to: NavHit): boolean => {
    const d = this.doorsNear(x, feet, z, 120, 150)[0];
    if (!d) return false;
    const st = this.doorState(d);
    const shut = st == null || !PASSABLE.has(st);
    if (shut) this.stats.gateBlocks++; else this.stats.gatePasses++;
    return shut;
  };

  /** The server's object views: call from the entity store's listener. */
  onEntity(what: 'add' | 'update' | 'remove', e: Entity): void {
    if (e.kind !== 'object') return;
    if (what === 'remove') {
      const v = this.views.get(e.view);
      if (v) this.log(`object view ${e.view} (goid ${e.goid}${v.statik ? ', static 0x' + v.statik.mxoId.toString(16) : ''}) deleted, last state ${doorStateName(v.state)}`);
      this.views.delete(e.view);
      if (v) { this.past.push(v); if (this.past.length > 20) this.past.shift(); }
      this.stats.views = this.views.size;
      return;
    }
    let v = this.views.get(e.view);
    if (!v) {
      v = { entity: e, statik: this.matchStatic(e), state: null, history: [] };
      this.views.set(e.view, v);
      this.stats.views = this.views.size;
    }
    const cs = e.attrs.CurrentState;
    const state = cs && cs.length >= 4 ? (cs[0] | (cs[1] << 8) | (cs[2] << 16) | (cs[3] << 24)) >>> 0 : null;
    if (state !== null && state !== v.state) {
      v.state = state;
      v.history.push({ state, at: performance.now() });
      this.log(`object view ${e.view} goid ${e.goid}${v.statik ? ' (static 0x' + v.statik.mxoId.toString(16) + ')' : ''}: state ${doorStateName(state)}`);
    }
  }

}

/** What the objects layer drew for a static (WorldObjects.info's drawing half; docs/RENDER-WORKER.md: the worker's report). */
export interface ObjectDrawn { drawn: boolean; model: string | null; failed: string | null; playing: number | null; clip: string | null; clipTime: number | null; clips: string[] }

/** Per-object state for checks (WorldObjects.info). */
export interface ObjectInfo {
  mxoId: string; key: string; goid: number; source: StaticObject['source']; pos: number[]; yaw: number;
  view: number | null; state: string; history: string[];
  drawn: boolean; model: string | null; failed: string | null; playing: string | null; clip: string | null; clipTime: number | null; clips: string[];
}

/** WorldObjects.info from the index's half and the drawing's half. */
export function objectInfo(index: ObjectIndex, o: StaticObject, d: ObjectDrawn | undefined): ObjectInfo {
  const v = index.viewOf(o);
  return {
    mxoId: '0x' + o.mxoId.toString(16), key: o.key, goid: o.goid, source: o.source, pos: o.pos.map((x) => +x.toFixed(1)), yaw: +o.yaw.toFixed(3),
    view: v?.entity.view ?? null, state: doorStateName(v?.state), history: v?.history.map((h) => doorStateName(h.state)) ?? [],
    drawn: !!d?.drawn, model: d?.model ?? null, failed: d?.failed ?? null, playing: d ? doorStateName(d.playing) : null,
    clip: d?.clip ?? null, clipTime: d?.clipTime ?? null, clips: d?.clips ?? [],
  };
}

/**
 * The objects layer as the page uses it: `WorldObjects` (drawn on the page) or, with the render worker,
 * `ObjectsRemote` (src/world/objects-remote.ts: the same index on the page, drawn in the worker).
 */
export interface WorldObjectsApi extends ObjectIndex {
  catalog: ObjectCatalog | null;
  readonly failures: Map<string, string>;
  readonly onReset: Set<() => void>;
  addSector(s: SectorInfo, reader?: (rid: number) => Promise<Uint8Array>): Promise<number>;
  update(dt: number, eye: readonly number[]): void;
  info(o: StaticObject): ObjectInfo;
  clear(): void;
  reset(): void;
}

export class WorldObjects extends ObjectIndex implements Drawable, WorldObjectsApi {
  readonly order = 11;
  readonly renderer: CharacterRenderer;
  readonly lib: CharacterLibrary;
  catalog: ObjectCatalog | null = null;
  private shown = new Map<string, Shown>();
  private models = new Map<number, Promise<{ model: CharacterModel; clips: DoorClips }>>();
  readonly failures = new Map<string, string>();
  drawRadius: number;

  constructor(device: GPUDevice, format: GPUTextureFormat, readonly store: AssetStore, o: WorldObjectsOptions = {}) {
    super();
    this.lib = new CharacterLibrary(store);
    this.renderer = new CharacterRenderer(device, format, { depthFormat: 'depth32float', depthCompare: 'greater', decodeBC: o.decodeBC, cullBackFaces: false });
    this.drawRadius = o.drawRadius ?? 4000;
    ObjectCatalog.open(store).then((c) => { this.catalog = c; }, (e) => this.log(`objects: no gameobjects.gob (${(e as Error).message}); objects stay undrawn`));
  }

  /** Reads a sector's statics (once). `reader`: where the sector's records come from (play.ts passes reads it has already started). */
  addSector(s: SectorInfo, reader: (rid: number) => Promise<Uint8Array> = (rid) => this.store.read(rid)): Promise<number> {
    return this.readSector(this.store, s, reader);
  }

  private async loadModel(goid: number): Promise<{ model: CharacterModel; clips: DoorClips }> {
    let p = this.models.get(goid);
    if (!p) {
      p = (async () => {
        const look = await this.catalog!.look(goid);
        if (!look?.model) throw new Error(`goid ${goid}: no model in the gob`);
        if (!this.store.has(look.model)) throw new Error(`goid ${goid}: model ${look.model.toString(16)} not in the install`);
        const model = await this.lib.loadMoa(look.model);
        if (!model.pieces.length) throw new Error(`goid ${goid}: model has no pieces`);
        // Doors: AnimationID0 closing, AnimationID1 opening (goid 645 and the doors checked by tools/probe-gob-object.ts).
        const clip = async (rid: number, name: string) => (rid && this.store.has(rid) ? bindClip(name, parseAna(await this.store.read(rid)), model.rig) : undefined);
        const [closing, opening] = await Promise.all([clip(look.anims[0], 'closing').catch(() => undefined), clip(look.anims[1], 'opening').catch(() => undefined)]);
        return { model, clips: { opening, closing } };
      })();
      this.models.set(goid, p);
    }
    return p;
  }

  private show(key: string, goid: number, pos: V3, yaw: number): Shown {
    let s = this.shown.get(key);
    if (s) {
      // docs/PERF.md "HUD round 3": statics never move; a view's door only when the server moves it
      const c = s.character;
      if (c && (c.yaw !== yaw || c.position[0] !== pos[0] || c.position[1] !== pos[1] || c.position[2] !== pos[2])) c.setTransform({ position: pos, yaw });
      return s;
    }
    s = { key };
    this.shown.set(key, s);
    const it = s;
    it.loading = this.loadModel(goid).then(({ model, clips }) => {
      if (this.shown.get(key) !== it) return;
      const c = new Character(model, { position: pos, yaw });
      // Door models are centred on their origin (goid 6954: y -145..145); the record origin is on the floor, and the
      // server stands the door 145 higher (DOOR_ABOVE_RECORD): standing the model on the floor puts it there.
      c.standOnGround = true;
      it.character = c; it.clips = clips;
      this.renderer.add(c);
    }, (e) => { it.failed = (e as Error).message; this.failures.set(key, it.failed); });
    return s;
  }

  private hide(key: string) {
    const s = this.shown.get(key);
    if (!s) return;
    if (s.character) this.renderer.remove(s.character);
    this.shown.delete(key);
  }

  /** Once per frame: which objects are drawn, door animations from their state, pose updates. */
  /** docs/PERF.md: the last plan (what to draw), redone when the eye moves, the statics or views change, or every 100 ms. */
  private plan = { at: -Infinity, eye: [Infinity, 0, 0] as number[], n: -1 };
  private liveIds = new Set<number>();

  /**
   * docs/PERF.md "HUD round 3": the statics this draws (doors and booths), their keys and plan entries, made once per
   * set of statics; and the plan's map, reused. Re-planned 10 times a second, the old plan made a key string, an entry
   * object and a Math.hypot call for every drawn static in reach each time (a third of all the page's allocations,
   * standing at Mara).
   */
  private drawable: DrawableStatic[] = [];
  private drawableFor = -1;
  private passed = new Uint8Array(0);
  private want = new Map<string, PlanEntry>();

  private drawables() {
    if (this.drawableFor === this.staticsGen) return this.drawable;
    this.drawableFor = this.staticsGen;
    this.drawable = drawableStatics(this.statics);
    this.passed = new Uint8Array(this.drawable.length);
    this.grid = new StaticGrid(this.drawable);
    this.touched.length = 0;
    return this.drawable;
  }
  /** docs/PERF.md frame round 9: the drawables by cell, and the plan's candidates and last passes (scratch). */
  private grid: StaticGrid | null = null;
  private candidates: number[] = [];
  private touched: number[] = [];
  /** docs/PERF.md frame round 9: false scans every drawable static each plan, as before (a test switch for A/B). */
  useGrid = true;

  update(dt: number, eye: readonly number[]): void {
    if (!this.catalog) return;
    const now = performance.now(), n = this.statics.length * 4096 + this.views.size;
    const mx = eye[0] - this.plan.eye[0], mz = eye[2] - this.plan.eye[2];
    if (mx * mx + mz * mz < 50 * 50 && n === this.plan.n && now - this.plan.at < 100) { this.renderer.update(dt); return; }
    this.plan.at = now; this.plan.eye[0] = eye[0]; this.plan.eye[1] = eye[1]; this.plan.eye[2] = eye[2]; this.plan.n = n;
    const want = this.want;
    want.clear();
    const r2 = this.drawRadius * this.drawRadius;
    const near = (p: V3) => { const dx = p[0] - eye[0], dz = p[2] - eye[2]; return dx * dx + dz * dz < r2; };
    // Server ids with a live view: every static of that id gives way to the view (a door stored once per side).
    const live = this.liveIds;
    live.clear();
    for (const v of this.views.values()) {
      const e = v.entity;
      const pos = v.statik?.pos ?? (e.pos ? [e.pos[0], e.pos[1], e.pos[2]] as V3 : null);
      if (!pos || !near(pos)) continue;
      if (v.statik) live.add(v.statik.mxoId);
      // A door the server opened is drawn where its static is (the server sends the CSV pose; see WORLDOBJ.md).
      const yaw = v.statik?.yaw ?? (e.attrs.Orientation?.length === 16 ? yawOf(quatOf(e.attrs.Orientation)) : 0);
      want.set(v.statik ? 's' + v.statik.key : 'v' + e.view, { goid: e.goid, pos, yaw, state: v.state });
    }
    // Closed doors and hardline booths from the statics; of the statics one server id names at one spot, the first only.
    const list = this.drawables();
    if (this.useGrid && this.grid) pickStaticsIn(list, this.grid.query(eye[0], eye[2], this.drawRadius, this.candidates), this.passed, this.touched, live, near, want);
    else { pickStatics(list, this.passed, live, near, want); this.touched.length = 0; for (let i = 0; i < list.length; i++) if (this.passed[i]) this.touched.push(i); }
    for (const key of this.shown.keys()) if (!want.has(key)) this.hide(key);
    let drawn = 0;
    for (const [key, w] of want) {
      const s = this.show(key, w.goid, w.pos, w.yaw);
      const c = s.character;
      if (!c) continue;
      drawn++;
      if (s.playing !== w.state) {
        s.playing = w.state;
        const clip = w.state != null && PASSABLE.has(w.state) ? s.clips?.opening : w.state === DOOR_STATE.closing ? s.clips?.closing : undefined;
        if (clip) c.player.play(clip, { loop: false, restart: true, fade: 0 });
        else if (w.state === DOOR_STATE.closed && s.clips?.closing) {
          // closed after closing: hold the closing clip's last frame (it is already there if it played)
          c.player.play(s.clips.closing, { loop: false, restart: false, fade: 0 });
        } else if (w.state == null) {
          // No live view (never opened, or the server deleted it after closing): the bind pose, which is shut.
          c.player.stop();
        }
      }
    }
    this.stats.drawn = drawn;
    this.renderer.update(dt);
  }

  /** [render] motion vectors (a swinging door moves; TAA) and sun shadows, as Avatars forwards them. */
  drawMotion(ctx: MotionContext): void { this.renderer.drawMotion(ctx); }
  drawShadow(ctx: ShadowContext): void { this.renderer.drawShadow(ctx); }

  draw(f: FrameContext): void {
    const r = this.renderer.draw(f.pass, f.viewProj, f.eye);
    f.stats.drawCalls += r.drawCalls; f.stats.triangles += r.triangles;
  }

  /** Per-object state for checks. */
  info(o: StaticObject): ObjectInfo { return objectInfo(this, o, this.drawnState('s' + o.key)); }

  /** What is drawn for a shown key ('s' + static key, or 'v' + view). */
  private drawnState(key: string): ObjectDrawn | undefined {
    const s = this.shown.get(key);
    if (!s) return undefined;
    return {
      drawn: !!s.character, model: s.character?.model.name ?? null, failed: s.failed ?? null, playing: s.playing ?? null,
      clip: s.character?.player.current?.name ?? null, clipTime: s.character ? +s.character.player.currentTime.toFixed(3) : null,
      clips: s.clips ? Object.keys(s.clips).filter((k) => (s.clips as any)[k]) : [],
    };
  }

  /** docs/RENDER-WORKER.md: what is drawn for every shown static (the render worker's report to the page's index). */
  drawnStates(): [string, ObjectDrawn][] {
    const out: [string, ObjectDrawn][] = [];
    for (const k of this.shown.keys()) if (k[0] === 's') out.push([k.slice(1), this.drawnState(k)!]);
    return out;
  }

  clear(): void {
    for (const k of [...this.shown.keys()]) this.hide(k);
    this.views.clear();
  }

  /** [world8 props] Called at the end of reset(): layers drawn from these statics release theirs (src/world/props.ts). */
  readonly onReset = new Set<() => void>();

  /** A world change: nothing drawn, no statics, views or elevator data left (model and clip caches stay). */
  reset(): void {
    this.clear();
    this.resetIndex();
    this.transport.clear();
    this.renderer.update(0);
    this.renderer.pruneTextures();
    for (const f of this.onReset) f(); // [world8 props]
  }
}

/** An Orientation attribute (16 bytes: f32 x, y, z, w). */
export function quatOf(b: Uint8Array): Quat {
  const dv = new DataView(b.buffer, b.byteOffset, 16);
  return [dv.getFloat32(0, true), dv.getFloat32(4, true), dv.getFloat32(8, true), dv.getFloat32(12, true)];
}
