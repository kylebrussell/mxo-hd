import { describe, expect, it } from 'vitest';
import { parseSkeleton } from '../src/formats/ska';
import { parseMga } from '../src/formats/mga';
import { parseMoa, moaMeshes } from '../src/formats/moa';
import { parseAna } from '../src/formats/ana';
import { clipNames, parseAnimTable, resolveClip } from '../src/formats/animtbl';
import { RSI_BITS_FEMALE, RSI_BITS_MALE, RSI_FIELDS, RsiValues, conditionHolds, decodeRsi, encodeRsi, parseRsiLibrary } from '../src/formats/rsil';
import { Rig } from '../src/character/rig';
import { AnimationPlayer, Locomotion, bindClip, groundIdle, sampleClip } from '../src/character/animation';
import { fromRotTrans, invertAffine, mul, quatFromMat, slerp, transformPoint, yawQuat } from '../src/character/math';
import { materialTraits } from '../src/character/material';
import { CharacterLibrary } from '../src/character/library';
import { Character } from '../src/character/character';
import { AssetStore } from '../src/assets';
import { MemoryFS } from '../src/vfs';
import * as S from './synth';
import * as C from './charsynth';

const SKEL = 0x24000001, PP = 0x240000dd;
const bones: C.SBone[] = [
  { name: 'Null', parent: -1, pos: [0, 0, 0], retarget: { skel: PP, t: [0, 0, 0] } },
  { name: 'translation', parent: 0, pos: [0, 10, 0], retarget: { skel: PP, t: [0, 5, 0] } },
  { name: 'Head', parent: 1, pos: [0, 60, 0] },
  { name: 'Left_hand', parent: 1, pos: [-20, 0, 0] },
];
const close = (a: ArrayLike<number>, b: number[], eps = 1e-4) => b.forEach((x, i) => expect(a[i]).toBeCloseTo(x, -Math.log10(eps)));

describe('.ska', () => {
  it('reads bones, bind matrices, retarget offsets and children', () => {
    const sk = parseSkeleton(C.skaFile(bones));
    expect(sk.name).toBe('skeleton');
    expect(sk.bones.map((b) => [b.name, b.parent])).toEqual([['Null', -1], ['translation', 0], ['Head', 1], ['Left_hand', 1]]);
    expect([...sk.bones[2].bindGlobal.slice(12, 15)]).toEqual([0, 70, 0]);
    expect([...sk.bones[2].inverseBind.slice(12, 15)]).toEqual([-0, -70, -0]);
    expect(sk.bones[1].retarget).toHaveLength(1);
    expect(sk.bones[1].retarget[0].skeleton).toBe(PP);
    expect(sk.bones[1].children).toEqual([2, 3]);
  });
  it('rejects trailing bytes', () => {
    const b = C.skaFile(bones);
    expect(() => parseSkeleton(new Uint8Array([...b, 0]))).toThrow(/trailing/);
  });
});

