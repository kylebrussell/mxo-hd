/**
 * Stage 8 social RPCs beyond Stage 5's team set (src/net/game.ts): crews, factions, team roles, the ignore list, chat
 * rooms, /who, emotes and stances. Little-endian; "sized" = `<u16 len incl. NUL> text 00`. String offsets count from
 * the first opcode byte. Sources in mxo-hd 93bd36ca4 (read-only): world/Client/RpcHandlers/{SocialHandler,
 * SocialRequests,FCHandler,IgnoreListHandler,ChatRoomHandler,EmoteHandler,DuelHandler}.cs, world/ServerPackets/
 * {SocialPackets,FCPackets,ChatRoomPackets,ChatCommandPackets,AnimationPackets,DuelPackets}.cs, RpcManager.cs.
 */
import { readSized, sized } from './game';

const cat = (...parts: (Uint8Array | number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
function fixed(b: Uint8Array, at: number, len: number) {
  let s = '';
  for (let i = at; i < at + len && i < b.length && b[i] !== 0; i++) s += String.fromCharCode(b[i]);
  return s;
}

/** Group types: the first byte of 6e/6f/70/71/72/75/77/78/79 (SocialPackets 22-24). */
export const GROUP = { faction: 1, crew: 2, team: 3 } as const;
export type GroupType = 1 | 2 | 3;
export const GROUP_NAME: Record<number, string> = { 1: 'faction', 2: 'crew', 3: 'team' };

/**
 * Result codes (SocialPackets 36-72): the client shows 0x0d0000NN as its LTTRGS_ entry NN-1; these are the meanings
 * the server's handlers give them.
 */
export const GROUP_RESULT: Record<number, string> = {
  0: 'ok',
  0x0d00000a: 'declined the faction invitation', 0x0d00000b: 'not found', 0x0d00000c: 'a request is already in progress',
  0x0d00000d: 'is already in a faction', 0x0d00000e: 'invalid character name', 0x0d00000f: 'only the captain of a crew without a faction can found one',
  0x0d000010: 'must be a crew captain of the same alignment', 0x0d000011: 'that faction name is not valid',
  0x0d000013: 'is in combat and can not be invited now', 0x0d000014: 'not authorized',
  0x0d000015: 'illegal rank configuration', 0x0d00001d: 'the crew is full', 0x0d00001e: 'declined the crew invitation',
  0x0d00001f: 'a request is already in progress', 0x0d000020: 'is already in a crew', 0x0d000021: 'invalid name',
  0x0d000022: 'that crew name is not valid', 0x0d000028: 'does not have enough reputation in that organization',
  0x0d00002d: 'the team is full', 0x0d00002e: 'declined the team invitation',
  0x0d00002f: 'a request is already in progress', 0x0d000030: 'is already on a team', 0x0d000031: 'invalid character name',
  0x0d000038: 'cannot be invited to the team', 0x0d000039: 'only the team leader can do that', 0x0d00003f: 'cannot invite a hostile player',
  0x0d000046: 'the selected organization does not exist',
  0x1800000b: 'you do not have enough reputation with that organization',
};

/** Stock client.dll 7.6005 stringtable IDs for Crew / Faction / Team notices and refusal dialogs. */
export const SOCIAL_STR = {
  crewJoined: 0x02000119,
  crewLeft: 0x02000118,
  crewCleared: 0xb2000053,
  factionCleared: 0xb2000054,
  teamDisbanded: 0xb2000055,
  teamBooted: 0x80000077,
  factionCrewJoined: 0x0200011c,
  factionBusy: 0x5a000016,
  factionAlreadyMember: 0x5a000018,
  factionInCombat: 0x5a000019,
  factionInvalidMember: 0x5a00001c,
  crewInviteTargetLowRep: 0xc60027a4,
  crewCreateTargetLowRep: 0xc60027a5,
  crewCreateFounderLowRep: 0x2e000072,
  crewFull: 0x2e000073,
  crewCreateInvalidOrg: 0x2e000077,
} as const;

const SOCIAL_FALLBACK: Record<number, string> = {
  [SOCIAL_STR.crewJoined]: '%s has joined the crew.',
  [SOCIAL_STR.crewLeft]: '%s has left the crew.',
  [SOCIAL_STR.crewCleared]: 'You are no longer a member of the crew!',
  [SOCIAL_STR.factionCleared]: 'You are no longer a member of the faction!',
  [SOCIAL_STR.teamDisbanded]: 'Your mission team has been disbanded!',
  [SOCIAL_STR.teamBooted]: 'You have been booted from your team.',
  [SOCIAL_STR.factionCrewJoined]: '%s has joined the faction.',
  [SOCIAL_STR.factionBusy]: '%s is currently considering another faction invitation.',
  [SOCIAL_STR.factionAlreadyMember]: '%s is already a member of a faction.',
  [SOCIAL_STR.factionInCombat]: '%s is in combat and can not be invited now.',
  [SOCIAL_STR.factionInvalidMember]: 'You cannot invite %s to your faction. You may only invite captains of crews with the same alignment as your faction.',
  [SOCIAL_STR.crewInviteTargetLowRep]: '%s does not have enough reputation in your organization to join your crew.',
  [SOCIAL_STR.crewCreateTargetLowRep]: 'Your target does not have enough reputation to join a crew in that organization.',
  [SOCIAL_STR.crewCreateFounderLowRep]: 'You do not have enough reputation with that organization to create a crew.',
  [SOCIAL_STR.crewFull]: 'Your crew is full.',
  [SOCIAL_STR.crewCreateInvalidOrg]: 'The selected organization does not exist.',
};

function fmtStr(template: string, arg?: string): string {
  if (!arg) return template;
  return template.replace(/%(?:1)?s/i, arg);
}

/** Resolves a stock client.dll stringtable ID with an English fallback and optional %s substitution. */
export function socialText(id: number, str?: (id: number) => string | undefined, arg?: string): string {
  const raw = str?.(id) ?? SOCIAL_FALLBACK[id] ?? '';
  return fmtStr(raw, arg);
}

/**
 * Formats a stock refusal message matching client.dll 7.6005:
 *  - FactionManager::GetInviteError (0x621b63c0) for 6f 01
 *  - CrewManager::OnInviteAnswer (0x621a3ad0) for 6f 02 and OnCrewCreated (0x621a96e8) for 80 85
 *  - FactionManager::OnRankRefused (0x621ba610) for 80 81
 *  - MissionTeam invite refusals for 6f 03
 */
export function groupRefusalText(
  type: number,
  status: number,
  handle = '',
  str?: (id: number) => string | undefined,
  context: 'invite' | 'create' | 'rank' | 'remove' = 'invite',
): string {
  const who = handle || 'That player';
  if (context === 'rank') {
    if (status === 0x0d000015) return 'That rank change would create an illegal rank configuration.';
    if (status === 0x0d000014) return 'You are not authorized to change that crew\'s rank.';
    if (status === 0x0d00000b || status === 0x0d000010) return 'That crew could not be found in your faction.';
    return `Rank change refused (${GROUP_RESULT[status] ?? '0x' + status.toString(16)}).`;
  }
  if (context === 'remove') return 'Failed to remove that crew from the faction.';
  if (context === 'create' && type === GROUP.crew) {
    if (status === 0x0d000028) return socialText(SOCIAL_STR.crewCreateTargetLowRep, str);
    if (status === 0x1800000b) return socialText(SOCIAL_STR.crewCreateFounderLowRep, str);
    if (status === 0x0d000046) return socialText(SOCIAL_STR.crewCreateInvalidOrg, str);
    if (status === 0x0d00001e) return `${who} declined your crew creation invitation.`;
    if (status === 0x0d00001f) return 'A crew creation or invitation request is already in progress.';
    if (status === 0x0d000020) return 'Either you or your target is already a member of a crew.';
    if (status === 0x0d000021 || status === 0x0d000022) return 'That crew name or character name is not valid.';
    return `The crew could not be created: ${GROUP_RESULT[status] ?? '0x' + status.toString(16)}.`;
  }
  if (type === GROUP.faction) {
    if (status === 0x0d00000c) return socialText(SOCIAL_STR.factionBusy, str, who);
    if (status === 0x0d00000d) return socialText(SOCIAL_STR.factionAlreadyMember, str, who);
    if (status === 0x0d000013) return socialText(SOCIAL_STR.factionInCombat, str, who);
    if (status === 0x0d000010) return socialText(SOCIAL_STR.factionInvalidMember, str, who);
    if (status === 0x0d00000a) return `${who} declined your faction invitation.`;
    if (status === 0x0d000014) return 'Only the faction leader can invite crews to the faction.';
    if (status === 0x0d00000e || status === 0x0d00000b) return `No player named ${who} could be found.`;
  }
  if (type === GROUP.crew) {
    if (status === 0x0d000028) return socialText(SOCIAL_STR.crewInviteTargetLowRep, str, who);
    if (status === 0x0d00001d) return socialText(SOCIAL_STR.crewFull, str);
    if (status === 0x0d00001e) return `${who} declined your crew invitation.`;
    if (status === 0x0d00001f) return `${who} is already considering another invitation.`;
    if (status === 0x0d000020) return `${who} is already a member of a crew.`;
    if (status === 0x0d000021) return `No player named ${who} could be found.`;
  }
  if (type === GROUP.team) {
    if (status === 0x0d00002d) return 'Your mission team is full.';
    if (status === 0x0d00002e) return `${who} declined your mission team invitation.`;
    if (status === 0x0d00002f) return `${who} is currently busy or considering another invitation.`;
    if (status === 0x0d000030) return `${who} is already on a mission team.`;
    if (status === 0x0d000031) return `No player named ${who} could be found.`;
    if (status === 0x0d000038) return `${who} cannot be invited to your mission team.`;
    if (status === 0x0d000039) return 'Only the mission team leader can do that.';
    if (status === 0x0d00003f) return 'You cannot invite a hostile player to your mission team.';
  }
  return `${GROUP_NAME[type] ?? 'group'}: ${handle ? handle + ' — ' : ''}${GROUP_RESULT[status] ?? 'refused (0x' + status.toString(16) + ')'}.`;
}

// ---------------------------------------------------------------- client → server

/** Client 6e invite (SocialRequests 39-52): `6e <type> <invitee off u16> <group name off u16> <sized invitee> <sized group>`. */
export function groupInviteRecord(type: GroupType, invitee: string, groupName = ''): Uint8Array {
  const a = sized(invitee);
  return cat([0x6e, type], u16(6), u16(6 + a.length), a, sized(groupName));
}
/** Client 6f answer (SocialRequests 68-80): `6f <type> <inviter off u16 = 8> <result u32: 0 accept> <sized inviter>`. */
export const groupAnswerRecord = (type: GroupType, inviter: string, accept: boolean) => cat([0x6f, type], u16(8), u32(accept ? 0 : 1), sized(inviter));
/** Client 71 leave: `71 <type>`. */
export const groupLeaveRecord = (type: GroupType) => new Uint8Array([0x71, type]);
/** Client 72 kick (team or crew): `72 <type> <charId u32>`. */
export const groupKickRecord = (type: GroupType, charId: number) => cat([0x72, type], u32(charId));
/** Client 75 make leader / captain (team or crew): `75 <type> <charId u32>`. */
export const groupLeaderRecord = (type: GroupType, charId: number) => cat([0x75, type], u32(charId));
/** Client 77 disband: `77 <type>`. */
export const groupDisbandRecord = (type: GroupType) => new Uint8Array([0x77, type]);
/** Client 80 87 first mate (crew captain only): `80 87 <charId u32>`; 0 demotes. */
export const firstMateRecord = (charId: number) => cat([0x80, 0x87], u32(charId));
/**
 * Client 80 84 create crew (SocialHandler 1106-1167): `80 84 <invitee off u16> <crew name off u16> <org u8> <sized
 * invitee> <sized crew name>`. The crew is founded when the invitee accepts; until then nothing exists.
 */
export function crewCreateRecord(invitee: string, crewName: string, org = 0): Uint8Array {
  const a = sized(invitee);
  return cat([0x80, 0x84], u16(7), u16(7 + a.length), [org & 0xff], a, sized(crewName));
}
/** Client 7a found a faction (FCHandler 31-82): `7a <invitee off u16> <faction name off u16> <sized faction> <sized invitee>`. */
export function factionCreateRecord(factionName: string, invitee = ''): Uint8Array {
  const f = sized(factionName);
  return cat([0x7a], u16(5 + f.length), u16(5), f, sized(invitee));
}
/** Client 80 80 faction rank of a crew: `80 80 <crew id u32> <promote u8>`. */
export const factionRankRecord = (crewId: number, promote: boolean) => cat([0x80, 0x80], u32(crewId), [promote ? 1 : 0]);
/** Client 73 remove a crew from the faction (rank-1 captain): `73 <crew id u32>`. */
export const factionRemoveCrewRecord = (crewId: number) => cat([0x73], u32(crewId));
/** Client 78 crew/faction bank (FCHandler 90-142): `78 <type 1|2> <amount u32> <1 deposit | 0 withdraw>`. */
export const bankRecord = (type: 1 | 2, amount: number, deposit: boolean) => cat([0x78, type], u32(amount), [deposit ? 1 : 0]);
/** Client 80 90 loot mode (team leader): `80 90 <mode 1..4>`. */
export const lootModeRecord = (mode: number) => new Uint8Array([0x80, 0x90, mode & 0xff]);
/** Loot modes, as the client's /lootbykill, /lootalpha, /lootrandom, /lootfreeforall (strings 0x80000008..b). */
export const LOOT_MODE = { kill: 1, alpha: 2, random: 3, free: 4 } as const;
/** Client 80 f4 faction name request: `80 f4 <faction id u32>`. */
export const factionNameRequest = (factionId: number) => cat([0x80, 0xf4], u32(factionId));

/** Client 80 e0 ignore / 80 e2 unignore (IgnoreListHandler 49-54): `80 e0 <name off u16 = 4> <sized name>`. */
export const ignoreRecord = (handle: string, add = true) => cat([0x80, add ? 0xe0 : 0xe2], u16(4), sized(handle));

/** Client 81 52 /who (CommandHandler): `81 52 04 00 <sized filter>`. */
export const whoRecord = (filter = '') => cat([0x81, 0x52], u16(4), sized(filter));
/** Client 2a /afk (ClientActionsHandler.Afk): `2a <0|1>`. */
export const afkRecord = (on: boolean) => new Uint8Array([0x2a, on ? 1 : 0]);
/** Client 50 duel challenge (DuelHandler 110-177): `50 <target handle u32>`; 0 = /duel stop. */
export const duelRecord = (target: number) => cat([0x50], u32(target));
/**
 * Client 52 duel answer: `52 <challenger handle u32> <accept u8> <reason u8>`. Yes is 1, 0; No or the dialog's 15 s
 * running out is 0, 0; a challenger the client has no view of is 0, 2 (docs/PVP.md).
 */
export const duelAnswerRecord = (challenger: number, accept: boolean, reason = 0) => cat([0x52], u32(challenger), [accept ? 1 : 0, accept ? 0 : reason & 0xff]);

// ---------------------------------------------------------------- chat rooms (ChatRoomHandler 19-34, 100-290)

/** Room requests: field offsets +2, +4, +6 point at sized strings (room names, players, topic, password). */
export const ROOM_OP = {
  create: 0xc0, enter: 0xc2, allow: 0xc5, leave: 0xc7, destroy: 0xc9, invite: 0xcd, uninvite: 0xcf, kick: 0xd1, ban: 0xd3,
  unban: 0xd5, setOwner: 0xdb, giveVoice: 0xdd, removeVoice: 0xdf, find: 0xe1,
} as const;
/** `81 <op> <off u16>… <sized…>`: one offset per string, the strings in order after them. */
export function roomRecord(op: number, ...fields: string[]): Uint8Array {
  const strs = fields.map((f) => sized(f));
  let at = 2 + fields.length * 2;
  const offs: number[] = [];
  for (const s of strs) { offs.push(...u16(at)); at += s.length; }
  return cat([0x81, op], offs, ...strs);
}
/** Room line: client 28 with chat type 0x18 and the room name at +5 (ChatRoomHandler.TrySendRoomLine; native 6216aff0). */
export function roomChatRecord(room: string, text: string, chatHandle = 0): Uint8Array {
  const t = sized(text);
  return cat([0x28, 0x18, 0x00], u16(8), u16(8 + t.length), [chatHandle & 0xff], t, sized(room));
}
/** Status of room replies (ChatRooms.Status): 0x8e000084 is success. */
export const ROOM_OK = 0x8e000084;
/** Server 81 c1/c3/c8/ca/c6/dc… room replies: the status u32 after the offsets, and the strings they carry. */
export function parseRoomReply(rec: Uint8Array): { op: number; status: number; strings: string[] } | null {
  if (rec.length < 4 || rec[0] !== 0x81 || rec[1] < 0xc0 || rec[1] > 0xe3) return null;
  const v = dv(rec);
  // Offsets first (u16 each, pointing past the header); the status sits right after the last offset.
  const offs: number[] = [];
  let p = 2;
  while (p + 2 <= rec.length && offs.length < 4) {
    const o = v.getUint16(p, true);
    if (o === 0 && offs.length === 0 && rec[1] !== 0xc1) { offs.push(0); p += 2; continue; }
    if (o < 6 || o >= rec.length) break;
    offs.push(o); p += 2;
  }
  // Temp-flag records (81 d8 / da) carry a u8 before the status.
  if (rec[1] === 0xd8 || rec[1] === 0xda) p += 1;
  const status = p + 4 <= rec.length ? v.getUint32(p, true) : 0;
  const strings = offs.filter((o) => o > 0).map((o) => readSized(rec, o)?.text ?? '');
  return { op: rec[1], status, strings };
}
/** Server 81 e3 room found: `81 e3 <name off u16> <topic off u16> <private u8> 00 00 00 00 <occupants u32> …`. */
export function parseRoomFound(rec: Uint8Array): { name: string; topic: string; isPrivate: boolean; occupants: number } | null {
  if (rec.length < 16 || rec[0] !== 0x81 || rec[1] !== 0xe3) return null;
  const v = dv(rec);
  const name = readSized(rec, v.getUint16(2, true));
  const to = v.getUint16(4, true);
  const topic = to ? readSized(rec, to) : null;
  return { name: bare(name?.text ?? ''), topic: topic?.text ?? '', isPrivate: rec[6] !== 0, occupants: v.getUint32(11, true) };
}
/** Server 81 bf room line refused: `81 bf <chat handle u8> <status u32>`. */
export const parseRoomLineRefused = (rec: Uint8Array) => (rec.length >= 7 && rec[0] === 0x81 && rec[1] === 0xbf ? { handle: rec[2], status: dv(rec).getUint32(3, true) } : null);
/** A chat address `SOE+MXO+<world>+<name>` reduced to the name. */
export const bare = (s: string) => (s.includes('+') ? s.slice(s.lastIndexOf('+') + 1) : s);

// ---------------------------------------------------------------- server → client

/** Server 70 joined: `70 <type> <charId u32> 09 00 <place u8> <sized handle>`. */
export function parseMemberJoined(rec: Uint8Array): { type: number; charId: number; handle: string } | null {
  if (rec[0] !== 0x70 || rec.length < 11) return null;
  const h = readSized(rec, dv(rec).getUint16(6, true));
  return h ? { type: rec[1], charId: dv(rec).getUint32(2, true), handle: h.text } : null;
}
/** Server 72 left / kicked: `72 <type> <charId u32>`. */
export const parseMemberLeft = (rec: Uint8Array) => (rec[0] === 0x72 && rec.length >= 6 ? { type: rec[1], charId: dv(rec).getUint32(2, true) } : null);
/** Server 75 new leader / captain: `75 <type> <charId u32>`. */
export const parseNewLeader = (rec: Uint8Array) => (rec[0] === 0x75 && rec.length >= 6 ? { type: rec[1], charId: dv(rec).getUint32(2, true) } : null);
/** Server 77 disbanded: `77 <type>`. */
export const parseDisbanded = (rec: Uint8Array) => (rec[0] === 0x77 && rec.length >= 2 ? { type: rec[1] } : null);
/** Server 6f answer / refusal: `6f <type> 08 00 <result u32> <sized handle>`. */
export function parseGroupAnswer(rec: Uint8Array): { type: number; result: number; handle: string } | null {
  if (rec[0] !== 0x6f || rec.length < 10) return null;
  const v = dv(rec);
  return { type: rec[1], result: v.getUint32(4, true), handle: readSized(rec, v.getUint16(2, true))?.text ?? '' };
}
/** Server 6e faction invite to you: `6e 01 06 00 <faction off u16> <sized inviter> <sized faction>`. */
export function parseFactionInvite(rec: Uint8Array): { inviter: string; faction: string } | null {
  if (rec[0] !== 0x6e || rec.length < 8) return null;
  const v = dv(rec);
  const a = readSized(rec, v.getUint16(2, true)), b = readSized(rec, v.getUint16(4, true));
  return a ? { inviter: a.text, faction: b?.text ?? '' } : null;
}
/** Server 80 88 crew invite to you: `80 88 07 00 <crew off u16> <org u8> <sized inviter> <sized crew>`. */
export function parseCrewInvite(rec: Uint8Array): { inviter: string; crew: string; org: number } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x88 || rec.length < 9) return null;
  const v = dv(rec);
  const a = readSized(rec, v.getUint16(2, true)), b = readSized(rec, v.getUint16(4, true));
  return a ? { inviter: a.text, crew: b?.text ?? '', org: rec[6] } : null;
}
/** Server 80 85 crew created: `80 85 <crew id u32> 0d 00 <org u8> <status u32> <sized name>`. */
export function parseCrewCreated(rec: Uint8Array): { crewId: number; org: number; status: number; name: string } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x85 || rec.length < 13) return null;
  const v = dv(rec);
  return { crewId: v.getUint32(2, true), org: rec[8], status: v.getUint32(9, true), name: readSized(rec, v.getUint16(6, true))?.text ?? '' };
}
/** Server 80 87 first mate: `80 87 <charId u32>`. */
export const parseFirstMate = (rec: Uint8Array) => (rec[0] === 0x80 && rec[1] === 0x87 && rec.length >= 6 ? dv(rec).getUint32(2, true) : null);
/** Server 79 bank change: `79 <type u8> <amount u32> <actor charId u32> <deposit u8>`. */
export function parseBank(rec: Uint8Array): { type: number; amount: number; actor: number; deposit: boolean } | null {
  if (rec[0] !== 0x79 || rec.length < 11) return null;
  const v = dv(rec);
  return { type: rec[1], amount: v.getUint32(2, true), actor: v.getUint32(6, true), deposit: rec[10] !== 0 };
}
/** Server 80 90 loot mode: `80 90 <mode>`. */
export const parseLootMode = (rec: Uint8Array) => (rec[0] === 0x80 && rec[1] === 0x90 && rec.length >= 3 ? rec[2] : null);

