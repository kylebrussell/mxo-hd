/**
 * Game RPCs the HUD reads and sends (protocol 04 records), beyond the Stage 2 set in protocol.ts.
 * Opcodes: one byte below 0x80, else two bytes `80 xx` / `81 xx` (hds/servertype/CR2/NetworkProtocolHeaders.cs).
 * Little-endian. "Sized string" = `<u16 length incl. NUL> text 00` (PacketContent.AddSizedTerminatedString).
 * Every layout names its source in mxo-hd (read-only reference).
 */

const cat = (...parts: (Uint8Array | number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
/** `<u16 len incl. NUL> text 00`. */
export const sized = (s: string) => cat(u16(s.length + 1), latin1(s), [0]);
const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** A sized string at `at`, or null if it doesn't fit. */
export function readSized(b: Uint8Array, at: number): { text: string; end: number } | null {
  if (at + 2 > b.length) return null;
  const n = b[at] | (b[at + 1] << 8);
  if (n < 1 || at + 2 + n > b.length) return null;
  let text = '';
  for (let i = 0; i < n - 1; i++) text += String.fromCharCode(b[at + 2 + i]);
  return { text, end: at + 2 + n };
}

/** The opcode of a record as a number: 0x2e, 0x8095, 0x8151 (81 51 is CLIENT_TARGET 0x151, written 81 51). */
export function opcodeOf(rec: Uint8Array): number {
  if (!rec.length) return -1;
  return rec[0] >= 0x80 && rec.length >= 2 ? (rec[0] << 8) | rec[1] : rec[0];
}

// ---------------------------------------------------------------- chat

/** Chat channels: the first byte of client 28 / server 2e (SocialPackets.ChatArea..; ChatPackets scope ids). */
/** emote 0x20: client.dll's /e, /em, /emote free text (mxo-hd PR 1188 SocialPackets.ChatEmote), relayed like area chat. */
export const CHANNEL = { area: 0x10, tell: 0x11, crew: 0x12, faction: 0x13, team: 0x15, emote: 0x20 } as const;
/** System message types of 2e (ChatPackets.BuildSystemChatMessage). */
export const SYSTEM_TYPE = { system: 0x07, modal: 0x17, frameModal: 0xd7, broadcast: 0xc7 } as const;

export type ChatKind = 'system' | 'player';
export interface ChatLine {
  kind: ChatKind;
  /** The channel byte for player lines, the type byte for system lines. */
  type: number;
  channel: string;
  charId: number;
  /** Sender handle; tells carry `SOE+MXO+<world>+<handle>`, reduced to the handle here. */
  from: string | null;
  text: string;
  /** System lines that carry a client string id instead of text (death, level-up, ?save); `text` is then its parameter. */
  stringId?: number;
  /** Chat-room lines (0x18): the room's name. */
  room?: string;
  /** Raw sender address from 0x2e before stripping '+' network prefixes (e.g. SOE+MXO+Recursion+Handle vs AIM+User). */
  rawFrom?: string;
  /** [parity] An area line sent as a shout (the 2e record's bShout byte at +2; client 28 10 01). */
  shout?: boolean;
  /** [parity] Your own tell's recipient (the line client.dll draws as "whisper to %s>"). */
  to?: string;
}

const PLAYER_CHANNELS: Record<number, string> = { 0x10: 'area', 0x11: 'tell', 0x12: 'crew', 0x13: 'faction', 0x14: 'faction', 0x15: 'team', 0x18: 'room', 0x20: 'emote' };

/** The chat channels' names (stringtable_client: client.dll's channel table 0x6223cde0, src/ui/parity/chat-options.ts). */
export const CHANNEL_STRINGS: Record<string, { id: number; name: string }> = {
  area: { id: 0x010003dd, name: 'Area' }, tell: { id: 0x010003e1, name: 'Tell' }, crew: { id: 0x010003df, name: 'Crew' },
  faction: { id: 0x010003de, name: 'Faction' }, team: { id: 0x010003e0, name: 'Team' }, system: { id: 0x010003e2, name: 'System' },
};
export interface ChatPrefixOptions {
  /** The pane the line is drawn in: the text pane is the Area stream, the system pane the System stream. */
  panel?: 'system' | 'text';
  /** The install's strings (channel names, "%s whispers>" …); English when absent. */
  str?: (id: number) => string | undefined;
}
/**
 * [parity] What a chat view writes before a line's text, as client.dll's chat line builder 0x62068300 does (the row is
 * prefix + name + text, one label):
 *  - a tell: "%s whispers>" (0xaa000025) from someone, "whisper to %s>" (0x02000057) for your own, no ": ";
 *  - a chat-room line (type 8): "[<room>] " (0x020000b7), then the name;
 *  - any other line: "[<channel>] " (0x020000b7 with the channel's name, 0x6223cde0) unless the line's channel is the
 *    pane's stream (Area in the text pane, System in the system pane), then the name, or "%s shouts>" (0xaa000024) for a
 *    shout, and ": " (0x020000b8).
 * Retail screenshots (mxo-research live-events OCR) read "Deffdog whispers>you are on zion property",
 * "whisper to Viraconrida>there", "Agent shouts>: You are not a…", "[Team] …: …".
 * A free-text emote is the sender's name and a space ("Neo waves happily"); colormap.xml has no emote colour, so views
 * draw emotes in the area colour on the area stream, as the server relays them. System lines have no prefix.
 */
export function chatPrefix(l: Pick<ChatLine, 'kind' | 'channel' | 'from' | 'room' | 'shout' | 'to'>, o: ChatPrefixOptions = {}): string {
  if (l.kind !== 'player') return '';
  const str = (id: number, en: string) => o.str?.(id) ?? en;
  const fill = (t: string, v: string) => t.replace(/%s/, v);
  if (l.channel === 'emote') return `${l.from ?? ''} `;
  if (l.channel === 'tell') return l.to !== undefined ? fill(str(0x02000057, 'whisper to %s>'), l.to) : fill(str(0xaa000025, '%s whispers>'), l.from ?? '');
  const bracket = (v: string) => fill(str(0x020000b7, '[%s] '), v);
  const stream = o.panel === 'system' ? 'system' : 'area';
  const ch = CHANNEL_STRINGS[l.channel];
  const prefix = l.channel === 'room' ? bracket(l.room ?? '') : l.channel === stream ? '' : bracket(ch ? str(ch.id, ch.name) : l.channel);
  const name = l.shout ? fill(str(0xaa000024, '%s shouts>'), l.from ?? '') : l.from ?? '';
  return prefix + name + (name ? str(0x020000b8, ': ') : '');
}
const SYSTEM_CHANNELS: Record<number, string> = { 0x07: 'system', 0x17: 'modal', 0xd7: 'modal', 0xc7: 'broadcast' };

/**
 * Server 2e (SocialPackets.ChatMessage, ChatPackets.SendChatMessage / BuildSystemChatMessage, ChatRoomPackets.RoomLine):
 * `2e <channel|type> 00 <charId u32> <handle off u16> <room off u16> <message off u16> <23 × 00> [sized handle]
 * [sized room address] <sized text>`. System lines have handle offset 0 and the text at 36; room lines (0x18) carry
 * the room's address. Offsets count from the opcode byte.
 */
export function parseChatLine(rec: Uint8Array): ChatLine | null {
  if (rec[0] !== 0x2e || rec.length < 15) return null;
  const v = dv(rec);
  const type = rec[1];
  const charId = v.getUint32(3, true);
  const handleOff = v.getUint16(7, true);
  const roomOff = v.getUint16(9, true);
  const msgOff = v.getUint16(11, true);
  const msg = msgOff >= 15 ? readSized(rec, msgOff) : null;
  if (handleOff === 0) {
    if (!msg) {
      // Death, level-up and ?save lines carry a client string id at 13 instead of text, and maybe a sized parameter at 36
      // (PlayerPackets.BuildDeathMessage 0x60000092, sendSaveCharDataMessage 0x2e000064 + handle; ProgressionPackets).
      if (rec.length < 17) return null;
      const param = readSized(rec, 36);
      return { kind: 'system', type, channel: SYSTEM_CHANNELS[type] ?? 'system', charId: 0, from: null, text: param?.text ?? '', stringId: v.getUint32(13, true) };
    }
    return { kind: 'system', type, channel: SYSTEM_CHANNELS[type] ?? 'system', charId, from: null, text: msg.text };
  }
  const handle = readSized(rec, handleOff);
  if (!handle || !msg) return null;
  const from = handle.text.includes('+') ? handle.text.slice(handle.text.lastIndexOf('+') + 1) : handle.text;
  const room = roomOff >= 15 ? readSized(rec, roomOff) : null;
  const line: ChatLine = { kind: 'player', type, channel: (type & 0x0f) === 8 ? 'room' : PLAYER_CHANNELS[type] ?? `0x${type.toString(16)}`, charId, from, text: msg.text, rawFrom: handle.text };
  if (room) line.room = room.text.slice(room.text.lastIndexOf('+') + 1);
  if (rec[2] === 1 && type === 0x10) line.shout = true; // [parity] bShout (ChatPackets.BuildAreaChatMessage)
  return line;
}

/** Client 28 (ChatHandler.processChat, SocialRequests): `28 <channel> <shout u8> 08 00 00 00 00 <sized text>`. */
export function chatTo(channel: number, text: string, shout = false): Uint8Array {
  return cat([0x28, channel, shout ? 0x01 : 0x00, 0x08, 0, 0, 0, 0], sized(text));
}

/**
 * Client 29 tell (ChatHandler.cs 56-83): `29 <handle offset u16> <message offset u16> 00 <counter u8> <sized handle>
 * <sized text>`; the server uses only what follows the last `+` of the handle. Offsets count from the opcode.
 */
export function tellTo(handle: string, text: string, counter: number, world = 'Recursion'): Uint8Array {
  const h = sized(`SOE+MXO+${world}+${handle}`);
  return cat([0x29], u16(7), u16(7 + h.length), [0x00, counter & 0xff], h, sized(text));
}

/**
 * Server 2c (SocialPackets.TellResult): `2c <counter> <status u32>`: 0x8e000084 delivered, 0x0e000041 no such handle
 * (or offline), 0x0e000054 refused because the recipient ignores you (LTOBJSRV_SOECHAT_IGNORING, mxo-hd PR 1193).
 */
export const TELL_STATUS = { delivered: 0x8e000084, noSuchHandle: 0x0e000041, ignoring: 0x0e000054 } as const;
export function parseTellResult(rec: Uint8Array): { counter: number; delivered: boolean; status: number } | null {
  if (rec[0] !== 0x2c || rec.length < 6) return null;
  return { counter: rec[1], delivered: rec[2] === 0x84, status: dv(rec).getUint32(2, true) };
}
/**
 * [parity] What client.dll does with a 2c (0x622564b0): it finds the tell it sent with that counter; a success
 * (status < 1 as a signed u32) draws your own line then ("whisper to %s>text", 0x62255df0), a failure turns the tell
 * into a system line (0x62251fc0): for a tell "%s does not exist or is not online." (0x3e000008) with the recipient,
 * whatever the failure code (no such handle, offline, or ignoring you), and "Unknown chat error." (0x3e000009) for
 * any other chat type.
 */
export const TELL_FAILED = { id: 0x3e000008, text: '%s does not exist or is not online.' } as const;
export const tellDelivered = (status: number) => (status | 0) < 1;
export function tellFailureText(handle: string, str?: (id: number) => string | undefined): string {
  return (str?.(TELL_FAILED.id) ?? TELL_FAILED.text).replace(/%s/, handle);
}

// ---------------------------------------------------------------- targeting, position

/** Client 81 51 CLIENT_TARGET (PlayerHandler.cs 339-356): `81 51 <view u16> <spawn u8> 00`. No reply. View 0 clears. */
export function targetRecord(view: number, spawn: number): Uint8Array {
  return cat([0x81, 0x51], u16(view), [spawn & 0xff, 0x00]);
}

/** Client 81 4c CLIENT_RESPAWN_REQUEST (no body): the dead player asks to respawn. */
export const respawnRecord = () => new Uint8Array([0x81, 0x4c]);

/** Client 81 9e, /pvp (client.dll 0x621d5280): no fields and no reply but the own flag (PvpFlag.ProcessToggle). */
export const pvpToggleRecord = () => new Uint8Array([0x81, 0x9e]);

/** Client 81 55, /stuck (client.dll 0x62246b40): no fields (ClientActionsHandler.Stuck, docs/CLIENT-ACTIONS.md). */
export const stuckRecord = () => new Uint8Array([0x81, 0x55]);

/** Client 81 54 CLIENT_CMD_WHEREAMI (CommandHandler.cs 12-25), body ignored. */
export const whereAmIRecord = () => new Uint8Array([0x81, 0x54]);

/** Server 81 54 (ChatCommandPackets.cs 45-56): `81 54 <x f32> <y f32> <z f32> 07 01 00`, the server-held position. */
export function parseWhereAmI(rec: Uint8Array): [number, number, number] | null {
  if (rec[0] !== 0x81 || rec[1] !== 0x54 || rec.length < 14) return null;
  const v = dv(rec);
  return [v.getFloat32(2, true), v.getFloat32(6, true), v.getFloat32(10, true)];
}

// ---------------------------------------------------------------- vitals and progression

/** Server 80 e5 (PlayerPackets, ProgressionPackets): `80 e5 <total exp u32> <gain type u32>`. */
export function parseExp(rec: Uint8Array): { exp: number; reason: number } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0xe5 || rec.length < 6) return null;
  const v = dv(rec);
  return { exp: v.getUint32(2, true), reason: rec.length >= 10 ? v.getUint32(6, true) : 0 };
}

