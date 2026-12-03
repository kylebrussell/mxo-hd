/**
 * What the lane A windows share inside one HUD: the ItemsModel, the GOB ability fields, the item actions (each one a
 * record from src/net/items.ts) and a selection that moves between the inventory, paper doll and other windows.
 */
import type { HudCore } from '../core';
import * as I from '../../net/items';
import { abilityLoadRecord } from '../../net/game';
import { ItemsModel } from './model';

export interface ItemsSend {
  equip(bagSlot: number, worn?: number): void;
  unequip(worn: number, bagSlot?: number): void;
  move(from: number, to: number): void;
  merge(from: number, to: number): void;
  split(from: number, amount: number, to?: number): void;
  recycle(slot: number): void;
  /** Uses an item: a known pill through the cast path (80 b9 with the item slot), anything else through 80 c6. */
  use(slot: number): void;
  /** [parity] #27 a mission ticket from the bag: 59 <slot> (client.dll 0x621ed550). */
  ticket(slot: number): void;
  lootAll(): void;
  /** One row of the loot window (81 1b, mxo-hd PR 1189; not a stock-client record). */
  lootOne(item: { goid: number; instance: number }): void;
  lootClose(): void;
  openCorpse(view: number, spawn: number): void;
  storage(from: number, to: number, deposit: boolean): void;
  upgrade(ability: number, slot: number, levels: number): void;
  raise(raises: { attribute: number; points: number }[]): void;
  dismissBuff(ability: number): void;
  /** One 80 ae load with several abilities (an ability and the owned prerequisites it needs, as the client batches them). */
  loadBatch(entries: { slot: number; id: number; level: number }[]): void;
  /** One 80 ae unload of every row that holds the ability (the archive can hold an ability twice). */
  unloadBatch(entries: { slot: number; id: number }[]): void;
}

export interface ItemsContext {
  core: HudCore;
  model: ItemsModel;
  send: ItemsSend;
  /** GOB fields of an ability (memory cost, level cap, upgrade cost inputs …). */
  fields(id: number): Promise<Record<string, number>>;
  /** Fields already loaded (synchronous), or undefined while they load (a re-render follows). */
  fieldsNow(id: number): Record<string, number> | undefined;
  /** GOB fields of an item/tool GOID (BaseDamage, Range, NonTradeable, ActivatedAbility …). */
  itemFields(goid: number): Promise<Record<string, number>>;
  /** Item fields already loaded (synchronous), or undefined while they load. */
  itemFieldsNow(goid: number): Record<string, number> | undefined;
  /** A short-lived notice for the windows (the server's refusal, "click again to recycle" …). */
  notice: { text: string; until: number } | null;
  log: { at: number; text: string; rpc: string }[];
  dispose(): void;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

export function createItemsContext(core: HudCore, rerender: () => void): ItemsContext {
  const model = new ItemsModel(core.client, core.state);
  const offModel = model.on(rerender);
  const log: ItemsContext['log'] = [];
  const rpc = (b: Uint8Array, what: string) => {
    if (!core.client.open) return;
    core.client.rpc(b);
    log.push({ at: performance.now(), text: what, rpc: hex(b) });
    if (log.length > 200) log.shift();
  };
  const ready = new Map<number, Record<string, number>>();
  const readyItem = new Map<number, Record<string, number>>();
  const fields = async (id: number) => {
    // the page's one GOB field reader (GameData.abilityFields; the buff bar reads it too)
    const f = await core.data.abilityFields(id);
    if (!ready.has(id)) { ready.set(id, f); rerender(); }
    return f;
  };
  const itemFields = async (goid: number) => {
    const f = await core.data.itemFields(goid);
    if (!readyItem.has(goid)) { readyItem.set(goid, f); rerender(); }
    return f;
  };
  const send: ItemsSend = {
    equip: (s, w = I.AUTO_SLOT) => rpc(I.equipRecord(s, w), `equip ${s} → ${w.toString(16)}`),
    unequip: (w, s = 0) => rpc(I.unequipRecord(w, s), `unequip ${w.toString(16)} → ${s}`),
    move: (a, b) => { if (I.isWorn(a) && I.isBag(b)) send.unequip(a, b); else if (I.isBag(a) && I.isWorn(b)) send.equip(a, b); else rpc(new Uint8Array([0x65, a & 0xff, a >> 8, b & 0xff, b >> 8]), `move ${a} → ${b}`); },
    merge: (a, b) => rpc(I.mergeRecord(a, b), `merge ${a} → ${b}`),
    split: (a, n, to = I.AUTO_SLOT) => rpc(I.splitRecord(a, to, n), `split ${n} from ${a}`),
    recycle: (s) => rpc(I.recycleRecord(s), `recycle ${s}`),
    use(slot) {
      const it = core.state.inventory.get(slot);
      const pill = it && I.PILLS[it.goid];
      if (pill) rpc(I.itemCastRecord(pill.ability, slot), `use ${it!.goid} (cast ${pill.ability} from slot ${slot})`);
      else rpc(I.pillRecord(slot), `use slot ${slot}`);
    },
    ticket: (slot) => rpc(I.missionTicketRecord(slot), `mission ticket in slot ${slot}`),
    lootAll: () => { model.lootPending = 'all'; rpc(I.lootTakeAllRecord(), 'loot: take all'); },
    lootOne: (it) => { model.lootPending = 'one'; rpc(I.lootTakeOneRecord(model.loot?.listId ?? 0, it.goid, it.instance), `loot: take ${it.goid}${it.instance ? ` (instance 0x${it.instance.toString(16)})` : ''}`); },
    lootClose: () => { rpc(I.lootCloseRecord(), 'loot: close'); if (model.loot) model.loot.open = false; rerender(); },
    openCorpse: (v, sp) => rpc(I.corpseOpenRecord(v, sp), `loot corpse ${v}`),
    storage: (a, b, dep) => rpc(I.storageMoveRecord(a, b, dep), `${dep ? 'deposit' : 'withdraw'} ${a} → ${b}`),
    upgrade: (id, slot, n) => rpc(I.upgradeRecord(id, slot, n), `upgrade ${id} +${n}`),
    raise: (r) => { model.pendingRaise = r.map((x) => ({ ...x })); rpc(I.raiseAttributesRecord(r), `raise ${r.map((x) => `${x.attribute.toString(16)}+${x.points}`).join(' ')}`); },
    dismissBuff: (id) => rpc(I.dismissBuffRecord(id), `dismiss buff ${id}`),
    loadBatch: (e) => rpc(abilityLoadRecord(e), `load ${e.map((x) => x.id).join(' + ')}`),
    unloadBatch: (e) => rpc(abilityLoadRecord(e.map((x) => ({ ...x, level: 0 })), true), `unload ${e.map((x) => `${x.id}@${x.slot}`).join(' + ')}`),
  };
  return {
    core, model, send,
    fields, fieldsNow: (id) => { const f = ready.get(id); if (!f) void fields(id); return f; },
    itemFields, itemFieldsNow: (goid) => { const f = readyItem.get(goid); if (!f) void itemFields(goid); return f; },
    notice: null, log,
    dispose() { offModel(); model.dispose(); },
  };
}