/**
 * Server 80 86 crew info (FCPackets 70-114), the full record: `80 86 <charId u32> <crew id u32> <org u8> 21 00 <captain
 * u32> <first mate u32> <money u32> <list off u16> 14 02 00 00 <total u16> <sized name> <count u16> {00 <charId u32>
 * <handle 32> <online u8>} 00 00`. Crew id 0: no crew.
 */
export interface CrewInfo { crewId: number; org: number; captain: number; firstMate: number; money: number; name: string; members: { charId: number; handle: string; online: boolean }[] }
export function parseCrewInfo(rec: Uint8Array): CrewInfo | null {
  if (rec[0] !== 0x80 || rec[1] !== 0x86 || rec.length < 10) return null;
  const v = dv(rec);
  const crewId = v.getUint32(6, true);
  if (!crewId || rec.length < 36) return { crewId: 0, org: 0, captain: 0, firstMate: 0, money: 0, name: '', members: [] };
  const name = readSized(rec, 33);
  const members: CrewInfo['members'] = [];
  if (name) {
    let o = name.end;
    const n = o + 2 <= rec.length ? v.getUint16(o, true) : 0;
    o += 2;
    for (let i = 0; i < n && o + 38 <= rec.length; i++, o += 38) members.push({ charId: v.getUint32(o + 1, true), handle: fixed(rec, o + 5, 32), online: rec[o + 37] === 1 });
  }
  return { crewId, org: rec[10], captain: v.getUint32(13, true), firstMate: v.getUint32(17, true), money: v.getUint32(21, true), name: name?.text ?? '', members };
}