/** Server 80 e6: `80 e6 <gain u32> <type u8: 1 fight, 2 mission> 00 00 00`. */
export function parseExpGain(rec: Uint8Array): { gain: number; type: number } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0xe6 || rec.length < 7) return null;
  return { gain: dv(rec).getUint32(2, true), type: rec[6] };
}

/** Server 80 e4 (PlayerPackets.cs 296): `80 e4 <information u32> <reason u32>` (0 login, 7 sell, 8 buy, 0x0f recycle). */
export function parseInfo(rec: Uint8Array): { info: number; reason: number } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0xe4 || rec.length < 6) return null;
  const v = dv(rec);
  return { info: v.getUint32(2, true), reason: rec.length >= 10 ? v.getUint32(6, true) : 0 };
}

/**
 * Server 80 b2 (ProgressionPackets, AttributeBundle; PlayerHandler.cs 155-156, 358-417): `80 b2 <id u16> <level u16>
 * <slot u16>`, repeated. One layout for three things: an attribute (Focus 4e … Vitality 54) at slot 0x0208, a hidden
 * ability grant at slot 0x0208, and an ability loaded onto the bar at its slot.
 */
export function parseAbilityLoad(rec: Uint8Array): { id: number; level: number; slot: number }[] | null {
  if (rec[0] !== 0x80 || rec[1] !== 0xb2 || rec.length < 8) return null;
  const v = dv(rec);
  const out: { id: number; level: number; slot: number }[] = [];
  for (let o = 2; o + 6 <= rec.length; o += 6) out.push({ id: v.getUint16(o, true), level: v.getUint16(o + 2, true), slot: v.getUint16(o + 4, true) });
  return out;
}
/** Slot used for attributes and hidden grants in 80 b2. */
export const HIDDEN_SLOT = 0x0208;

