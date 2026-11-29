import { Reader } from './bin';
import { find, parseChunkFile, payload } from './chunk';
import { StaticMesh, VERTEX_FLOATS, VERTEX_FORMAT_PNT } from './mesh';

// ================================================================ rez_events.ltb

/**
 * rez_events.ltb (install root, loose): named resource-swap events. The client applies an event by redirecting
 * every source rid to the replacement rid. Sky environments are events that swap the default time-of-day file
 * resource/environment/calendar/default.tsec (rid 0x380005bd) for another .tsec, e.g.
 * `bluesky2: [0x380005bd] -> 0x08000328 (annivbluesky02.tsec)`. Other events swap textures (Halloween_Event,
 * Massive = in-game ad billboards, Ad4Rent).
 *
 *   u32 version (1), u32 event count
 *   event: u32 name length, char name[length] (no NUL),
 *          u32 swap count, swap: u32 n, u32 source rid[n], u32 replacement rid
 * Layout checked byte-exactly against the install's file (36 events, ends exactly at EOF).
 */
export const DEFAULT_TSEC_RID = 0x380005bd;

export interface RezEventSwap { sources: number[]; replacement: number }
export interface RezEvent { name: string; swaps: RezEventSwap[] }

export function parseRezEventList(bytes: Uint8Array): RezEvent[] {
  const r = new Reader(bytes);
  const version = r.u32();
  if (version !== 1) throw new Error(`rez_events: unsupported version ${version}`);
  const count = r.u32();
  if (count > 100000) throw new Error('rez_events: implausible event count');
  const out: RezEvent[] = [];
  for (let i = 0; i < count; i++) {
    const len = r.u32();
    if (len > 1024) throw new Error(`rez_events: implausible name length ${len}`);
    let name = '';
    for (const c of r.bytesAt(len)) name += String.fromCharCode(c);
    const nswaps = r.u32();
    if (nswaps > 100000) throw new Error('rez_events: implausible swap count');
    const swaps: RezEventSwap[] = [];
    for (let k = 0; k < nswaps; k++) {
      const n = r.u32();
      if (n > 100000) throw new Error('rez_events: implausible source count');
      const sources: number[] = [];
      for (let j = 0; j < n; j++) sources.push(r.u32());
      swaps.push({ sources, replacement: r.u32() });
    }
    out.push({ name, swaps });
  }
  if (r.remaining !== 0) throw new Error(`rez_events: ${r.remaining} trailing bytes`);
  return out;
}

/**
 * Event name (lower-cased) -> the rid it puts in place of default.tsec, or, for events that do not touch the
 * sky, the replacement rid of their first swap. Look up with `map.get(name.toLowerCase())`.
 */
export function parseRezEvents(bytes: Uint8Array): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of parseRezEventList(bytes)) {
    const sky = e.swaps.find((s) => s.sources.includes(DEFAULT_TSEC_RID));
    const pick = sky ?? e.swaps[0];
    if (pick) out.set(e.name.toLowerCase(), pick.replacement >>> 0);
  }
  return out;
}

// ================================================================ .tsec

