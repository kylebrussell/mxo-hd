/**
 * Sky / environment (rez_events.ltb, .tsec, skybox .txb meshes) and baked-lighting decoders, on SYNTHETIC bytes
 * built here from the documented layouts (no game data).
 */
import { describe, expect, it } from 'vitest';
import { W, chunkFile, quad, sidFile } from './synth';
import {
  DEFAULT_TSEC_RID, TsecType, parseRezEventList, parseRezEvents, parseSkyMesh, parseTsec, skyAt, tsecAlpha, tsecColor, tsecValue,
} from '../src/formats/sky';
import { SHADOW_TEXTURE_BY_KIND, parseInteriorLite, parseShdw, parseSidShadows } from '../src/formats/lighting';

// ---------------------------------------------------------------- rez_events.ltb
function rezEvents(events: { name: string; swaps: { sources: number[]; replacement: number }[] }[]): Uint8Array {
  const w = new W().u32(1).u32(events.length);
  for (const e of events) {
    w.u32(e.name.length).str(e.name).u32(e.swaps.length);
    for (const s of e.swaps) { w.u32(s.sources.length); s.sources.forEach((r) => w.u32(r)); w.u32(s.replacement); }
  }
  return w.bytes();
}

const EVENTS = [
  { name: 'Massive', swaps: [{ sources: [0x4c000932], replacement: 0x4c000933 }, { sources: [0x2800076d, 0x4a000462], replacement: 0x4c000933 }] },
  { name: 'bluesky2', swaps: [{ sources: [DEFAULT_TSEC_RID], replacement: 0x08000328 }] },
  { name: 'Halloween_Event', swaps: [{ sources: [0x240003c6, 0x280005ec], replacement: 0xb0000129 }, { sources: [DEFAULT_TSEC_RID], replacement: 0xdc000011 }] },
];

describe('rez_events.ltb', () => {
  it('parses events and swaps', () => {
    const list = parseRezEventList(rezEvents(EVENTS));
    expect(list.map((e) => e.name)).toEqual(['Massive', 'bluesky2', 'Halloween_Event']);
    expect(list[0].swaps[1]).toEqual({ sources: [0x2800076d, 0x4a000462], replacement: 0x4c000933 });
  });

  it('maps env names (lower-cased) to the tsec that replaces default.tsec, else the first replacement', () => {
    const m = parseRezEvents(rezEvents(EVENTS));
    expect(m.get('bluesky2')).toBe(0x08000328);
    expect(m.get('halloween_event')).toBe(0xdc000011);
    expect(m.get('massive')).toBe(0x4c000933);
  });

  it('rejects malformed files', () => {
    const b = rezEvents(EVENTS);
    expect(() => parseRezEventList(b.subarray(0, b.length - 2))).toThrow();
    const extra = new Uint8Array(b.length + 1); extra.set(b);
    expect(() => parseRezEventList(extra)).toThrow(/trailing/);
    const v2 = b.slice(); v2[0] = 2;
    expect(() => parseRezEventList(v2)).toThrow(/version/);
  });
});

// ---------------------------------------------------------------- .tsec
interface SynthProp { name: string; code: string; type: number; param?: string; values: number[]; keys?: number[] }

/** Build a TSEC chunk file. `values` has one entry per slot (u32 for int types, f32 for scalar/angle). */
function tsecFile(days: number, props: SynthProp[]): Uint8Array {
  const slots = days * 64 + 1;
  const isFloat = (t: number) => t === TsecType.Scalar || t === TsecType.Angle;
  const ints = props.filter((p) => !isFloat(p.type)), floats = props.filter((p) => isFloat(p.type));
  const w = new W().f32(days).f32(1 / 64).u32(slots).u32(props.length).u32(props.length * slots).u32(ints.length * slots).u32(floats.length * slots);
  props.forEach((p, i) => {
    const param = p.param ?? '';
    const at = (isFloat(p.type) ? floats : ints).indexOf(p) * slots;
    w.u16(p.name.length).str(p.name).u16(param.length).str(param).tag(p.code).u32(p.type).u32(at).u32(i * slots);
  });
  for (const p of props) for (let k = 0; k < slots; k++) w.u8((p.keys ?? [0]).includes(k) ? 1 : 0);
  for (const p of ints) for (let k = 0; k < slots; k++) w.u32(p.values[k] ?? 0);
  for (const p of floats) for (let k = 0; k < slots; k++) w.f32(p.values[k] ?? 0);
  return chunkFile('TSEC', [{ tag: 'DATA', data: w.bytes() }]);
}