/** Server 80 b3: `80 b3 <ability u16>`, repeated (ability unloaded). */
export function parseAbilityUnload(rec: Uint8Array): number[] | null {
  if (rec[0] !== 0x80 || rec[1] !== 0xb3 || rec.length < 4) return null;
  const v = dv(rec);
  const out: number[] = [];
  for (let o = 2; o + 2 <= rec.length; o += 2) out.push(v.getUint16(o, true));
  return out;
}

/**
 * Client 80 ae CLIENT_ABILITY_LOADER (PlayerProgression.cs 285-318):
 * `80 ae <object u32 = 0> <unload flag u16> <load flag u16> <count u16> {00 <slot u16> <ability u32> <level u16>}`.
 * Load: flags 00 00 / 0a 00; unload: 0a 00 / 00 00.
 */
export function abilityLoadRecord(entries: { slot: number; id: number; level: number }[], unload = false): Uint8Array {
  const rows = entries.flatMap((e) => [0x00, ...u16(e.slot), ...u32(e.id), ...u16(e.level)]);
  return cat([0x80, 0xae], u32(0), unload ? [0x0a, 0x00, 0x00, 0x00] : [0x00, 0x00, 0x0a, 0x00], u16(entries.length), rows);
}

/**
 * Client 80 b9 CLIENT_ABILITY_HANDLER (docs/ABILITY-USE-RECORD.md, AbilityHandler.cs 25-28): a 41-byte body,
 * `<id u16> <target view u16> <target spawn u16> <object u32> <24 bytes ground location> <target slot u8>
 *  <tool slot u8> <from pill u8> <mini-team member u32>`.
 */