/**
 * .tsec ("time sector"? the calendar / time-of-day environment), resource/environment/calendar/*.tsec and
 * resource/cinematics/<cin>/environment/*.tsec. A chunk file, root tag 'TSEC', with one DATA leaf:
 *
 *   f32 days            (1 for most skies, 28 for default.tsec = the 4-week world calendar)
 *   f32 slot step       (1/64: one slot = 1/64 day = 22.5 game minutes)
 *   u32 slots           (days * 64 + 1; the last slot repeats the first so a day interpolates closed)
 *   u32 property count  (59 in every file of this client)
 *   u32 flag bytes      (= count * slots)
 *   u32 int values      (= intCount * slots)
 *   u32 float values    (= floatCount * slots)
 *   count x property:   u16 len, name; u16 len, param ("min|max|", "TEXTURE_FILES|.TXA|", "NONE|RAIN|HAIL|SNOW|");
 *                       char[4] code; u32 type; u32 value offset (slot units, into the int or float array by
 *                       type); u32 flag offset (= index * slots)
 *   flags:  count x slots bytes, 1 = an authored keyframe at that slot (the editor's keys; informational)
 *   ints:   intCount x slots u32   (types 0 alpha, 1 colour, 5 enum, 6 bool, 7 texture rid)
 *   floats: floatCount x slots f32 (types 2 scalar, 4 angle)
 * The value arrays are already baked per slot (every slot holds the interpolated value), so a renderer just
 * lerps between the two slots around the current time.
 *
 * Value encodings (established on all 43 .tsec files in the install, tools/probe-sky.ts):
 *   colour  bytes R, G, B, 0 (u32 0x00BBGGRR; NOT the D3DCOLOR order).
 *   alpha   stored as a grey colour (R = G = B = alpha, 0..255); the low byte is the alpha.
 *   bool    u32 0/1.   enum: u32 index into the param's option list.
 *   texture u32 rid of a .txa (resource/environment/skybox/...); 0 = none.
 *   angle   f32 degrees.   scalar: f32 within the param's "min|max|" range.
 * Confidence: layout high (exact size match on every file). Colour channel order medium-high: read as R,G,B the
 * anniversary "blue sky" files have a blue noon SKYBOX_CLEAR_COLOR and blue fog, and sunset SUN_COLOR is orange
 * (R > B) in most files (tools/probe-sky.ts prints the counts). Angle units and FOG_*DIST semantics medium (see
 * {@link skyAt}).
 */
export const TSEC_SLOTS_PER_DAY = 64;

export enum TsecType { Alpha = 0, Color = 1, Scalar = 2, Angle = 4, Enum = 5, Bool = 6, Texture = 7 }

export interface TsecProperty {
  name: string;
  /** Four-character code, e.g. 'FOGC'. */
  code: string;
  type: number;
  param: string;
  /** For scalars with a "min|max|" param. */
  range?: [number, number];
  /** For enums and texture lists: the '|'-separated param entries. */
  options?: string[];
  /** Slots holding an authored keyframe. */
  keys: number[];
  /** One value per slot: u32 for int types, f32 for float types. */
  values: Uint32Array | Float32Array;
}

export interface Tsec {
  days: number;
  slotStep: number;
  slots: number;
  properties: TsecProperty[];
  byName: Map<string, TsecProperty>;
}

const FLOAT_TYPES = new Set<number>([TsecType.Scalar, TsecType.Angle]);