const ramp = (n: number, f: (k: number) => number) => Array.from({ length: n }, (_, k) => f(k));
const rgb = (r: number, g: number, b: number) => r | (g << 8) | (b << 16);          // stored bytes R, G, B, 0
const grey = (a: number) => a | (a << 8) | (a << 16);

function sampleTsec(): Uint8Array {
  return tsecFile(1, [
    { name: 'SKYBOX_CLEAR_COLOR', code: 'SCLC', type: TsecType.Color, values: ramp(65, (k) => (k < 32 ? rgb(0, 0, 0) : rgb(0, 0, 255))), keys: [0, 32, 64] },
    { name: 'FOG_COLOR', code: 'FOGC', type: TsecType.Color, values: ramp(65, () => rgb(10, 20, 30)) },
    { name: 'FOG_ENABLED', code: 'FOGE', type: TsecType.Bool, values: ramp(65, () => 1) },
    { name: 'FOG_NEARDIST', code: 'FOGN', type: TsecType.Scalar, param: '-1.0|1.0|', values: ramp(65, (k) => k / 64) },
    { name: 'FOG_FARDIST', code: 'FOGF', type: TsecType.Scalar, param: '-1.0|1.0|', values: ramp(65, () => 1) },
    { name: 'SUN_ANGLE_EW', code: 'SEWA', type: TsecType.Angle, values: ramp(65, (k) => (270 + k * 5.625) % 360) },
    { name: 'SUN_ALPHA', code: 'SALP', type: TsecType.Alpha, values: ramp(65, () => grey(255)) },
    { name: 'SKYBOX_DOME1_TEX', code: 'SD1T', type: TsecType.Texture, param: 'TEXTURE_FILES|.TXA|', values: ramp(65, (k) => (k < 64 ? 0x22000002 : 0)) },
    { name: 'SKYBOX_DOME1_ALPHA', code: 'SD1A', type: TsecType.Alpha, values: ramp(65, () => grey(128)) },
    { name: 'WEATHER_TYPE', code: 'WTYP', type: TsecType.Enum, param: 'NONE|RAIN|HAIL|SNOW|', values: ramp(65, (k) => (k >= 40 && k < 48 ? 1 : 0)) },
  ]);
}