export function abilityCastRecord(id: number, targetView = 2, targetSpawn = 0): Uint8Array {
  const body = new Uint8Array(41);
  const v = dv(body);
  v.setUint16(0, id, true); v.setUint16(2, targetView, true); v.setUint16(4, targetSpawn, true);
  return cat([0x80, 0xb9], body);
}

/** Server 80 ac cast bar (AbilityPackets.cs 10-16): `80 ac <ability u16> <10 × 00> <seconds f32>`. */
export function parseCastBar(rec: Uint8Array): { id: number; seconds: number } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0xac || rec.length < 18) return null;
  const v = dv(rec);
  return { id: v.getUint16(2, true), seconds: v.getFloat32(14, true) };
}

/** Server 80 ad cast interrupt (AbilityCastInterrupts.cs:142, client.dll 0x6213ad10 / 0x62175b1c): `80 ad <ability u32> <reason u8>`. */
export function parseCastInterrupt(rec: Uint8Array): { id: number; reason: number } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0xad || rec.length < 7) return null;
  const v = dv(rec);
  return { id: v.getUint32(2, true), reason: rec[6] };
}

/** Server 80 bd 01 cooldown (AbilityCooldowns.cs 131-141): `80 bd 01 <id u16> <type u8> <seconds f32> <01 start|00 end>`. */
export function parseCooldown(rec: Uint8Array): { id: number; type: number; seconds: number; start: boolean } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0xbd || rec[2] !== 0x01 || rec.length < 11) return null;
  const v = dv(rec);
  return { id: v.getUint16(3, true), type: rec[5], seconds: v.getFloat32(6, true), start: rec[10] === 1 };
}

