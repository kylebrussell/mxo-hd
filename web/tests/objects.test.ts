/**
 * World objects: statics from .sid / .sidi, gob model fields, the interaction RPC, door views and the nav gate.
 * Every fixture is SYNTHETIC, built here from the documented layouts (src/world/objects.ts); no game data is used.
 */
import { describe, expect, it } from 'vitest';
import { W } from './synth';
import {
  DOOR_STATE, ObjectIndex, dynamicUseRecord, mxoIdOf, parseModelFields, parseSectorStatics, readLook, sectorStatics,
  staticUseRecord, yawOf,
} from '../src/world/objects';
import { EntityStore } from '../src/game/entities';
import { OBJECT_CLASSES } from '../src/net/schemas';
import { objectClass } from '../src/net/views';
import type { SectorInfo } from '../src/formats/metr';
import type { NavHit } from '../src/world/nav';

const info: SectorInfo = { index: 915, path: 'x/s.sid', name: 's', min: [16000, 0, 0], max: [24000, 8000, 8000], ssr: 0, sid: 1, sidi: 2, sidg: 0, nav: 0, cod: 0 };

/** A 74-byte game-object static: goid, static id, position, quaternion, box, then filler. */
function goRecord(w: W, goid: number, id: number, pos: number[], quat = [0, 0, 0, 1]) {
  w.u32(goid).u32(id); pos.forEach((v) => w.f32(v)); quat.forEach((v) => w.f32(v));
  for (let i = 0; i < 6; i++) w.f32(0);
  w.u32(0xffffffff).u16(0x13).u32(0xffffffff).u16(0xffff).u16(0);
}
/** .sid with one EPI holding a door static (buffer 1) and buffer 3 = one ISHD block + one static. */
function sidFile(): Uint8Array {
  const b1 = new W().u32(1).u32(0x3800009d);
  [400, 0, 100, 400, 0, 100, 450, 30, 150].forEach((v) => b1.i16(v)); // pivot (4000, 0, 1000) x10
  b1.u16(2).u16(0).u32(0).u16(7);
  for (let i = 0; i < 16; i++) b1.tag('\0\0\0\0');
  b1.u32(0);                                            // 8-byte entries
  b1.u32(1); goRecord(b1, 645, 1, [1300, 0, 300]);      // the door, prefab-local
  b1.u32(0).u32(0);                                     // props
  b1.u32(0);                                            // 12-byte entries
  b1.tag('ISHD').u32(0x101).u32(4).u32(0xffffffff).u32(0);
  b1.u32(0);
  const b3 = new W().u32(1).tag('ISHD').u32(0x101).u32(4).u32(0xffffffff).u32(7).u32(1);
  goRecord(b3, 592, 0x1e0, [4700, 400, 600]);
  const bufs = [new Uint8Array(0), b1.bytes(), new Uint8Array(0), b3.bytes(), ...Array.from({ length: 6 }, () => new Uint8Array(0))];
  const head = new W().tag('OSID').u32(0x115).u32(0).u32(0x10);
  for (const b of bufs) { const at = head.length; head.u32(b.length).u32(at + 8).raw(b); }
  return head.bytes();
}

