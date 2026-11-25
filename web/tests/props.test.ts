/**
 * [world8] Game-object props (src/world/props.ts): classification, .prop -> one-bone model, placement maths, the
 * nearest / dedupe selection and the interaction hooks' matching. SYNTHETIC data only (no GPU).
 */
import { describe, expect, it } from 'vitest';
import { parseProp } from '../src/formats/mesh';
import { Character } from '../src/character/character';
import { BOOTH_GOID } from '../src/net/session';
import { PROP_TRAITS, PropCharacter, dedupeByServerId, nearestWithin, propCharacterModel, propKind, standsOnGround, tilted } from '../src/world/props';
import { propFile, quad } from './synth';

describe('prop classification', () => {
  it('doors and booths are the objects layer\'s; statics without a gob model are markers', () => {
    expect(propKind({ door: true, goid: 6954 }, { model: 0x1 })).toBe('door');
    expect(propKind({ door: false, goid: BOOTH_GOID }, { model: 0x1 })).toBe('booth');
    expect(propKind({ door: false, goid: 2546 }, { model: 0 })).toBe('nomodel');
    expect(propKind({ door: false, goid: 2546 }, null)).toBe('nomodel');
    expect(propKind({ door: false, goid: 326 }, { model: 0x5c000001 })).toBe('prop');
  });
});

describe('.prop as a one-bone character model', () => {
  it('keeps positions, normals, uvs and indices; every vertex on bone 0 with weight 1; texture per mesh slot', async () => {
    const a = quad(50, 0), b = quad(20, 80);
    const prop = await parseProp(propFile([0x22000001, 0x22000002], [{ slot: 0, ...a }, { slot: 1, ...b }]));
    const tex = new Map([[0x22000001, new Uint8Array(4)]]); // slot 1's texture is not in the install
    const m = propCharacterModel('desk', prop, tex, 0x5c000009);
    expect(m.rig.bones).toHaveLength(1);
    expect(m.pieces).toHaveLength(2);
    const p = m.pieces[0];
    expect(p.lod.vertexCount).toBe(4);
    expect([...p.lod.positions.subarray(0, 3)]).toEqual(a.verts.slice(0, 3));
    expect([...p.lod.uvs.subarray(0, 2)]).toEqual(a.verts.slice(6, 8));
    expect([...p.lod.weights.subarray(0, 8)]).toEqual([1, 0, 0, 0, 1, 0, 0, 0]);
    expect([...p.joints].every((j) => j === 0)).toBe(true);
    expect([...p.lod.indices]).toEqual(a.idx);
    expect(p.material).toMatchObject({ base: 0x22000001, traits: PROP_TRAITS });
    expect(m.pieces[1].material.base).toBe(0);
    expect(m.min[1]).toBe(0); expect(m.max[1]).toBe(80);
    expect(m.groundOffset === 0).toBe(true);
    expect(standsOnGround(m)).toBe(false); // authored on its origin: drawn at the record
    expect(await m.loadClip('Stand_Idle1')).toBeUndefined();
  });

  it('centred models stand on the record origin (doors, cabinets)', () => {
    expect(standsOnGround({ min: [-25, -80, -30] })).toBe(true);
    expect(standsOnGround({ min: [-25, -0.5, -30] })).toBe(false);
  });
});

describe('placement', () => {
  it('a pure-yaw record draws exactly as Character does; a tilted one keeps its full orientation', async () => {
    const prop = await parseProp(propFile([], [{ slot: 0, ...quad(10, 0) }]));
    const model = propCharacterModel('x', prop, new Map());
    const yaw = 0.7;
    const q = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
    const a = new PropCharacter(model, [100, 20, 300], q).matrix();
    const b = new Character(model, { position: [100, 20, 300], yaw }).matrix();
    for (let i = 0; i < 16; i++) expect(a[i]).toBeCloseTo(b[i], 6);
    expect(tilted(q)).toBe(false);
    // 90 degrees about +X: the model's +Y goes to +Z
    const qx = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
    expect(tilted(qx)).toBe(true);
    const m = new PropCharacter(model, [0, 0, 0], qx).matrix();
    expect(m[4]).toBeCloseTo(0); expect(m[5]).toBeCloseTo(0); expect(m[6]).toBeCloseTo(1);
  });
});

describe('selection', () => {
  const at = (x: number, y: number, z: number, mxoId = 0) => ({ pos: [x, y, z], mxoId });
  it('nearestWithin: XZ radius, height window, nearest first, capped', () => {
    const items = [at(300, 0, 0), at(100, 0, 0), at(0, 2000, 50), at(5000, 0, 0), at(0, 0, 200)];
    const r = nearestWithin(items, [0, 0, 0], 1000, 1500, 2);
    expect(r.map((x) => x.d)).toEqual([100, 200]);
    expect(nearestWithin(items, [0, 0, 0], 1000, 1500, 10)).toHaveLength(3);
  });

  it('dedupeByServerId keeps one static per server id per spot (a door-like record stored per side)', () => {
    const l = [at(0, 0, 0, 7), at(1, 0, 1, 7), at(500, 0, 0, 7), at(0, 0, 0, 8)];
    expect(dedupeByServerId(l)).toEqual([l[0], l[2], l[3]]);
  });
});