/** Server 80 ba refusal (AbilityRefusals.cs 20-27): `80 ba <ability u32> <tool slot u8> <error u32> <IS deficit u32> <states u32>`. */
export function parseRefusal(rec: Uint8Array): { ability: number; error: number; isDeficit: number } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0xba || rec.length < 15) return null;
  const v = dv(rec);
  return { ability: v.getUint32(2, true), error: v.getUint32(7, true), isDeficit: v.getUint32(11, true) };
}
/** Refusal error ids (hds AbilityRefusals): 6 is the generic/legacy refusal. */
export const REFUSAL: Record<number, string> = { 5: 'not ready yet', 6: 'not now', 7: 'not loaded', 13: 'wrong style', 17: 'not enough Inner Strength', 21: 'must be out of combat', 22: 'target state required', 24: 'invalid target', 34: 'out of range', 36: 'not an enemy' };

// ---------------------------------------------------------------- inventory

/**
 * Server 5e item add (InventoryPackets.cs 36-67, ProgressionPackets.cs 59-69):
 * `5e <slot u16> <goid u32> 00 00 <amount u8> <type u8> 01`; ability code: `5e <slot u16> 2e000000 <descriptor u32> 01`.
 */
export function parseItemAdd(rec: Uint8Array): { slot: number; goid: number; count: number; descriptor?: number } | null {
  if (rec[0] !== 0x5e || rec.length < 11) return null;
  const v = dv(rec);
  const slot = v.getUint16(1, true), goid = v.getUint32(3, true);
  if (goid === 46) return { slot, goid, count: 1, descriptor: v.getUint32(7, true) };
  return { slot, goid, count: (rec[9] >> 2) + 1 };
}