/**
 * Server 7c faction (FCPackets 144-220). Mode 1: `7c <charId u32> <faction id u32> 01 00 00 01 0f 00 34 00 <alignment
 * u8> <name 43> <master charId u32> <money u32>`. Mode 2: `7c <charId> <faction id> 02 00 01 02 0f 00 <n*81 u16>
 * {<crew id u32> <name 39> <master charId u32> <master handle 32> <online u8> <rank u8>}`. Faction id 0: none.
 */
export type FactionRecord =
  | { mode: 0; factionId: 0 }
  | { mode: 1; factionId: number; alignment: number; name: string; master: number; money: number }
  | { mode: 2; factionId: number; crews: { crewId: number; name: string; master: number; masterHandle: string; online: boolean; rank: number }[] };
export function parseFaction(rec: Uint8Array): FactionRecord | null {
  if (rec[0] !== 0x7c || rec.length < 11) return null;
  const v = dv(rec);
  const factionId = v.getUint32(5, true);
  if (!factionId) return { mode: 0, factionId: 0 };
  const mode = rec[9];
  if (mode === 1 && rec.length >= 69) {
    return { mode: 1, factionId, alignment: rec[17], name: fixed(rec, 18, 43), master: v.getUint32(61, true), money: v.getUint32(65, true) };
  }
  if (mode === 2 && rec.length >= 17) {
    const bytes = v.getUint16(15, true);
    const crews: Extract<FactionRecord, { mode: 2 }>['crews'] = [];
    for (let o = 17; o + 81 <= rec.length && o + 81 <= 17 + bytes; o += 81) {
      crews.push({ crewId: v.getUint32(o, true), name: fixed(rec, o + 4, 39), master: v.getUint32(o + 43, true), masterHandle: fixed(rec, o + 47, 32), online: rec[o + 79] === 1, rank: rec[o + 80] });
    }
    return { mode: 2, factionId, crews };
  }
  return null;
}
/** Server 7d incremental crew added to faction (SocialPackets.FactionCrewAdded, 82 bytes): `7d <crewId u32> <name 39> <master u32> <handle 32> <online u8> <rank u8>`. */
export function parseFactionCrewAdded(rec: Uint8Array): { crewId: number; name: string; master: number; masterHandle: string; online: boolean; rank: number } | null {
  if (rec[0] !== 0x7d || rec.length < 82) return null;
  const v = dv(rec);
  return { crewId: v.getUint32(1, true), name: fixed(rec, 5, 39), master: v.getUint32(44, true), masterHandle: fixed(rec, 48, 32), online: rec[80] === 1, rank: rec[81] };
}
/** Server 7e faction crew captain changed (SocialPackets.FactionCrewCaptain, 42 bytes): `7e <crewId u32> <captainCharId u32> <handle 32> <online u8>`. */
export function parseFactionCrewCaptain(rec: Uint8Array): { crewId: number; master: number; masterHandle: string; online: boolean } | null {
  if (rec[0] !== 0x7e || rec.length < 42) return null;
  const v = dv(rec);
  return { crewId: v.getUint32(1, true), master: v.getUint32(5, true), masterHandle: fixed(rec, 9, 32), online: rec[41] === 1 };
}
/** Server 7b faction create error (FCPackets.BuildFactionCreateError): `7b <name off u16=7> <status u32> <sized name>`. */
export function parseFactionCreateError(rec: Uint8Array): { status: number; name: string } | null {
  if (rec[0] !== 0x7b || rec.length < 7) return null;
  const v = dv(rec);
  return { status: v.getUint32(3, true), name: readSized(rec, v.getUint16(1, true))?.text ?? '' };
}
/** Server 7f faction rank: `7f <crew id u32> <rank u8>`. */
export const parseFactionRank = (rec: Uint8Array) => (rec[0] === 0x7f && rec.length >= 6 ? { crewId: dv(rec).getUint32(1, true), rank: rec[5] } : null);
/** Server 76 group member online/offline (SocialPackets.GroupMemberOnline, client.dll 0x621368dc / 0x621c09f0): `76 <type u8> <memberId u32> <online u8>`. */
export const parseGroupMemberOnline = (rec: Uint8Array) => (rec[0] === 0x76 && rec.length >= 7 ? { type: rec[1], memberId: dv(rec).getUint32(2, true), online: rec[6] !== 0 } : null);
/** Server 73 crew removed from the faction / 74 refused: `73 <crew id u32>`, `74 <crew id u32> <status u32>`. */
export const parseCrewRemoved = (rec: Uint8Array) => (rec[0] === 0x73 && rec.length >= 5 ? dv(rec).getUint32(1, true) : null);
export const parseFactionRemoveFailed = (rec: Uint8Array) => (rec[0] === 0x74 && rec.length >= 9 ? { crewId: dv(rec).getUint32(1, true), status: dv(rec).getUint32(5, true) } : null);
/** Server 80 81 rank refused: `80 81 <crew id u32> <promote u8> <status u32>`. */
export const parseRankRefused = (rec: Uint8Array) => (rec[0] === 0x80 && rec[1] === 0x81 && rec.length >= 11 ? { crewId: dv(rec).getUint32(2, true), promote: rec[6] !== 0, status: dv(rec).getUint32(7, true) } : null);
/** Server 80 f5 faction name reply (FCPackets.BuildFactionNamePacket): `80 f5 <faction id u32> <name 42+1>`. */
export function parseFactionName(rec: Uint8Array): { factionId: number; name: string } | null {
  if (rec[0] !== 0x80 || rec[1] !== 0xf5 || rec.length < 7) return null;
  return { factionId: dv(rec).getUint32(2, true), name: fixed(rec, 6, Math.min(43, rec.length - 6)) };
}

