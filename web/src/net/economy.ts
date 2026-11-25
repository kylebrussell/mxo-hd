/**
 * Stage 8 economy RPCs: vendors, money, secure trade and crafting (protocol 04 records, little-endian).
 * Every layout names its source in mxo-hd 93bd36ca4 (read-only reference, `.local/src-93bd36ca4/hds`):
 *  - vendors: world/Client/RpcHandlers/VendorHandler.cs, world/ServerPackets/VendorPackets.cs, world/Structures/
 *    VendorTrading.cs, VendorBuyback.cs, ObjectInteractionHandler.processVendorOpen, ClientActionsHandler.CloseVendor;
 *  - money: world/ServerPackets/PlayerPackets.cs (80 e4 / 80 e7 and their reason codes);
 *  - trade: world/Client/RpcHandlers/TradeHandler.cs, TradePackets / TradeRequests;
 *  - crafting: world/Client/RpcHandlers/CraftingHandler.cs, world/Structures/CraftingRequests.cs, CraftingSession.cs,
 *    AbilityBuffs.BuildModifier (80 bc), CraftingHandler.ProcessInventoryAbility (81 31 / 81 30).
 */
import { readSized } from './game';

const cat = (...parts: (Uint8Array | number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const is2 = (b: Uint8Array, a: number, c: number, min: number) => b.length >= min && b[0] === a && b[1] === c;

/** A character as the server's handlers take it from the client: `<view u16> <spawn u8> 00` (PvpCombat.HandleOf). */
export const handleOf = (view: number, spawn: number) => ((view & 0xffff) | ((spawn & 0xff) << 16)) >>> 0;

// ---------------------------------------------------------------- money

/** Reason codes on 80 e4 / 80 e7 (PlayerPackets.cs 249-253, MarketplacePackets, AbilityTraining). */
export const INFO_REASON: Record<number, string> = { 0: 'load', 7: 'vendor sell', 8: 'vendor buy', 0x0f: 'recycle' };

/** Server 80 e7 (PlayerPackets.BuildInfoDelta): `80 e7 <delta i64> <reason u32>`, sent before the 80 e4 with the new total. */
export function parseInfoDelta(rec: Uint8Array): { delta: number; reason: number } | null {
  if (!is2(rec, 0x80, 0xe7, 14)) return null;
  const v = dv(rec);
  return { delta: Number(v.getBigInt64(2, true)), reason: v.getUint32(10, true) };
}

// ---------------------------------------------------------------- vendors

/** Static-object use type of a vendor NPC (ObjectInteractionHandler objectTypesStatic.HUMAN_NPC). */
export const USE_HUMAN_NPC = 0x02;

/**
 * Server 81 0d SERVER_VENDOR_OPEN (VendorPackets.SendVendorWindow): `81 0d 7c ad d9 43 <position 3 × f64>
 * <list offset u16 = 0x20> <count u16> <goid u32 × count>`. The offset counts from the opcode; the goids are the
 * stock (ability codes have the 0x80000000 bit, as in the margin).
 */
export function parseVendorOpen(rec: Uint8Array): { pos: [number, number, number]; items: number[] } | null {
  if (!is2(rec, 0x81, 0x0d, 34)) return null;
  const v = dv(rec);
  const pos: [number, number, number] = [v.getFloat64(6, true), v.getFloat64(14, true), v.getFloat64(22, true)];
  const off = v.getUint16(30, true);
  if (off + 2 > rec.length) return null;
  const n = v.getUint16(off, true);
  if (off + 2 + n * 4 > rec.length) return null;
  const items: number[] = [];
  for (let i = 0; i < n; i++) items.push(v.getUint32(off + 2 + i * 4, true));
  return { pos, items };
}

/** Client 81 0e CLIENT_VENDOR_BUY: `81 0e <goid u32> 00` (VendorHandler: exactly 5 body bytes, last 0). */
export const vendorBuyRecord = (goid: number) => cat([0x81, 0x0e], u32(goid), [0x00]);
/** Client 81 0e Buy Back (VendorBuyback.TryBuyback; native 6210c8c9): `81 0e 00 00 00 00 01`, the last sale implied. */
export const vendorBuybackRecord = () => new Uint8Array([0x81, 0x0e, 0, 0, 0, 0, 0x01]);
/** Client 81 11 CLIENT_VENDOR_SELL (VendorTrading.TrySellRequest): `81 11 <appraise u8 0|1> <bag slot u8>`. */
export const vendorSellRecord = (slot: number, appraise = false) => new Uint8Array([0x81, 0x11, appraise ? 1 : 0, slot & 0xff]);
/** Client 81 10 vendor window closed (ClientActionsHandler.CloseVendor: 5 body bytes, the last 1). */
export const vendorCloseRecord = () => new Uint8Array([0x81, 0x10, 0, 0, 0, 0, 0x01]);

/** Server 81 0f buy complete (BuildVendorBuyAck): `81 0f <goid u32> <descriptor 4> <price u32> <buyback u8>`. */
export function parseVendorBuyAck(rec: Uint8Array): { goid: number; descriptor: number; price: number; buyback: boolean } | null {
  if (!is2(rec, 0x81, 0x0f, 15)) return null;
  const v = dv(rec);
  return { goid: v.getUint32(2, true), descriptor: v.getUint32(6, true), price: v.getUint32(10, true), buyback: rec[14] !== 0 };
}

/** Server 81 10 vendor refusal (VendorBuyback.RefusalAck; native 62176a03): `81 10 <string id u32> <close UI u8>`. */
export function parseVendorRefusal(rec: Uint8Array): { stringId: number; close: boolean } | null {
  if (!is2(rec, 0x81, 0x10, 7)) return null;
  return { stringId: dv(rec).getUint32(2, true), close: rec[6] !== 0 };
}

/**
 * Server 81 12 sell complete / appraisal (BuildVendorSellAck): `81 12 <appraise u8> <goid u32> <descriptor 4>
 * <price u32>`. Appraise 1 is a quote and changes nothing; 0 is a sale (after 80 e7, 80 e4 and 5f), the row Buy Back
 * restores. Ability codes come as goid 46 with the packed ability as the descriptor.
 */
export function parseVendorSellAck(rec: Uint8Array): { appraise: boolean; goid: number; descriptor: number; price: number } | null {
  if (!is2(rec, 0x81, 0x12, 15)) return null;
  const v = dv(rec);
  return { appraise: rec[2] !== 0, goid: v.getUint32(3, true), descriptor: v.getUint32(7, true), price: v.getUint32(11, true) };
}

/** Stack count of an ordinary item descriptor `00 00 <amount> <type>` (ItemStacks.AmountByte: (count-1) * 4). */
export const descriptorCount = (descriptor: number) => (((descriptor >>> 16) & 0xff) >> 2) + 1;

/**
 * Client 5d CLIENT_ITEM_RECYCLE (VendorTrading.TryRecycleRequest; native 621d2480): `5d <slot u16> <personal u8 1>
 * <recycle u8 1>`. The server answers with 80 e7 / 80 e4 (reason 0x0f) and 5f.
 */
export const recycleRecord = (slot: number) => cat([0x5d], u16(slot), [0x01, 0x01]);

// ---------------------------------------------------------------- secure trade

/** "No item" slot in the trade records (TradePackets.NoSlot). */
export const NO_SLOT = 0x6b;
/** 81 83 request results (TradePackets 18-27). */
export const TRADE_REQUEST: Record<number, string> = {
  0: 'ok', 0x18000002: 'too far away', 0x18000003: 'no such item', 0x18000004: 'not tradeable', 0x18000005: 'not a player',
  0x18000006: 'in combat', 0x18000007: 'dead', 0x18000008: 'already trading', 0x18000009: 'equipped items cannot be traded',
};
/** 81 87 status (TradePackets 30-37). The client closes its window on complete, cancelled and aborted. */
export const TRADE_STATUS = {
  complete: 0x8e000019, cancelled: 0x8e00001b, youAccepted: 0x8e00001c, theyAccepted: 0x8e00001d,
  youReset: 0x8e00001e, theyReset: 0x8e00001f, aborted: 0x0e000023,
} as const;
/** 81 85 actions (TradeRequests 136). */
export const TRADE_ACTION = { add: 0, remove: 1, clear: 2, cancel: 3, accept: 4, resetAccept: 5 } as const;

/**
 * Client 81 82 CLIENT_TRADE_REQUEST (TradeRequests.TryParseRequest): `81 82 <target handle u32> <has info u8>
 * <info u32> <slot u8> <quantity u8>`. Slot 0x6b = no item; quantity 0 = the whole stack.
 */
export function tradeRequestRecord(target: number, info = 0, slot = NO_SLOT, quantity = 0): Uint8Array {
  return cat([0x81, 0x82], u32(target), [info ? 1 : 0], u32(info), [slot & 0xff, quantity & 0xff]);
}

/** Client 81 85 CLIENT_TRADE_ACTION (TryParseChange): `81 85 <action u8> <info trade u8> <info u32> <slot u8> <quantity u8>`. */
export function tradeActionRecord(action: number, o: { info?: number; slot?: number; quantity?: number } = {}): Uint8Array {
  const info = o.info ?? 0;
  return cat([0x81, 0x85, action & 0xff, o.info !== undefined ? 1 : 0], u32(info), [(o.slot ?? NO_SLOT) & 0xff, (o.quantity ?? 0) & 0xff]);
}

/** Server 81 83 (BuildRequestResult): `81 83 <name off u16 = 0x0f> <status u32> <has info u8> <info u32> <slot u8> <qty u8> <sized partner>`. */
export function parseTradeRequestResult(rec: Uint8Array): { status: number; info: number; slot: number; quantity: number; partner: string } | null {
  if (!is2(rec, 0x81, 0x83, 15)) return null;
  const v = dv(rec);
  const name = readSized(rec, v.getUint16(2, true));
  return { status: v.getUint32(4, true), info: rec[8] ? v.getUint32(9, true) : 0, slot: rec[13], quantity: rec[14], partner: name?.text ?? '' };
}

/** Server 81 84 (BuildOffered), opens the target's window: `81 84 <off u16 = 0x12> <has info u8> <info u32> <class u32> <instance u32> <qty u8> <sized partner>`. */
export function parseTradeOffered(rec: Uint8Array): { info: number; goid: number; descriptor: number; quantity: number; partner: string } | null {
  if (!is2(rec, 0x81, 0x84, 18)) return null;
  const v = dv(rec);
  const name = readSized(rec, v.getUint16(2, true));
  return { info: rec[4] ? v.getUint32(5, true) : 0, goid: v.getUint32(9, true), descriptor: v.getUint32(13, true), quantity: rec[17], partner: name?.text ?? '' };
}

/**
 * Server 81 86 (BuildChanged): `81 86 <add u8> <yours u8> <has info u8> <info u32> <slot u8> <class u32> <instance u32>
 * <qty u8>`. Your own items come by slot, the partner's by class (goid) and instance. Both accepts reset.
 * The server's "acceptance refresh" is a removal of yours with slot 0x6b and no info: nothing changes.
 */
export function parseTradeChanged(rec: Uint8Array): { add: boolean; yours: boolean; info: number; slot: number; goid: number; descriptor: number; quantity: number } | null {
  if (!is2(rec, 0x81, 0x86, 19)) return null;
  const v = dv(rec);
  return { add: rec[2] !== 0, yours: rec[3] !== 0, info: rec[4] ? v.getUint32(5, true) : 0, slot: rec[9], goid: v.getUint32(10, true), descriptor: v.getUint32(14, true), quantity: rec[18] };
}

/** Server 81 87 (BuildStatus): `81 87 <status u32> <items given u32> <items received u32> <info change i64>`. */
export function parseTradeStatus(rec: Uint8Array): { status: number; given: number; received: number; infoChange: number } | null {
  if (!is2(rec, 0x81, 0x87, 22)) return null;
  const v = dv(rec);
  return { status: v.getUint32(2, true), given: v.getUint32(6, true), received: v.getUint32(10, true), infoChange: Number(v.getBigInt64(14, true)) };
}

// ---------------------------------------------------------------- crafting

/** Compile Items: ability 969, the Code Compiler Tool (1271), the linked attribute 968 (CraftingSession). */
export const COMPILE = { ability: 969, tool: 1271, attribute: 968, writer: 970, writerTool: 531, decompile: 276, decompiler: 613 } as const;

/**
 * Client 80 b9 with a tool (CraftingSession.Parse; native 621e5129): the 41-byte ability body with the tool slot at
 * body+35 and the activation flag at body+36 (1 opens the Compile session, 0 closes it).
 */
export function toolActivateRecord(ability: number, toolSlot: number, on: boolean): Uint8Array {
  const body = new Uint8Array(41);
  const v = dv(body);
  v.setUint16(0, ability, true);
  v.setUint16(2, 2, true); // target: your own view
  body[35] = toolSlot & 0xff;
  body[36] = on ? 1 : 0;
  return cat([0x80, 0xb9], body);
}

/** The source code word of an ordinary recipe compile: goid << 7 (CraftingRequests.SourceItem). */
export const recipeSource = (goid: number) => ((goid & 0x7ffff) << 7) >>> 0;

/**
 * Client 81 2e CLIENT_COMPILE_CODE (CraftingRequests.ParseCompile): `81 2e <source u32> <array off u16> <tool slot u8>
 * <count u16> {<amount u32> <fragment goid u32>}`. The offset counts from the opcode (9). Each distinct ingredient is
 * one row with how many of it the recipe takes; the server matches them against the recipe exactly.
 */
export function compileRecord(goid: number, toolSlot: number, ingredients: number[]): Uint8Array {
  const counts = new Map<number, number>();
  for (const g of ingredients) counts.set(g, (counts.get(g) ?? 0) + 1);
  const rows = [...counts].flatMap(([g, n]) => [...u32(n), ...u32(g)]);
  return cat([0x81, 0x2e], u32(recipeSource(goid)), u16(9), [toolSlot & 0xff], u16(counts.size), rows);
}

/** Server 81 2f compile result (CraftingRequests.BuildResult): `81 2f <result u8> <slot u8> <item u32> <xp f32>`. Result 1 = compiled. */
export function parseCompileResult(rec: Uint8Array): { result: number; slot: number; item: number; xp: number } | null {
  if (!is2(rec, 0x81, 0x2f, 12)) return null;
  const v = dv(rec);
  return { result: rec[2], slot: rec[3], item: v.getUint32(4, true), xp: v.getFloat32(8, true) };
}

/**
 * Server 80 bc ability modifier (AbilityBuffs.BuildModifier): `80 bc <kind u16> <record u16> 00 <ability u32> <stat u16>
 * <value u32> <off u8> <seconds f32>`. The Compile session is a linked record of ability 969 on attribute 968.
 */
export function parseModifier(rec: Uint8Array): { kind: number; record: number; ability: number; stat: number; value: number; off: boolean; seconds: number } | null {
  if (!is2(rec, 0x80, 0xbc, 22)) return null;
  const v = dv(rec);
  return { kind: v.getUint16(2, true), record: v.getUint16(4, true), ability: v.getUint32(7, true), stat: v.getUint16(11, true), value: v.getInt32(13, true), off: rec[17] !== 0, seconds: v.getFloat32(18, true) };
}

/** Client 81 31 inventory ability (CraftingRequests.ParseInventoryAbility): `81 31 <ability u32> <slot u8> <tool slot u8> <recipe known u8>`. */
export const inventoryAbilityRecord = (ability: number, slot: number, toolSlot: number, known = false) =>
  cat([0x81, 0x31], u32(ability), [slot & 0xff, toolSlot & 0xff, known ? 1 : 0]);

/** Server 81 30 recipe learned by decompiling: `81 30 <goid u32> <complexity u8> <category u32>`. */
export function parseRecipeLearned(rec: Uint8Array): { goid: number; complexity: number; category: number } | null {
  if (!is2(rec, 0x81, 0x30, 11)) return null;
  const v = dv(rec);
  return { goid: v.getUint32(2, true), complexity: rec[6], category: v.getUint32(7, true) };
}

/**
 * Recipe cost and contest (mxo-hd CraftingRules, from the shipped crafting_server.py CompileTest): Info cost is 12 %
 * of the item's vendor price (less a Compile-cost discount), success when 4 × skill + roll(0..100) > 4 × complexity + 50.
 */
export const compileCost = (vendorPrice: number | undefined, discount = 0) => Math.floor((vendorPrice ?? 1000) * 0.12 * (1 - Math.min(100, Math.max(0, discount)) / 100));
