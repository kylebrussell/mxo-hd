/**
 * Stage 1 streaming: bundle serialisation (local cache), texture blobs, tier selection, LOD picking, interior
 * filtering, the in-thread executor's priority queue and a whole sector build from a synthetic install.
 * SYNTHETIC data only.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { decodeBundle, decodeTextureBlob, encodeBundle, encodeTexture, SectorBundle, LAYOUT_PNT } from '../src/world/bundle';
import { QUALITY, boxDistanceXZ, desiredTier } from '../src/world/quality';
import { DEFAULT_TIERS, Lru, buildExterior, createBuildContext, interiorNear, pickLod, bundleTextures } from '../src/world/sector-build';
import { rgbaTexture } from '../src/world/texture-decode';
import { bundleCacheKey, fingerprint } from '../src/cache/opfs';
import { AssetStore } from '../src/assets';
import { MemoryFS } from '../src/vfs';
import { MxoWasm } from '../src/wasm';
import { mergeMaterialLibraries } from '../src/formats/mla';
import { W, chunkFile, eprfMesh, quad } from './synth';

function bundle(): SectorBundle {
  return {
    sector: 7, layer: 'ext', tier: 1,
    vertices: new Float32Array([1, 2, 3, 0, 1, 0, 0.5, 0.25, 4, 5, 6, 0, 1, 0, 1, 1, 7, 8, 9, 0, 1, 0, 0, 0]),
    indices: new Uint32Array([0, 1, 2]),
    lmVertices: new Float32Array([1, 1, 1, 0, 1, 0, 0, 0, 0.1, 0.2]), lmIndices: new Uint32Array([0, 0, 0]),
    batches: [{ layout: LAYOUT_PNT, texture: 0x22000002, env: 0, lightmap: '', style: 0, firstIndex: 0, indexCount: 3, baseVertex: 0, min: [1, 2, 3], max: [7, 8, 9] }],
    styles: [{ blend: 'opaque', src: 0, dst: 0, cull: 'back', depthWrite: true, depthTest: true, alphaTest: false, alphaRef: 0, env: false, fullbright: false }],
    min: [1, 2, 3], max: [7, 8, 9],
    stats: { triangles: 1, vertices: 4, prefabs: 1, props: 0, interiors: 0, missing: 0, buildMs: 1, bytesRead: 10 },
  };
}

describe('bundle cache format', () => {
  it('round-trips a bundle exactly', () => {
    const b = bundle();
    const d = decodeBundle(encodeBundle(b));
    expect(Array.from(d.vertices)).toEqual(Array.from(b.vertices));
    expect(Array.from(d.indices)).toEqual([0, 1, 2]);
    expect(Array.from(d.lmVertices)).toEqual(Array.from(b.lmVertices));
    expect(d.batches).toEqual(b.batches);
    expect(d.styles).toEqual(b.styles);
    expect([d.sector, d.layer, d.tier]).toEqual([7, 'ext', 1]);
  });
  it('decodes from an unaligned view and rejects damage', () => {
    const e = encodeBundle(bundle());
    const shifted = new Uint8Array(e.length + 1); shifted.set(e, 1);
    expect(decodeBundle(shifted.subarray(1)).indices.length).toBe(3);
    expect(() => decodeBundle(e.subarray(0, e.length - 4))).toThrow(/size mismatch/);
    const bad = e.slice(); bad[0] ^= 1;
    expect(() => decodeBundle(bad)).toThrow(/magic/);
  });
  it('round-trips decoded textures (and builds lightmap mips)', () => {
    const t = rgbaTexture('123:0', 4, 2, new Uint8Array(32).map((_, i) => i * 7));
    expect(t.mips.map((m) => [m.width, m.height])).toEqual([[4, 2], [2, 1], [1, 1]]);
    const d = decodeTextureBlob(encodeTexture(t));
    expect([d.key, d.format, d.width, d.height, d.bytes]).toEqual(['123:0', 'rgba8unorm', 4, 2, t.bytes]);
    expect(d.mips.map((m) => Array.from(m.data))).toEqual(t.mips.map((m) => Array.from(m.data)));
  });
  it('keys: install fingerprint and per-layer keys', () => {
    expect(fingerprint(new Uint8Array([1, 2, 3]))).not.toBe(fingerprint(new Uint8Array([1, 2, 4])));
    expect(bundleCacheKey('resource/worlds/x/Y.metr', 3, 'ext', 2, DEFAULT_TIERS[2])).toBe('resource_worlds_x_y_metr-3-ext2-inf-inf');
  });
});

describe('streaming decisions', () => {
  const q = QUALITY.medium;
  it('picks tiers by distance with hysteresis', () => {
    expect(desiredTier(0, q, -1)).toBe(0);
    expect(desiredTier(q.near + 1, q, -1)).toBe(1);
    expect(desiredTier(q.mid + 1, q, -1)).toBe(2);
    expect(desiredTier(q.far + 1, q, -1)).toBe(-1);
    expect(desiredTier(q.near + 200, q, 0)).toBe(0);   // just past the edge: keep tier 0
    expect(desiredTier(q.near * 1.2, q, 0)).toBe(1);   // well past: drop
    expect(desiredTier(q.far + 100, q, 2)).toBe(2);
  });
  it('measures XZ distance to sector boxes', () => {
    expect(boxDistanceXZ([5, 999, 5], [0, 0, 0], [10, 10, 10])).toBe(0);
    expect(boxDistanceXZ([13, 0, 14], [0, 0, 0], [10, 10, 10])).toBe(5);
  });
  it('picks prefab LODs by switch distance', () => {
    const lods = [{ distance: 0 }, { distance: 6000 }, { distance: 12000 }];
    expect(pickLod(lods, 0)).toBe(lods[0]);
    expect(pickLod(lods, 7000)).toBe(lods[1]);
    expect(pickLod(lods, Infinity)).toBe(lods[2]);
    expect(pickLod([], 0)).toBeUndefined();
  });
  it('filters interiors by distance and storey', () => {
    const s = { min: [1000, 0, 2000] } as any;
    const ii = { boxMin: [0, 400, 0], boxMax: [100, 800, 100] } as any;
    expect(interiorNear(ii, s, [1050, 600, 2050], 10, 10)).toBe(true);
    expect(interiorNear(ii, s, [1300, 600, 2050], 150, 10)).toBe(false);
    expect(interiorNear(ii, s, [1050, 2000, 2050], 10, 1000)).toBe(false);
  });
  it('LRU evicts the least recently used', () => {
    const l = new Lru<number, string>(2);
    l.set(1, 'a'); l.set(2, 'b'); l.get(1); l.set(3, 'c');
    expect([l.has(1), l.has(2), l.has(3)]).toEqual([true, false, true]);
  });
});

describe('sector build (synthetic install)', () => {
  it('builds an exterior tier with styles and textures, LOD by tier', async () => {
    // rezmap with three packed records: an eprf, a .sid, a material library (no .rsa: default style).
    const q = quad(100);
    const eprf = chunkFile('EPRF', [
      { tag: 'PLOD', children: [{ tag: 'DATA', data: new W().f32(0).bytes() }, { tag: '\x01\x30\x00\x00', children: [eprfMesh(0, q), eprfMesh(0, q)] }] },
      { tag: 'PLOD', children: [{ tag: 'DATA', data: new W().f32(6000).bytes() }, { tag: '\x01\x30\x00\x00', children: [eprfMesh(0, q)] }] },
    ]);
    const epi = new W().u32(1).u32(0x38000001);
    for (const v of [10, 0, 20, 0, 0, 0, 10, 1, 10]) epi.i16(v);
    epi.u16(1).u16(0).u32(0).u16(5).tag('~abc');
    for (let i = 1; i < 16; i++) epi.u32(0);
    epi.u32(0).u32(0).u32(0).u32(0).u32(0).tag('ISHD').u32(0x101).u32(0).u32(0xffffffff).u32(0);
    const bufs = [new Uint8Array(0), epi.bytes(), ...Array.from({ length: 8 }, () => new Uint8Array(0))];
    const sid = new W().tag('OSID').u32(0x115).u32(0).u32(16);
    let p = 16;
    for (const b of bufs) { sid.u32(b.length).u32(p + 8).raw(b); p += 8 + b.length; }
    const mlib = chunkFile('MLIB', [{ tag: 'MATS', children: [{ tag: 'MATE', children: [
      { tag: 'INFO', data: new W().u32(1).tag('~abc').bytes() },
      { tag: 'BLOK', children: [{ tag: 'RSDB', data: new W().tag('REND').u32(0).u32(1).tag('BASE').u32(0x22000099).u32(0).bytes() }] },
    ] }] }]);
    const files: [number, Uint8Array][] = [[0x38000001, eprf], [0x4000000a, sid.bytes()], [0x22000077, mlib]];
    const store = await synthStore(files);
    const wasm = await MxoWasm.load(readFileSync(new URL('../public/wasm/mxo.wasm', import.meta.url)));
    const ctx = createBuildContext(store, mergeMaterialLibraries([mlib]), wasm);
    const sector = { index: 3, path: 's/x', name: 'x', min: [1000, 0, 2000], max: [2000, 100, 3000], ssr: 0, sid: 0x4000000a, sidi: 0, sidg: 0, nav: 0, cod: 0 } as any;
    const t0 = await buildExterior(ctx, sector, 0, DEFAULT_TIERS[0]);
    const t2 = await buildExterior(ctx, sector, 2, DEFAULT_TIERS[2]);
    expect(t0.stats.triangles).toBe(4);
    expect(t2.stats.triangles).toBe(2);
    expect(bundleTextures(t0).textures).toEqual([0x22000099]);
    expect(t0.styles[0]).toMatchObject({ alphaTest: true, cull: 'none' }); // default style for a missing .rsa
    // placed: quarter turn 1 maps local (x, z) -> (z, -x), pivot (100, 0, 200) + corner (1000, 0, 2000)
    expect(t0.min[0]).toBeCloseTo(1100); expect(t0.max[2]).toBeCloseTo(2200);
  });
});

async function synthStore(files: [number, Uint8Array][]): Promise<AssetStore> {
  // rezmap.ltb with one string ("p.pkb") and the records in one pack, following src/formats/rezmap.ts.
  const pack = new W();
  const recs: { rid: number; off: number; size: number }[] = [];
  for (const [rid, b] of files) { recs.push({ rid, off: pack.length, size: b.length }); pack.raw(b); }
  const blob = new W().str('p.pkb').u8(0);
  const w = new W().u32(0x00050019).u32(0).u32(0).u32(0).u32(0).u32(4).u32(blob.length).u32(recs.length * 56);
  w.u32(0).raw(blob.bytes());
  const buckets = new Map<number, typeof recs>();
  for (const r of recs) { const k = r.rid & 0x3ff; buckets.set(k, [...(buckets.get(k) ?? []), r]); }
  let at = 0;
  const order: typeof recs = [];
  for (let b = 0; b < 1024; b++) { const list = buckets.get(b) ?? []; w.u32(at * 56).u32(list.length); at += list.length; order.push(...list); }
  for (const r of order) { w.u32(r.rid).u32(4).u32(1); for (let i = 0; i < 8; i++) w.u32(0); w.u32(0).u32(r.off).u32(r.size); }
  const fs = new MemoryFS().set('rezmap.ltb', w.bytes()).set('packmaps/p.pkb', pack.bytes());
  return AssetStore.open(fs);
}