describe('tsec', () => {
  it('parses header, schema, keys and per-slot values', () => {
    const t = parseTsec(sampleTsec());
    expect(t.days).toBe(1);
    expect(t.slots).toBe(65);
    expect(t.slotStep).toBeCloseTo(1 / 64);
    expect(t.properties).toHaveLength(10);
    const c = t.byName.get('SKYBOX_CLEAR_COLOR')!;
    expect(c.code).toBe('SCLC');
    expect(c.keys).toEqual([0, 32, 64]);
    expect(c.values).toBeInstanceOf(Uint32Array);
    expect(t.byName.get('FOG_NEARDIST')!.range).toEqual([-1, 1]);
    expect(t.byName.get('FOG_NEARDIST')!.values).toBeInstanceOf(Float32Array);
    expect(t.byName.get('WEATHER_TYPE')!.options).toEqual(['NONE', 'RAIN', 'HAIL', 'SNOW']);
  });

  it('decodes colours as bytes R, G, B and alphas as greys', () => {
    expect(tsecColor(rgb(255, 0, 51))).toEqual([1, 0, 0.2]);
    expect(tsecAlpha(grey(51))).toBeCloseTo(0.2);
  });

  it('interpolates between slots and holds discrete values', () => {
    const t = parseTsec(sampleTsec());
    expect(tsecValue(t, 'FOG_NEARDIST', 0, 0.5)).toBeCloseTo(0.5);
    expect(tsecValue(t, 'FOG_NEARDIST', 0, 0.25 + 1 / 128)).toBeCloseTo(0.25 + 1 / 128);
    expect(tsecValue(t, 'SKYBOX_CLEAR_COLOR', 0, 0.75)).toEqual([0, 0, 1]);
    // texture keyed at slot 0 only reads 0 in the closing slot; sampling just before midnight must still see it
    expect(tsecValue(t, 'SKYBOX_DOME1_TEX', 0, 0.999)).toBe(0x22000002);
    expect(tsecValue(t, 'NOPE', 0, 0)).toBeUndefined();
  });

  it('samples a SkyState', () => {
    const t = parseTsec(sampleTsec());
    const noon = skyAt(t, 0, 0.5);
    expect(noon.clearColor).toEqual([0, 0, 1]);
    expect(noon.fog.enabled).toBe(true);
    expect(noon.fog.color[0]).toBeCloseTo(10 / 255);
    expect(noon.fog.near).toBeCloseTo(0.5);
    expect(noon.fog.far).toBe(1);
    expect(noon.sun.alpha).toBe(1);
    expect(noon.sun.angles[0]).toBeCloseTo(90);
    expect(noon.dome1).toMatchObject({ texture: 0x22000002 });
    expect(noon.dome1.alpha).toBeCloseTo(128 / 255);
    expect(noon.weather.type).toBe('NONE');
    expect(skyAt(t, 0, 0.66).weather.type).toBe('RAIN');
    // day wraps for single-day files
    expect(skyAt(t, 5, 0.5).fog.near).toBeCloseTo(0.5);
  });

  it('handles multi-day calendars', () => {
    const t = parseTsec(tsecFile(2, [
      { name: 'FOG_FARDIST', code: 'FOGF', type: TsecType.Scalar, values: ramp(129, (k) => (k < 64 ? 1 : 0.3)) },
    ]));
    expect(t.slots).toBe(129);
    expect(tsecValue(t, 'FOG_FARDIST', 0, 0.5)).toBe(1);
    expect(tsecValue(t, 'FOG_FARDIST', 1, 0.5)).toBeCloseTo(0.3);
    expect(tsecValue(t, 'FOG_FARDIST', 2, 0.5)).toBe(1);
  });

  it('rejects malformed files', () => {
    const b = sampleTsec();
    expect(() => parseTsec(chunkFile('TSEC', [{ tag: 'HEDR', children: [] }]))).toThrow(/DATA/);
    // truncate the DATA payload but keep the chunk header consistent
    const data = b.subarray(0x2c, b.length - 4);
    expect(() => parseTsec(chunkFile('TSEC', [{ tag: 'DATA', data }]))).toThrow();
    // corrupt the flag-block size in the header
    const bad = b.slice(); bad[0x2c + 16] ^= 1;
    expect(() => parseTsec(bad)).toThrow(/flag block/);
  });
});

// ---------------------------------------------------------------- skybox .txb meshes
function skyMesh(m: { verts: number[]; idx: number[] }): Uint8Array {
  const nv = m.verts.length / 8, nt = m.idx.length / 3;
  const size = 0x40 + nv * 32 + nt * 6;
  const w = new W().u16(7).u16(1);
  for (let i = 0; i < 16; i++) w.u8(0);
  w.u32(4).u32(size - 0x1c).u32(nv).u32(nt).u32(1).u32(1).u32(0x13);
  while (w.length < 0x40) w.u8(0);
  m.verts.forEach((v) => w.f32(v));
  m.idx.forEach((i) => w.u16(i));
  return w.bytes();
}

