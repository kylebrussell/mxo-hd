import { describe, expect, it } from 'vitest';
import { W } from './synth';
import * as I from '../src/net/items';
import { parseFieldTables, readRecordFields } from '../src/ui/install/gob-fields';
import { archive, memoryUsed } from '../src/ui/items/abilities';
import { upgradeCeiling } from '../src/ui/items/levelup';
import { encodeRsi } from '../src/formats/rsil';

// Synthetic bytes only, built from the server's packet builders cited in src/net/items.ts.
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

describe('item and equipment records', () => {
  it('encodes equip, unequip, split, merge, recycle and moves as the server parses them', () => {
    expect(hex(I.equipRecord(4))).toBe('63 04 6b');
    expect(hex(I.equipRecord(4, I.EQUIP.coat))).toBe('63 04 65');
    expect(hex(I.unequipRecord(I.EQUIP.hat, 9))).toBe('64 61 09');
    expect(hex(I.splitRecord(3, I.AUTO_SLOT, 6))).toBe('68 03 6b 06 00 00 00 00');
    expect(hex(I.mergeRecord(3, 17))).toBe('67 03 00 11 00 00');
    expect(hex(I.recycleRecord(5))).toBe('5d 05 00 01 01');
    expect(hex(I.storageMoveRecord(2, 0x6b, true))).toBe('62 02 00 6b 00 01');
  });
  it('knows bags 1–96 and the worn slots', () => {
    expect(I.bagSlots(0)[0]).toBe(1);
    expect(I.bagSlots(5)[15]).toBe(96);
    expect(I.isWorn(0x61) && I.isWorn(0x6a) && !I.isWorn(0x6b) && !I.isWorn(96)).toBe(true);
    expect(I.EQUIP_NAME[0x69]).toBe('weapon');
  });
  it('builds the pill cast with the item slot and the plain pill use', () => {
    const c = I.itemCastRecord(188, 7);
    expect(c.length).toBe(43);
    expect(hex(c.subarray(0, 8))).toBe('80 b9 bc 00 02 00 00 00');
    expect([c[36], c[37], c[38]]).toEqual([0x08, 7, 0x01]);
    expect(hex(I.pillRecord(7))).toBe('80 c6 07 00');
    expect(I.PILLS[39412]).toMatchObject({ ability: 188, level: 20 });
  });
  it('reads the storage remove flag and storage adds', () => {
    expect(I.parseItemRemoved(new Uint8Array([0x5f, 0x03, 0x00, 0x00]))).toEqual({ slot: 3, bag: false });
    expect(I.parseItemRemoved(new Uint8Array([0x5f, 0x03, 0x00, 0x01]))).toEqual({ slot: 3, bag: true });
    const v = (0x84000000 | (7332 << 7) | 11) >>> 0;
    const add = new W().u8(0x5e).u16(4).u32(0).u32(v).u8(0).bytes();
    expect(I.parseStorageAdd(add)).toEqual({ slot: 4, value: v });
    expect(I.isStoredCode(v) && !I.isAbilityDescriptor(v)).toBe(true);
    expect(I.storedCode(v)).toEqual({ goid: 7332, count: 12 });
    expect(I.isAbilityDescriptor((0x80000000 | (2 << 10) | 50) >>> 0)).toBe(true);
    const st = new W().u8(0x81).u8(0x18).u8(1).u8(0).u32(0x0c00029c).bytes();
    expect(I.parseStorageStatus(st)).toEqual({ single: true, abilityCode: false, status: 0x0c00029c });
  });
});