/**
 * Server 80 e1 ignore-add answer and login entries / 80 e3 remove answer (IgnoreListHandler 146-189):
 * `80 e1|e3 08 00 <status u32> <sized name>`: 0x8e000084 done, 0x0e000041 no such handle, 0x8e00003d a stored entry
 * at login, 0x0e000058 not on the list.
 */
export const IGNORE_STATUS = { ok: 0x8e000084, noSuchHandle: 0x0e000041, stored: 0x8e00003d, notListed: 0x0e000058 } as const;
export function parseIgnore(rec: Uint8Array): { add: boolean; status: number; handle: string } | null {
  if (rec[0] !== 0x80 || (rec[1] !== 0xe1 && rec[1] !== 0xe3) || rec.length < 10) return null;
  const v = dv(rec);
  return { add: rec[1] === 0xe1, status: v.getUint32(4, true), handle: bare(readSized(rec, v.getUint16(2, true))?.text ?? '') };
}

export interface WhoPlayer {
  handle: string;
  faction: string;
  discipline: number;
  level: number;
  onTeam: boolean;
}

/**
 * Server 81 53 /who (ChatCommandPackets.BuildWhoResponse): `81 53 05 00 <tooMany u8> <count u16>`, then per player
 * an 11-byte entry (`00 <nameRelOff u16> <factionRelOff u16> <discipline u32> <level u8> <onTeam u8>`), followed by
 * sized NUL-terminated character and faction strings.
 */
