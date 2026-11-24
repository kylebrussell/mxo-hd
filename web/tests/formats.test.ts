import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { RezMap } from '../src/formats/rezmap';
import { parseTxa } from '../src/formats/txa';
import { parseChunkFile, walk } from '../src/formats/chunk';
import { parseEprf, parseProp } from '../src/formats/mesh';
import { mergeMaterialLibraries, parseMaterialLibrary } from '../src/formats/mla';
import { osidBuffers, parseSid, quarterTurn } from '../src/formats/sid';
import { parseMetr } from '../src/formats/metr';
import { AssetStore } from '../src/assets';
import { MemoryFS } from '../src/vfs';
import { MxoWasm, bakeVerticesJS } from '../src/wasm';
import { loadDistrict, quatMatrix, quarterTurnMatrix } from '../src/world/district';
import * as S from './synth';

const wasmBytes = () => readFileSync(new URL('../public/wasm/mxo.wasm', import.meta.url));

describe('rezmap.ltb', () => {
  it('indexes packed and loose records through the hash buckets', () => {
    const bytes = S.rezmapFile(
      [{ rid: 0x28000549, pack: 'textures_5.pkb', offset: 100, size: 50 }, { rid: 0x0c0037ef, pack: 'props.pkb', offset: 0, size: 9, type: 0x1e00 }],
      [{ rid: 0x36000400, path: 'resource/music/test.wav' }],
    );
    const m = RezMap.parse(bytes);
    expect(m.version).toBe(0x50019);
    expect(m.records.size).toBe(3);
    expect(m.get(0x28000549)).toMatchObject({ pack: 'textures_5.pkb', offset: 100, size: 50, flags: 4 });
    expect(m.get(0x0c0037ef)).toMatchObject({ pack: 'props.pkb', type: 0x1e00 });
    expect(m.get(0x36000400)).toMatchObject({ path: 'resource/music/test.wav', flags: 1 });
    expect(m.get(0x12345678)).toBeUndefined();
  });

  it('rejects a record area that disagrees with the buckets', () => {
    const bytes = S.rezmapFile([{ rid: 1, pack: 'a.pkb', offset: 0, size: 1 }]);
    const bad = bytes.slice();
    new DataView(bad.buffer).setUint32(0x1c, 112, true);
    expect(() => RezMap.parse(bad)).toThrow();
  });
});

describe('txa', () => {
  it.each([[12, 'bc1', 8], [13, 'bc2', 16], [14, 'bc3', 16]] as const)('decodes the mip chain of format %i', (code, fmt, bb) => {
    const t = parseTxa(S.txaFile(code, 64, 32, 5));
    expect(t.format).toBe(fmt);
    expect(t.mips.map((m) => [m.width, m.height])).toEqual([[64, 32], [32, 16], [16, 8], [8, 4], [4, 2]]);
    expect(t.mips[0]).toMatchObject({ offset: 0x26, size: 16 * 8 * bb });
    expect(t.mips[4].size).toBe(bb); // 4x2 still occupies one block
  });
  it('handles uncompressed A8R8G8B8', () => {
    const t = parseTxa(S.txaFile(1, 32, 32, 6));
    expect(t.format).toBe('bgra8');
    expect(t.mips[5]).toMatchObject({ width: 1, height: 1, size: 4 });
  });
  it('rejects truncated files and unknown formats', () => {
    const f = S.txaFile(12, 16, 16, 1);
    expect(() => parseTxa(f.subarray(0, f.length - 1))).toThrow();
    const bad = f.slice(); bad[0x1c] = 99;
    expect(() => parseTxa(bad)).toThrow(/format/);
  });
});

describe('chunk files', () => {
  it('walks nodes and leaves, new (0x20) and old (0x80) headers', () => {
    for (const old of [false, true]) {
      const f = S.chunkFile('NODE', [{ tag: 'NODE', children: [{ tag: 'LEAF', data: new Uint8Array([1, 2, 3]) }, { tag: 'EMPT', children: [] }] }], old);
      const roots = parseChunkFile(f);
      expect(roots.map((c) => c.tag)).toEqual(['NODE']);
      expect([...walk(roots)].map((c) => `${c.tag}:${c.leaf}:${c.size}`)).toEqual(['NODE:false:27', 'LEAF:true:3', 'EMPT:false:0']);
    }
  });
  it('rejects a child that overruns its parent', () => {
    const f = S.chunkFile('TEST', [{ tag: 'LEAF', data: new Uint8Array(8) }]);
    new DataView(f.buffer).setUint32(0x24, 999, true);
    expect(() => parseChunkFile(f)).toThrow(/overruns/);
  });
});

