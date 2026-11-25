import { Reader, cString } from './bin';

/**
 * `resource/fx/fx_packed.fxb` (rezmap rid 0x22000026, in fx.pkb): every client effect in one file.
 *
 * Evidence:
 * - client.dll 0x622ebd40 (libltfx iltfx_mgr.cpp) reads the sections in the order below;
 *   0x622ebf00 looks an id up and logs "Requested effect (0x%08X) data not found in packed FX file."
 * - Key type ids come from the factory singletons' static data: each `FX_<Type>_Factory` object
 *   (vtable, u32 type id) at 0x62991944..0x62991cd4, e.g. Sound = 9, confirmed by the Sound object's
 *   constructor (0x622f4890 writes 9) and its loader (0x622f49c0 checks key version 2, copies 19 pairs).
 * - Per-type property counts are the `rep movsd` counts in each FX class loader (vtable slot 3), and
 *   for the rest the largest count that parses for every key of that type in the install.
 * - The install has 3,585 effects; all 2,356 ids of the client's `ltfxmap` Python module are keys of
 *   this file's index (the server's 0x28xxxxxx FX ids are these keys; they are not rezmap rids).
 *
 * File layout (all little-endian):
 * ```
 * 0x000  128 x {u32 byteOffset into index, u32 count}   bucket = id & 0x7f
 * 0x400  u32 indexBytes (= 8 * N)
 * 0x404  N x {u32 effect id, u32 offset into data}
 *        u32 dataBytes, data (effect records, back to back)
 *        u8  hasNames (1)
 *        128 x {u16 first, u16 count} name buckets (bucket key is a hash of the name, not decoded)
 *        u32 M, M x {u32 string offset, u32 effect id}
 *        u32 stringBytes, NUL-terminated strings "library.fxl | effect name"
 * ```
 * Effect record (verified for all 3,585: version 2, `size + 42` = record length):
 * ```
 * 0x00 u16 version 2           0x02 u16 size (= 10 + 12*nEvents + keyDataBytes + 6*nLinks)
 * 0x04 u16 nEvents             0x06 u16 nLinks
 * 0x08 u32 flags (0x00120000 in 99%)   0x0c u32 keyDataBytes
 * 0x10 f32 (500 in 98%, unknown: cull radius?)   0x14 i32, 0x18 i32 (usually -1, unknown)
 * 0x1c u32 (0 or 2)            0x20 f32[3] (100,200,100 in 93%: bounding extents?)
 * 0x2c f32 duration in seconds (>= every event time: verified)      0x30 u32 0
 * 0x34 nEvents x {u16 kind (1 start, 2 end), u16 offset, u16 key type, u16 key index (1-based), f32 time s}
 *      events are sorted by time; a start event's offset is its key block's offset in key data
 *      keyDataBytes of key blocks, then nLinks x {u16 key a, u16 key b, u16 0} (meaning inferred: a is
 *      driven by / attached to b, e.g. an Auto_Move key moving a Sprite key)
 * ```
 * Key block (extends to the next block's offset, or the end of key data):
 * ```
 * 0x00 u16 per-type version (Sound 2, checked by the client; every other type 1)
 * 0x02 u16 size (= block length - 6; PSys: block length - 14)     0x04 u16 0xffff
 * 0x06 f32 start / duration    0x0a f32 length / duration
 * 0x0e N x {u16 kind, u16 offset}  then the value blob; property i = blob[offset_i, offset_i+1)
 *      kind 1 constant (raw bytes), 2 step keys, 3 linear keys: u16 n, n x {f32 t (0..1 of the key), value}
 *      kind 4: another curve (client evaluator 0x622ff6b0), layout not decoded
 * ```
 */

/** Key ("FX") type ids, verified from the client's factory singletons. */
export const FX_KEY_TYPES: Record<number, string> = {
  1: 'PSys', 2: 'Sprite', 3: 'PolyTrail', 4: 'Model_Rigid', 5: 'Model_Skel', 6: 'FX_Spawner', 7: 'Rigid_Sphere',
  8: 'Auto_Move', 9: 'Sound', 10: 'Model_Effector', 11: 'Anim_Sprite', 12: 'Light_Cone', 13: 'Lightning_Arc',
  14: 'Light_Glare', 15: 'Light_Flash', 16: 'Light_Reflector', 17: 'Camera_Shake', 18: 'Text', 19: 'Screen_FX',
  20: 'Massive_Sprite',
};