describe('sky meshes (.txb)', () => {
  it('parses the version-7 raw mesh', () => {
    const q = quad(100, 5000);
    const m = parseSkyMesh(skyMesh(q));
    expect(m.vertexCount).toBe(4);
    expect(m.triangleCount).toBe(2);
    expect([...m.vertices]).toEqual(q.verts);
    expect([...m.indices]).toEqual(q.idx);
  });

  it('rejects malformed meshes', () => {
    const b = skyMesh(quad());
    const v = b.slice(); v[0] = 18;
    expect(() => parseSkyMesh(v)).toThrow(/version/);
    expect(() => parseSkyMesh(b.subarray(0, b.length - 2))).toThrow(/size/);
    const idx = skyMesh({ verts: quad().verts, idx: [0, 1, 7] });
    expect(() => parseSkyMesh(idx)).toThrow(/index/);
  });
});

// ---------------------------------------------------------------- baked lighting
describe('lighting', () => {
  it('extracts prop shadow decals from sector and nested props', () => {
    // synth.ts writes kind 2 with n zeroed triangles when `tris` is set
    const sid = sidFile(
      [{ rid: 0x01000001, pivot: [1000, 0, 2000], rot: 1, tokens: ['~05x'], props: [{ rid: 0x0c000002, pos: [5, 0, 6], tris: 1 }] }],
      [{ rid: 0x0c000003, pos: [100, 10, 200], tris: 2 }, { rid: 0x0c000004, pos: [1, 2, 3] }],
    );
    const d = parseSidShadows(sid);
    expect(d).toHaveLength(2);
    const nested = d.find((x) => x.prefabIndex === 0)!;
    expect(nested.propRid).toBe(0x0c000002);
    expect(nested.mesh.triangleCount).toBe(1);
    const sector = d.find((x) => x.prefabIndex === -1)!;
    expect(sector.kind).toBe(2);
    expect(sector.texture).toBe(SHADOW_TEXTURE_BY_KIND[2]);
    expect(sector.mesh.vertexCount).toBe(6);
    expect([...sector.mesh.indices]).toEqual([0, 1, 2, 3, 4, 5]);
    // zero offsets: every vertex sits at the prop origin, normal up
    expect([...sector.mesh.vertices.subarray(0, 8)]).toEqual([100, 10, 200, 0, 1, 0, 0, 0]);
  });

  it('decodes .shdw LOD meshes with the 0x7fff slot word', () => {
    const q = quad();
    const body = new W();
    q.verts.forEach((v) => body.f32(v)); q.idx.forEach((i) => body.u16(i));
    const size = 16 + body.length + 64;
    const mesh = new W().u16(0x7fff).u16(0).u32(size).u32(0xffffffff).u32(size - 4).u32(4).u32(2).u32(0x13).raw(body.bytes());
    for (let i = 0; i < 16; i++) mesh.f32(0);
    const file = chunkFile('SMSH', [{ tag: 'LODS', children: [{ tag: 'PLOD', children: [
      { tag: 'DATA', data: new W().f32(0).bytes() },
      { tag: '\x01\x30\x00\x00', children: [{ tag: 'MESH', data: mesh.bytes(), flags: 2 }] },
    ] }] }]);
    const lods = parseShdw(file);
    expect(lods).toHaveLength(1);
    expect(lods[0].meshes[0].triangleCount).toBe(2);
    expect(() => parseShdw(chunkFile('SMSH', [{ tag: 'STAB', data: new Uint8Array(4) }]))).toThrow(/LODS/);
  });

  it('decodes the interior LITE payload', () => {
    expect(parseInteriorLite(new Uint8Array([0, 0x28, 0, 0x28]))).toEqual({ flag: 0, color: [0x28 / 255, 0, 0x28 / 255] });
    expect(() => parseInteriorLite(new Uint8Array(3))).toThrow();
  });
});