describe('props and prefabs', () => {
  it('inflates SMSH meshes and keeps texture slots', async () => {
    const q = S.quad(50);
    for (const old of [false, true]) {
      const p = await parseProp(S.propFile([0x28000001, 0x28000002], [{ slot: 0, ...q }, { slot: 1, ...q }], old));
      expect(p.textures).toEqual([0x28000001, 0x28000002]);
      expect(p.meshes.map((m) => [m.slot, m.vertexCount, m.triangleCount])).toEqual([[0, 4, 2], [1, 4, 2]]);
      expect(Array.from(p.meshes[0].vertices.subarray(8, 16))).toEqual([50, 0, 0, 0, 1, 0, 1, 0]);
      expect(Array.from(p.meshes[1].indices)).toEqual(q.idx);
      expect(p.bboxMax).toEqual([100, 10, 100]);
    }
  });
  it('reads LODs, slots and skips placeholder meshes in .eprf', () => {
    const q = S.quad(10);
    const placeholder = S.eprfMesh(0, q); placeholder.data![0] = 0xff; placeholder.data![1] = 0x7f;
    const e = parseEprf(S.eprfFile([{ distance: 0, meshes: [S.eprfMesh(0, q), S.eprfMesh(3, q), placeholder] }, { distance: 6000, meshes: [S.eprfMesh(1, q)] }], 4));
    expect(e.materialSlots).toBe(4);
    expect(e.lods.map((l) => l.distance)).toEqual([0, 6000]);
    expect(e.lods[0].meshes.map((m) => m.slot)).toEqual([0, 3]);
  });
  it('rejects out-of-range indices', () => {
    const q = S.quad(10); q.idx[2] = 9;
    expect(() => parseEprf(S.eprfFile([{ distance: 0, meshes: [S.eprfMesh(0, q)] }], 1))).toThrow(/index/);
  });
});

describe('material libraries', () => {
  it('maps 4-char material names to base textures, first library wins', () => {
    const a = S.mlaFile([{ name: '~05x', base: 0x4a0000ea }, { name: 'DEFE', base: 0 }]);
    const b = S.mlaFile([{ name: '~05x', base: 1 }, { name: '~23c', base: 0x28000777 }]);
    expect(parseMaterialLibrary(a).get('~05x')).toMatchObject({ base: 0x4a0000ea, renderStyle: 0x04000001, category: 1 });
    const m = mergeMaterialLibraries([a, b]);
    expect(m.get('~05x')!.base).toBe(0x4a0000ea);
    expect(m.get('~23c')!.base).toBe(0x28000777);
  });
});

describe('sector files', () => {
  it('walks EPI records byte-exactly, including nested props and game objects', () => {
    const sid = S.sidFile(
      [{ rid: 0x38000075, pivot: [9000, 0, 6000], rot: 2, tokens: ['~05x', '~021'], gos: 2, props: [{ rid: 0x2c00065e, pos: [698, 395, 997], tris: 3 }] },
       { rid: 0x380008ba, pivot: [8000, 0, 1000], rot: 0, tokens: [] }],
      [{ rid: 0x0c0037ef, pos: [8620, 4, 2500], quat: [0, -Math.SQRT1_2, 0, Math.SQRT1_2], tokens: ['~0GA'] }],
    );
    expect(osidBuffers(sid)).toHaveLength(10);
    const s = parseSid(sid);
    expect(s.prefabs).toHaveLength(2);
    expect(s.prefabs[0]).toMatchObject({ rid: 0x38000075, pivot: [9000, 0, 6000], rotation: 2, instanceId: 7 });
    expect(s.prefabs[0].tokens.slice(0, 3)).toEqual(['~05x', '~021', '']);
    expect(s.prefabs[0].gameObjects.map((g) => [g.goid, g.staticId])).toEqual([[359, 1], [359, 2]]);
    expect(s.prefabs[0].props[0]).toMatchObject({ rid: 0x2c00065e, position: [698, 395, 997], bakedTriangles: 3 });
    expect(s.props[0].tokens[0]).toBe('~0GA');
    expect(s.props[0].rotation[1]).toBeCloseTo(-Math.SQRT1_2);
  });
  it('detects a desynchronised record', () => {
    const sid = S.sidFile([{ rid: 1, pivot: [0, 0, 0], rot: 0, tokens: [] }], []);
    const bad = sid.slice();
    const at = bad.findIndex((_, i) => bad[i] === 0x49 && bad[i + 1] === 0x53 && bad[i + 2] === 0x48 && bad[i + 3] === 0x44);
    bad[at] = 0x58;
    expect(() => parseSid(bad)).toThrow(/ISHD/);
  });
  it('applies quarter turns like the client', () => {
    expect([0, 1, 2, 3].map((r) => quarterTurn(1, 2, r))).toEqual([[1, 2], [2, -1], [-1, -2], [-2, 1]]);
  });
  it('reads sector boxes and resource ids from .metr', () => {
    const m = parseMetr(S.metrFile([{ index: 3, path: 'Resource\\worlds\\x\\x_3', min: [1000, 0, 2000], max: [2000, 10, 3000], sid: 0x0c008ba0 }]));
    expect(m[0]).toMatchObject({ index: 3, name: 'x_3', path: 'Resource/worlds/x/x_3', min: [1000, 0, 2000], sid: 0x0c008ba0 });
  });
});

