import { describe, expect, it } from 'vitest';
import { NPC, OBJECT_CLASSES, PLAYER, AttrList } from '../src/net/schemas';
import { CreationHint, GOID_NPC, GOID_PLAYER, attrPosition, attrString, objectClass, parseViewList } from '../src/net/views';
import { EntityStore, lerpYaw } from '../src/game/entities';
import { hex } from '../src/net/protocol';

// SYNTHETIC 03 lists, built from the layouts documented in src/net/views.ts (mxo-hd's view writers).
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => Array.from(new Uint8Array(new Uint32Array([v >>> 0]).buffer));
const f32 = (v: number) => Array.from(new Uint8Array(new Float32Array([v]).buffer));
const f64 = (v: number) => Array.from(new Uint8Array(new Float64Array([v]).buffer));
const name32 = (s: string) => [...Array.from(s, (c) => c.charCodeAt(0)), ...new Array(32 - s.length).fill(0)];
const pos64 = (x: number, y: number, z: number) => [...f64(x), ...f64(y), ...f64(z)];
const pos32 = (x: number, y: number, z: number) => [...f32(x), ...f32(y), ...f32(z)];

/** Attribute groups as GameObject.GetCreationAttributes / GetUpdateAttributes write them (no count byte). */
function groups(list: AttrList, values: Record<string, number[]>): number[] {
  const idx = Object.keys(values).map((n) => {
    const i = list.findIndex((a) => a[0] === n);
    if (i < 0) throw new Error('not in schema: ' + n);
    if (values[n].length !== list[i][1]) throw new Error(`size of ${n}`);
    return i;
  }).sort((a, b) => a - b);
  const last = Math.floor(idx[idx.length - 1] / 7);
  const out: number[] = [];
  for (let g = 0; g <= last; g++) {
    const inG = idx.filter((i) => Math.floor(i / 7) === g);
    out.push(inG.reduce((m, i) => m | (1 << (i % 7)), g < last ? 0x80 : 0));
    for (const i of inG) out.push(...values[list[i][0]]);
  }
  return out;
}
const creation = (goid: number, spawn: number, view: number, list: AttrList, values: Record<string, number[]>, staticId?: number) => [
  ...u16(1), staticId === undefined ? 0x0c : 0x08, ...u16(goid), ...(staticId === undefined ? [] : u32(staticId)), spawn, 0xcd, 0xab,
  Object.keys(values).length, ...groups(list, values), ...u16(view), 0x00,
];
const del = (...views: number[]) => [...u16(1), 0x01, ...u16(views.length), ...views.flatMap(u16)];
const noGoid = () => undefined;