/**
 * Number of {kind, offset} property pairs per key type. Verified in client loaders (`rep movsd` count) for
 * PSys 14, Sprite 13, PolyTrail 13, Model_Rigid 10, Model_Skel 8, Rigid_Sphere 12, Sound 19, Anim_Sprite 12,
 * Light_Cone 11, Lightning_Arc 14, Light_Glare 12, Massive_Sprite 13; the others are the largest count that
 * parses for every key of the type in the install (inferred).
 */
export const FX_PROP_COUNTS: Record<number, number> = {
  1: 14, 2: 13, 3: 13, 4: 10, 5: 8, 6: 4, 7: 12, 8: 2, 9: 19, 10: 1, 11: 12, 12: 11, 13: 14, 14: 12, 15: 3, 16: 3,
  17: 5, 18: 4, 19: 4, 20: 13,
};

export const FX_PACKED_RID = 0x22000026;
const BUCKETS = 128;
const RECORD_HEADER = 0x34;
const EVENT_SIZE = 12;
const LINK_SIZE = 6;

export interface FxPack {
  /** effect id -> byte range of its record inside the file. */
  records: Map<number, { offset: number; size: number }>;
  /** effect id -> "library.fxl | name" (from the trailing name section). */
  names: Map<number, string>;
  /** File offset of the data blob that index offsets are relative to. */
  dataOffset: number;
  dataBytes: number;
}

/** Parse the index and the name table. Records stay in `bytes` and are decoded on demand. */
export function parseFxPack(bytes: Uint8Array): FxPack {
  const r = new Reader(bytes);
  const buckets: [number, number][] = [];
  for (let i = 0; i < BUCKETS; i++) buckets.push([r.u32(), r.u32()]);
  const indexBytes = r.u32();
  if (indexBytes % 8) throw new Error('fxb: index size is not a multiple of 8');
  const indexAt = r.pos;
  const n = indexBytes / 8;
  const ids: number[] = [], offs: number[] = [];
  let total = 0;
  for (let b = 0; b < BUCKETS; b++) {
    const [o, c] = buckets[b];
    if (o !== total * 8) throw new Error(`fxb: bucket ${b} does not follow the previous one`);
    for (let k = 0; k < c; k++) {
      const e = new Reader(bytes, indexAt + o + k * 8);
      const id = e.u32() >>> 0;
      if ((id & 0x7f) !== b) throw new Error(`fxb: id ${id.toString(16)} is in bucket ${b}`);
      ids.push(id); offs.push(e.u32());
    }
    total += c;
  }
  if (total !== n) throw new Error('fxb: bucket counts disagree with the index size');
  r.pos = indexAt + indexBytes;
  const dataBytes = r.u32();
  const dataOffset = r.pos;
  if (dataOffset + dataBytes > bytes.length) throw new Error('fxb: data blob is truncated');
  const records = new Map<number, { offset: number; size: number }>();
  for (let i = 0; i < n; i++) {
    if (offs[i] + 4 > dataBytes) throw new Error(`fxb: record ${ids[i].toString(16)} is outside the data blob`);
    const size = new Reader(bytes, dataOffset + offs[i] + 2).u16() + 42;
    if (offs[i] + size > dataBytes) throw new Error(`fxb: record ${ids[i].toString(16)} overruns the data blob`);
    records.set(ids[i], { offset: dataOffset + offs[i], size });
  }
  const names = new Map<number, string>();
  r.pos = dataOffset + dataBytes;
  if (r.remaining >= 1 && r.u8() === 1) {
    r.skip(BUCKETS * 4);
    const m = r.u32();
    const pairs: [number, number][] = [];
    for (let i = 0; i < m; i++) pairs.push([r.u32(), r.u32() >>> 0]);
    const strBytes = r.u32();
    const strAt = r.pos;
    r.need(strBytes);
    for (const [o, id] of pairs) {
      if (o < strBytes) names.set(id, cString(bytes.subarray(0, strAt + strBytes), strAt + o));
    }
  }
  return { records, names, dataOffset, dataBytes };
}

/** "fx_handcombat.fxl | fx_handcombat_Hit_HF" -> { library, name }. */
export function splitFxName(full: string): { library: string; name: string } {
  const i = full.indexOf(' | ');
  return i < 0 ? { library: '', name: full } : { library: full.slice(0, i), name: full.slice(i + 3) };
}