describe('corpse loot', () => {
  it('parses the loot window, the accepted list and the close', () => {
    const win = new W().u8(0x81).u8(0x19).u32(0).u16(0x10).u32(250).u32(0).u16(2)
      .raw([0, 0, 0, 0]).u32(7332).raw([0, 0, 0, 8]).u32(9001).bytes();
    expect(I.parseLootWindow(win)).toEqual({ titleId: 0, info: 250, listId: 0, items: [{ flags: 0, goid: 7332, mission: false, instance: 0 }, { flags: 8, goid: 9001, mission: true, instance: 0x08000000 }] });
    const acc = new W().u8(0x81).u8(0x20).u16(12).u32(0).u32(0).u16(1).raw([0, 0, 0, 0]).u32(7332).bytes();
    expect(I.parseLootAccepted(acc)).toEqual({ status: 0, info: 0, claimed: [7332], rows: [{ goid: 7332, instance: 0 }] });
    // 81 1b take one (PR 1189): ListID, ObjectID = GOID, InstanceData = the row's leading u32 (0x08 flag: mission item)
    expect(hex(I.lootTakeOneRecord(0, 7332, 0))).toBe('81 1b 00 00 00 00 a4 1c 00 00 00 00 00 00');
    expect(hex(I.lootTakeOneRecord(0, 9001, 0x08000000))).toBe('81 1b 00 00 00 00 29 23 00 00 00 00 00 08');
    expect(I.lootTakeOneRecord(0, 1, 0).length).toBe(14);
    // the server's own reply bytes for a single take (NpcLootTests): one claimed row, no Information
    expect(I.parseLootAccepted(new Uint8Array([0x81, 0x20, 0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0xa4, 0x1c, 0, 0]))).toMatchObject({ info: 0, claimed: [7332] });
    expect(I.isLootClosed(new Uint8Array([0x81, 0x1a]))).toBe(true);
    expect(hex(I.lootTakeAllRecord())).toBe('81 1f');
    expect(hex(I.corpseOpenRecord(17, 3))).toBe('80 c7 11 00 03 00 05 00');
    // a mission container names its title (a client string id)
    const titled = win.slice(); new DataView(titled.buffer).setUint32(2, 0x76000287, true);
    expect(I.parseLootWindow(titled)?.titleId).toBe(0x76000287);
    // a truncated window is rejected
    expect(I.parseLootWindow(win.subarray(0, 20))).toBeNull();
  });
});

describe('abilities, upgrades and memory', () => {
  it('uses the client memory table and the experience thresholds', () => {
    expect(I.memoryCapacity(1)).toBe(16);
    expect(I.memoryCapacity(10)).toBe(40);
    expect(I.memoryCapacity(30)).toBe(60);
    expect(I.memoryCapacity(50)).toBe(100);
    expect(I.experienceForLevel(2)).toBe(500);
    expect(I.experienceForLevel(3)).toBe(5000);
    expect(I.experienceForLevel(4)).toBe(21000);
    expect(I.levelForExperience(1_282_500)).toBe(10);
    expect(I.levelForExperience(1_282_499)).toBe(9);
    expect(I.levelForExperience(0, 7)).toBe(7);
  });
  it('prices an upgrade as AbilityTraining.Step does', () => {
    expect(I.upgradeCost(0, 1, 0)).toBe(200);
    expect(I.upgradeCost(1, 2, 0)).toBe(200 * 4 + 200 * 9);
    expect(I.upgradeCost(4, 1, 1)).toBe(200 * 25 * 2);
    expect(I.upgradeCost(4, 1, 2, 1.5)).toBe(Math.trunc(200 * 25 * 4 * 1.5));
    expect(upgradeCeiling(5, 12, 0)).toBe(7);
    expect(upgradeCeiling(5, 12, 8)).toBe(3);
    expect(upgradeCeiling(50, 50, 0)).toBe(0);
  });
  it('encodes 80 b7 and reads 80 b8', () => {
    expect(hex(I.upgradeRecord(0x1dd, 0x137, 1))).toBe('80 b7 dd 01 37 01 01');
    expect(I.parseUpgraded(new Uint8Array([0x80, 0xb8, 2, 0, 3, 0, 0, 0, 0, 0]))).toEqual({ ability: 2, level: 3, status: 0 });
    expect(I.parseUpgraded(new W().u8(0x80).u8(0xb8).u16(2).u16(2).u32(I.FAILURE_STATUS).bytes())!.status).toBe(I.FAILURE_STATUS);
  });
  it('lists the archive without stored code and sums memory', () => {
    const d = (id: number, l: number) => (0x80000000 | (id << 10) | l) >>> 0;
    const known = [{ slot: 0, descriptor: d(2, 10), id: 2, level: 10 }, { slot: 1, descriptor: d(198, 1), id: 198, level: 1 },
      { slot: 2, descriptor: d(198, 1), id: 198, level: 1 }, { slot: 3, descriptor: (0x84000000 | (7332 << 7)) >>> 0, id: 0, level: 0 }];
    const loaded = new Map([[0, { id: 2, level: 10 }]]);
    const rows = archive(known, loaded);
    expect(rows.map((r) => [r.id, r.loaded])).toEqual([[2, true], [198, false]]);
    expect(memoryUsed(new Map([[0, { id: 2 }], [5, { id: 198 }], [6, { id: 198 }]]), (id) => (id === 2 ? 0 : 3))).toBe(3);
    expect(memoryUsed(loaded, () => undefined)).toBeUndefined();
  });
});