describe('.mga', () => {
  const tri = [0, 1, 2];
  it('decodes rigid, palette-skinned and group-skinned LODs and skips empty slots', () => {
    const m = parseMga(C.mgaFile([
      { kind: 4, distance: 1500, bone: 2, uvSets: 2, verts: [{ p: [1, 2, 3], uv: [0.25, 0.5] }, { p: [4, 5, 6] }, { p: [7, 8, 9] }], idx: tri },
      { kind: 5, distance: 2500, palette: [3, 1, 2], influences: 3, idx: tri, verts: [
        { p: [0, 0, 0], w: [0.5, 0.25], b: [0, 2, 1, 0] }, { p: [1, 0, 0], w: [1, 0], b: [1, 0, 0, 0] }, { p: [0, 1, 0], w: [0, 0], b: [0, 0, 2, 0] }] },
      { kind: 5, distance: 6000, influences: 2, idx: tri, verts: [{ p: [0, 0, 0], w: [0.75] }, { p: [1, 0, 0], w: [1] }, { p: [0, 1, 0], w: [1] }],
        groups: [{ first: 0, count: 2, bones: [1, 2] }, { first: 2, count: 1, bones: [3, 0xff] }] },
      { kind: 0xff, distance: 12000 },
    ]));
    expect(m.lods).toHaveLength(3);
    const [rigid, pal, grp] = m.lods;
    expect(rigid).toMatchObject({ kind: 4, distance: 1500, vertexCount: 3, uvSets: 2, bones: [2] });
    expect([...rigid.positions.slice(0, 3)]).toEqual([1, 2, 3]);
    expect([...rigid.uvs2.slice(0, 2)]).toEqual([0.75, 1]);
    expect([...rigid.joints.slice(0, 4)]).toEqual([2, 2, 2, 2]);
    expect([...rigid.weights.slice(0, 4)]).toEqual([1, 0, 0, 0]);
    expect([...pal.joints.slice(0, 3)]).toEqual([3, 2, 1]);
    close(pal.weights.slice(0, 4), [0.5, 0.25, 0.25, 0]);
    expect([...pal.joints.slice(8, 11)]).toEqual([3, 3, 2]);
    close(pal.weights.slice(8, 12), [0, 0, 1, 0]);
    expect(pal.bones).toEqual([1, 2, 3]);
    close(grp.weights.slice(0, 4), [0.75, 0.25, 0, 0]);
    expect([...grp.joints.slice(0, 2)]).toEqual([1, 2]);
    expect(grp.joints[8]).toBe(3);
    close(grp.weights.slice(8, 12), [1, 0, 0, 0]);
    expect([...grp.indices]).toEqual(tri);
  });
  it('rejects out-of-range indices', () => {
    expect(() => parseMga(C.mgaFile([{ kind: 4, distance: 1, bone: 0, verts: [{ p: [0, 0, 0] }], idx: [0, 0, 5] }]))).toThrow(/index/);
  });
});

describe('.moa', () => {
  it('reads groups, skeleton, parts with textures/params, and attached children', () => {
    const m = parseMoa(C.moaFile({ groups: [0x24000006], skeleton: SKEL, parts: [
      { mesh: 0x30000001, material: 'SCMO', textures: [['BASE', 0x30000002], ['CMAP', 0x30000003]], params: [['CMC1', [1, 0.5, 0.25, 0]]] },
    ], children: [{ name: 'LHand', skeleton: 0x24000002, parentBone: 3, parts: [{ mesh: 0x30000004, material: 'DEFA' }] }] }));
    expect(m).toMatchObject({ name: '', animGroups: [0x24000006], skeleton: SKEL, animTable: 0x2400002d, parentBone: -1, rotation: [0, 0, 0, 1] });
    expect(m.parts[0]).toMatchObject({ mesh: 0x30000001, library: 0x24000143, material: 'SCMO', textures: { BASE: 0x30000002, CMAP: 0x30000003 } });
    expect(m.parts[0].params.CMC1).toEqual([1, 0.5, 0.25, 0]);
    expect(m.children[0]).toMatchObject({ name: 'LHand', parentBone: 3, skeleton: 0x24000002 });
    expect(moaMeshes(m)).toEqual([0x30000001, 0x30000004]);
  });
});