export function parseWho(rec: Uint8Array): { players: WhoPlayer[]; tooMany: boolean } | null {
  if (rec[0] !== 0x81 || rec[1] !== 0x53 || rec.length < 7) return null;
  const v = dv(rec);
  const arrOff = v.getUint16(2, true);
  if (arrOff + 2 > rec.length) return null;
  const tooMany = rec[4] !== 0;
  const n = v.getUint16(arrOff, true);
  const tableStart = arrOff + 2;
  const players: WhoPlayer[] = [];
  for (let i = 0; i < n; i++) {
    const entryStart = tableStart + i * 11;
    if (entryStart + 11 > rec.length) break;
    const nameOff = v.getUint16(entryStart + 1, true);
    const factionOff = v.getUint16(entryStart + 3, true);
    const discipline = v.getUint32(entryStart + 5, true);
    const level = rec[entryStart + 9];
    const onTeam = rec[entryStart + 10] !== 0;
    const handle = nameOff ? (readSized(rec, entryStart + nameOff)?.text ?? '') : '';
    const faction = factionOff ? (readSized(rec, entryStart + factionOff)?.text ?? '') : '';
    players.push({ handle, faction, discipline, level, onTeam });
  }
  return { players, tooMany };
}

// ---------------------------------------------------------------- emotes and stances (EmoteHandler, AnimationPackets)