describe('attributes and level-up', () => {
  it('encodes 80 b5 as the retail capture and reads 80 b6', () => {
    expect(hex(I.raiseAttributesRecord([{ attribute: 0x51, points: 1 }]))).toBe('80 b5 04 00 01 00 00 51 00 00 00 01');
    const ok = new W().u8(0x80).u8(0xb6).u16(8).u32(0).u16(2).u8(0).u32(0x51).u8(13).u8(0).u32(0x54).u8(9).bytes();
    expect(I.parseAttributeReply(ok)).toEqual({ status: 0, raised: [{ attribute: 0x51, level: 13 }, { attribute: 0x54, level: 9 }] });
    const no = new W().u8(0x80).u8(0xb6).u16(8).u32(I.FAILURE_STATUS).u16(0).bytes();
    expect(I.parseAttributeReply(no)).toEqual({ status: I.FAILURE_STATUS, raised: [] });
    expect(I.attributePoints(20)).toBe(19);
  });
  it('reads the 81 8c advice', () => {
    const a = new Uint8Array([0x81, 0x8c, 0, 0, 0, 0, 0x2e, 0, 0, 0x80, 0x0e, 0, 1, 0, 1, 0, 0]);
    expect(I.parseAdvice(a)).toEqual({ stringId: 0x8000002e });
  });
  it('reads exclusive buffs and encodes the dismiss', () => {
    expect(I.parseExclusive(new Uint8Array([0x80, 0xbd, 0x05, 12, 0, 0, 0, 0, 0, 0, 1]))).toEqual({ ability: 12, on: true });
    expect(hex(I.dismissBuffRecord(12))).toBe('80 bb 0c 00');
  });
  it('diffs two RSIs by field', () => {
    const a = encodeRsi({ sex: 0, body: 1, coat: 3, coatcolor: 2, hair: 4 });
    const b = encodeRsi({ sex: 0, body: 1, coat: 22, coatcolor: 10, hair: 4 });
    expect(I.rsiDiff(a, b)).toEqual({ coat: [3, 22], coatcolor: [2, 10] });
  });
});