describe('.ana and .tbl', () => {
  it('reads events and position/rotation keys', () => {
    const a = parseAna(C.anaFile(1000, PP, [
      { name: 'translation', keys: [{ t: 0, pos: [1, 2, 3], rot: [0, 0, 0, 1] }, { t: 1000, rot: [0, 1, 0, 0] }] },
    ], [[300, 'sound left_footstep']]));
    expect(a).toMatchObject({ flags: 1, duration: 1, skeleton: PP, events: [{ time: 0.3, text: 'sound left_footstep' }] });
    expect(a.tracks[0].name).toBe('translation');
    expect([...a.tracks[0].posTimes]).toEqual([0]);
    expect([...a.tracks[0].rotTimes]).toEqual([0, 1]);
    expect([...a.tracks[0].rot.slice(4)]).toEqual([0, 1, 0, 0]);
  });
  it('resolves clip names through a model\'s groups, then the default group', () => {
    const t = parseAnimTable(C.tblFile([['Stand_Idle1', 7], ['Stand_WalkF', 8]], 0x100, [
      { folder: 'shared', rid: 0x100, clips: [[7, 0xa1], [8, 0xa2]] },
      { folder: 'resource\\characters\\shared-female\\', rid: 0x200, clips: [[7, 0xb1]] },
    ]));
    expect(t.groups).toHaveLength(2);
    expect(resolveClip(t, 'Stand_Idle1', [0x200])).toBe(0xb1);
    expect(resolveClip(t, 'Stand_WalkF', [0x200])).toBe(0xa2);
    expect(resolveClip(t, 'Stand_Idle1', [])).toBe(0xa1);
    expect(resolveClip(t, 'Nope', [])).toBeUndefined();
    expect(clipNames(t, [0x200])).toEqual(['Stand_Idle1', 'Stand_WalkF']);
  });
});

describe('RSI', () => {
  const zero = Object.fromEntries(RSI_FIELDS.map((f) => [f, 0])) as Record<string, number>;
  it('round-trips the 13-byte bit layout for both sexes', () => {
    const f = { ...zero, sex: 1, body: 2, hat: 5, face: 3, shirt: 33, coat: 9, leggings: 4, shirtcolor: 40, tattoo: 6, facialdetailcolor: 7 } as RsiValues;
    const b = encodeRsi(f);
    expect(b).toHaveLength(13);
    expect(decodeRsi(b)).toEqual(f);
    const m = { ...zero, sex: 0, body: 1, coat: 44, shoes: 50, facialdetail: 9 } as RsiValues;
    expect(decodeRsi(encodeRsi(m))).toEqual(m);
  });
  it('matches hds PacketsUtils.getRSIBytes (MSB-first, 0 before a 5-bit shirt, 00 before a 3-bit tattoo)', () => {
    // hds male: sex1 body2 hat6 face5 '0' shirt5 coat6 pants5 shoes6 gloves5 glasses5 hair5 facialdetail4 shirtcolor6
    // pantscolor5 coatcolor5 shoecolor4 glassescolor4 haircolor5 skintone5 '00' tattoo3 facialdetailcolor3 '000000'
    const v = { sex: 0, body: 1, hat: 44, face: 2, shirt: 7, coat: 12, pants: 3, shoes: 9, gloves: 1, glasses: 2, hair: 11, facialdetail: 5,
      shirtcolor: 33, pantscolor: 4, coatcolor: 17, shoecolor: 6, glassescolor: 2, haircolor: 19, skintone: 21, tattoo: 5, facialdetailcolor: 6 };
    const bits = [[v.sex, 1], [v.body, 2], [v.hat, 6], [v.face, 5], [0, 1], [v.shirt, 5], [v.coat, 6], [v.pants, 5], [v.shoes, 6], [v.gloves, 5],
      [v.glasses, 5], [v.hair, 5], [v.facialdetail, 4], [v.shirtcolor, 6], [v.pantscolor, 5], [v.coatcolor, 5], [v.shoecolor, 4], [v.glassescolor, 4],
      [v.haircolor, 5], [v.skintone, 5], [0, 2], [v.tattoo, 3], [v.facialdetailcolor, 3], [0, 6]].map(([x, n]) => x.toString(2).padStart(n, '0')).join('');
    const bytes = new Uint8Array(bits.match(/.{8}/g)!.map((s) => parseInt(s, 2)));
    const d = decodeRsi(bytes);
    expect(d).toMatchObject({ sex: 0, body: 1, hat: 44, face: 2, shirt: 7, coat: 12, gloves: 1, facialdetail: 5, skintone: 21, tattoo: 5, facialdetailcolor: 6 });
    expect(RSI_BITS_MALE.reduce((a, b) => a + b, 3)).toBe(98);
    expect(RSI_BITS_FEMALE.reduce((a, b) => a + b, 3)).toBe(101);
  });
  it('evaluates variant conditions', () => {
    const chosen = { COAT: 'coat_open_2', HANDS: 'long_glove_1', SHOES: 'boots' };
    expect(conditionHolds('', chosen)).toBe(true);
    expect(conditionHolds('COAT= coat_open_1 OR  COAT= coat_open_2', chosen)).toBe(true);
    expect(conditionHolds('COAT= coat_none AND  HANDS= long_glove_1', chosen)).toBe(false);
    expect(conditionHolds('SHOES= boots AND  HANDS= long_glove_1', chosen)).toBe(true);
  });
  it('hides the leg layer under pants but keeps it for skirts, bare legs and missing pants records', () => {
    const covered = 'NOT_PANTS= legs AND  NOT_PANTS= skirt';
    expect(conditionHolds(covered, { PANTS: 'straight_pants_1' })).toBe(true);
    expect(conditionHolds(covered, { PANTS: 'legs' })).toBe(false);
    expect(conditionHolds(covered, { PANTS: 'Skirt' })).toBe(false);
    expect(conditionHolds(covered, {})).toBe(false);
  });
  it('negates only the tagged comparison in mixed clothing rules', () => {
    const boots = 'PANTS= bootcut AND  NOT_COAT= long_coat_with_pants OR  COAT= kung_fu_outfit';
    expect(conditionHolds(boots, { PANTS: 'bootcut', COAT: 'coat_none' })).toBe(true);
    expect(conditionHolds(boots, { PANTS: 'bootcut', COAT: 'long_coat_with_pants' })).toBe(false);
    expect(conditionHolds(boots, { PANTS: 'shorts', COAT: 'coat_none' })).toBe(false);
    expect(conditionHolds(boots, { PANTS: 'shorts', COAT: 'kung_fu_outfit' })).toBe(true);
    expect(conditionHolds('NOT_SHIRT= dress_with_pants', { SHIRT: '' })).toBe(true);
  });
  it('parses the library: bodies, bit widths, items, components, variants and colour options', () => {
    const lib = parseRsiLibrary(rsiaFixture());
    expect(lib.male.bodies[0]).toMatchObject({ id: 0x6a, name: 'small_male' });
    expect(lib.male.bodies[0].model.skeleton).toBe(SKEL);
    expect(lib.male.bitWidths).toEqual(RSI_BITS_MALE);
    expect(lib.male.items[0].map((i) => i.name)).toEqual(['Shirt None', 'Shirt Red']);
    const comp = lib.categories[0].components.find((c) => c.id === 101)!;
    expect(comp).toMatchObject({ name: 'Shirt Red', tag: 'shirt_red', body: 0x6a });
    expect(comp.variants.map((v) => v.condition)).toEqual(['', 'COAT= long']);
    expect(comp.variants[0].parts[0]).toMatchObject({ mesh: 0x30000010, material: 'PCMS', flags: 2, extra: 0x70 });
    expect(comp.colors[1]).toMatchObject({ material: 'PCMS', params: { CMC1: [1, 0, 0, 0] } });
  });
});