describe('wasm hot paths', () => {
  it('bakeVertices matches the JS reference', async () => {
    const w = await MxoWasm.load(wasmBytes());
    const q = S.quad(10, 5);
    const verts = new Float32Array(q.verts);
    const m = quatMatrix([0, Math.sin(0.4), 0, Math.cos(0.4)], [100, 20, -30]);
    const r = w.bake([{ vertices: verts, indices: new Uint16Array(q.idx), matrix: m }, { vertices: verts, indices: new Uint16Array(q.idx), matrix: quarterTurnMatrix(1, [0, 0, 0]) }]);
    const ref = new Float32Array(verts.length);
    bakeVerticesJS(verts, m, ref, 0);
    expect(Array.from(r.vertices.subarray(0, 32))).toEqual(Array.from(ref));
    expect(Array.from(r.indices)).toEqual([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    expect(Array.from(r.vertices.subarray(32 + 16, 32 + 19))).toEqual([10, 5, -10]); // vertex 2 of quad, rot 1: (x,z)->(z,-x)
  });
  it('decodes BC1/BC2/BC3 blocks', async () => {
    const w = await MxoWasm.load(wasmBytes());
    // BC1: c0 = pure red (0xf800), c1 = pure blue (0x001f), indices: row0 all 0, row1 all 1, row2 all 2, row3 all 3
    const bc1 = new Uint8Array([0x00, 0xf8, 0x1f, 0x00, 0x00, 0x55, 0xaa, 0xff]);
    const px = w.decodeBC(1, bc1, 4, 4);
    expect(Array.from(px.subarray(0, 4))).toEqual([255, 0, 0, 255]);
    expect(Array.from(px.subarray(16, 20))).toEqual([0, 0, 255, 255]);
    expect(Array.from(px.subarray(32, 36))).toEqual([170, 0, 85, 255]);
    // BC2: explicit 4-bit alpha 0..15 across the block
    const bc2 = new Uint8Array([0x10, 0x32, 0x54, 0x76, 0x98, 0xba, 0xdc, 0xfe, ...bc1]);
    const p2 = w.decodeBC(2, bc2, 4, 4);
    expect([3, 7, 63].map((i) => p2[i])).toEqual([0, 17, 255]);
    // BC3: a0=255 a1=0, pixel 0 index 0 (255), pixel 1 index 1 (0), pixel 2 index 2 (6/7*255+1/7*0)
    const bc3 = new Uint8Array([255, 0, 0b10_001_000, 0, 0, 0, 0, 0, ...bc1]);
    const p3 = w.decodeBC(3, bc3, 4, 4);
    expect([p3[3], p3[7], p3[11]]).toEqual([255, 0, Math.floor((6 * 255) / 7)]);
  });
});

describe('district assembly (synthetic install)', () => {
  it('places prefabs and props, resolves materials and batches by texture', async () => {
    const q = S.quad(100);
    const eprf = S.eprfFile([{ distance: 0, meshes: [S.eprfMesh(0, q), S.eprfMesh(1, q)] }], 2);
    const prop = S.propFile([0x28000003], [{ slot: 0, ...q }]);
    const sid = S.sidFile([{ rid: 0x38000001, pivot: [1000, 0, 2000], rot: 1, tokens: ['~aa1', '~bb2'], props: [{ rid: 0x38000002, pos: [10, 0, 0] }] }],
                          [{ rid: 0x38000002, pos: [500, 0, 500] }]);
    const alt = S.mlaFile([{ name: '~aa1', base: 0x28000001 }, { name: '~bb2', base: 0x28000002 }]);
    const p = S.pack('test.pkb', [{ rid: 0x38000001, data: eprf }, { rid: 0x38000002, data: prop }, { rid: 0x0c000001, data: sid }, { rid: 0x22000077, data: alt }]);
    const fs = new MemoryFS()
      .set('rezmap.ltb', S.rezmapFile(p.res))
      .set('packmaps/test.pkb', p.bytes)
      .set('w.metr', S.metrFile([{ index: 0, path: 'w/w_0', min: [10000, 0, 20000], max: [20000, 0, 30000], sid: 0x0c000001 }]));
    const store = await AssetStore.open(fs);
    const wasm = await MxoWasm.load(wasmBytes());
    const sectors = parseMetr(await store.readPath('w.metr'));
    const g = await loadDistrict(store, wasm, sectors);
    expect(g.stats).toMatchObject({ sectors: 1, prefabInstances: 1, propInstances: 2, triangles: 8, vertices: 16, missing: 0 });
    expect(g.textures.sort()).toEqual([0x28000001, 0x28000002, 0x28000003]);
    // prefab slot 0 vertex 1 (100,0,0) -> rot1 (0,0,-100) + pivot (1000,0,2000) + corner (10000,0,20000)
    const b = g.batches.find((x) => x.texture === 0x28000001)!;
    const v1 = g.vertices.subarray((b.baseVertex + 1) * 8, (b.baseVertex + 1) * 8 + 3);
    expect(Array.from(v1)).toEqual([11000, 0, 21900]);
    expect(b.min).toEqual([11000, 0, 21900]);
  });
});