describe('world objects', () => {
  it('places statics from prefab instances and buffer 3 (world positions, server ids)', () => {
    expect(parseSectorStatics(new W().u32(0).u32(0).bytes())).toEqual([]);
    const st = sectorStatics(info, sidFile(), null);
    expect(st.length).toBe(2);
    const door = st.find((o) => o.goid === 645)!;
    // quarter turn 2: (1300, 300) -> (-1300, -300), + pivot (4000, 1000) + sector min (16000, 0)
    expect(door.pos).toEqual([18700, 0, 700]);
    expect(door.mxoId).toBe(0x39300001);
    expect(mxoIdOf(915, 1)).toBe(0x39300001);
    expect(door.door).toBe(true);
    expect(Math.abs(door.yaw)).toBeCloseTo(Math.PI, 5); // identity turned by two quarter turns faces -Z
    const booth = st.find((o) => o.goid === 592)!;
    expect(booth).toMatchObject({ pos: [20700, 400, 600], door: false, source: 'sector', mxoId: 0x393001e0 });
    expect(yawOf([0, Math.SQRT1_2, 0, Math.SQRT1_2])).toBeCloseTo(Math.PI / 2, 5);
  });

  it('builds the static and dynamic use records', () => {
    expect(Array.from(staticUseRecord(0x39300001))).toEqual([0x80, 0xc8, 0x01, 0x00, 0x30, 0x39, 0x03, 0x00]);
    expect(Array.from(dynamicUseRecord(31, 7, 4))).toEqual([0x80, 0xc7, 31, 0, 7, 0, 4, 0]);
  });

  it('reads model fields from gob attribute tables and records', () => {
    const row = (w: W, name: string, type: number, offset: number) => { w.u32(name.length).str(name).u32(type).u32(offset).u32(0); };
    const t = new W().u32(2).u16(1);
    row(t, 'Info/InfoID', 20, 0);
    t.u16(4);
    row(t, 'Model/DescriptionID', 19, 4);
    row(t, 'Model/AnimationID0', 19, 8);
    row(t, 'Model/AnimationID1', 19, 12);
    row(t, 'Model/HalfExtents', 11, 16);
    const tables = parseModelFields(t.bytes());
    expect(Array.from(tables[1])).toEqual([4, 8, 12, -1, -1, 16, -1, -1]);
    const name = 'Door Test';
    const rec = new W().u32(name.length).str(name).u32(0).u32(0).u32(1).u32(0).u8(1).u32(5);
    const stored = new W().u32(0).u32(0x28000704).u32(0x28000196).u32(0x28000198).f32(80).f32(145).f32(15);
    rec.u32(0).u16(0).u16(1).u16(0).u16(0).u32(stored.length).raw(stored.bytes());
    const look = readLook(645, rec.bytes(), tables);
    expect(look).toMatchObject({ goid: 645, name, model: 0x28000704, anims: [0x28000196, 0x28000198, 0, 0], halfExtents: [80, 145, 15] });
  });

  it('separates Crow from the room next door even when both share the same nav mesh', () => {
    const idx = new ObjectIndex();
    const door = sectorStatics(info, sidFile(), null).find(o => o.door)!;
    idx.addStatics(405, [{ ...door, goid: 365, yaw: Math.PI, pos: [58500, 2400, 31800] }]);
    expect(idx.doorClearance([58500, 2495, 31700], 0, 500)).toBeCloseTo(100);
    expect(idx.doorClearance([58500, 2495, 31700], 0, 500, 45)).toBeCloseTo(55);
    expect(idx.doorClearance([58500, 2495, 31780], 0, -50, 45)).toBe(50);
    expect(idx.doorClearance([58500, 2495, 32000], 0, -500)).toBeCloseTo(200);
    expect(idx.doorClearance([58500, 2095, 31700], 0, 500)).toBe(500);
    expect(idx.doorClearance([58700, 2495, 31700], 0, 500)).toBe(500);
    idx.resetIndex();
    expect(idx.doorClearance([58500, 2495, 31700], 0, 500)).toBe(500);
  });

  it('follows a door view through its states and gates the doorway by them', () => {
    const idx = new ObjectIndex();
    idx.addStatics(915, sectorStatics(info, sidFile(), null));
    const door = idx.doorsNear(18700, 0, 700)[0];
    expect(door.goid).toBe(645);
    const hit = {} as NavHit;
    expect(idx.gate(18700, 0, 705, hit, hit)).toBe(true); // closed: no view
    expect(idx.gate(18000, 0, 705, hit, hit)).toBe(false); // no door here

    // The server's door view (as ObjectInteractionHandler + DoorLifecycle send it): an 08 creation naming the
    // static, then the closing and closed states. Built with the generated class-364 schema.
    const cls = objectClass(645)!;
    const u16 = (v: number) => [v & 0xff, v >> 8];
    const u32 = (v: number) => Array.from(new Uint8Array(new Uint32Array([v]).buffer));
    const f64 = (v: number) => Array.from(new Uint8Array(new Float64Array([v]).buffer));
    const vals: Record<string, number[]> = { Position: [...f64(18700), ...f64(145), ...f64(700)], CurrentState: u32(DOOR_STATE.open) };
    const idxs = Object.keys(vals).map((n) => cls.creation.findIndex((a) => a[0] === n)).sort((a, b) => a - b);
    const groups: number[] = [];
    const last = Math.floor(idxs[idxs.length - 1] / 7);
    for (let g = 0; g <= last; g++) {
      const inG = idxs.filter((i) => Math.floor(i / 7) === g);
      groups.push(inG.reduce((m, i) => m | (1 << (i % 7)), g < last ? 0x80 : 0));
      for (const i of inG) groups.push(...vals[cls.creation[i][0]]);
    }
    const create = [...u16(1), 0x08, ...u16(645), ...u32(0x39300001), 3, 0xcd, 0xab, 2, ...groups, ...u16(40), 0x00];
    const store = new EntityStore();
    store.on((w, e) => idx.onEntity(w, e));
    const r = store.ingest(new Uint8Array(create), 0);
    idx.noteCreations(r.events as any);
    expect(r.errors).toEqual([]);
    expect(idx.viewOf(door)?.entity.view).toBe(40);
    expect(idx.doorState(door)).toBe(DOOR_STATE.open);
    expect(idx.doorClearance([18700, 95, 900], 0, -400)).toBe(400);
    expect(idx.gate(18700, 0, 705, hit, hit)).toBe(false);
    expect(OBJECT_CLASSES[364].update[8][0]).toBe('CurrentState');
    store.ingest(new Uint8Array([...u16(40), 0x01, 0x80, 0x02, ...u32(DOOR_STATE.closing)]), 1);
    expect(idx.doorState(door)).toBe(DOOR_STATE.closing);
    expect(idx.doorClearance([18700, 95, 900], 0, -400)).toBeCloseTo(200);
    expect(idx.gate(18700, 0, 705, hit, hit)).toBe(true);
    store.ingest(new Uint8Array([...u16(1), 0x01, ...u16(1), ...u16(40)]), 2);
    expect(idx.viewOf(door)).toBeUndefined();
    expect(idx.views.size).toBe(0);
    expect(idx.stats).toMatchObject({ doors: 1, gateBlocks: 2, gatePasses: 1 });
    expect(idx.past.map((v) => v.history.map((h) => h.state))).toEqual([[DOOR_STATE.open, DOOR_STATE.closing]]);

    // A door stored once per side (same server id, the other side's record): the one view opens both.
    const other = { ...door, key: '915:99', goid: 6954, yaw: 0, source: 'interior' as const };
    idx.addStatics(916, [other]);
    store.ingest(new Uint8Array(create), 3);
    idx.noteCreations(store.ingest(new Uint8Array([...u16(1), 0x01, ...u16(1), ...u16(40)]), 4).events as any);
    const r2 = store.ingest(new Uint8Array(create), 5);
    idx.noteCreations(r2.events as any);
    expect(idx.viewOf(other)?.entity.view).toBe(40);
    expect(idx.doorState(other)).toBe(DOOR_STATE.open);
  });
});