export function parseTsec(bytes: Uint8Array): Tsec {
  const roots = parseChunkFile(bytes);
  const data = find(roots, 'DATA');
  if (!data || !data.leaf) throw new Error('tsec: no DATA leaf');
  const p = payload(bytes, data);
  const r = new Reader(p);
  const days = r.f32();
  const slotStep = r.f32();
  const slots = r.u32();
  const count = r.u32();
  const flagBytes = r.u32();
  const intValues = r.u32();
  const floatValues = r.u32();
  if (!(slots > 0) || slots > 1e6 || count > 4096) throw new Error('tsec: implausible header');
  if (flagBytes !== count * slots) throw new Error('tsec: flag block size disagrees with header');
  if (intValues % slots || floatValues % slots || intValues / slots + floatValues / slots !== count) {
    throw new Error('tsec: value block sizes disagree with property count');
  }
  const str = () => { const n = r.u16(); let s = ''; for (const c of r.bytesAt(n)) s += String.fromCharCode(c); return s; };
  const schema: { name: string; param: string; code: string; type: number; valueAt: number; flagAt: number }[] = [];
  for (let i = 0; i < count; i++) {
    const name = str();
    const param = str();
    const code = r.tag();
    schema.push({ name, param, code, type: r.u32(), valueAt: r.u32(), flagAt: r.u32() });
  }
  const flagBase = r.pos;
  const intBase = flagBase + flagBytes;
  const floatBase = intBase + intValues * 4;
  if (floatBase + floatValues * 4 !== p.length) throw new Error(`tsec: DATA is ${p.length} bytes, layout needs ${floatBase + floatValues * 4}`);
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const properties: TsecProperty[] = [];
  for (const s of schema) {
    const isFloat = FLOAT_TYPES.has(s.type);
    const limit = isFloat ? floatValues : intValues;
    if (s.valueAt % slots || s.valueAt + slots > limit) throw new Error(`tsec: ${s.name} value offset out of range`);
    if (s.flagAt + slots > flagBytes) throw new Error(`tsec: ${s.name} flag offset out of range`);
    const keys: number[] = [];
    for (let k = 0; k < slots; k++) if (p[flagBase + s.flagAt + k]) keys.push(k);
    let values: Uint32Array | Float32Array;
    if (isFloat) {
      values = new Float32Array(slots);
      for (let k = 0; k < slots; k++) values[k] = dv.getFloat32(floatBase + (s.valueAt + k) * 4, true);
    } else {
      values = new Uint32Array(slots);
      for (let k = 0; k < slots; k++) values[k] = dv.getUint32(intBase + (s.valueAt + k) * 4, true);
    }
    const prop: TsecProperty = { name: s.name, code: s.code, type: s.type, param: s.param, keys, values };
    const parts = s.param.split('|').filter((x) => x.length);
    if (s.type === TsecType.Scalar && parts.length === 2 && parts.every((x) => !isNaN(Number(x)))) prop.range = [Number(parts[0]), Number(parts[1])];
    else if (parts.length) prop.options = parts;
    properties.push(prop);
  }
  return { days, slotStep, slots, properties, byName: new Map(properties.map((x) => [x.name, x])) };
}

// ---------------------------------------------------------------- sampling

export type RGB = [number, number, number];

/** Stored colour (bytes R, G, B, 0 = u32 0x00BBGGRR) -> [r, g, b] in 0..1. */
export function tsecColor(v: number): RGB {
  return [(v & 0xff) / 255, ((v >>> 8) & 0xff) / 255, ((v >>> 16) & 0xff) / 255];
}

/** Stored alpha (a grey colour, R = G = B) -> 0..1. */
export function tsecAlpha(v: number): number {
  return (v & 0xff) / 255;
}

/** Slot pair and blend for a time: `day` (0-based, wraps at tsec.days) and `dayFraction` in [0, 1). */
function slotAt(t: Tsec, day: number, dayFraction: number): [number, number, number] {
  const days = Math.max(1, Math.round(t.days));
  const pos = ((((day % days) + days) % days) + Math.min(Math.max(dayFraction, 0), 1)) * TSEC_SLOTS_PER_DAY;
  const i = Math.min(Math.floor(pos), t.slots - 1);
  return [i, Math.min(i + 1, t.slots - 1), pos - i];
}

/**
 * Interpolated property value: numbers for scalar/angle, 0..1 for alpha, RGB for colours; textures, enums and bools
 * take the slot at or before the time (no interpolation; a texture keyed only at slot 0 reads 0 in the final slot,
 * so never sample discrete values from slot `slots - 1`).
 */
export function tsecValue(t: Tsec, name: string, day: number, dayFraction: number): number | RGB | undefined {
  const p = t.byName.get(name);
  if (!p) return undefined;
  const [a, b, f] = slotAt(t, day, dayFraction);
  const va = p.values[a], vb = p.values[b];
  switch (p.type) {
    case TsecType.Scalar: case TsecType.Angle:
      return va + (vb - va) * f;
    case TsecType.Alpha: {
      const x = tsecAlpha(va), y = tsecAlpha(vb);
      return x + (y - x) * f;
    }
    case TsecType.Color: {
      const ca = tsecColor(va), cb = tsecColor(vb);
      return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f];
    }
    default:
      return p.values[Math.min(a, Math.max(0, t.slots - 2))];
  }
}

export interface SkyLayer {
  /** .txa rid, 0 = none. */
  texture: number;
  /** 0..1. */
  alpha: number;
  /** Pan direction, degrees. */
  pan?: number;
  /** Scroll speed (0..1 range in the file). */
  speed?: number;
}

