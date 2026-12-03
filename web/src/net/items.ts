/**
 * Stage 8 gameplay records (protocol 04, little-endian) for inventory, equipment, pills, corpse loot, central storage,
 * ability upgrades, attribute allocation and level-up advice. Every layout names its source in mxo-hd (read-only
 * reference, built as 93bd36ca4 in .local/src-93bd36ca4); docs/STAGE8-ITEMS.md has the walk-through.
 *
 * Opcodes as the server dispatches them (hds/world/Client/MPM/Protocol04Manager.cs, RpcManager.cs): one byte below
 * 0x80, else `80 xx` / `81 xx`.
 */
import { abilityId, abilityLevel } from './margin';
import { decodeRsi } from '../formats/rsil';

const cat = (...parts: (Uint8Array | number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const is2 = (b: Uint8Array, a: number, c: number) => b.length >= 2 && b[0] === a && b[1] === c;

// ---------------------------------------------------------------- inventory and equipment

/** Bag slots 1–96, six bags of 16 (MyWorldDbAccess.GetFirstNewSlot "1-96 (worn items start at 97)"). */
export const BAG_FIRST = 1;
export const BAG_LAST = 96;
export const BAG_SIZE = 16;
export const BAGS = 6;
/** The bag slots of bag `b` (0-based). */
export const bagSlots = (b: number) => Array.from({ length: BAG_SIZE }, (_, i) => BAG_FIRST + b * BAG_SIZE + i);

/** Worn slots (InventoryHandler.processMountItem / processUnmountItem; WeaponSlot 0x69; PvpArchives.BookSlot 0x6a). */
export const EQUIP = {
  hat: 0x61, glasses: 0x62, shirt: 0x63, gloves: 0x64, coat: 0x65, pants: 0x66, leggings: 0x67, shoes: 0x68,
  weapon: 0x69, hack: 0x6a,
} as const;
export type EquipName = keyof typeof EQUIP;
export const EQUIP_NAME: Record<number, EquipName> = Object.fromEntries(Object.entries(EQUIP).map(([k, v]) => [v, k as EquipName]));
/** "Any matching slot" for an equip request, and "no slot / first free" elsewhere (0x6b). */
export const AUTO_SLOT = 0x6b;
export const isWorn = (slot: number) => slot >= EQUIP.hat && slot <= EQUIP.hack;
export const isBag = (slot: number) => slot >= BAG_FIRST && slot <= BAG_LAST;

/**
 * Client 63 equip (InventoryHandler.processMountItem): exactly `63 <bag slot u8> <worn slot u8>`, bag slot 1–96,
 * worn slot 0x61–0x6b (0x6b: the server picks the slot from the item's clothing type, mxoClothing.csv).
 * Answer: `65 <old worn → free bag>` if the slot was taken, the own-view RSIDescription (`02 00 02 80 01 <15 bytes>`),
 * the other-view RSIDescription to watchers, then `65 <bag> <worn> 00`. A weapon (0x69) sets EquippedItemID instead.
 * Refusal: `65 s 00 s 00 00` plus a SYSTEM line.
 */
export const equipRecord = (bagSlot: number, wornSlot = AUTO_SLOT) => new Uint8Array([0x63, bagSlot & 0xff, wornSlot & 0xff]);

/**
 * Client 64 unequip (processUnmountItem): exactly `64 <worn slot u8> <bag slot u8>`, worn 0x61–0x6a, bag ≤ 96. For
 * clothing the server ignores the bag slot and uses the first free one; it zeroes that RSI part (and its colour).
 */
export const unequipRecord = (wornSlot: number, bagSlot = 0) => new Uint8Array([0x64, wornSlot & 0xff, bagSlot & 0xff]);

/** Client 68 split (StackHandler): `68 <src u8> <dst u8: 6b = first free> <amount u32> <central u8>`. */
export const splitRecord = (src: number, dst: number, amount: number, central = false) => cat([0x68, src & 0xff, dst & 0xff], u32(amount), [central ? 1 : 0]);
/** Client 67 merge (StackHandler): `67 <slot1 u16> <slot2 u16> <central u8>`. */
export const mergeRecord = (from: number, to: number, central = false) => cat([0x67], u16(from), u16(to), [central ? 1 : 0]);
/**
 * Client 5d recycle (InventoryHandler.processItemDelete, VendorTrading): exactly `5d <slot u16> <personal u8>
 * <recycle u8>`. Only recycling exists (recycle 0 is refused). Answer `80 e7 <delta i64> 0f000000`, `80 e4`, `5f`.
 */
export const recycleRecord = (slot: number, personal = true) => cat([0x5d], u16(slot), [personal ? 1 : 0, 1]);

/** Server 5f item remove (InventoryPackets.cs 82-89): `5f <slot u16> <01 bag | 00 central storage>`. */
export function parseItemRemoved(rec: Uint8Array): { slot: number; bag: boolean } | null {
  if (rec[0] !== 0x5f || rec.length < 3) return null;
  return { slot: rec[1] | (rec[2] << 8), bag: rec.length < 4 || rec[3] === 1 };
}

/** Server 5e add, as used for central storage (ProgressionPackets.BuildKnownAbilityAdd): `5e <slot u16> 00000000 <value u32> 00`. */
export function parseStorageAdd(rec: Uint8Array): { slot: number; value: number } | null {
  if (rec[0] !== 0x5e || rec.length < 12) return null;
  const v = dv(rec);
  if (v.getUint32(3, true) !== 0) return null;
  return { slot: v.getUint16(1, true), value: v.getUint32(7, true) };
}

// ---------------------------------------------------------------- pills (consumables)

/**
 * Client 80 c6 use item (ClientActionsHandler.Pill): exactly `80 c6 <slot u16>`; the server looks the goid up in
 * ConsumableItems and uses it through the same InventoryHandler.UseItem as the cast path.
 */
export const pillRecord = (slot: number) => cat([0x80, 0xc6], u16(slot));
/**
 * [parity] PARITY-GAPS #27 `59 <bag slot u8>`: a mission ticket used from the bag. client.dll 0x621ed550 sends it, before
 * any other use, for an item whose `Info/GoldenTicketRule` is set ("GoldenTicketStartMission" on the Merovingian
 * tickets 48125 / 48128 / 48131); the server starts the ticket's mission or says why not (hds MissionTickets.Use).
 */
export const missionTicketRecord = (slot: number) => new Uint8Array([0x59, slot & 0xff]);

/**
 * Client 80 b9 cast with an item (ConsumableItems.cs 99-106, docs/ABILITY-USE-RECORD.md): the 41-byte body with the
 * pill's ability id, target = self (view 2), `body[34] = 08` (target slot), `body[35] = <bag slot>`, `body[36] = 01`
 * (from an item). A plain cast ends `08 6b 00`.
 */
export function itemCastRecord(ability: number, slot: number, targetView = 2, targetSpawn = 0): Uint8Array {
  const body = new Uint8Array(41);
  const v = dv(body);
  v.setUint16(0, ability, true); v.setUint16(2, targetView, true); v.setUint16(4, targetSpawn, true);
  body[34] = 0x08; body[35] = slot & 0xff; body[36] = 0x01;
  return cat([0x80, 0xb9], body);
}

/**
 * Pills the server knows (ConsumableItems.cs 51-72, HealthBoostPills.cs 12-66): goid → the ability it casts, the
 * level it needs, and what it does. Health Boosts raise MaxHealth (stat 106) for 600 s with a 30 s own recast.
 */
export const PILLS: Record<number, { ability: number; level?: number; kind: 'heal' | 'boost' | 'antibiotic' | 'sweep'; amount?: number }> = {
  2399: { ability: 190, kind: 'heal' }, 6897: { ability: 191, kind: 'heal' }, 6924: { ability: 192, kind: 'heal' },
  6925: { ability: 193, kind: 'heal' }, 7913: { ability: 511, kind: 'heal' },
  2407: { ability: 187, kind: 'boost', amount: 100 }, 39411: { ability: 672, level: 10, kind: 'boost', amount: 100 },
  39412: { ability: 188, level: 20, kind: 'boost', amount: 200 }, 39413: { ability: 189, level: 30, kind: 'boost', amount: 300 },
  39414: { ability: 673, level: 40, kind: 'boost', amount: 400 },
  39406: { ability: 674, kind: 'antibiotic' }, 39407: { ability: 675, kind: 'antibiotic' }, 39408: { ability: 676, kind: 'antibiotic' },
  39409: { ability: 677, kind: 'antibiotic' }, 39410: { ability: 678, kind: 'antibiotic' }, 38539: { ability: 659, kind: 'sweep' },
};

// ---------------------------------------------------------------- buffs

/** Client 80 bb dismiss a buff (AbilityCancellation.Parse): exactly `80 bb <ability u16>`, ability < 0x1000. */
export const dismissBuffRecord = (ability: number) => cat([0x80, 0xbb], u16(ability));

/** Server 80 bd 05 exclusive (toggle) buff (AbilityCooldowns): `80 bd 05 <ability u16> 00×5 <01 on | 00 off>`. */
export function parseExclusive(rec: Uint8Array): { ability: number; on: boolean } | null {
  if (!is2(rec, 0x80, 0xbd) || rec[2] !== 0x05 || rec.length < 11) return null;
  return { ability: rec[3] | (rec[4] << 8), on: rec[10] === 1 };
}

// ---------------------------------------------------------------- corpse loot

/** Client 81 1f Take All (PlayerHandler.ProcessLootAccepted, no body). */
export const lootTakeAllRecord = () => new Uint8Array([0x81, 0x1f]);
/** Client 81 1a close the container (ClientActionsHandler.CloseContainer, no body). */
export const lootCloseRecord = () => new Uint8Array([0x81, 0x1a]);
/** Client 80 c7 use a dynamic object with action 05: reopen a corpse's loot (ObjectInteractionHandler 327-431). */
export const corpseOpenRecord = (view: number, spawn: number) => cat([0x80, 0xc7], u16(view), u16(spawn), [0x05, 0x00]);

/** A loot row: its leading u32 (`instance`: 0, or 0x08000000 for the mission item) and its GOID. */
export interface LootItem { goid: number; flags: number; mission: boolean; instance: number }

/**
 * Client 81 1b loot one item (mxo-hd PR 1189 NpcLoot.TryTakeOne, RpcManager 0x11b): `81 1b <ListID u32> <ObjectID u32
 * = GOID> <InstanceData u32 = the row's leading u32>`, 14 bytes; flag 0x08 in InstanceData's top byte takes the mission
 * item. The server answers with the same 81 20 as Take All (InfoAmount 0: Information still comes only with Take
 * All). client.dll 7.6005 compiles this record but never sends it (mxo-hd docs/CLIENT-ACTIONS.md "Looting single
 * items"): it is a server route only non-stock clients use; Take All stays the faithful default.
 */
export const lootTakeOneRecord = (listId: number, goid: number, instance: number) => cat([0x81, 0x1b], u32(listId), u32(goid), u32(instance));
/**
 * Server 81 19 loot window (NpcLoot.BuildLootWindow): `81 19 <title string id u32> 1000 <info u32> 00000000 <count u16>`
 * then per item `00 00 00 <flags> <goid u32>` (flags 08 = mission item). The server sends `81 1a` just before it. A
 * corpse's title is 0; a mission container's names it (retail's wardrobe: 0x76000287, src/net/mission.ts parseLoot).
 */
export function parseLootWindow(rec: Uint8Array): { titleId: number; info: number; items: LootItem[]; listId: number } | null {
  if (!is2(rec, 0x81, 0x19) || rec.length < 18) return null;
  const v = dv(rec);
  const info = v.getUint32(8, true);
  const n = v.getUint16(16, true);
  if (18 + n * 8 > rec.length) return null;
  const items: LootItem[] = [];
  for (let i = 0, o = 18; i < n; i++, o += 8) items.push({ flags: rec[o + 3], goid: v.getUint32(o + 4, true), mission: rec[o + 3] === 0x08, instance: v.getUint32(o, true) });
  // The u32 at 12 (0 from NpcLoot) is taken as the list's id for 81 1b; the server doesn't read ListID.
  return { titleId: v.getUint32(2, true), info, items, listId: v.getUint32(12, true) };
}

/**
 * Server 81 20 loot accepted (LootPackets.BuildLootAccepted): `81 20 0c00 <status u32> <info u32> <count u16>` then
 * per claimed item `<4 bytes> <goid u32>`; items that did not fit stay on the corpse and are not listed.
 */
export function parseLootAccepted(rec: Uint8Array): { status: number; info: number; claimed: number[]; rows: { goid: number; instance: number }[] } | null {
  if (!is2(rec, 0x81, 0x20) || rec.length < 14) return null;
  const v = dv(rec);
  const n = v.getUint16(12, true);
  if (14 + n * 8 > rec.length) return null;
  const claimed: number[] = [], rows: { goid: number; instance: number }[] = [];
  for (let i = 0, o = 14; i < n; i++, o += 8) { claimed.push(v.getUint32(o + 4, true)); rows.push({ instance: v.getUint32(o, true), goid: v.getUint32(o + 4, true) }); }
  return { status: v.getUint32(4, true), info: v.getUint32(8, true), claimed, rows };
}
export const isLootClosed = (rec: Uint8Array) => is2(rec, 0x81, 0x1a);

// ---------------------------------------------------------------- central storage (Loading Area only)

/**
 * Client 62 storage move (CentralStorageHandler.ProcessMove): `62 <from u16> <to u16> <direction u8>`; deposit is
 * `62 <bag slot> <storage slot | 6b> 01`, withdraw `62 <storage slot> <bag slot> 00`. Outside the Loading Area the
 * server refuses with InvalidTransaction.
 */
export const storageMoveRecord = (from: number, to: number, deposit: boolean) => cat([0x62], u16(from), u16(to), [deposit ? 1 : 0]);
/** A central-storage entry in margin 07 / 5e: `0x84000000 | goid << 7 | (count - 1)` (CodeStorage; at most 128 per entry). */
export const isStoredCode = (value: number) => ((value >>> 0) & 0xfc000000) >>> 0 === 0x84000000;
export const storedCode = (value: number) => ({ goid: ((value >>> 0) & 0x03ffffff) >>> 7, count: (value & 0x7f) + 1 });
/** An ability row of margin 06/07 (not stored code or an attribute): `(v & 0xfc000000) == 0x80000000` (AbilityMemory.IsAbility). */
export const isAbilityDescriptor = (value: number) => ((value >>> 0) & 0xfc000000) >>> 0 === 0x80000000;
/**
 * What the 81 18 statuses mean (CentralStorage.cs 35-49, the client's LTPS result codes). The client shows these as its
 * own strings; the text here says the same in short. InvalidTransaction answers any move outside the Loading Area.
 */
export const STORAGE_STATUS: Record<number, string> = {
  0x8e000085: 'Only part of the stack was stored.',
  0x0c000259: 'Invalid central storage location.',
  0x0c00025f: 'That item does not stack.',
  0x0c000261: 'Invalid inventory location.',
  0x0c00028e: 'Invalid inventory item.',
  0x0c000294: 'That central storage slot is empty.',
  0x0c000295: 'That central storage slot is not empty.',
  0x0c00029c: 'Central storage is only open in the Loading Area.',
  0x0c00029d: 'That inventory slot is empty.',
  0x0c00029e: 'That inventory slot is not empty.',
  0x0c00029f: 'Invalid central storage item.',
  0x0c0002a7: 'Only code can be kept in central storage.',
  0x0c0002c8: 'Central storage is full.',
  0x0c0002ca: 'Your inventory is full.',
};
/** Server 81 18 storage status (CentralStorage.cs 35-49): `81 18 <single u8> <ability code u8> <status u32>`. */
export function parseStorageStatus(rec: Uint8Array): { single: boolean; abilityCode: boolean; status: number } | null {
  if (!is2(rec, 0x81, 0x18) || rec.length < 8) return null;
  return { single: rec[2] === 1, abilityCode: rec[3] === 1, status: dv(rec).getUint32(4, true) };
}

// ---------------------------------------------------------------- abilities: memory, upgrades

/** Memory capacity by level (AbilityMemory.Capacity, the client's own table): 16 at level 1 … 60 at 30, +2 to 100 at 50. */
export const MEMORY_CAPACITY = [0, 16, 24, 27, 30, 33, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50,
  51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 62, 64, 66, 68, 70, 72, 74, 76, 78, 80, 82, 84, 86, 88, 90, 92, 94, 96, 98, 100];
export const memoryCapacity = (level: number) => MEMORY_CAPACITY[Math.max(1, Math.min(50, Math.floor(level) || 1))];

/** Total experience of a level (PlayerProgression.ExperienceForLevel, client.dll 0x625d8590). */
export function experienceForLevel(level: number): number {
  let total = 0;
  for (let k = 1; k < level; k++) total += k < 10 ? 100 * k * k : 1000 * k;
  return total * 5 * Math.max(0, level - 1);
}
/** The level an experience total reaches (PlayerProgression.LevelForExperience; never below `current`). */
export function levelForExperience(exp: number, current = 1): number {
  let level = Math.max(1, current);
  while (level < 50 && exp >= experienceForLevel(level + 1)) level++;
  return level;
}

/**
 * The Info an upgrade costs (AbilityTraining.TryCost / Step): per level from `old`, `200 × (old + 1)² × factor`
 * (LevelingCost 1 → ×2, 2 → ×4, else ×1), times UpgradeCostMultiplier, truncated; masteries add their base ability
 * priced at its cap (not handled here: pass `extra`).
 */
export function upgradeCost(from: number, levels: number, levelingCost: number, multiplier = 1, extra = 0): number {
  const factor = levelingCost === 1 ? 2 : levelingCost === 2 ? 4 : 1;
  let total = 0;
  for (let old = from; old < from + levels; old++) total += Math.trunc(Math.fround(Math.fround(extra + 200 * (old + 1) * (old + 1) * factor) * Math.fround(multiplier)));
  return total;
}

/** Client 80 b7 upgrade an ability (PlayerProgression.ParseUpgrade): exactly `80 b7 <ability u16> <slot u16> <levels u8>`. */
export const upgradeRecord = (ability: number, slot: number, levels: number) => cat([0x80, 0xb7], u16(ability), u16(slot), [levels & 0xff]);
/** Status of a refused upgrade or attribute raise (AbilityTraining.FailureStatus / AttributeAllocation.FailureStatus). */
export const FAILURE_STATUS = 0x1800000c;
/** Server 80 b8 upgraded (ProgressionPackets.BuildAbilityUpgraded): `80 b8 <ability u16> <level u16> <status u32>`; status 0 = done. */
export function parseUpgraded(rec: Uint8Array): { ability: number; level: number; status: number } | null {
  if (!is2(rec, 0x80, 0xb8) || rec.length < 6) return null;
  const v = dv(rec);
  return { ability: v.getUint16(2, true), level: v.getUint16(4, true), status: rec.length >= 10 ? v.getUint32(6, true) : 0 };
}

// ---------------------------------------------------------------- attributes and level-up

/** Attribute ids and their order in the client's windows (CharacterAttributes.All). */
export const ATTRIBUTES = [
  { id: 0x4e, name: 'Focus' }, { id: 0x4f, name: 'Perception' }, { id: 0x51, name: 'Reason' }, { id: 0x52, name: 'Belief' }, { id: 0x54, name: 'Vitality' },
] as const;
/** The shown value an attribute stops at (CharacterAttributes.Cap, Ability/AbilityLevelCap of the attributes). */
export const ATTRIBUTE_CAP = 30;
/** Attribute points a level gives: level - 1 in total (CharacterAttributes.CanRaise, client.dll 0x625c5320). */
export const attributePoints = (level: number) => Math.max(0, level - 1);

/**
 * Client 80 b5 raise attributes (CharacterAttributes.ParseRaises): `80 b5 04 00 <count u16>` then per attribute
 * `00 <attribute u32> <points u8>`; 1–5 distinct attributes, points ≥ 1 (retail `80 b5 04 00 01 00 00 51 00 00 00 01`).
 */
export function raiseAttributesRecord(raises: { attribute: number; points: number }[]): Uint8Array {
  return cat([0x80, 0xb5, 0x04, 0x00], u16(raises.length), raises.flatMap((r) => [0x00, ...u32(r.attribute), r.points & 0xff]));
}
/**
 * Server 80 b6 (AttributeAllocation.Reply): `80 b6 0800 <status u32> <count u16>` then per raise `00 <attribute u32>
 * <new level u8>` where the new level is 8 + points spent (the client adds the personality shift back). Refused:
 * status 0x1800000c, count 0, after a MODAL line with the reason.
 */
export function parseAttributeReply(rec: Uint8Array): { status: number; raised: { attribute: number; level: number }[] } | null {
  if (!is2(rec, 0x80, 0xb6) || rec.length < 10) return null;
  const v = dv(rec);
  const n = v.getUint16(8, true);
  const raised: { attribute: number; level: number }[] = [];
  for (let i = 0, o = 10; i < n && o + 6 <= rec.length; i++, o += 6) raised.push({ attribute: v.getUint32(o + 1, true), level: rec[o + 5] });
  return { status: v.getUint32(4, true), raised };
}

/** Server 81 8c advice window (PlayerProgression.BuildLevelUpAdvice): `81 8c 00000000 <string id u32> 0e000100010000`. */
export function parseAdvice(rec: Uint8Array): { stringId: number } | null {
  if (!is2(rec, 0x81, 0x8c) || rec.length < 10) return null;
  return { stringId: dv(rec).getUint32(6, true) };
}
/** The level-up line's client string id (ProgressionPackets.BuildLevelUpMessage, ID_LEVEL_UP_FEEDBACK). */
export const LEVEL_UP_STRING = 0x60000089;
/** FX_CHARACTER_LEVEL_UP, the EffectID the server sets on a level-up (PlayerProgression.LevelUpEffect). */
export const LEVEL_UP_FX = 0x280005b9;

// ---------------------------------------------------------------- RSI (appearance)

/** Which RSI fields differ between two RSIDescriptions (Stage 3 decodeRsi, the library's bit layout): "the coat changed". */
export function rsiDiff(a: Uint8Array, b: Uint8Array): Record<string, [number, number]> {
  const fa = decodeRsi(a) as unknown as Record<string, number>, fb = decodeRsi(b) as unknown as Record<string, number>;
  const out: Record<string, [number, number]> = {};
  for (const k of Object.keys(fb)) if (fa[k] !== fb[k]) out[k] = [fa[k], fb[k]];
  return out;
}

/** Re-export for windows that read margin rows. */
export { abilityId, abilityLevel };