describe('views: 03 list parsing by schema', () => {
  it('reads player and NPC creations, then their movement, in one list', () => {
    const list = new Uint8Array([
      ...creation(GOID_PLAYER, 3, 5, PLAYER.creation, { CharacterName: name32('WebScout'), Position: pos64(17120, 495, 2793), 'Yaw Interval': [64] }),
      ...creation(GOID_NPC, 4, 6, NPC.creation, { CharacterName: name32('Lupine Scrapper'), Position: pos64(17000.5, 495, 2600), Level: [7], IsDead: [0] }),
      // player: part 01 state, flags 0c (yaw, position): SelfViewUpdate.ToForwardedUpdate
      ...u16(5), 0x01, 0x0c, 0x80, ...pos32(17150, 495, 2800),
      // NPC: part 02 state, flags 0e (action, yaw, position): Mob.updateAnimation
      ...u16(6), 0x02, 0x0e, 0x01, 0x40, ...pos32(17010, 495, 2610),
    ]);
    const r = parseViewList(list, { goidOf: noGoid });
    expect(r.errors).toEqual([]);
    expect(r.events.map((e) => e.type)).toEqual(['create', 'create', 'update', 'update']);
    const [p, n, pu, nu] = r.events as any[];
    expect([p.view, p.goid, p.spawn, attrString(p.attrs.CharacterName)]).toEqual([5, 12, 3, 'WebScout']);
    expect(attrPosition(p.attrs.Position)).toEqual([17120, 495, 2793]);
    expect([n.view, n.goid, attrString(n.attrs.CharacterName), n.attrs.Level[0]]).toEqual([6, 599, 'Lupine Scrapper', 7]);
    expect(pu.state).toMatchObject({ flags: 0x0c, yaw: 0x80, pos: [17150, 495, 2800] });
    expect(nu.state).toMatchObject({ flags: 0x0e, action: 1, yaw: 0x40, pos: [17010, 495, 2610] });
    expect(r.events.reduce((s, e) => s + e.length, 0)).toBe(list.length);
  });

  it('reads deletes (one or several views)', () => {
    const r = parseViewList(new Uint8Array([...del(7), ...del(8, 9)]), { goidOf: noGoid });
    expect(r.events).toMatchObject([{ type: 'delete', views: [7] }, { type: 'delete', views: [8, 9] }]);
  });

  it('reads attribute parts: NPC hit and death, another player’s health, the own view’s flags', () => {
    const goid = (v: number) => (v === 6 ? GOID_NPC : v === 5 ? GOID_PLAYER : undefined);
    const list = new Uint8Array([
      // Mob.BuildHitUpdate: 04 80 80 80 40 <health u16>
      ...u16(6), 0x04, 0x80, 0x80, 0x80, 0x40, ...u16(321),
      // ServerPackets.BuildNpcDeathUpdate(): 05 01 c2 02 00 80 80 e0 01 00 00 80 80 03 fd 07 00 00 00 00 00 00
      ...u16(6), 0x05, 0x01, ...groups(NPC.update, { UseCount: [2], StopFollowActiveTracker: [0], IsDead: [1], Health: [0, 0], CurrentState: u32(0x7fd), ConditionStateFlags: u32(0) }),
      // PlayerViewAttributes.Build: another player's Health (update index 18)
      ...u16(5), 0x02, ...groups(PLAYER.update, { Health: u16(450) }),
      // own view: 02 80 80 80 80 80 80 02 <CombatantMode>
      ...u16(2), 0x02, ...groups(PLAYER.self, { CombatantMode: [0x22] }),
    ]);
    const r = parseViewList(list, { goidOf: goid });
    expect(r.errors).toEqual([]);
    const ev = r.events as any[];
    expect(hex(ev[0].attrs.Health)).toBe('4101');
    expect(ev[1].npcByte).toBe(1);
    expect(ev[1].attrs.IsDead[0]).toBe(1);
    expect(hex(ev[1].attrs.CurrentState)).toBe('fd070000');
    // the same bytes as the server's own constant
    expect(hex(list.subarray(ev[1].offset + 2, ev[1].offset + ev[1].length))).toBe('0501c202008080e0010000808003fd07000000000000');
    expect(hex(ev[2].attrs.Health)).toBe('c201');
    expect(ev[3].attrs.CombatantMode[0]).toBe(0x22);
  });

  it('reads state parts with animation blocks, stance, the 0x10 field and own-view time', () => {
    const goid = (v: number) => (v === 6 ? GOID_NPC : v === 5 ? GOID_PLAYER : undefined);
    const list = new Uint8Array([
      // BuildNpcDeathUpdate(seq,…): 07 01 1d <stance u16> <seq> <u16 u16 u16> <yaw> <pos> | part 04
      ...u16(6), 0x07, 0x01, 0x1d, ...u16(0x0d), 9, ...u16(1), ...u16(0x2b), ...u16(0x25), 0x30, ...pos32(1, 2, 3),
      ...groups(NPC.update, { UseCount: [2], StopFollowActiveTracker: [0], IsDead: [1], Health: [0, 0], CurrentState: u32(0x7fd), ConditionStateFlags: u32(0) }),
      // another player sitting (AnimationPackets, retail): 03 2a 0b 40 0a 00 00 10 00 <pos> 80 80 80 80 04 <u32>
      ...u16(5), 0x03, 0x2a, 0x0b, 0x40, 0x0a, 0x00, 0x00, 0x10, 0x00, ...pos32(4, 5, 6), ...groups(PLAYER.update, { ConditionStateFlags: u32(0x200000) }),
      // a /clap seen by another player: 01 2a <counter> 40 00 25 <emote u16> 00 10 00 <pos>
      ...u16(5), 0x01, 0x2a, 0x07, 0x40, 0x00, 0x25, ...u16(4), 0x00, 0x10, 0x00, ...pos32(7, 8, 9),
      // BuildNpcRangedShot: 02 2a <counter> 01 0c <class> 81 00 <target u32> 00 <pos>
      ...u16(6), 0x02, 0x2a, 0x04, 0x01, 0x0c, 0x38, 0x81, 0x00, ...u32(0x00ea0002), 0x00, ...pos32(10, 11, 12),
      // BuildSelfPositionHandoff: 02 00 01 0c <yaw> <pos> <sim ms>
      ...u16(2), 0x01, 0x0c, 0x55, ...pos32(13, 14, 15), ...u32(123456),
    ]);
    const r = parseViewList(list, { goidOf: goid });
    expect(r.errors).toEqual([]);
    const ev = r.events as any[];
    expect(ev[0].state).toMatchObject({ flags: 0x1d, stance: 0x0d, yaw: 0x30, pos: [1, 2, 3] });
    expect(ev[0].attrs.IsDead[0]).toBe(1);
    expect(ev[1].state.block).toMatchObject({ counter: 0x0b, kind: 0x40, stance: 0x0a, action: 0, ability: 0x1000 });
    expect(ev[1].state.pos).toEqual([4, 5, 6]);
    expect(hex(ev[1].attrs.ConditionStateFlags)).toBe('00002000');
    expect(ev[2].state.block).toMatchObject({ action: 0x25, emote: 4, ability: 0x1000 });
    expect(ev[3].state.block).toMatchObject({ kind: 1, action: 0x38, ability: 0x81, target: 0x00ea0002 });
    expect(ev[3].state.pos).toEqual([10, 11, 12]);
    expect(ev[4].state).toMatchObject({ yaw: 0x55, pos: [13, 14, 15], time: 123456 });
  });

  it('creates schema-less objects from the proxy’s decode (sizes from its values)', () => {
    // an object of a class with no generated schema, bound to a static id (08 creation): Position (24), CurrentState (4), one more byte
    const values = [...pos64(100, 200, 300), ...u32(0x960), 1];
    const bytes = [...u16(1), 0x08, ...u16(9999), ...u32(0x12345678), 29, 0xcd, 0xab, 3, 0x80 | 0x03, ...values.slice(0, 28), 0x10, values[28], ...u16(31), 0x00];
    const hints: CreationHint[] = [
      { view: 99, goid: 9999, spawn: 1, attrs: { Position: '00' } }, // unrelated
      { view: 31, goid: 9999, spawn: 29, attrs: { Position: hex(new Uint8Array(values.slice(0, 24))), CurrentState: '60090000', UseCount: '01' } },
    ];
    const r = parseViewList(new Uint8Array([...bytes, ...del(31)]), { goidOf: noGoid, hints });
    expect(r.errors).toEqual([]);
    expect(r.events[0]).toMatchObject({ type: 'create', view: 31, goid: 9999, staticId: 0x12345678, source: 'hint' });
    expect(attrPosition((r.events[0] as any).attrs.Position)).toEqual([100, 200, 300]);
    expect(hints.map((h) => h.view)).toEqual([99]); // the matched hint is used up
    expect(r.events[1]).toMatchObject({ type: 'delete', views: [31] });
  });

  it('reads updates of views it never saw created by a class that makes the rest of the list read', () => {
    const list = new Uint8Array([
      ...u16(40), 0x02, 0x0e, 0x01, 0x10, ...pos32(1, 2, 3), // an NPC we joined late for
      ...u16(41), 0x01, 0x0c, 0x20, ...pos32(4, 5, 6),       // a player we joined late for
      ...u16(13), 0x01, 0x08, ...pos32(7, 8, 9),             // a known player
    ]);
    const r = parseViewList(list, { goidOf: (v) => (v === 13 ? GOID_PLAYER : undefined) });
    expect(r.errors).toEqual([]);
    expect(r.events.map((e: any) => [e.view, e.goid, !!e.guessed])).toEqual([[40, 599, true], [41, 12, true], [13, 12, false]]);
  });

  it('stops at an unreadable entry and resynchronises on the next provable creation', () => {
    const list = new Uint8Array([
      ...u16(6), 0x01, 0x40, 0xaa, 0xbb, // a player state with flag 0x40: layout unknown
      0x11, 0x22,
      ...creation(GOID_NPC, 4, 7, NPC.creation, { CharacterName: name32('Agent Lee'), Position: pos64(1, 2, 3) }),
    ]);
    const r = parseViewList(list, { goidOf: (v) => (v === 6 ? GOID_PLAYER : undefined) });
    expect(r.errors.length).toBe(1);
    expect(r.errors[0].reason).toMatch(/0x40/);
    expect(r.skipped).toBe(8);
    expect(r.events).toMatchObject([{ type: 'create', view: 7, goid: GOID_NPC }]);
  });
});