/** Everything a renderer needs at one instant. Colours are linear-ish 0..1 as stored (the client used them as-is). */
export interface SkyState {
  clearColor: RGB;
  ambient: RGB;
  /** Interior ambient (DLIGHT_INTAMBIENT). */
  interiorAmbient: RGB;
  sunLightColor: RGB;
  /** DLIGHT_ANGLE_EW / _NS, degrees. */
  sunLightAngles: [number, number];
  downlight: number;
  reflect: number;
  fog: { enabled: boolean; color: RGB; near: number; far: number };
  fogRim: { color: RGB; texture: number };
  dome1: SkyLayer; dome2: SkyLayer; flat1: SkyLayer; flat2: SkyLayer;
  stars: SkyLayer;
  sevenDay: SkyLayer;
  sun: { texture: number; alpha: number; color: RGB; scale: number; flare: number; angles: [number, number] };
  moon: { texture: number; alpha: number; color: RGB; scale: number; angles: [number, number] };
  shadow: { color: RGB; alpha: number };
  exteriorLights: boolean;
  weather: { type: string; intensity: number; rainColor: RGB; snowColor: RGB; hailColor: RGB };
}

/**
 * Sample a whole sky at `day` + `dayFraction` (0 = midnight, 0.5 = noon; slot 32 is the brightest in every
 * daytime file).
 *
 * Notes for the renderer:
 * - FOG_NEARDIST / FOG_FARDIST are stored in a "-1..1" range. The values seen are small fractions; treat them as
 *   a fraction of the far clip / draw distance (near = max(0, v) * farClip). Medium confidence.
 * - Textures are .txa rids; decode with parseTxa. In every file the actual sky picture is SKYBOX_7DAY_TEX
 *   (skydome_daytime / skydome_nighttime / skydome_construct ..., 2048x512 strips), crossfaded by its alpha;
 *   DOME1 / DOME2 are tiling cloud layers (clouds_*.txa 256x256) scrolled along *_PAN degrees at *_SPEED;
 *   FLAT1 / FLAT2 are only used by the fly-swarm event skies; FOGRIM is the horizon band (fog_texture[_night]);
 *   STARS the night layer; SUN / MOON billboards sized by *_SCALE and placed by *_ANGLE_EW / _NS.
 * - Sun / moon placement: EW sweeps a full 360 degrees per day (sun: 270 at midnight, ~0 at 06:00, 90 at noon,
 *   ~180 at 18:00), i.e. the elevation along the arc; NS (110 for the sun and moon in the default sky, 135 for
 *   the directional light) tilts the arc. A reasonable direction is
 *   d = (cos(EW), sin(EW) * sin(NS), sin(EW) * cos(NS)) in the LithTech frame (Y up). DLIGHT_ANGLE_* drives the
 *   world's directional light, which follows the sun by day and sits overhead (90) at night (moonlight).
 *
 * skyForEnv (how a client gets from an environment to pixels; not a function here because it needs the store):
 *   1. env name -> tsec rid: parseRezEvents(rez_events.ltb).get(name.toLowerCase()); with no event (or the name
 *      'default'), DEFAULT_TSEC_RID. The server's world-setup RPC actually carries the rid itself as
 *      0x80 + u32 rid (mxo-hd hds/world/Structures/TSECWeather.cs: bluesky2 = 80 28 03 00 08 = 0x08000328), so
 *      a numeric rid can be used directly.
 *   2. parseTsec(store.read(rid)). Two calendar files (clearday.tsec 0x3800d11c, default_green.tsec
 *      0x3800d11d) are loose: their rezmap record path lacks the leading "resource/" (rezmap.ts gives
 *      environment/calendar/clearday.tsec), so read 'resource/' + record.path.
 *   3. skyAt(tsec, day, dayFraction) every frame (or when the game clock ticks), then:
 *      clear the frame with clearColor; draw the dome meshes (SKY_MESH_PATHS) centred on the camera with depth
 *      writes off: cloud_dome_7day with sevenDay.texture, sky_dome and sky_pan with dome1 / dome2 (uv scrolled),
 *      fog_geom with fogRim.texture tinted fogRim.color; stars, sun and moon as billboards;
 *      then the world with ambient + sunLightColor along sunLightAngles, and linear fog from
 *      fog.near * farClip to fog.far * farClip in fog.color (fog.enabled).
 */