export function fxRecordBytes(pack: FxPack, bytes: Uint8Array, id: number): Uint8Array | undefined {
  const e = pack.records.get(id >>> 0);
  return e && bytes.subarray(e.offset, e.offset + e.size);
}

export interface FxEvent {
  /** 1 = key starts, 2 = key ends. */
  kind: number;
  /** For starts: offset of the key's block in key data. For ends: usually keyDataBytes (unused). */
  offset: number;
  type: number;
  key: number;
  /** Seconds from the start of the effect. */
  time: number;
}

export interface FxProp {
  /** 1 constant, 2 step keys, 3 linear keys, 4 other curve (raw). */
  kind: number;
  bytes: Uint8Array;
}

export interface FxKey {
  /** 1-based key index (events and links refer to it). */
  index: number;
  type: number;
  typeName: string;
  /** Seconds, from the start/end events. */
  start: number;
  end: number;
  /** Per-type block version (Sound 2, others 1). */
  version: number;
  /** Normalised start and length as stored in the block (time / effect duration). */
  startNorm: number;
  lengthNorm: number;
  props: FxProp[];
  /** The whole key block, header included. */
  raw: Uint8Array;
}

export interface FxEffect {
  id: number;
  name?: string;
  duration: number;
  flags: number;
  /** Header words 0x10..0x2b that are not decoded: f32, i32, i32, u32, f32[3]. */
  unknown: { f10: number; i14: number; i18: number; u1c: number; extents: [number, number, number] };
  events: FxEvent[];
  keys: FxKey[];
  links: { a: number; b: number; c: number }[];
}

export function parseFxRecord(rec: Uint8Array, id = 0, name?: string): FxEffect {
  const r = new Reader(rec);
  const version = r.u16();
  if (version !== 2) throw new Error(`fx ${id.toString(16)}: record version ${version}`);
  const size = r.u16();
  const nEvents = r.u16();
  const nLinks = r.u16();
  const flags = r.u32();
  const keyBytes = r.u32();
  const f10 = r.f32(), i14 = r.i32(), i18 = r.i32(), u1c = r.u32();
  const extents = r.f32s(3) as [number, number, number];
  const duration = r.f32();
  r.u32();
  if (size + 42 !== RECORD_HEADER + nEvents * EVENT_SIZE + keyBytes + nLinks * LINK_SIZE) {
    throw new Error(`fx ${id.toString(16)}: header sizes disagree`);
  }
  const events: FxEvent[] = [];
  for (let i = 0; i < nEvents; i++) {
    events.push({ kind: r.u16(), offset: r.u16(), type: r.u16(), key: r.u16(), time: r.f32() });
  }
  const keyData = r.bytesAt(keyBytes);
  const links: { a: number; b: number; c: number }[] = [];
  for (let i = 0; i < nLinks; i++) links.push({ a: r.u16(), b: r.u16(), c: r.u16() });

  const starts = events.filter((e) => e.kind === 1).sort((a, b) => a.offset - b.offset);
  const keys: FxKey[] = [];
  for (let i = 0; i < starts.length; i++) {
    const s = starts[i];
    const endAt = i + 1 < starts.length ? starts[i + 1].offset : keyBytes;
    if (s.offset + 14 > endAt) throw new Error(`fx ${id.toString(16)}: key ${s.key} block is too short`);
    const raw = keyData.subarray(s.offset, endAt);
    const end = events.find((e) => e.kind === 2 && e.key === s.key);
    keys.push(parseKey(raw, s, end ? end.time : duration, id));
  }
  keys.sort((a, b) => a.index - b.index);
  return { id, name, duration, flags, unknown: { f10, i14, i18, u1c, extents }, events, keys, links };
}

function parseKey(raw: Uint8Array, s: FxEvent, end: number, id: number): FxKey {
  const r = new Reader(raw);
  const version = r.u16();
  r.u16(); r.u16();
  const startNorm = r.f32();
  const lengthNorm = r.f32();
  const n = FX_PROP_COUNTS[s.type];
  const props: FxProp[] = [];
  if (n !== undefined) {
    const pairs: [number, number][] = [];
    for (let i = 0; i < n; i++) pairs.push([r.u16(), r.u16()]);
    const blob = raw.subarray(r.pos);
    for (let i = 0; i < n; i++) {
      const [kind, off] = pairs[i];
      const next = i + 1 < n ? pairs[i + 1][1] : blob.length;
      if (off > next || next > blob.length) throw new Error(`fx ${id.toString(16)}: key ${s.key} property ${i} is out of range`);
      props.push({ kind, bytes: blob.subarray(off, next) });
    }
  }
  return {
    index: s.key, type: s.type, typeName: FX_KEY_TYPES[s.type] ?? `type${s.type}`, start: s.time, end,
    version, startNorm, lengthNorm, props, raw,
  };
}