describe('entities: store and interpolation', () => {
  const mk = (view: number, goid: number, name: string, x: number) =>
    creation(goid, view, view, goid === GOID_NPC ? NPC.creation : PLAYER.creation, { CharacterName: name32(name), Position: pos64(x, 495, 0) });
  const move = (view: number, x: number, z = 0) => [...u16(view), 0x01, 0x08, ...pos32(x, 495, z)];

  it('creates, updates and deletes entities from parsed lists', () => {
    const s = new EntityStore();
    const seen: string[] = [];
    s.on((w, e) => seen.push(`${w} ${e.name}`));
    s.ingest(new Uint8Array([...mk(5, GOID_PLAYER, 'WebScout', 100), ...mk(6, GOID_NPC, 'Agent Lee', 200)]), 0);
    expect([...s.entities.values()].map((e) => [e.view, e.kind, e.name, e.pos])).toEqual([[5, 'player', 'WebScout', [100, 495, 0]], [6, 'npc', 'Agent Lee', [200, 495, 0]]]);
    s.ingest(new Uint8Array(move(5, 150, 10)), 100);
    expect(s.entities.get(5)!.pos).toEqual([150, 495, 10]);
    s.ingest(new Uint8Array(del(5)), 200);
    expect(s.entities.has(5)).toBe(false);
    expect(seen).toEqual(['add WebScout', 'add Agent Lee', 'update WebScout', 'remove WebScout']);
    expect(s.stats).toMatchObject({ creates: 2, updates: 1, deletes: 1, errors: 0 });
  });

  it('interpolates 100 ms behind, extrapolates briefly, then settles on the last position', () => {
    const s = new EntityStore();
    s.ingest(new Uint8Array(mk(5, GOID_PLAYER, 'WebScout', 0)), 0);
    for (let i = 1; i <= 5; i++) s.ingest(new Uint8Array(move(5, i * 45)), i * 100); // 450 units/s at 10 Hz
    const e = s.entities.get(5)!;
    const d = s.delayOf(e);
    expect(d).toBeCloseTo(120, 5);
    // halfway between the snapshots at 300 and 400 ms
    expect(s.sample(e, 350 + d)!.pos[0]).toBeCloseTo(157.5, 5);
    // 100 ms past the newest snapshot: extrapolated forward, at most maxExtrapolateMs
    expect(s.sample(e, 500 + d + 100)!.pos[0]).toBeCloseTo(225 + 45, 5);
    // long after: back on the last known position
    expect(s.sample(e, 500 + d + 1000)!.pos[0]).toBeCloseTo(225, 5);
  });

  it('smooths bunched arrivals (two in one packet, then a gap) into an even walk', () => {
    const s = new EntityStore();
    s.ingest(new Uint8Array(mk(5, GOID_PLAYER, 'WebScout', 0)), 0);
    // sent every 100 ms, 45 units apart (450 units/s); arrivals jitter as seen through the proxy in a browser
    const arrivals = [1000, 1062, 1183, 1306, 1352, 1491, 1617, 1679, 1805, 1913, 1913, 2051, 2176, 2222, 2331, 2426];
    arrivals.forEach((t, i) => s.ingest(new Uint8Array(move(5, (i + 1) * 45)), t));
    const e = s.entities.get(5)!;
    let prev: number | null = null, maxStep = 0;
    for (let t = 1300; t <= 2600; t += 1000 / 60) {
      const x = s.sample(e, t)!.pos[0];
      if (prev !== null) maxStep = Math.max(maxStep, Math.abs(x - prev));
      prev = x;
    }
    expect(maxStep).toBeLessThan(11); // 7.5 per frame at 60 fps when perfectly even; raw arrival times give ~16
    expect(s.sample(e, 5000)!.pos[0]).toBe(16 * 45);
  });

  it('adapts the delay to sparse NPC updates and snaps across teleports', () => {
    const s = new EntityStore();
    s.ingest(new Uint8Array(mk(6, GOID_NPC, 'Agent Lee', 0)), 0);
    const npcMove = (x: number) => [...u16(6), 0x02, 0x0e, 0x01, 0x00, ...pos32(x, 495, 0)];
    for (let i = 1; i <= 4; i++) s.ingest(new Uint8Array(npcMove(i * 46)), i * 500);
    const e = s.entities.get(6)!;
    expect(s.delayOf(e)).toBeCloseTo(600, 5);
    expect(s.sample(e, 1750 + 600)!.pos[0]).toBeCloseTo(46 * 3.5, 5);
    s.ingest(new Uint8Array(npcMove(9000)), 2500);
    expect(e.snaps.length).toBe(1);
    expect(s.sample(e, 2600)!.pos[0]).toBe(9000);
  });

  it('interpolates yaw the short way round', () => {
    expect(lerpYaw(250, 10, 0.5)).toBeCloseTo(2, 5);
    expect(lerpYaw(10, 250, 0.25)).toBeCloseTo(6, 5);
  });
  it('reads door creations and state updates by the generated world-object schema', () => {
    // goid 645 is an AttributeClass364 door in mxo-hd's definitions; PrepareDoor enables Orientation, Position, CurrentState.
    const cls = objectClass(645)!;
    expect(cls.id).toBe(364);
    expect(OBJECT_CLASSES[364].update[8][0]).toBe('CurrentState'); // DoorLifecycle: "update index 8 = CurrentState"
    const created = creation(645, 7, 40, cls.creation, {
      Orientation: [...f32(0), ...f32(0), ...f32(0), ...f32(1)], Position: pos64(19700, 400, 3700), CurrentState: u32(0x834),
    });
    // DoorLifecycle.BuildStateUpdate(closing): <view> 01 80 02 <u32>; then BuildResetUpdate: 01 ff <13 zero bytes> 03 <u32 0> <u32 closed>
    const closing = [...u16(40), 0x01, 0x80, 0x02, ...u32(0x838)];
    const reset = [...u16(40), 0x01, 0xff, ...new Array(13).fill(0), 0x03, ...u32(0), ...u32(0x835)];
    const r = parseViewList(new Uint8Array([...created, ...closing, ...reset, ...del(40)]), { goidOf: noGoid });
    expect(r.errors).toEqual([]);
    expect(r.events[0]).toMatchObject({ type: 'create', view: 40, goid: 645, source: 'schema' });
    expect(attrPosition((r.events[0] as any).attrs.Position)).toEqual([19700, 400, 3700]);
    expect(hex((r.events[0] as any).attrs.CurrentState)).toBe('34080000');
    expect(r.events[1]).toMatchObject({ type: 'update', view: 40, goid: 645, mask: 1 });
    expect(hex((r.events[1] as any).attrs.CurrentState)).toBe('38080000');
    expect(hex((r.events[2] as any).attrs.CurrentState)).toBe('35080000');
    expect(Object.keys((r.events[2] as any).attrs).length).toBe(9);
    expect(r.events[3]).toMatchObject({ type: 'delete', views: [40] });
    // An entity store keeps the latest state.
    const st = new EntityStore();
    st.ingest(new Uint8Array([...created, ...closing]), 0);
    expect(hex(st.entities.get(40)!.attrs.CurrentState)).toBe('38080000');
    expect(st.entities.get(40)!.kind).toBe('object');
  });
});

describe('views: own-view cast animation (action 0x29)', () => {
  it('reads the u32 animation before the ability context, so the position lands right', () => {
    // PlayerPackets.sendPlayerAnimation: 02 00 01 28 <ctr> 40 00 29 <anim u32> 00 01 <x y z f32> <time u32> (then the list end, 00 00)
    const list = new Uint8Array([...u16(2), 0x01, 0x28, 0xcf, 0x40, 0x00, 0x29, ...u32(0x280000a5), 0x00, 0x01, ...pos32(17000, 495, 2300), ...u32(0x201e9f20)]);
    const r = parseViewList(list, { goidOf: () => 12 });
    expect(r.errors).toEqual([]);
    const u = r.events[0] as any;
    expect(u.state.block).toMatchObject({ counter: 0xcf, kind: 0x40, action: 0x29, anim: 0x280000a5, ability: 0x0100 });
    expect(u.state.pos).toEqual([17000, 495, 2300]);
  });
});