/** Server 5f item remove: `5f <slot u16> 01`. */
export function parseItemRemove(rec: Uint8Array): number | null {
  if (rec[0] !== 0x5f || rec.length < 3) return null;
  return rec[1] | (rec[2] << 8);
}

/** Client 65 move, and the server's echo `65 <from u16> <to u16> 00` (InventoryHandler.cs 19-36). */
export const itemMoveRecord = (from: number, to: number) => cat([0x65], u16(from), u16(to));
export function parseItemMove(rec: Uint8Array): { from: number; to: number } | null {
  if (rec[0] !== 0x65 || rec.length < 5) return null;
  return { from: rec[1] | (rec[2] << 8), to: rec[3] | (rec[4] << 8) };
}

/** Server 69 01 stack count (ItemStacks.cs 37-45): `69 01 <slot u32> <(count-1)*4 u32>`. */
export function parseStackCount(rec: Uint8Array): { slot: number; count: number } | null {
  if (rec[0] !== 0x69 || rec[1] !== 0x01 || rec.length < 10) return null;
  const v = dv(rec);
  return { slot: v.getUint32(2, true), count: (v.getUint32(6, true) >> 2) + 1 };
}

/** Client 80 c6 use item (ClientActionsHandler.cs 26-39): `80 c6 <slot u16>`. */
export const useItemRecord = (slot: number) => cat([0x80, 0xc6], u16(slot));

// ---------------------------------------------------------------- missions

/** Organisations for 80 94 (MissionHandler.cs 103-117): 1 Zion (Tyndall), 2 Machines (Agent Gray), 3 Merovingian (Flood). */
export const MISSION_ORGS: Record<number, string> = { 1: 'Zion', 2: 'Machines', 3: 'Merovingian' };

/** Client 80 94 CLIENT_MISSION_REQUEST: `80 94 <txn u16> <org u8>`. */
export const missionRequestRecord = (txn: number, org: number) => cat([0x80, 0x94], u16(txn), [org]);
/** Client 80 98 CLIENT_MISSION_INFO: `80 98 <txn u16> <index u16> 01 <difficulty u8> 00`. */
export const missionInfoRecord = (txn: number, index: number, difficulty = 1) => cat([0x80, 0x98], u16(txn), u16(index), [0x01, difficulty, 0x00]);
/** Client 80 9b CLIENT_MISSION_ACCEPT: `80 9b <txn u16> 01` (accepts the mission last asked about). */
export const missionAcceptRecord = (txn: number) => cat([0x80, 0x9b], u16(txn), [0x01]);

/** Server 80 95 (MissionPackets.cs 28-44): `<status u32> <txn u16> <count u16> <preview u8> <org u8> <contact u32> <name id u32> <face u32>`. */
export function parseMissionList(rec: Uint8Array): { txn: number; count: number; org: number; contact: number; nameId: number } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x95 || rec.length < 24) return null;
  const v = dv(rec);
  return { txn: v.getUint16(6, true), count: v.getUint16(8, true), org: rec[11], contact: v.getUint32(12, true), nameId: v.getUint32(16, true) };
}