// ------------------------------------------------------------------ property values

function view(b: Uint8Array): DataView { return new DataView(b.buffer, b.byteOffset, b.byteLength); }

/** A constant u32 property (e.g. a rid), or undefined if the property is keyed or not 4 bytes. */
export function propU32(p: FxProp | undefined): number | undefined {
  return p && p.kind === 1 && p.bytes.length === 4 ? view(p.bytes).getUint32(0, true) : undefined;
}

/** A `u16 n, n x u32` list (sound variants, spawned effects). */
export function propIdList(p: FxProp | undefined): number[] {
  if (!p || p.kind !== 1 || p.bytes.length < 2) return [];
  const v = view(p.bytes);
  const n = v.getUint16(0, true);
  if (2 + 4 * n !== p.bytes.length) return [];
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(v.getUint32(2 + 4 * i, true));
  return out;
}

export interface FloatTrack {
  /** 1 constant, 2 step, 3 linear. */
  kind: number;
  keys: { t: number; v: number }[];
}

/** A float property: constant (kind 1) or keyed (kinds 2/3, `u16 n, n x {f32 t, f32 v}`). Kind 4 -> undefined. */
export function propFloat(p: FxProp | undefined): FloatTrack | undefined {
  if (!p) return undefined;
  const v = view(p.bytes);
  if (p.kind === 1 && p.bytes.length === 4) return { kind: 1, keys: [{ t: 0, v: v.getFloat32(0, true) }] };
  if ((p.kind === 2 || p.kind === 3) && p.bytes.length >= 2) {
    const n = v.getUint16(0, true);
    if (2 + 8 * n !== p.bytes.length) return undefined;
    const keys: { t: number; v: number }[] = [];
    for (let i = 0; i < n; i++) keys.push({ t: v.getFloat32(2 + 8 * i, true), v: v.getFloat32(6 + 8 * i, true) });
    return { kind: p.kind, keys };
  }
  return undefined;
}

/** Evaluate a float track at normalised key time t (0..1), like client 0x622ffa60. */
export function evalFloat(track: FloatTrack, t: number): number {
  const k = track.keys;
  if (!k.length) return 0;
  if (track.kind === 1 || k.length === 1 || t <= k[0].t) return k[0].v;
  for (let i = 0; i + 1 < k.length; i++) {
    if (t < k[i + 1].t) {
      if (track.kind === 2) return k[i].v;
      const span = k[i + 1].t - k[i].t;
      return span > 0 ? k[i].v + (k[i + 1].v - k[i].v) * ((t - k[i].t) / span) : k[i + 1].v;
    }
  }
  return k[k.length - 1].v;
}

// ------------------------------------------------------------------ references

export type FxRefKind = 'renderStyle' | 'texture' | 'mesh' | 'skelModel' | 'sound' | 'soundAlt' | 'effect';

/** A reference from a key property to a rezmap resource (or, for 'effect', to another fxb effect id). */
export interface FxRef {
  kind: FxRefKind;
  id: number;
  key: number;
  prop: number;
}

/**
 * rezmap record type class ((type >> 8) & 0xff) expected for each reference kind, from rezmap.ltb + .lta:
 * 0x01 .rsa, 0x02 .txa, 0x1e .prop, 0x1d .comp, 0x15 .wav.
 */
export const FX_REF_CLASS: Record<Exclude<FxRefKind, 'effect'>, number> = {
  renderStyle: 0x01, texture: 0x02, mesh: 0x1e, skelModel: 0x1d, sound: 0x15, soundAlt: 0x15,
};

/** Types whose p1 is a render style rid and p2..p5 are texture rids (p3..p5 used by Model_Rigid only). */
const RENDER_TYPES = new Set([1, 2, 3, 4, 5, 12, 13, 14, 20]);