describe('GOB named fields', () => {
  /** A tables section with one table (u8 cost at 0, f32 recast at 4, u32 cap at 8) and a record using it. */
  function gob() {
    const row = (w: W, name: string, type: number, off: number) => w.u32(name.length).str(name).u32(type).u32(off).u32(0);
    const t = new W().u32(1).u16(4);
    row(t, 'Ability/InventoryMemCost', 3, 0); row(t, 'Ability/Pad', 3, 1); row(t, 'Ability/RecastTime', 1, 4); row(t, 'Ability/AbilityLevelCap', 8, 8);
    const storage = new W().u8(5).u8(0).u8(0).u8(0).f32(60).u32(-3 >>> 0).bytes();
    const rec = new W().u32(4).str('Test').u32(0).u32(0).u32(0).u32(0).u32(storage.length).u16(0).u16(0).u16(0).u16(0).u32(storage.length).raw(storage).bytes();
    return { tables: t.bytes(), rec };
  }
  it('finds field offsets, derives widths by type and reads values', () => {
    const { tables, rec } = gob();
    const t = parseFieldTables(tables, ['Ability/InventoryMemCost', 'Ability/RecastTime', 'Ability/AbilityLevelCap']);
    expect(t[0].get('Ability/InventoryMemCost')).toEqual({ type: 3, offset: 0, width: 1 });
    expect(t[0].get('Ability/RecastTime')!.width).toBe(4);
    expect(readRecordFields(rec, t)).toEqual({ 'Ability/InventoryMemCost': 5, 'Ability/RecastTime': 60, 'Ability/AbilityLevelCap': -3 });
  });
});

import { ItemsModel } from '../src/ui/items/model';
import { HudState } from '../src/ui/state';
import type { ProxyClient, ProxyEvent } from '../src/net/client';

