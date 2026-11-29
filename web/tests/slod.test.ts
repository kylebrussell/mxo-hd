/** .slod far-LOD meshes, on SYNTHETIC bytes built here from the documented layout (no game data). */
import { describe, expect, it } from 'vitest';
import { W, chunkFile } from './synth';
import { parseSlod, slodRidsFromLta, slodWorldOffset } from '../src/formats/slod';

function rmsh(pos: number[], idx: number[], nvOverride?: number): Uint8Array {
  const nv = nvOverride ?? pos.length / 3, nt = idx.length / 3;
  const size = 20 + pos.length * 4 + idx.length * 2;
  const w = new W().u32(size - 4).u32(size - 8).u32(nv).u32(nt).u32(1);
  pos.forEach((v) => w.f32(v));
  idx.forEach((i) => w.u16(i));
  return w.bytes();
}

function slodFile(data: Uint8Array): Uint8Array {
  return chunkFile('SLOD', [{ tag: 'HEDR', children: [] }, { tag: 'RMSH', data }]);
}

// A unit "roof": two triangles at y = 300, wound so (b - a) x (c - a) points up (+Y) as on real slods.
const ROOF_POS = [0, 300, 0, 0, 300, 100, 100, 300, 100, 100, 300, 0];
const ROOF_IDX = [0, 1, 2, 0, 2, 3];

describe('slod', () => {
  it('parses an RMSH into an 8-float StaticMesh with computed normals and no texture', () => {
    const s = parseSlod(slodFile(rmsh(ROOF_POS, ROOF_IDX)));
    expect(s.meshes).toHaveLength(1);
    const m = s.meshes[0];
    expect(m.vertexCount).toBe(4);
    expect(m.triangleCount).toBe(2);
    expect(m.texture).toBe(0);
    expect(m.slot).toBe(0);
    expect(m.vertices).toHaveLength(32);
    expect([...m.indices]).toEqual(ROOF_IDX);
    // position copied, normal +Y, uv 0
    expect([...m.vertices.subarray(16, 24)]).toEqual([100, 300, 100, 0, 1, 0, 0, 0]);
    expect(s.min).toEqual([0, 300, 0]);
    expect(s.max).toEqual([100, 300, 100]);
  });

  it('treats an empty sector (nv = nt = 0, the 76-byte file) as no meshes', () => {
    const b = slodFile(rmsh([], []));
    expect(b.length).toBe(76);
    const s = parseSlod(b);
    expect(s.meshes).toEqual([]);
    expect(s.min).toEqual([0, 0, 0]);
  });

  it('gives the world offset of the sector origin', () => {
    expect(slodWorldOffset({ min: [98000, -5, 8000] })).toEqual([98000, 0, 8000]);
  });

  it('rejects malformed files', () => {
    expect(() => parseSlod(new Uint8Array(8))).toThrow(/SLOD/);
    // index out of range
    expect(() => parseSlod(slodFile(rmsh(ROOF_POS, [0, 1, 9])))).toThrow(/index/);
    // vertex count claims more data than the chunk holds
    expect(() => parseSlod(slodFile(rmsh(ROOF_POS, ROOF_IDX, 5)))).toThrow(/expected/);
    // size fields inconsistent
    const bad = rmsh(ROOF_POS, ROOF_IDX); bad[0] ^= 1;
    expect(() => parseSlod(slodFile(bad))).toThrow(/size fields/);
    // truncated file
    const full = slodFile(rmsh(ROOF_POS, ROOF_IDX));
    expect(() => parseSlod(full.subarray(0, full.length - 3))).toThrow();
  });

  it('indexes slod rids by sector path from rezmap.lta text', () => {
    const lta = [
      '04000630 00320000 "resource/worlds/final_world/international/it_ecz.slod" packed "packmaps/worlds_8m.pkb" 167',
      '0400062A 002B0000 "resource/worlds/final_world/international/it_ecz.sid" packed "packmaps/worlds_8m.pkb" 164',
      '38003C32 00320000 "resource/worlds/final_world/Slums/Slums_527.slod" packed "packmaps/worlds_5d.pkb" 3',
    ].join('\r\n');
    const m = slodRidsFromLta(lta);
    expect(m.size).toBe(2);
    expect(m.get('resource/worlds/final_world/international/it_ecz')).toBe(0x04000630);
    expect(m.get('resource/worlds/final_world/slums/slums_527')).toBe(0x38003c32);
  });
});