/** Server 80 96 (MissionPackets.cs 46-61): `<txn u16> <index u16> 0f 00 <org u8> <contact u32> 00 <plot u8> <sized title>`. */
export function parseMissionName(rec: Uint8Array): { txn: number; index: number; org: number; contact: number; title: string } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x96 || rec.length < 17) return null;
  const v = dv(rec);
  const t = readSized(rec, 15);
  return t ? { txn: v.getUint16(2, true), index: v.getUint16(4, true), org: rec[8], contact: v.getUint32(9, true), title: t.text } : null;
}

/** Server 80 97: `80 97 <txn u16>` (end of the list). */
export const parseMissionListEnd = (rec: Uint8Array) => (rec[0] === 0x80 && rec[1] === 0x97 && rec.length >= 4 ? rec[2] | (rec[3] << 8) : null);

/**
 * Server 80 99 mission info (MissionPackets.cs 70-121). Fixed fields up to the contact block, then for org 0 a title,
 * else a fixed block; the description is the last sized string. This reads the txn and difficulty and searches the
 * tail for the description (the last sized string that ends the record).
 */
export function parseMissionInfo(rec: Uint8Array): { txn: number; difficulty: number; description: string } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x99 || rec.length < 20) return null;
  const v = dv(rec);
  for (let i = 20; i + 3 <= rec.length; i++) {
    const s = readSized(rec, i);
    if (s && s.end === rec.length && s.text.length >= 1 && /^[\x09\x0a\x0d\x20-\x7e\xa0-\xff]*$/.test(s.text)) {
      return { txn: v.getUint16(6, true), difficulty: rec[14], description: s.text };
    }
  }
  return { txn: v.getUint16(6, true), difficulty: rec[14], description: '' };
}

/** Server 80 a0 objective (MissionPackets.cs 485-498): `80 a0 <id u8> 06 00 <state u8> <sized objective>`. */
export function parseObjective(rec: Uint8Array): { id: number; state: number; text: string } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0xa0 || rec.length < 8) return null;
  const t = readSized(rec, 6);
  return t ? { id: rec[2], state: rec[5], text: t.text } : null;
}

/** Server 80 9e mission location (MissionPackets.cs 146-155): `80 9e <index u8> <x f64> <y f64> <z f64> …`. */
export function parseMissionLocation(rec: Uint8Array): { index: number; pos: [number, number, number] } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x9e || rec.length < 27) return null;
  const v = dv(rec);
  return { index: rec[2], pos: [v.getFloat64(3, true), v.getFloat64(11, true), v.getFloat64(19, true)] };
}

/**
 * Server 80 9c set mission name (MissionPackets.cs 239-264): `00000000 <txn u16> <title offset u16> …`; the title is a
 * sized string at the offset (counted from the opcode).
 */
export function parseMissionSetName(rec: Uint8Array): { title: string } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x9c || rec.length < 12) return null;
  const off = rec[8] | (rec[9] << 8);
  const t = readSized(rec, off) ?? readSized(rec, off + 2);
  return t ? { title: t.text } : null;
}

// ---------------------------------------------------------------- team and crew

/** Client 80 8c team invite (SocialHandler.cs 196-337): `80 8c 07 00 00 00 04 <sized handle>`. */
export const teamInviteRecord = (handle: string) => cat([0x80, 0x8c, 0x07, 0x00, 0x00, 0x00, 0x04], sized(handle));
/** Client 6f invite answer (SocialRequests.cs 66-80): `6f 03 08 00 <result u32: 0 accept> <sized inviter>`. */
export const inviteAnswerRecord = (inviter: string, accept = true) => cat([0x6f, 0x03, 0x08, 0x00], u32(accept ? 0 : 1), sized(inviter));
/** Client 71 leave group (RPCRequestHeader.CLIENT_LEAVE_GROUP): `71 <type>`; 03 = team. */
export const leaveGroupRecord = (type = 3) => new Uint8Array([0x71, type]);