export function skyAt(t: Tsec, day: number, dayFraction: number): SkyState {
  const num = (n: string, d = 0) => { const v = tsecValue(t, n, day, dayFraction); return typeof v === 'number' ? v : d; };
  const col = (n: string): RGB => { const v = tsecValue(t, n, day, dayFraction); return Array.isArray(v) ? v : [0, 0, 0]; };
  const int = (n: string) => num(n) >>> 0;
  const enumName = (n: string) => { const p = t.byName.get(n); const i = int(n); return p?.options?.[i] ?? String(i); };
  const layer = (tex: string, alpha: string, pan?: string, speed?: string): SkyLayer => ({
    texture: int(tex), alpha: num(alpha),
    ...(pan ? { pan: num(pan) } : {}), ...(speed ? { speed: num(speed) } : {}),
  });
  return {
    clearColor: col('SKYBOX_CLEAR_COLOR'),
    ambient: col('DLIGHT_AMBIENT'),
    interiorAmbient: col('DLIGHT_INTAMBIENT'),
    sunLightColor: col('DLIGHT_COLOR'),
    sunLightAngles: [num('DLIGHT_ANGLE_EW'), num('DLIGHT_ANGLE_NS')],
    downlight: num('DLIGHT_DOWNLIGHT'),
    reflect: num('DLIGHT_REFLECT'),
    fog: { enabled: int('FOG_ENABLED') !== 0, color: col('FOG_COLOR'), near: num('FOG_NEARDIST'), far: num('FOG_FARDIST') },
    fogRim: { color: col('SKYBOX_FOGRIM_COLOR'), texture: int('SKYBOX_FOGRIM_TEX') },
    dome1: layer('SKYBOX_DOME1_TEX', 'SKYBOX_DOME1_ALPHA', 'SKYBOX_DOME1_PAN', 'SKYBOX_DOME1_SPEED'),
    dome2: layer('SKYBOX_DOME2_TEX', 'SKYBOX_DOME2_ALPHA', 'SKYBOX_DOME2_PAN', 'SKYBOX_DOME2_SPEED'),
    flat1: layer('SKYBOX_FLAT1_TEX', 'SKYBOX_FLAT1_ALPHA', 'SKYBOX_FLAT1_PAN', 'SKYBOX_FLAT1_SPEED'),
    flat2: layer('SKYBOX_FLAT2_TEX', 'SKYBOX_FLAT2_ALPHA', 'SKYBOX_FLAT2_PAN', 'SKYBOX_FLAT2_SPEED'),
    stars: layer('SKYBOX_STARS_TEX', 'SKYBOX_STARS_ALPHA'),
    sevenDay: layer('SKYBOX_7DAY_TEX', 'SKYBOX_7DAY_ALPHA'),
    sun: {
      texture: int('SUN_TEXTURE'), alpha: num('SUN_ALPHA'), color: col('SUN_COLOR'), scale: num('SUN_SCALE'),
      flare: num('SUN_FLARE'), angles: [num('SUN_ANGLE_EW'), num('SUN_ANGLE_NS')],
    },
    moon: {
      texture: int('MOON_TEXTURE'), alpha: num('MOON_ALPHA'), color: col('MOON_COLOR'), scale: num('MOON_SCALE'),
      angles: [num('MOON_ANGLE_EW'), num('MOON_ANGLE_NS')],
    },
    shadow: { color: col('SHADOW_COLOR'), alpha: num('SHADOW_ALPHA') },
    exteriorLights: int('EXTERIOR_LIGHTS') !== 0,
    weather: {
      type: enumName('WEATHER_TYPE'), intensity: num('WEATHER_INTENSITY'),
      rainColor: col('WEATHER_RAIN_COLOR'), snowColor: col('WEATHER_SNOW_COLOR'), hailColor: col('WEATHER_HAIL_COLOR'),
    },
  };
}