/**
 * Reference slots, measured on the install (value classes in rezmap.ltb) and, for Sound, verified in the client:
 * - p1 render style (.rsa) and p2..p5 textures (.txa): PSys, Sprite, PolyTrail, Model_Rigid, Model_Skel,
 *   Light_Cone, Lightning_Arc, Light_Glare, Massive_Sprite; Anim_Sprite p1 (.rsa) and p9 frames
 *   (`u16 n, n x {u32 .txa rid, f32 frame time}`).
 * - Model_Rigid p6 mesh (.prop); Model_Skel p6 skeletal model (.comp).
 * - FX_Spawner p2: `u16 n, n x u32` other effect ids.
 * - Sound p1: `u16 n, n x u32 .wav rid`, one picked at random (client 0x622f4490); p2 the same, used instead
 *   when the owner has flag 1 and the list is non-empty.
 * Ids collide across namespaces (0x2200001e is both an .rsa rid and an effect id), so classify by slot.
 */
export function fxReferences(fx: FxEffect): FxRef[] {
  const out: FxRef[] = [];
  const add = (kind: FxRefKind, id: number | undefined, key: number, prop: number) => {
    if (id) out.push({ kind, id: id >>> 0, key, prop });
  };
  for (const k of fx.keys) {
    const p = k.props;
    if (!p.length) continue;
    if (RENDER_TYPES.has(k.type)) {
      add('renderStyle', propU32(p[1]), k.index, 1);
      for (let i = 2; i <= 5; i++) add('texture', propU32(p[i]), k.index, i);
    }
    switch (k.type) {
      case 4: add('mesh', propU32(p[6]), k.index, 6); break;
      case 5: add('skelModel', propU32(p[6]), k.index, 6); break;
      case 6: for (const id of propIdList(p[2])) add('effect', id, k.index, 2); break;
      case 9:
        for (const id of propIdList(p[1])) add('sound', id, k.index, 1);
        for (const id of propIdList(p[2])) add('soundAlt', id, k.index, 2);
        break;
      case 11: {
        add('renderStyle', propU32(p[1]), k.index, 1);
        const f = p[9];
        if (f && f.kind === 1 && f.bytes.length >= 2) {
          const v = view(f.bytes);
          const n = v.getUint16(0, true);
          if (2 + 8 * n === f.bytes.length) for (let i = 0; i < n; i++) add('texture', v.getUint32(2 + 8 * i, true), k.index, 9);
        }
        break;
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ Sound keys

/**
 * Sound key (type 9, 19 properties). Field roles from client 0x622f49c0 (load), 0x622f4490 (pick),
 * 0x622f4c00 (update); names marked "inferred" are from usage plus the value census.
 */
export interface FxSoundKey {
  /** p0: 1 or 3 = positioned in 3D (client sets a 3D flag and copies the position); 0/2 otherwise. */
  mode: number;
  /** p1: .wav rids, one picked at random per play. */
  sounds: number[];
  /** p2: alternate .wav list, used instead when the owner has flag 1 (inferred: local player) and it is non-empty. */
  altSounds: number[];
  /** p3: u8 (unknown flags). */
  p3: number;
  /** p4/p5: inner and outer radius in world units (cm); keyable. The client also uses their squares. */
  innerRadius?: FloatTrack;
  outerRadius?: FloatTrack;
  /** p6 (+ random in [p14, p15]) is applied after start through the sound manager; inferred: pitch. */
  pitch?: FloatTrack;
  /** p7 (+ random in [p16, p17]), clamped at 0, passed at creation; inferred: volume. */
  volume?: FloatTrack;
  /** p8: u32 passed in the create struct (byte, or word when > 255); unknown (priority?). */
  p8: number;
  /** p9: u16; > 0 sets create flag 8 (inferred: loop). */
  loop: boolean;
  /** p10: u32 milliseconds, divided by 1000 into the create struct (unknown: start offset or delay). */
  p10Ms: number;
  /** p11: u32 (unknown). */
  p11: number;
  /** p12: play probability: the client draws rand in [0,1] and plays only if it is <= p12. */
  chance?: FloatTrack;
  /** p13: replaces p6 for flag-1 owners when p2 is empty. */
  p13?: FloatTrack;
  pitchRandom: [number, number];
  volumeRandom: [number, number];
  /** p18: u8 passed to the sound manager's create call (unknown). */
  p18: number;
}

export function decodeSoundKey(k: FxKey): FxSoundKey | undefined {
  if (k.type !== 9 || k.props.length !== 19) return undefined;
  const p = k.props;
  const u = (i: number) => propU32(p[i]) ?? 0;
  const f = (i: number) => propFloat(p[i])?.keys[0]?.v ?? 0;
  const small = (i: number) => (p[i].bytes.length >= 2 ? view(p[i].bytes).getUint16(0, true) : p[i].bytes[0] ?? 0);
  return {
    mode: u(0), sounds: propIdList(p[1]), altSounds: propIdList(p[2]), p3: p[3].bytes[0] ?? 0,
    innerRadius: propFloat(p[4]), outerRadius: propFloat(p[5]), pitch: propFloat(p[6]), volume: propFloat(p[7]),
    p8: u(8), loop: small(9) > 0, p10Ms: u(10), p11: u(11), chance: propFloat(p[12]), p13: propFloat(p[13]),
    pitchRandom: [Math.min(f(14), f(15)), Math.max(f(14), f(15))],
    volumeRandom: [Math.min(f(16), f(17)), Math.max(f(16), f(17))],
    p18: p[18].bytes[0] ?? 0,
  };
}

// ------------------------------------------------------------------ animation event strings

/**
 * Animation (.ana) event commands that trigger effects, as found in the install's .ana files
 * ("sound left_footstep", "mc dodge_swoosh", "wc Shot_MF", "fx cast_virus_beep attached", "StopFX x now";
 * several commands may be joined with ';'). Verbs are case-insensitive.
 */
export interface AnimFxCommand { verb: string; name: string; args: string[] }

export function parseAnimFxCommands(s: string): AnimFxCommand[] {
  const out: AnimFxCommand[] = [];
  for (const part of s.split(';')) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    if (words.length < 2) continue;
    out.push({ verb: words[0].toLowerCase(), name: words[1], args: words.slice(2) });
  }
  return out;
}

/**
 * Candidate fxb names for an animation command, as observed: `mc X` -> fx_handcombat `sounds_X` or
 * `fx_handcombat_X` (robots: `fx_handcombat_robot_X`); `wc Shot_X` -> fx_weapon `fx_weapon_bullet_impacts_Shot_X`;
 * `sound left_footstep` -> fx_footsteps `fx_footsteps_Footsteps_<Surface>_Left` (surface from the ground
 * material: Brick, Carpet, Concrete, Dirt, Grass, Metal, Tile, Wood; Barefoot_/Robot_/Water_ variants),
 * `land_small` -> `fx_footsteps_Lands_small_<surface>`, `bodyfall` -> `fx_footsteps_Bodyfalls_<surface>`.
 * The surface mapping is not decoded; callers pick it. Returns lower-case names without the library prefix.
 */
export function animCommandCandidates(cmd: AnimFxCommand, surface = 'concrete'): string[] {
  const n = cmd.name.toLowerCase();
  const s = surface.toLowerCase();
  switch (cmd.verb) {
    case 'mc': return [`sounds_${n}`, `fx_handcombat_${n}`];
    case 'wc': return n.startsWith('shot_') ? [`fx_weapon_bullet_impacts_${n}`] : [];
    case 'sound':
      if (n === 'left_footstep' || n === 'right_footstep') return [`fx_footsteps_footsteps_${s}_${n.split('_')[0]}`, `fx_footsteps_default_${n.split('_')[0]}`];
      if (n === 'land_small') return [`fx_footsteps_lands_small_${s}`];
      if (n === 'land_feet') return [`fx_footsteps_lands_${s}`];
      if (n === 'bodyfall') return [`fx_footsteps_bodyfalls_${s}`];
      return [];
    case 'fx': return [n];
    default: return [];
  }
}

/**
 * Lower-case name index over a pack's names: exact effect name first, then names ending in `_<candidate>`
 * (e.g. `fx cast_virus_beep` -> `cast_cast_virus_beep`).
 */
export class FxNameIndex {
  private exact = new Map<string, number[]>();
  private all: [string, number][] = [];

  constructor(names: Map<number, string>) {
    for (const [id, full] of names) {
      const n = splitFxName(full).name.toLowerCase();
      let l = this.exact.get(n);
      if (!l) { l = []; this.exact.set(n, l); }
      l.push(id);
      this.all.push([n, id]);
    }
  }

  find(candidate: string): number[] {
    const c = candidate.toLowerCase();
    const e = this.exact.get(c);
    if (e) return e;
    return this.all.filter(([n]) => n.endsWith('_' + c)).map(([, id]) => id);
  }
}