/**
 * Client 30 CLIENT_EMOTE: `30 <emote id u32> [<target handle u32>]`. The emote id is the client's own string id of
 * the slash command (e.g. 0x3a00000d "/clap" in stringtable_client), little-endian on the wire. Paired emotes
 * (/hug, /shakehands …) need a target and ask them first (31 / 32).
 */
export const emoteRecord = (id: number, target = 0) => cat([0x30], u32(id), u32(target));
/** Client 32 answer to a paired emote: `32 <result u8: 1 accept, 2 refuse> <emote id u32> <partner u32> <wait f32> <is requester u8>`. */
export const emoteAnswerRecord = (emoteId: number, partner: number, accept: boolean) => cat([0x32, accept ? 1 : 2], u32(emoteId), u32(partner), [0, 0, 0, 0, 0]);
/** Server 31 paired emote request to you: `31 <emote id u32> <requester handle u32>`. */
export const parseEmoteRequest = (rec: Uint8Array) => (rec[0] === 0x31 && rec.length >= 9 ? { emoteId: dv(rec).getUint32(1, true), from: dv(rec).getUint32(5, true) } : null);
/** Server 32 paired emote answer: `32 <result u8> <emote id u32> <partner u32> <wait f32> 01`; 0 timeout, 1 accepted, 2 refused, 3 too far, 4 busy, 5 not a player. */
export const parseEmoteAnswer = (rec: Uint8Array) => (rec[0] === 0x32 && rec.length >= 10 ? { result: rec[1], emoteId: dv(rec).getUint32(2, true), partner: dv(rec).getUint32(6, true) } : null);
export const EMOTE_ANSWER: Record<number, string> = { 0: 'no answer', 1: 'accepted', 2: 'declined', 3: 'too far away', 4: 'busy', 5: 'not a player' };
/** Client 34 stance (`0a` sit, `11`..`15` dance) and 33 stand; 35 mood. */
export const STANCE = { sit: 0x0a, dance: 0x11 } as const;
export const stanceRecord = (stance: number) => new Uint8Array([0x34, stance & 0xff]);
export const standRecord = () => new Uint8Array([0x33, 0x00]);
export const moodRecord = (mood: number) => new Uint8Array([0x35, mood & 0xff]);