/** Server 80 8d team created (SocialPackets.cs 181-192): `80 8d <team id u32> 0e 00 04 00 00000000 <sized name>`; team 0 = refused. */
export function parseTeamCreate(rec: Uint8Array): { teamId: number; name: string } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x8d || rec.length < 14) return null;
  const t = readSized(rec, 14);
  return { teamId: dv(rec).getUint32(2, true), name: t?.text ?? '' };
}

/** Server 80 8f team invite to you (SocialPackets.cs 168-179): `80 8f 0c 00 <off u16> 00×6 <sized inviter> <sized team>`. */
export function parseTeamInvite(rec: Uint8Array): { inviter: string; team: string } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x8f || rec.length < 16) return null;
  const a = readSized(rec, 12);
  const b = a ? readSized(rec, a.end) : null;
  return a ? { inviter: a.text, team: b?.text ?? '' } : null;
}

/**
 * Server 80 8e team joined (SocialPackets.cs 206-230): `80 8e <my charId u32> <team id u32> 13 00 <leader u32> 04
 * <off u16> <sized name> <count u16> {00 <charId u32> <handle 33 fixed>}`.
 */
export function parseTeamJoined(rec: Uint8Array): { teamId: number; leader: number; name: string; members: { charId: number; handle: string }[] } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x8e || rec.length < 21) return null;
  const v = dv(rec);
  const name = readSized(rec, 19);
  if (!name) return null;
  const members: { charId: number; handle: string }[] = [];
  let o = name.end;
  const n = o + 2 <= rec.length ? v.getUint16(o, true) : 0;
  o += 2;
  for (let i = 0; i < n && o + 38 <= rec.length; i++, o += 38) members.push({ charId: v.getUint32(o + 1, true), handle: fixed(rec, o + 5, 33) });
  return { teamId: v.getUint32(6, true), leader: v.getUint32(12, true), name: name.text, members };
}

/** Server 70 member joined (SocialPackets.cs 100-112): `70 <type> <charId u32> 09 00 <place u8> <sized handle>`. */
export function parseGroupJoin(rec: Uint8Array): { type: number; charId: number; handle: string } | null {
  if (rec[0] !== 0x70 || rec.length < 11) return null;
  const h = readSized(rec, 9);
  return h ? { type: rec[1], charId: dv(rec).getUint32(2, true), handle: h.text } : null;
}

/** Server 72 member left: `72 <type> <charId u32>`. */
export function parseGroupLeave(rec: Uint8Array): { type: number; charId: number } | null {
  if (rec[0] !== 0x72 || rec.length < 6) return null;
  return { type: rec[1], charId: dv(rec).getUint32(2, true) };
}

/**
 * Server 80 86 crew info (FCPackets.cs 70-114, SocialPackets.cs 301-308): `80 86 <charId u32> <crew id u32> <org u8> 21 00
 * <captain u32> <first mate u32> <money u32> <member list off u16> 14 02 00 00 <total u16> <sized crew name> <count u16>
 * {00 <charId u32> <handle 32 (AddStringWithFixedSized 31)> <online u8>} 00 00`. Crew id 0 = no crew.
 */
export function parseCrew(rec: Uint8Array): { crewId: number; name: string; members: { charId: number; handle: string; online: boolean }[] } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x86 || rec.length < 10) return null;
  const v = dv(rec);
  const crewId = v.getUint32(6, true);
  if (!crewId) return { crewId: 0, name: '', members: [] };
  const name = readSized(rec, 33);
  const members: { charId: number; handle: string; online: boolean }[] = [];
  if (name) {
    let o = name.end;
    const n = o + 2 <= rec.length ? v.getUint16(o, true) : 0;
    o += 2;
    for (let i = 0; i < n && o + 38 <= rec.length; i++, o += 38) members.push({ charId: v.getUint32(o + 1, true), handle: fixed(rec, o + 5, 32), online: rec[o + 37] === 1 });
  }
  return { crewId, name: name?.text ?? '', members };
}

function fixed(b: Uint8Array, at: number, len: number) {
  let s = '';
  for (let i = at; i < at + len && i < b.length && b[i] !== 0; i++) s += String.fromCharCode(b[i]);
  return s;
}