describe('items model', () => {
  function fake() {
    const listeners = new Set<(e: ProxyEvent) => void>();
    const client = { open: true, creations: [], rpcs: [] as { src: string; bytes: Uint8Array; at: number }[], views: [] as { src: string; bytes: Uint8Array; at: number }[],
      on(f: (e: ProxyEvent) => void) { listeners.add(f); return () => listeners.delete(f); }, rpc() {} } as unknown as ProxyClient & { rpcs: any[]; views: any[] };
    const emitRpc = (bytes: Uint8Array) => { client.rpcs.push({ src: 'self', bytes, at: 1 }); for (const f of listeners) f({ t: 'rpc', src: 'self' } as ProxyEvent); };
    const emitView = (bytes: Uint8Array) => { client.views.push({ src: 'self', bytes, at: 1 }); for (const f of listeners) f({ t: 'view', src: 'self' } as ProxyEvent); };
    const hud = new HudState(client);
    return { client, hud, model: new ItemsModel(client, hud), emitRpc, emitView };
  }
  it('takes own-view vitals from decoded updates (a Hyper Jump reply: state and attributes)', () => {
    const { hud } = fake();
    let changes = 0;
    hud.on(() => changes++);
    hud.self.is = 100; hud.self.isMax = 100; hud.self.maxHealth = 1100;
    hud.onSelfAttrs({ InnerStrengthAvailable: new Uint8Array([80, 0]) });
    expect(hud.self).toMatchObject({ is: 80, isMax: 100, maxHealth: 1100 });
    expect(changes).toBe(1);
    hud.onSelfAttrs({ InnerStrengthAvailable: new Uint8Array([80, 0]), JumpFlags: new Uint8Array([4, 0]) });
    expect(changes).toBe(1); // nothing changed: no re-render
  });
  it('follows loot, attribute raises, storage and the own RSI', () => {
    const { hud, model, emitRpc, emitView } = fake();
    emitRpc(new Uint8Array([0x81, 0x1a]));
    emitRpc(new W().u8(0x81).u8(0x19).u32(0).u16(0x10).u32(40).u32(0).u16(1).raw([0, 0, 0, 0]).u32(7332).bytes());
    expect(model.loot).toMatchObject({ open: true, info: 40, items: [{ goid: 7332 }] });
    emitRpc(new W().u8(0x81).u8(0x20).u16(12).u32(0).u32(0).u16(1).raw([0, 0, 0, 0]).u32(7332).bytes());
    expect(model.loot).toMatchObject({ items: [], taken: [7332], infoTaken: 40, info: 0 });
    // A single take (81 1b → 81 20): that row only, the mission row by its flag; the Information stays for Take All.
    emitRpc(new W().u8(0x81).u8(0x19).u32(0).u16(0x10).u32(40).u32(0).u16(3).raw([0, 0, 0, 0]).u32(7332).raw([0, 0, 0, 8]).u32(9001).raw([0, 0, 0, 0]).u32(7332).bytes());
    model.lootPending = 'one';
    emitRpc(new W().u8(0x81).u8(0x20).u16(12).u32(0).u32(0).u16(1).raw([0, 0, 0, 0]).u32(7332).bytes());
    expect(model.loot).toMatchObject({ info: 40, infoTaken: 0, taken: [7332] });
    expect(model.loot!.items.map((i) => [i.goid, i.mission])).toEqual([[9001, true], [7332, false]]);
    model.lootPending = 'one';
    emitRpc(new W().u8(0x81).u8(0x20).u16(12).u32(0).u32(0).u16(1).raw([0, 0, 0, 8]).u32(9001).bytes());
    expect(model.loot!.items.map((i) => i.goid)).toEqual([7332]);
    expect(model.loot!.info).toBe(40);
    model.lootPending = 'all';
    emitRpc(new W().u8(0x81).u8(0x20).u16(12).u32(0).u32(0).u16(1).raw([0, 0, 0, 0]).u32(7332).bytes());
    expect(model.loot).toMatchObject({ items: [], info: 0, infoTaken: 40 });

    hud.attributes.set(0x51, 28);
    model.pendingRaise = [{ attribute: 0x51, points: 2 }];
    emitRpc(new W().u8(0x80).u8(0xb6).u16(8).u32(0).u16(1).u8(0).u32(0x51).u8(14).bytes());
    expect(hud.attributes.get(0x51)).toBe(30);
    expect(model.attributeReplies[0].ok).toBe(true);

    const code = (0x84000000 | (7332 << 7) | 3) >>> 0;
    emitRpc(new W().u8(0x5e).u16(9).u32(0).u32(code).u8(0).bytes());
    expect(model.storage.get(9)).toEqual({ slot: 9, goid: 7332, count: 4 });
    expect(hud.inventory.has(9)).toBe(false); // not a bag item
    emitRpc(new Uint8Array([0x5f, 9, 0, 0]));
    expect(model.storage.has(9)).toBe(false);
    // 81 18: a refused move outside the Loading Area (InvalidTransaction), then a done one.
    emitRpc(new Uint8Array([0x81, 0x18, 0x00, 0x00, 0x9c, 0x02, 0x00, 0x0c]));
    emitRpc(new Uint8Array([0x81, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]));
    expect(model.storageStatus.map((s) => s.status)).toEqual([0x0c00029c, 0]);
    expect(I.STORAGE_STATUS[0x0c00029c]).toMatch(/Loading Area/);

    // Own view: 02 00 02, group masks 80 01 = RSIDescription (attribute 7), 15 bytes.
    const rsi = encodeRsi({ sex: 0, body: 1, coat: 22, coatcolor: 10 });
    const rsi15 = new Uint8Array(15); rsi15.set(rsi);
    emitView(new W().u8(0x02).u8(0x00).u8(0x02).u8(0x80).u8(0x01).raw(rsi15).bytes());
    expect(model.rsi && Array.from(model.rsi)).toEqual(Array.from(rsi15));
    expect(model.rsiChanges.length).toBe(1);
  });
});

import { EffectWatcher } from '../src/combat/effects';
describe('ability effects', () => {
  it('plays an effect once per new EffectCounter, never on creation', () => {
    const plays: [number, number][] = [];
    const w = new EffectWatcher((e, fx) => { plays.push([e, fx]); });
    expect(w.observe(5, 0x280005b9, 3, true)).toBe(false);
    expect(w.observe(5, 0x280005b9, 3)).toBe(false);
    expect(w.observe(5, 0x280005b9, 4)).toBe(true);
    expect(w.observe(5, 0, 5)).toBe(false);
    w.forget(5);
    expect(w.observe(5, 0x28000656, 9)).toBe(false);
    expect(plays).toEqual([[5, 0x280005b9]]);
  });
});