function rsiaFixture(): Uint8Array {
  const items = [[{ id: 100, name: 'Shirt None' }, { id: 101, name: 'Shirt Red' }]];
  return C.rsiaFile({
    bodies: { male: [{ id: 0x6a, name: 'small_male', skeleton: SKEL, groups: [0x200] }], female: [{ id: 0x69, name: 'small_female', skeleton: SKEL, groups: [] }] },
    bits: { male: RSI_BITS_MALE, female: RSI_BITS_FEMALE },
    items: { male: items, female: [[]] },
    categories: [{ name: 'SHIRT', comps: [
      { id: 100, body: 0x6a, name: 'Shirt None', tag: 'none', variants: [{ name: 'default', cond: '', parts: [] }] },
      { id: 101, body: 0x6a, name: 'Shirt Red', tag: 'shirt_red', variants: [
        { name: 'default', cond: '', parts: [{ mesh: 0x30000010, material: 'PCMS', flags: 2, textures: [['BASE', 0x30000020], ['CMAP', 0x30000021]] }] },
        { name: 'coat', cond: 'COAT= long', parts: [] },
      ], colors: [
        { mesh: 0, material: 'PCMS', params: [['CMC1', [1, 1, 1, 0]]] },
        { mesh: 0, material: 'PCMS', params: [['CMC1', [1, 0, 0, 0]]] },
      ] },
    ] }],
  });
}