// ================================================================ skybox geometry (.txb meshes)

/**
 * The loose files in resource/environment/skybox/ named *.txb are NOT textures: they are the sky geometry, a
 * small raw mesh format (version 7) shared with nothing else in the world data:
 *   0x00 u16 7, u16 1, 16 zero bytes
 *   0x14 u32 4 (unknown), 0x18 u32 file size - 0x1c, 0x1c u32 vertex count, 0x20 u32 triangle count,
 *   0x24 u32 1, 0x28 u32 1, 0x2c u32 vertex format (0x13 = pos/normal/uv, the StaticMesh layout), zero to 0x40
 *   0x40 vertices (32 bytes each), then u16 triangle-list indices; nothing follows.
 * Files (not in rezmap; read them by path): sky_dome.txb, cloud_dome_7day.txb, sky_pan.txb (each 270 vertices,
 * 90 triangles) and fog_geom.txb (174 vertices, 58 triangles). Y up, world units (tools/probe-sky.ts prints
 * bounds and uv ranges).
 * They are camera-centred caps above the horizon (y from ~2500 to ~6100, horizontal radius ~3000), normals point
 * inwards. Confidence: layout high (sizes match exactly; indices in range). Which tsec layer draws on which mesh is
 * inferred from names and uvs (medium): cloud_dome_7day has uv 0..1 -> SKYBOX_7DAY_TEX (the sky picture);
 * sky_dome (uv +-1.8) and sky_pan (uv +-2.3) tile -> SKYBOX_DOME1 / DOME2 cloud layers; fog_geom (uv 0..1, the
 * lowest ring) -> SKYBOX_FOGRIM_TEX tinted by SKYBOX_FOGRIM_COLOR. Render states: skybox/rs_skybox.rsa.
 * Below the rim the frame shows SKYBOX_CLEAR_COLOR, which equals FOG_COLOR in the default sky, so distant
 * geometry fogs into the horizon seamlessly.
 */
export const SKY_MESH_PATHS = {
  skyDome: 'resource/environment/skybox/sky_dome.txb',
  cloudDome: 'resource/environment/skybox/cloud_dome_7day.txb',
  skyPan: 'resource/environment/skybox/sky_pan.txb',
  fogRim: 'resource/environment/skybox/fog_geom.txb',
} as const;

export function parseSkyMesh(bytes: Uint8Array): StaticMesh {
  const r = new Reader(bytes);
  const version = r.u16();
  if (version !== 7 || r.u16() !== 1) throw new Error(`sky mesh: unsupported header (version ${version})`);
  r.pos = 0x18;
  const rest = r.u32();
  if (rest + 0x1c !== bytes.length) throw new Error('sky mesh: size field mismatch');
  const nv = r.u32(), nt = r.u32();
  r.u32(); r.u32();
  const fmt = r.u32();
  if (fmt !== VERTEX_FORMAT_PNT) throw new Error(`sky mesh: unsupported vertex format 0x${fmt.toString(16)}`);
  if (0x40 + nv * 32 + nt * 6 !== bytes.length) throw new Error('sky mesh: counts disagree with file size');
  r.pos = 0x40;
  const vertices = new Float32Array(nv * VERTEX_FLOATS);
  for (let i = 0; i < vertices.length; i++) vertices[i] = r.f32();
  const indices = new Uint16Array(nt * 3);
  for (let i = 0; i < indices.length; i++) {
    const v = r.u16();
    if (v >= nv) throw new Error(`sky mesh: index ${v} >= vertex count ${nv}`);
    indices[i] = v;
  }
  return { slot: 0, vertexCount: nv, triangleCount: nt, vertices, indices };
}
