/**
 * Mission, contact, dialogue and mission-object records (Stage 8 lane B), both directions. Layouts are mxo-hd's
 * writers and handlers (read-only reference; paths under hds/world/):
 *   ServerPackets/MissionPackets.cs (80 95/96/97 list, 80 99 info, 80 9c set name, 80 9e waypoint, 80 a0 objective,
 *     80 a1 dialogue, 80 a2 end, 80 a3 briefing, 81 45 narration, 81 8f modal, 81 99 mission teleport, 81 19 container),
 *   ServerPackets/InventoryPackets.cs (5e mission item), ServerPackets/ProgressionPackets.cs (level up),
 *   utils/PacketUtils/PacketsUtils.cs createTeleportPacket (own-view teleport),
 *   Client/RpcHandlers/MissionHandler.cs, ObjectInteractionHandler.cs (80 94/98/9b/a6, 80 c7/c8, 66).
 * Opcodes: one byte below 0x80, else `80 xx` / `81 xx`. Little-endian. "Sized" = `<u16 length incl. NUL> text 00`.
 * Retail evidence for each layout is quoted in the server's comments; where retail is not known it says so below.
 */

const cat = (...parts: (Uint8Array | number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const is = (b: Uint8Array, a: number, c: number) => b.length >= 2 && b[0] === a && b[1] === c;

type V3 = [number, number, number];

/** A sized string at `at` (latin-1), or null if it doesn't fit. */
export function sizedAt(b: Uint8Array, at: number): { text: string; end: number } | null {
  if (at < 0 || at + 2 > b.length) return null;
  const n = b[at] | (b[at + 1] << 8);
  if (n < 1 || at + 2 + n > b.length) return null;
  let text = '';
  for (let i = 0; i < n - 1; i++) text += String.fromCharCode(b[at + 2 + i]);
  return { text, end: at + 2 + n };
}

// ================================================================ client -> server

/** 80 94 CLIENT_MISSION_REQUEST `<txn u16> <org u8>`: an org contact's list (neighbourhood contacts answer a use, 80 c7 … 02). */
export const missionListRequest = (txn: number, org: number) => cat([0x80, 0x94], u16(txn), [org & 0xff]);
/** 80 98 CLIENT_MISSION_INFO `<txn u16> <index u16> 01 <difficulty u8> 00`. */
export const missionInfoRequest = (txn: number, index: number, difficulty = 1) => cat([0x80, 0x98], u16(txn), u16(index), [0x01, difficulty & 0xff, 0x00]);
/** 80 9b CLIENT_MISSION_ACCEPT `<txn u16> 01`: accepts the mission whose info was asked for last (no id on the wire). */
export const missionAcceptRequest = (txn: number) => cat([0x80, 0x9b], u16(txn), [0x01]);
/** 80 a6 CLIENT_MISSION_ABORT (no body; the server answers 80 a2 status 08). */
export const missionAbortRequest = () => new Uint8Array([0x80, 0xa6]);
/** 81 90 CLIENT_MODAL_ANSWER `<message u32> <left chosen u8>`, the answer to an 81 8f prompt. */
export const modalAnswer = (message: number, left: boolean) => cat([0x81, 0x90], u32(message), [left ? 1 : 0]);
/** 66 CLIENT_ITEM_GIVE_TO_NPC `<slot u8> <view u16> <spawn u8> 00`: a mission item dragged onto an NPC. */
export const giveItemToNpc = (slot: number, view: number, spawn: number) => cat([0x66, slot & 0xff], u16(view), [spawn & 0xff, 0x00]);
/** 81 17 CLIENT_LOOT_ALL: Take All in the open loot window (the server keeps unclaimed items for another). */
export const lootAllRequest = () => new Uint8Array([0x81, 0x17]);

/**
 * The use byte of 80 c7 `<view u16> <spawn u16> <use u8> 00` (CLIENT_OBJECTINTERACTION_DYNAMIC) on a view, as hds
 * reads it (ObjectInteractionHandler.processObjectDynamic, MissionRuntime.OnViewUse, MISSIONS.md):
 */
export const USE = {
  /** A neighbourhood contact's mission list; a subway car's map; retail's generic "use". */
  use: 0x02,
  /** Open a container (safe, filing cabinet, desk, dresser, box); a door. */
  open: 0x03,
  /** Hack (a computer's Use / itemless Search). */
  hack: 0x04,
  /** Take: loot a corpse, a computer's Search with an item. */
  take: 0x05,
  /** Put an item into a computer. */
  put: 0x08,
  /** Talk (double-click on an NPC). */
  talk: 0x09,
  /** Get the objective's item from an NPC. */
  get: 0x0d,
  /** Give the objective's item to an NPC. */
  give: 0x0e,
} as const;
export type UseName = keyof typeof USE;
export const useRecord = (view: number, spawn: number, use: number) => cat([0x80, 0xc7], u16(view), u16(spawn), [use & 0xff, 0x00]);
/** 80 c8 `<static u32> <use u8> 00` (CLIENT_OBJECTINTERACTION_STATIC): 03 a door, including a mission building's elevator door. */
export const staticUse = (mxoId: number, use = 3) => cat([0x80, 0xc8], u32(mxoId), [use & 0xff, 0x00]);

// ================================================================ server -> client: offers

/** 80 95 list header: `<status u32> <txn u16> <count u16> <preview u8> <org u8> <contact u32> <name id u32> <portrait u32>`. */
export interface ListHeader { status: number; txn: number; count: number; preview: number; org: number; contact: number; nameId: number; portrait: number }
export function parseListHeader(b: Uint8Array): ListHeader | null {
  if (!is(b, 0x80, 0x95) || b.length < 24) return null;
  const v = dv(b);
  return { status: v.getUint32(2, true), txn: v.getUint16(6, true), count: v.getUint16(8, true), preview: b[10], org: b[11], contact: v.getUint32(12, true), nameId: v.getUint32(16, true), portrait: v.getUint32(20, true) };
}

/** 80 96 entry: `<txn u16> <index u16> <title offset u16 = 0x0f> <org u8> <contact u32> <chained u8> <plot u8> <sized title>`. */
export interface ListEntry { txn: number; index: number; org: number; contact: number; chained: number; plot: boolean; title: string }
export function parseListEntry(b: Uint8Array): ListEntry | null {
  if (!is(b, 0x80, 0x96) || b.length < 17) return null;
  const v = dv(b);
  const off = v.getUint16(6, true);
  const t = sizedAt(b, off) ?? sizedAt(b, 15);
  if (!t) return null;
  return { txn: v.getUint16(2, true), index: v.getUint16(4, true), org: b[8], contact: v.getUint32(9, true), chained: b[13], plot: b[14] === 1, title: t.text };
}

/** 80 97 end of list: `<txn u16>`. */
export const parseListEnd = (b: Uint8Array) => (is(b, 0x80, 0x97) && b.length >= 4 ? b[2] | (b[3] << 8) : null);

/**
 * 80 99 mission info: `<status u32> <txn u16> <title offset u16 0x2f> <org u16> 0000 <difficulty u8> <first location
 * distance f32> <last location distance f32> <9 × 00> <contact id u32> <name id u32> <portrait u32>`, then for org 0
 * (a neighbourhood contact) `<u16> 00 <sized title> 01 00 0a 00`, else 22 fixed bytes (retail's reputation arrays);
 * the description is the last sized string.
 */
export interface MissionInfo { status: number; txn: number; org: number; difficulty: number; firstDistance: number; lastDistance: number; contact: number; nameId: number; portrait: number; title: string | null; description: string }
export function parseMissionInfo(b: Uint8Array): MissionInfo | null {
  if (!is(b, 0x80, 0x99) || b.length < 46) return null;
  const v = dv(b);
  const org = v.getUint16(10, true);
  let title: string | null = null;
  let at = 66;
  if (org === 0) {
    const t = sizedAt(b, 47);
    if (t) { title = t.text; at = t.end + 4; }
  }
  const d = sizedAt(b, at);
  return {
    status: v.getUint32(2, true), txn: v.getUint16(6, true), org, difficulty: b[14],
    firstDistance: v.getFloat32(15, true), lastDistance: v.getFloat32(19, true),
    contact: v.getUint32(32, true), nameId: v.getUint32(36, true), portrait: v.getUint32(40, true),
    title, description: d && d.end === b.length ? d.text : '',
  };
}

// ================================================================ server -> client: the active mission

/**
 * 80 9c set mission name (the accept): `<status u32> <txn u16> <title offset u16 0x2b> <org u16> <instance u16>
 * <key u8 02> <contact id u32> <name id u32> <portrait u32> <operator name id u32> <operator portrait u32> <3 flag
 * bytes> <template list offset u16> <empty offset u16> 00 <sized title> <sized ""> <count u16> <template u32>…`.
 * The tutorial carries template 986 and no contact.
 */
export interface MissionAccept { txn: number; org: number; instance: number; contact: number; nameId: number; portrait: number; title: string; templates: number[] }
export function parseMissionAccept(b: Uint8Array): MissionAccept | null {
  if (!is(b, 0x80, 0x9c) || b.length < 46) return null;
  const v = dv(b);
  const t = sizedAt(b, v.getUint16(8, true));
  if (!t) return null;
  const listOff = v.getUint16(38, true);
  const templates: number[] = [];
  const empty = sizedAt(b, t.end);
  let at = empty ? empty.end : listOff;
  if (at + 2 <= b.length) {
    const n = v.getUint16(at, true);
    at += 2;
    for (let i = 0; i < n && at + 4 <= b.length; i++, at += 4) templates.push(v.getUint32(at, true));
  }
  return { txn: v.getUint16(6, true), org: v.getUint16(10, true), instance: v.getUint16(12, true), contact: v.getUint32(15, true), nameId: v.getUint32(19, true), portrait: v.getUint32(23, true), title: t.text, templates };
}

/**
 * 80 9e waypoint: `<index u8> <x f64> <y f64> <z f64> 01 00 00 00 <door static u32>`. The door is the static object at
 * the location (a mission building's elevator door on the mission floor); retail's capture ended in `22 01 80 07`.
 */
export interface Waypoint { index: number; pos: V3; door: number }
export function parseWaypoint(b: Uint8Array): Waypoint | null {
  if (!is(b, 0x80, 0x9e) || b.length < 27) return null;
  const v = dv(b);
  return { index: b[2], pos: [v.getFloat64(3, true), v.getFloat64(11, true), v.getFloat64(19, true)], door: b.length >= 35 ? v.getUint32(31, true) : 0 };
}

/** Objective states of 80 a0 (MissionRuntime.ObjectiveOpen / ObjectiveDone). */
export const OBJECTIVE = { open: 0, done: 1 } as const;
/** 80 a0 objective: `<goal u8> 06 00 <state u8> <sized text>`. The client keeps a row per goal; done removes it from the tracker. */
export interface Objective { goal: number; state: number; text: string }
export function parseObjective(b: Uint8Array): Objective | null {
  if (!is(b, 0x80, 0xa0) || b.length < 8) return null;
  const t = sizedAt(b, 6);
  return t ? { goal: b[2], state: b[5], text: t.text } : null;
}

/**
 * 80 a3 briefing: a 16-byte header (`<text offset u16 0x30> 01 00 <sector u16> …`; retail Welcome to the Matrix:
 * 30000100 9501 0500000001000000 3c00), two mission-area points (3 × f32 each: the street entrances, for a generated
 * site its lobby door), 6 × 00, then the sized text.
 */
export interface Briefing { sector: number; areaA: V3; areaB: V3; text: string }
export function parseBriefing(b: Uint8Array): Briefing | null {
  if (!is(b, 0x80, 0xa3) || b.length < 50) return null;
  const v = dv(b);
  const off = v.getUint16(2, true);
  const t = sizedAt(b, off >= 48 && off < b.length ? off : 48);
  if (!t) return null;
  const f = (o: number) => v.getFloat32(o, true);
  return { sector: v.getUint16(6, true), areaA: [f(18), f(22), f(26)], areaB: [f(30), f(34), f(38)], text: t.text };
}

/**
 * 80 a1 dialogue (operator, contact or NPC): `<portrait u32> <name id u32> <name offset u16 0x14> <text string id
 * u32> <text offset u16> <display u8> <client string flag u8> <sized speaker> <sized text>`. With the flag set the
 * client shows its own string `textId` (e.g. 0x2600000c "Goals for this area are complete. Find the nearest exit
 * quickly!"); a name id names the speaker from the string table (0x26000014 "Operator").
 */
export interface Dialogue { portrait: number; nameId: number; textId: number; display: number; clientString: boolean; speaker: string; text: string }
export function parseDialogue(b: Uint8Array): Dialogue | null {
  if (!is(b, 0x80, 0xa1) || b.length < 22) return null;
  const v = dv(b);
  const s = sizedAt(b, v.getUint16(10, true));
  const t = sizedAt(b, v.getUint16(16, true)) ?? (s ? sizedAt(b, s.end) : null);
  if (!s || !t) return null;
  return { portrait: v.getUint32(2, true), nameId: v.getUint32(6, true), textId: v.getUint32(12, true), display: b[18], clientString: b[19] === 1, speaker: s.text, text: t.text };
}

/** 80 a2 status: 00 complete, 08 aborted (retail); 01 failed is the server's guess (MissionPackets.MissionFailedStatus). */
export const END_STATUS = { complete: 0x00, failed: 0x01, aborted: 0x08 } as const;
/**
 * 80 a2 mission end: `<status u8> <enemy kills u16> <team kills u16> <seconds u32> <info u32> <experience u32> <6 ×
 * 00> <intro contact mask u8>`. Retail's first mission: kills 1, 557 s, 21,000 info, 3,000 XP. The client's summary
 * says "Payment: $i info, +EXP XP" from these; the mask replaces which org contacts the Contacts list shows.
 */
export interface MissionEnd { status: number; kills: number; teamKills: number; seconds: number; info: number; exp: number; contactMask: number | null }
export function parseMissionEnd(b: Uint8Array): MissionEnd | null {
  if (!is(b, 0x80, 0xa2) || b.length < 3) return null;
  const v = dv(b);
  const ok = b.length >= 19;
  return {
    status: b[2], kills: ok ? v.getUint16(3, true) : 0, teamKills: ok ? v.getUint16(5, true) : 0, seconds: ok ? v.getUint32(7, true) : 0,
    info: ok ? v.getUint32(11, true) : 0, exp: ok ? v.getUint32(15, true) : 0, contactMask: b.length >= 26 ? b[25] : null,
  };
}

/** 81 45 narration: `<voice id u32>` (0x86xxxxxx, a line from the client's own audio). */
export const parseNarration = (b: Uint8Array) => (is(b, 0x81, 0x45) && b.length >= 6 ? dv(b).getUint32(2, true) : null);

/**
 * 81 02 `<view u16> <show u8>`: shows or hides a panel of the interface (the tutorial's panel reveals; hds
 * MissionPackets.BuildToggleView; retail 81 02 0e 00 01). client.dll's handler (dispatch case 0x102 at 0x621773e9,
 * the UI manager's 0x62021e40) first shows the chat window's Skip Tutorial button for every view outside 0x1d..0x22,
 * whatever `show` says; see {@link togglesSkipTutorial}.
 */
export function parseToggleView(b: Uint8Array): { view: number; show: boolean } | null {
  return is(b, 0x81, 0x02) && b.length >= 5 ? { view: dv(b).getUint16(2, true), show: b[4] !== 0 } : null;
}
/** Whether an 81 02 for `view` shows Skip Tutorial (0x62021e4a: views 0x1d..0x22 return before it). */
export const togglesSkipTutorial = (view: number) => view < 0x1d || view > 0x22;
/**
 * The chat window's Skip Tutorial button (Chat_Text.uia Chat_Text_Button_Skip, action ChKT, text 0x7a0002c0, help
 * 0x7a0002c1). Its click (0x6206abf4) opens the message box (0x6216bc60) with title 0x80000005 "Leave the Tutorial?"
 * and text 0x80000006; Yes (action EtHL, 0x6202265f) sends 80 a6 (0x62209e4e) and the client then exits to the
 * Loading Area with 80 fc 01 (research/missions/tutorial-wire-spec.md section 3.4).
 */
export const SKIP_TUTORIAL = { button: 0x7a0002c0, help: 0x7a0002c1, title: 0x80000005, text: 0x80000006 } as const;

/**
 * 81 8f two-button prompt: `<portrait u32> <string id u32> <0x1c u16> <message u32> <left string u32> <right string
 * u32> <0 u32> <sized text>`; answered with 81 90 <message> <left chosen>.
 */
export interface Modal { portrait: number; stringId: number; message: number; left: number; right: number; text: string }
export function parseModal(b: Uint8Array): Modal | null {
  if (!is(b, 0x81, 0x8f) || b.length < 28) return null;
  const v = dv(b);
  const t = sizedAt(b, 28);
  return { portrait: v.getUint32(2, true), stringId: v.getUint32(6, true), message: v.getUint32(12, true), left: v.getUint32(16, true), right: v.getUint32(20, true), text: t?.text ?? '' };
}

/** 81 99 teleport to a mission element: `<x y z f64> <quaternion x y z w f32>`. */
export function parseMissionTeleport(b: Uint8Array): { pos: V3; quat: [number, number, number, number] } | null {
  if (!is(b, 0x81, 0x99) || b.length < 42) return null;
  const v = dv(b);
  return { pos: [v.getFloat64(2, true), v.getFloat64(10, true), v.getFloat64(18, true)], quat: [v.getFloat32(26, true), v.getFloat32(30, true), v.getFloat32(34, true), v.getFloat32(38, true)] };
}

/**
 * 5e for a mission item: `<slot u16> <item goid u32> <element u8> <instance u16> <key | 0x80 u8> 01` (live: `5e 01 00 af 1a 00 00 00 2f 00 82 01`). The
 * 4-byte descriptor (element, instance, key) is the mission's key with 0x80 on the last byte: that is what makes the
 * client offer Give on the NPC whose MissionKey it matches (MISSIONS.md, retail Gagarin's statue).
 */
export interface MissionItem { slot: number; goid: number; element: number; instance: number; key: number }
export function parseMissionItem(b: Uint8Array): MissionItem | null {
  if (b[0] !== 0x5e || b.length < 12 || b.length > 13 || dv(b).getUint32(3, true) === 46 || !(b[10] & 0x80)) return null;
  const v = dv(b);
  return { slot: v.getUint16(1, true), goid: v.getUint32(3, true), element: b[7], instance: v.getUint16(8, true), key: b[10] & 0x7f };
}

/**
 * 81 19 a container's (or corpse's) loot window: `<title string id u32> <0x10 u16> <info u32> <element u8> <instance
 * u16> <key u8> <count u16> {<4-byte instance data> <item goid u32>}`. Retail's wardrobe:
 * 81 19 87 02 00 76 10 00 00 00 00 00 05 d7 01 02 03 00 …
 */
export interface Loot { titleId: number; info: number; element: number; instance: number; key: number; items: { data: number; goid: number }[] }
export function parseLoot(b: Uint8Array): Loot | null {
  if (!is(b, 0x81, 0x19) || b.length < 18) return null;
  const v = dv(b);
  const n = v.getUint16(16, true);
  const items: Loot['items'] = [];
  for (let i = 0, at = 18; i < n && at + 8 <= b.length; i++, at += 8) items.push({ data: v.getUint32(at, true), goid: v.getUint32(at + 4, true) });
  return { titleId: v.getUint32(2, true), info: v.getUint32(8, true), element: b[12], instance: v.getUint16(13, true), key: b[15], items };
}

/**
 * Own-view (view 2) mission key, an attribute update in a view list: `02 00 02 80 40 00 <instance u16> 02` on accept,
 * `02 00 02 80 40 00 00 00 00` when the mission ends (MissionPackets.BuildMissionKeyUpdate / SendMissionComplete).
 */
export function findMissionKey(list: Uint8Array): { instance: number; cleared: boolean } | null {
  for (let i = 0; i + 9 <= list.length; i++) {
    if (list[i] === 0x02 && list[i + 1] === 0x00 && list[i + 2] === 0x02 && list[i + 3] === 0x80 && list[i + 4] === 0x40 && list[i + 5] === 0x00) {
      const inst = list[i + 6] | (list[i + 7] << 8);
      if (list[i + 8] === 0x02 && inst) return { instance: inst, cleared: false };
      if (list[i + 8] === 0x00 && !inst) return { instance: 0, cleared: true };
    }
  }
  return null;
}

/**
 * Own-view teleport, a state update in a view list (PacketsUtils.createTeleportPacket; retail sent about 1,700):
 * `02 00 01 1c <teleport id u8> <sector u16> <region u16> <polygon u16> <yaw u8> <x y z f32> <sim time ms u32>`.
 * Sent by mission elevator rides, the floor panel and ?tp. Polygon 0xffff means no nav polygon (the client searches).
 */
export interface Teleport { id: number; sector: number; region: number; polygon: number; yaw: number; pos: V3; time: number }
export function findTeleport(list: Uint8Array): Teleport | null {
  for (let i = 0; i + 28 <= list.length; i++) {
    if (list[i] !== 0x02 || list[i + 1] !== 0x00 || list[i + 2] !== 0x01 || list[i + 3] !== 0x1c) continue;
    const v = dv(list);
    const pos: V3 = [v.getFloat32(i + 12, true), v.getFloat32(i + 16, true), v.getFloat32(i + 20, true)];
    if (!pos.every((c) => Number.isFinite(c) && Math.abs(c) < 1e7)) continue;
    return { id: list[i + 4], sector: v.getUint16(i + 5, true), region: v.getUint16(i + 7, true), polygon: v.getUint16(i + 9, true), yaw: list[i + 11], pos, time: v.getUint32(i + 24, true) };
  }
  return null;
}

/**
 * Own-view level up (ProgressionPackets.BuildLevelUpUpdate): `02 00 02 80 80 83 <max health u16> <level u8> d4 <max
 * IS u16> <IS u16> <health u16> 30 <effect u32> <effect counter u8>`, with a 2e system line (string 0x60000089).
 */
export interface LevelUp { level: number; maxHealth: number; health: number; maxIS: number; is: number }
export function findLevelUp(list: Uint8Array): LevelUp | null {
  for (let i = 0; i + 22 <= list.length; i++) {
    if (list[i] !== 0x02 || list[i + 1] !== 0x00 || list[i + 2] !== 0x02 || list[i + 3] !== 0x80 || list[i + 4] !== 0x80 || list[i + 5] !== 0x83 || list[i + 9] !== 0xd4) continue;
    const v = dv(list);
    return { maxHealth: v.getUint16(i + 6, true), level: list[i + 8], maxIS: v.getUint16(i + 10, true), is: v.getUint16(i + 12, true), health: v.getUint16(i + 14, true) };
  }
  return null;
}

/** Client strings the mission flow uses (stringtable_client; names from the server's constants). */
export const MISSION_STRINGS = {
  goalsCompleteLeave: 0x2600000c, // ID_MISSION_GOALSCOMPLETELEAVE
  goalsComplete: 0x26000004,      // ID_MISSION_GOALSCOMPLETE
  operatorName: 0x26000014,
  levelUp: 0x60000089,
} as const;
/** The operator's portrait rid (retail 80 a1 image 0x28000a70). */
export const OPERATOR_PORTRAIT = 0x28000a70;
/** Elevator door goids of mission buildings (MissionSites.ElevatorDoor1/2). */
export const ELEVATOR_DOOR_GOIDS = new Set([417, 419]);