describe('character math and rig', () => {
  it('matrix helpers agree: inverse, quaternion round trip, slerp, yaw', () => {
    const q = [0, Math.sin(0.4), 0, Math.cos(0.4)];
    const m = fromRotTrans(q, [1, 2, 3]);
    close(mul(m, invertAffine(m)), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    close(quatFromMat(m), q);
    const out = [0, 0, 0, 0];
    slerp([0, 0, 0, 1], 0, [0, 1, 0, 0], 0, 0.5, out);
    close(out, [0, Math.SQRT1_2, 0, Math.SQRT1_2]);
    // yaw +90deg turns the model's +Z (its face) towards +X
    close(transformPoint(fromRotTrans(yawQuat(Math.PI / 2), [0, 0, 0]), [0, 0, 1]), [1, 0, 0]);
  });
  it('bind pose skins to identity; a rotated parent carries its children', () => {
    const rig = new Rig();
    rig.addSkeleton(parseSkeleton(C.skaFile(bones)), SKEL);
    expect(rig.bodyCount).toBe(4);
    expect(rig.bones[2].bindT).toEqual([0, 60, 0]);
    const { t, q } = rig.bindPose();
    const pal = rig.palette(rig.globals(t, q));
    for (let b = 0; b < 4; b++) close(pal.subarray(b * 16, b * 16 + 16), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    // rotate 'translation' 90deg about Z: the head (60 up) swings to -X
    q.set([0, 0, Math.SQRT1_2, Math.SQRT1_2], 4);
    const g = rig.globals(t, q);
    close(g.slice(2 * 16 + 12, 2 * 16 + 15), [-60, 10, 0]);
    // a vertex at the head's bind position follows it through the palette
    close(transformPoint(rig.palette(g), [0, 70, 0], 2 * 16), [-60, 10, 0]);
  });
  it('attaches a child skeleton at a parent bone', () => {
    const rig = new Rig();
    rig.addSkeleton(parseSkeleton(C.skaFile(bones)), SKEL);
    const base = rig.addSkeleton(parseSkeleton(C.skaFile([{ name: 'LHand', parent: -1, pos: [0, 0, 0] }, { name: 'LIndex', parent: 0, pos: [-5, 0, 0] }])), 0x24000002, 3);
    expect(base).toBe(4);
    expect(rig.bodyCount).toBe(4);
    const { t, q } = rig.bindPose();
    const g = rig.globals(t, q);
    close(g.slice(5 * 16 + 12, 5 * 16 + 15), [-25, 10, 0]); // hand bone (-20,10,0) + finger (-5,0,0)
  });
});

describe('animation', () => {
  it('lifts a buried idle to the bind foot height without mutating shared animation data', () => {
    const r = new Rig();
    r.addSkeleton(parseSkeleton(C.skaFile([
      { name: 'translation', parent: -1, pos: [0, 0, 0] },
      { name: 'Left_foot', parent: 0, pos: [-5, -48, 0] },
      { name: 'Right_foot', parent: 0, pos: [5, -48, 0] },
    ])), SKEL);
    const idle = bindClip('idle', parseAna(C.anaFile(1000, SKEL, [
      { name: 'translation', keys: [{ t: 0, pos: [0, -43, 0] }, { t: 1000, pos: [0, -41, 0] }] },
    ])), r);
    const fixed = groundIdle(idle, r, 54);
    expect(fixed.tracks[0].pos[1]).toBeCloseTo(0);
    expect(fixed.tracks[0].pos[4]).toBeCloseTo(2);
    expect(idle.tracks[0].pos[1]).toBeCloseTo(-43);
    expect(groundIdle(fixed, r, 54)).toBe(fixed);
  });
  const rig = () => { const r = new Rig(); r.addSkeleton(parseSkeleton(C.skaFile(bones)), SKEL); return r; };
  const half = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  it('retargets shared-skeleton translations, samples lerp/slerp and removes root motion', () => {
    const r = rig();
    const ana = parseAna(C.anaFile(1000, PP, [
      { name: 'null', keys: [{ t: 0, pos: [0, 0, 0] }, { t: 1000, pos: [0, 0, 200] }] },
      { name: 'translation', keys: [{ t: 0, pos: [0, 4, 0], rot: [0, 0, 0, 1] }, { t: 1000, pos: [0, 8, 0], rot: half }] },
      { name: 'NotInRig', keys: [{ t: 0, rot: [0, 0, 0, 1] }] },
    ]));
    const clip = bindClip('test', ana, r);
    expect(clip.tracks).toHaveLength(2);
    expect(clip.rootMotion).toEqual([0, 0, 200]);
    expect(clip.naturalSpeed).toBeCloseTo(200);
    const { t, q } = r.bindPose();
    sampleClip(clip, 0.5, t, q);
    close(t.slice(0, 3), [0, 0, 0]); // root travel removed: plays in place
    close(t.slice(3, 6), [0, 11, 0]); // lerp(4, 8) + retarget offset 5
    const s = Math.sin(Math.PI / 8), c = Math.cos(Math.PI / 8);
    close(q.slice(4, 8), [0, 0, s, c]);
    const kept = bindClip('test', ana, r, true);
    sampleClip(kept, 0.5, t, q);
    close(t.slice(0, 3), [0, 0, 100]);
  });
  it('cross-fades between clips and loops', () => {
    const r = rig();
    const mk = (name: string, rot: number[]) => bindClip(name, parseAna(C.anaFile(1000, SKEL, [{ name: 'Head', keys: [{ t: 0, rot }, { t: 1000, rot }] }])), r);
    const a = mk('a', [0, 0, 0, 1]), b = mk('b', half);
    const p = new AnimationPlayer(r);
    p.play(a, { fade: 0 });
    p.update(0.25);
    p.play(b, { fade: 0.5 });
    p.update(0.25); // halfway through the fade
    expect(p.activeLayers.map((l) => [l.name, +l.weight.toFixed(2)])).toEqual([['a', 0.5], ['b', 0.5]]);
    const s = Math.sin(Math.PI / 8), c = Math.cos(Math.PI / 8);
    close(p.localQ.slice(8, 12), [0, 0, s, c]);
    p.update(0.5);
    expect(p.activeLayers.map((l) => l.name)).toEqual(['b']);
    expect(p.currentTime).toBeCloseTo(0.75); // b has played 0.25 + 0.5 s
  });
  it('a zero-dt update after a cut keeps the pose finite (0 x Infinity was NaN)', () => {
    const r = rig();
    const mk = (name: string, rot: number[]) => bindClip(name, parseAna(C.anaFile(1000, SKEL, [{ name: 'Head', keys: [{ t: 0, rot }, { t: 1000, rot }] }])), r);
    const p = new AnimationPlayer(r);
    p.play(mk('a', [0, 0, 0, 1]), { fade: 0 });
    p.update(0.1);
    p.play(mk('b', half), { fade: 0 });
    p.update(0); // e.g. a frame drawn for a check with dt 0
    expect(p.activeLayers.map((l) => [l.name, l.weight])).toEqual([['b', 1]]);
    expect([...p.localQ].every(Number.isFinite)).toBe(true);
  });
  it('a settled player skips re-posing until something plays again (docs/PERF.md frame round 2)', () => {
    const r = rig();
    const mk = (name: string, rot: number[]) => bindClip(name, parseAna(C.anaFile(1000, SKEL, [{ name: 'Head', keys: [{ t: 0, rot: [0, 0, 0, 1] }, { t: 1000, rot }] }])), r);
    const p = new AnimationPlayer(r);
    expect(p.isSettled).toBe(false); // the constructor's bind pose: the first update settles it
    p.update(0.016);
    expect(p.isSettled).toBe(true);
    let v = p.poseVersion;
    p.update(0.016); p.update(0.016);
    expect(p.poseVersion).toBe(v); // nothing to play: no re-pose
    // a one-shot clip (a door opening) poses every frame until it ends, then holds its last frame without re-posing
    let ended = 0;
    p.play(mk('open', half), { loop: false, fade: 0, onEnd: () => ended++ });
    expect(p.isSettled).toBe(false);
    p.update(0.5);
    expect(p.poseVersion).toBe(v + 1);
    expect(p.isSettled).toBe(false);
    p.update(0.6); // past the end
    expect(ended).toBe(1);
    expect(p.isSettled).toBe(true);
    const held = [...p.palette];
    v = p.poseVersion;
    p.update(0.5); p.update(0.5);
    expect(p.poseVersion).toBe(v);
    expect([...p.palette]).toEqual(held);
    close(p.localQ.slice(8, 12), half); // the end pose
    // a looping clip never settles; stop() returns to the bind pose and settles
    p.play(mk('loop', half), { fade: 0 });
    p.update(0.1); p.update(0.1);
    expect(p.isSettled).toBe(false);
    p.stop();
    expect(p.isSettled).toBe(true);
    close(p.localQ.slice(8, 12), [0, 0, 0, 1]);
    // speed 0 holds the pose; setSpeed wakes it
    p.play(mk('loop', half), { fade: 0 });
    p.setSpeed(0); p.update(0.1);
    expect(p.isSettled).toBe(true);
    p.setSpeed(1);
    expect(p.isSettled).toBe(false);
  });
  it('locomotion picks idle, walk and run from speed and scales the rate', () => {
    const r = rig();
    const mk = (name: string) => bindClip(name, parseAna(C.anaFile(1000, SKEL, [{ name: 'Null', keys: [{ t: 0, pos: [0, 0, 0] }, { t: 1000, pos: [0, 0, name === 'run' ? 600 : 180] }] }])), r);
    const p = new AnimationPlayer(r);
    const l = new Locomotion(p, { idle: mk('idle'), walk: mk('walk'), run: mk('run') });
    expect(p.current?.name).toBe('idle');
    l.setSpeed(90); expect(l.state).toBe('walk');
    p.update(1);
    expect(p.activeLayers.at(-1)!.time).toBeCloseTo(0.5); // half speed over a 180 u/s cycle
    l.setSpeed(700); expect([l.state, p.current?.name]).toEqual(['run', 'run']);
    l.setSpeed(0); expect(l.state).toBe('idle');
  });
  it('classifies material tokens', () => {
    expect(materialTraits('ALPH')).toMatchObject({ alphaBlend: true, twoSided: true });
    expect(materialTraits('PCMS')).toMatchObject({ colorMod: true, alphaBlend: false });
    expect(materialTraits('SCD5')).toMatchObject({ colorMod: true, decal: true, decalUV2: true });
    expect(materialTraits('wire').hidden).toBe(true);
  });
});

describe('CharacterLibrary (synthetic install)', () => {
  async function store() {
    const sk = C.skaFile(bones);
    const tri = [0, 1, 2];
    const head = C.mgaFile([{ kind: 4, distance: 1500, bone: 2, verts: [{ p: [0, 70, 0] }, { p: [1, 70, 0] }, { p: [0, 71, 0] }], idx: tri }]);
    const shirt = C.mgaFile([{ kind: 5, distance: 1500, palette: [1, 2], influences: 2, idx: tri, verts: [{ p: [0, -90, 0], w: [1], b: [0, 1] }, { p: [1, 20, 0], w: [1] }, { p: [0, 30, 0], w: [0], b: [0, 1] }] }]);
    const txa = S.txaFile(12, 4, 4, 1);
    const moa = C.moaFile({ groups: [0x200], skeleton: SKEL, parts: [
      { mesh: 0x30000001, material: 'DEFA', textures: [['BASE', 0x30000020]] }, { mesh: 0x30000010, material: 'PCMS', textures: [['BASE', 0x30000020], ['CMAP', 0x30000099]] }] });
    const idle = C.anaFile(1000, SKEL, [{ name: 'Head', keys: [{ t: 0, rot: [0, 0, 0, 1] }] }]);
    const walk = C.anaFile(1000, PP, [{ name: 'Null', keys: [{ t: 0, pos: [0, 0, 0] }, { t: 1000, pos: [0, 0, 180] }] }]);
    const tbl = C.tblFile([['Stand_Idle1', 1], ['Stand_WalkF', 2]], 0x2400013a, [{ folder: 'shared', rid: 0x2400013a, clips: [[1, 0x64000001], [2, 0x64000002]] }]);
    const p = S.pack('chars.pkb', [
      { rid: SKEL, data: sk }, { rid: 0x30000001, data: head }, { rid: 0x30000010, data: shirt }, { rid: 0x30000020, data: txa },
      { rid: 0x58000001, data: moa }, { rid: 0x64000001, data: idle }, { rid: 0x64000002, data: walk }, { rid: 0x2400002d, data: tbl },
      { rid: 0x3a00020e, data: rsiaFixture() },
    ]);
    return AssetStore.open(new MemoryFS().set('rezmap.ltb', S.rezmapFile(p.res)).set('packmaps/chars.pkb', p.bytes));
  }
  it('assembles an NPC from its .moa, with bounds, textures and clips', async () => {
    const lib = new CharacterLibrary(await store());
    const m = await lib.loadMoa(0x58000001);
    expect(m.pieces).toHaveLength(2);
    expect(m.pieces[1].material).toMatchObject({ token: 'PCMS', base: 0x30000020, cmap: 0 }); // CMAP rid absent from the install
    expect([...m.textures.keys()]).toEqual([0x30000020]);
    expect(m.min[1]).toBeCloseTo(-90);
    expect(m.groundOffset).toBeCloseTo(90);
    expect(m.clips).toEqual(['Stand_Idle1', 'Stand_WalkF']);
    const c = new Character(m, { position: [100, 0, 0], yaw: Math.PI / 2 });
    await c.ready;
    c.setSpeed(180);
    expect(c.locomotionState).toBe('walk');
    expect(await c.play('Stand_Idle1')).toBe(true);
    expect(c.locomotionState).toBe('clip Stand_Idle1');
    c.update(2); // one-shot ends, back to walk
    expect(c.locomotionState).toBe('walk');
    expect(await c.play('Missing')).toBe(false);
    close(c.matrix().slice(12, 15), [100, 90, 0]);
  });
  it('assembles a player from RSI values with its colour option', async () => {
    const lib = new CharacterLibrary(await store());
    const zero = Object.fromEntries(RSI_FIELDS.map((f) => [f, 0])) as any;
    const m = await lib.loadRsi(encodeRsi({ ...zero, sex: 0, body: 0, hat: 1, shirtcolor: 1 }));
    expect(m.name).toBe('male small_male');
    expect(m.pieces).toHaveLength(1);
    expect(m.pieces[0].material.tint).toEqual([1, 0, 0]);
    expect(m.animGroups).toEqual([0x200]);
  });
  // docs/PERF.md frame round 30: each read is one round trip to a host; the look's records go out together
  it("asks for a look's records in a few waves, not one after another", async () => {
    const st = await store();
    const read = st.read.bind(st);
    let pending: (() => void)[] = [];
    st.read = (rid: number) => new Promise<Uint8Array>((ok, no) => { pending.push(() => read(rid).then(ok, no)); });
    const waves = async (load: Promise<unknown>) => {
      let done = false, n = 0;
      void load.then(() => { done = true; }, () => { done = true; });
      while (!done) {
        await new Promise((r) => setTimeout(r, 0));
        if (!pending.length) continue;
        const now = pending; pending = []; n++;
        now.forEach((f) => f());
      }
      return n;
    };
    const lib = new CharacterLibrary(st);
    // the .moa itself, then its skeleton, both meshes and both textures, then the animation table
    expect(await waves(lib.loadMoa(0x58000001))).toBeLessThanOrEqual(3);
  });
});
