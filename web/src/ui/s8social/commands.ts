/**
 * The chat window's slash commands. The command words are the client's own (stringtable_client, read at runtime:
 * "/tell" is 0x2e000004, "/cc (crew chat)" 0x0200012a …; `tools/probe-social.ts grep '^/'` lists all 430 strings);
 * each maps to the record the server handles (mxo-hd ad8aa10bd RpcManager.cs and the handlers named in
 * src/net/social.ts / economy.ts). Words with no server behaviour say so instead of failing silently.
 * `?anything` stays a server command (ChatHelper). Fallback words are used when the install's strings are missing.
 */
import * as G from '../../net/game';
import * as S from '../../net/social';
import { EMOTES, PAIRED_IDS, commandWord } from './emotes';
import { buddyAddRecord } from '../social';
import { moodChoices, moodLine, resolveMood } from './moods';
import type { AutoIgnore } from '../parity/autoignore';
import { versionText } from '../parity/app-version';
import * as CC from '../parity/combat-commands';

export interface CommandHost {
  rpc(b: Uint8Array): void;
  /** HudSend.chat / tell (they echo your own line). */
  chat(text: string, channel: number, shout?: boolean): void;
  tell(handle: string, text: string): void;
  sys(text: string): void;
  str(id: number): string | undefined;
  /** The current target as the server knows it, or null. */
  target(): { view: number; spawn: number; name: string; kind: string } | null;
  /** Targets a nearby character by name; false if none. */
  targetByName(name: string): boolean;
  selfName(): string;
  /** [parity] a team invitation with client.dll's refusals and line (HudSend.invite). */
  invite?(name: string): void;
  /** [parity] /autoignore's setting (../parity/autoignore.ts). */
  autoIgnore?: AutoIgnore;
  /** [parity] Ignore with client.dll's local refusals (HudSend.ignore); without it the command sends 80 e0 as is. */
  ignore?(name: string): void;
  /** [parity] #35 a buddy add with client.dll's local refusals (HudSend.addBuddy); without it the command sends 80 d6 as is. */
  friend?(name: string): void;
  position(): [number, number, number] | null;
  /** The last player who sent you a tell (for the Reply Chat key, row 29; the stock client has no /r). */
  lastTeller(): string | null;
  emote(id: number, paired: boolean): void;
  open(win: 'crew' | 'faction' | 'team' | 'emotes' | 'vendor' | 'compile' | 'trade' | 'mail'): void;
  trade(): void;
  afk: { on: boolean };
  setAfk?(on: boolean): void;
  toggleSafeChat?(): void;
  jackOut?(): void;
  logout?(): void;
  /** Your level, for the moods' minimum levels. */
  level?(): number;
  /** Your demeanor as the server last gave it (for "You're already in that mood."). */
  demeanor?(): number | undefined;
  /** [parity] Player Info and backgrounds (src/ui/parity/player-info.ts). */
  playerInfo?(cmd: 'details' | 'set' | 'get', arg: string): void;
  /** [parity] CS Assist (src/ui/parity/support-*.ts): true for /bug. */
  support?(bug: boolean): void;
  /** [parity] PARITY-GAPS #36 /follow (src/ui/parity/follow.ts): a handle, or '' for the target. */
  follow?(name: string): void;
  /** [parity] #26 /hardline: the nearest hardline (src/ui/parity/hardline-waypoint.ts). */
  hardline?(): void;
  /** [parity] #26 the targeting and combat commands (src/ui/parity/combat-commands.ts). */
  combat?: CC.CombatCommandHost;
}

/** [parity] #26 a combat command, or "Unrecognized command." without the host (as before). */
const withCombat = (f: (c: CC.CombatCommandHost, args: string) => void): Run => (a, h) => {
  if (h.combat) f(h.combat, a); else h.sys(h.str(UNRECOGNIZED) ?? 'Unrecognized command.  Please try again.');
};

/** "Unrecognized command.  Please try again." and the /afk lines "You are now marked AFK." / "You are no longer marked AFK.". */
export const UNRECOGNIZED = 0x2e000002, AFK_ON = 0xc60027c7, AFK_OFF = 0xc60027c8;
/** "Not a valid target." (client.dll's /target, /assist and /range miss). */
export const NOT_VALID_TARGET = 0x600000d8;

type Run = (args: string, h: CommandHost, word: string) => void;
interface Command { ids: number[]; words: string[]; help: string; run: Run }

const need = (args: string, h: CommandHost, usage: string) => { if (!args.trim()) { h.sys(`Usage: ${usage}`); return false; } return true; };
/**
 * [parity] #35 the stock chat commands say nothing for a blank line: /say /shout (0x6224b420), /t <handle> (0x6224b4a0)
 * and /tc /cc /fc (0x6216ae00) return before sending when the text is empty or only whitespace (0x62249b30; the first
 * two run the same find_first_not_of test inline). The web's "Usage: …" lines for them were its own.
 */
const blank = (args: string) => !args.trim();
const first = (args: string) => { const m = /^(\S+)\s*(.*)$/s.exec(args.trim()); return m ? [m[1], m[2]] as const : ['', ''] as const; };
/**
 * [parity] #35 The room commands. The 7.6005 client doesn't register them (0x62254020), so it printed "Unrecognized
 * command."; the server handles them, so the web keeps them, with the syntax and lines of the dormant cases in client.dll's
 * command switch (0x62256c58..0x622572d2). Each takes the room first (0x6224c890, the room through 0x6224ff40), then the
 * player (through 0x6224f880), and prints its own wide literal ("usage: /roominvite room player", 0x6288f67c; on the system
 * pane, 0x6215bf60 type 3) when one is missing. /roomcreate and /roomenter split "room:password" at the first ':'
 * (0x62033a00); /roomcreate's rest is the topic. /room says nothing without text (0x6223eba0).
 */
export const ROOM_USAGE = {
  create: 'usage: /roomcreate room[:password] [topic]', // 0x6288f530
  enter: 'usage: /roomenter room[:password]', // 0x6288f5f0
  leave: 'usage: /roomleave room', // 0x6288f5bc
  destroy: 'usage: /roomdestroy room', // 0x6288f588
  setOwner: 'usage: /roomsetowner room player', // 0x6288f638
  invite: 'usage: /roominvite room player', // 0x6288f67c
  uninvite: 'usage: /roomuninvite room player', // 0x6288f4e8
  kick: 'usage: /roomkick room player', // 0x6288f4a8
  allow: 'usage: /roomallowenter room player', // 0x6288f460
  ban: 'usage: /roomban room player', // 0x6288f334
  unban: 'usage: /roomunban room player', // 0x6288f2f8
  giveVoice: 'usage: /roomvoice room player', // 0x6288f3e0
  removeVoice: 'usage: /roomunvoice room player', // 0x6288f420
} as const;
/** "room:password" -> [room, password] (0x62033a00 finds the first ':'). */
export function roomAndPassword(token: string): [string, string] {
  const i = token.indexOf(':');
  return i < 0 ? [token, ''] : [token.slice(0, i), token.slice(i + 1)];
}
/** A one-room request (leave, destroy). */
const roomOnly = (op: number, usage: string): Run => (args, h) => {
  const [room] = first(args);
  if (!room) { h.sys(usage); return; }
  h.rpc(S.roomRecord(op, room));
};
/** A room-then-player request; the record takes the player first, then the room (ChatRoomHandler field order). */
const roomPlayer = (op: number, usage: string): Run => (args, h) => {
  const [room, rest] = first(args);
  const [player] = first(rest);
  if (!room || !player) { h.sys(usage); return; }
  h.rpc(S.roomRecord(op, player, room));
};

/** [parity] #26 the stance /danceN sends (client.dll 0x622235e0): 0x11 + N - 1 for N 1..5, else one of them at random. */
export function danceStance(word: string, rand = Math.random): number {
  const n = Number(/\d$/.exec(word)?.[0] ?? 0);
  return S.STANCE.dance + (n >= 1 && n <= 5 ? n - 1 : Math.floor(rand() * 5));
}

export const COMMANDS: Command[] = [
  // ---- chat channels
  { ids: [0x2e000003, 0x2e000004, 0xaa0000eb], words: ['t', 'tell', 'w'], help: 'tell a player', run: (a, h) => { const [who, text] = first(a); if (!who || blank(text)) return; h.tell(who, text); } },
  // [parity] #36 /follow [handle] (0x6000005e, client.dll 0x62258c4b): CanFollow's refusals are the controller's
  { ids: [0x6000005e], words: ['follow'], help: 'follow your target, or the character named', run: (a, h) => { h.follow?.(a.trim().split(/\s+/)[0] ?? ''); } },
  // [parity] #26 /hardline (0x02000147, client.dll 0x6223ebd0 -> 0x621c6930): the Operator's box naming the nearest hardline, and a waypoint
  { ids: [0x02000147], words: ['hardline'], help: 'the Operator points you to the nearest hardline', run: (_a, h) => { if (h.hardline) h.hardline(); else h.sys('Unrecognized command.  Please try again.'); } },
  // [parity] #35 no /r or /reply: "/r" (0x02000056) has no code refs in client.dll and the 7.6005 command table
  // (0x62254020) doesn't register it, so the stock client says "Unrecognized command.  Please try again." (Reply Chat,
  // 0x520001b9, is a key binding: row 29.)
  { ids: [0x2e000005, 0x600000ca, 0x600000cb], words: ['s', 'say', 'area'], help: 'area chat (the server sends it to players within 50 m)', run: (a, h) => { if (!blank(a)) h.chat(a.trim(), G.CHANNEL.area); } },
  // [parity] a shout is an area line with the bShout byte (28 10 01): the district hears it, drawn "Name shouts>: text"
  { ids: [0x2e000006, 0xaa0000ed], words: ['shout'], help: 'shout to the district (28 10 01)', run: (a, h) => { if (!blank(a)) h.chat(a.trim(), G.CHANNEL.area, true); } },
  { ids: [0x600000b8, 0xaa0000ea], words: ['tc', 'team'], help: 'team chat', run: (a, h) => { if (!blank(a)) h.chat(a.trim(), G.CHANNEL.team); } },
  { ids: [0x600000c8, 0x0200012a], words: ['cc', 'crew'], help: 'crew chat', run: (a, h) => { if (!blank(a)) h.chat(a.trim(), G.CHANNEL.crew); } },
  { ids: [0x600000b9, 0xaa0000e9], words: ['fc', 'faction'], help: 'faction chat', run: (a, h) => { if (!blank(a)) h.chat(a.trim(), G.CHANNEL.faction); } },
  { ids: [0x2e00000c, 0x2e00000d, 0x2e00000e], words: ['e', 'em', 'emote'], help: 'a free-text emote (28 type 0x20, relayed to the others like area chat)', run: (a, h) => { if (need(a, h, '/em <text>')) h.chat(a.trim(), G.CHANNEL.emote); } },
  // ---- rooms (ChatRoomHandler): the dormant client.dll cases' syntax and usage lines (ROOM_USAGE above)
  { ids: [0x0200016d], words: ['room'], help: '/room room text', run: (a, h) => { const [room, text] = first(a); if (!room || blank(text)) return; h.rpc(S.roomChatRecord(room, text)); } },
  { ids: [0x02000160], words: ['roomcreate'], help: '/roomcreate room[:password] [topic]', run: (a, h) => {
    const [tok, topic] = first(a); const [room, password] = roomAndPassword(tok);
    if (!room) { h.sys(ROOM_USAGE.create); return; }
    h.rpc(S.roomRecord(S.ROOM_OP.create, room, topic.trim(), password)); h.rpc(S.roomRecord(S.ROOM_OP.enter, room, password)); // creating doesn't enter (ChatRoomHandler)
  } },
  { ids: [0x02000162], words: ['roomenter'], help: '/roomenter room[:password]', run: (a, h) => {
    const [room, password] = roomAndPassword(first(a)[0]);
    if (!room) { h.sys(ROOM_USAGE.enter); return; }
    h.rpc(S.roomRecord(S.ROOM_OP.enter, room, password));
  } },
  { ids: [0x02000163], words: ['roomleave'], help: '/roomleave room', run: roomOnly(S.ROOM_OP.leave, ROOM_USAGE.leave) },
  { ids: [0x02000161], words: ['roomdestroy'], help: '/roomdestroy room', run: roomOnly(S.ROOM_OP.destroy, ROOM_USAGE.destroy) },
  { ids: [0x02000165], words: ['roominvite'], help: '/roominvite room player', run: roomPlayer(S.ROOM_OP.invite, ROOM_USAGE.invite) },
  { ids: [0x02000166], words: ['roomuninvite'], help: '/roomuninvite room player', run: roomPlayer(S.ROOM_OP.uninvite, ROOM_USAGE.uninvite) },
  { ids: [0x0200016f], words: ['roomkick'], help: '/roomkick room player', run: roomPlayer(S.ROOM_OP.kick, ROOM_USAGE.kick) },
  { ids: [0x02000167], words: ['roomban'], help: '/roomban room player', run: roomPlayer(S.ROOM_OP.ban, ROOM_USAGE.ban) },
  { ids: [0x02000168], words: ['roomunban'], help: '/roomunban room player', run: roomPlayer(S.ROOM_OP.unban, ROOM_USAGE.unban) },
  { ids: [0x02000164], words: ['roomsetowner'], help: '/roomsetowner room player', run: roomPlayer(S.ROOM_OP.setOwner, ROOM_USAGE.setOwner) },
  { ids: [0x0200016e], words: ['roomallow'], help: '/roomallow room player', run: roomPlayer(S.ROOM_OP.allow, ROOM_USAGE.allow) },
  { ids: [0x02000171], words: ['roomvoice'], help: '/roomvoice room player', run: roomPlayer(S.ROOM_OP.giveVoice, ROOM_USAGE.giveVoice) },
  { ids: [0x02000170], words: ['roomunvoice'], help: '/roomunvoice room player', run: roomPlayer(S.ROOM_OP.removeVoice, ROOM_USAGE.removeVoice) },
  { ids: [0x02000169, 0x0200016a], words: ['rooms', 'roomfind'], help: 'list chat rooms', run: (a, h) => h.rpc(S.roomRecord(S.ROOM_OP.find, '', a.trim())) },
  // ---- social
  { ids: [0x52000105], words: ['invite'], help: '/invite <handle>: invite to your team', run: (a, h) => { const [who] = first(a); const t = who || h.target()?.name; if (!t) return; /* [parity] #35 no name and no target: 0x62215a90 returns on an empty name, no line */ if (h.invite) h.invite(t); else h.rpc(G.teamInviteRecord(t)); } },
  { ids: [0x600000b4], words: ['disband'], help: 'disband your team (leader)', run: (_a, h) => h.rpc(S.groupDisbandRecord(S.GROUP.team)) },
  { ids: [0x80000008], words: ['lootbykill'], help: 'team loot: by kill', run: (_a, h) => h.rpc(S.lootModeRecord(S.LOOT_MODE.kill)) },
  { ids: [0x80000009], words: ['lootalpha'], help: 'team loot: alphabetical', run: (_a, h) => h.rpc(S.lootModeRecord(S.LOOT_MODE.alpha)) },
  { ids: [0x8000000a], words: ['lootrandom'], help: 'team loot: random', run: (_a, h) => h.rpc(S.lootModeRecord(S.LOOT_MODE.random)) },
  { ids: [0x8000000b], words: ['lootfreeforall'], help: 'team loot: free for all', run: (_a, h) => h.rpc(S.lootModeRecord(S.LOOT_MODE.free)) },
  { ids: [0x02000073], words: ['friend'], help: '/friend <handle>: add to your buddy list', run: (a, h) => {
    // [parity] #35 /friend (0x622568c3 -> 0x62252710 -> 0x622513d0): an empty name, yourself and a handle already listed are
    // refused with client.dll's own lines (friendRefusal, ../parity/buddy-list.ts) before 80 d6 goes
    const [who] = first(a); if (h.friend) { h.friend(who); return; } if (who) h.rpc(buddyAddRecord(who));
  } },
  // Ignore (80 e0): a name or the targeted player. The stock client has no un-ignore command: Buddy List > Ignore >
  // Un-Ignore sends 80 e2 (src/ui/uia/hud.ts renderBuddy, HudSend.unignore). Its "/ignorex" string is never registered.
  { ids: [0x0200013b], words: ['ignore'], help: '/ignore <handle> (or your target); un-ignore from the Buddy List', run: (a, h) => {
    const [who] = first(a); const t = h.target(); const name = who || (t?.kind === 'player' ? t.name : '');
    if (!name) { h.sys(h.str(0x0200014a) ?? 'To ignore or un-ignore someone, you must specify a name or have a player targeted.'); return; }
    if (h.ignore) h.ignore(name); else h.rpc(S.ignoreRecord(name, true));
  } },
  // [parity] /autoignore (0xda000000, client.dll 0x6225a149): its first word toggles a kind of request, or lists them
  { ids: [0xda000000], words: ['autoignore'], help: '/autoignore [duel|emote|joincrew|joinfaction|joinmission|trade|all|none]', run: (a, h) => { if (!h.autoIgnore) return; for (const l of h.autoIgnore.run(a.trim().split(/\s+/)[0] ?? '', (id) => h.str(id))) h.sys(l); } },
  { ids: [0x2e00002d], words: ['who'], help: 'who is online', run: (a, h) => h.rpc(S.whoRecord(a.trim())) },
  // /afk (client.dll 0x6225a1b6): the client prints its own line (0xc60027c7 / 0xc60027c8) and sends 2a <on>; the server
  // answers with its own notice too ("You are now away." / "You are no longer away."), as it does for the stock client.
  { ids: [0xc60027c6], words: ['afk'], help: 'toggle away from keyboard', run: (_a, h) => {
    if (h.setAfk) { h.setAfk(!h.afk.on); return; }
    h.afk.on = !h.afk.on; h.rpc(S.afkRecord(h.afk.on)); h.sys(h.str(h.afk.on ? AFK_ON : AFK_OFF) ?? (h.afk.on ? 'You are now marked AFK.' : 'You are no longer marked AFK.'));
  } },
  // /safechat (0x1e000010, client.dll 0x62253580 -> 0x622551d0): toggles FilterChat and prints 0x1e000013 / 0x1e000014.
  { ids: [0x1e000010], words: ['safechat'], help: 'toggle the chat profanity filter', run: (_a, h) => { h.toggleSafeChat?.(); } },
  // /mood <word> (0x3a000077): 35 <demeanor> (./moods.ts); the stock client checks the mood's minimum level first.
  // Alone, it lists the moods (with the level each needs).
  { ids: [0x3a000077], words: ['mood'], help: '/mood <name>: your mood (/mood lists them)', run: (a, h) => {
    const lvl = h.level?.() ?? 0;
    if (!a.trim()) { h.sys(`Moods: ${moodChoices((id) => h.str(id)).map((m) => (lvl >= m.level ? m.word : `${m.word} (L ${m.level})`)).join(', ')}`); return; }
    const str = (id: number) => h.str(id);
    const r = resolveMood(a, lvl, str, h.demeanor?.());
    if (!r) { h.sys(moodLine('unknown', str).replace('%s', a.trim())); return; }
    if ('refused' in r) { h.sys(r.refused); return; }
    h.rpc(S.moodRecord(r.mood.demeanor));
    h.sys(moodLine('success', str));
  } },
  { ids: [0x600000c4], words: ['duel'], help: '/duel: challenge your target (/duel stop)', run: (a, h) => {
    if (/^stop/i.test(a.trim())) { h.rpc(S.duelRecord(0)); return; }
    const t = h.target(); if (!t || t.kind !== 'player') { h.sys(h.str(0x3a0000a0) ?? 'You must target another player before issuing a duel challenge.'); return; }
    h.rpc(S.duelRecord(handle(t)));
  } },
 // [parity] #26 targeting and combat (client.dll's switch, src/ui/parity/combat-commands.ts has the addresses)
  { ids: [0x600000d2], words: ['targetenemy'], help: 'target the nearest enemy', run: withCombat((c) => CC.targetEnemy(c)) },
  { ids: [0x600000d3], words: ['targetdamage'], help: 'target whoever is damaging you (3b; the server picks)', run: withCombat((c) => c.rpc(CC.targetDamageRecord())) },
  { ids: [0x600000cd], words: ['attack'], help: 'Close Combat with your target', run: withCombat((c) => c.engage()) },
  { ids: [0x600000ce], words: ['fire'], help: 'Fire! at your target', run: withCombat((c) => c.fire()) },
  { ids: [0x600000d0], words: ['use'], help: '/use <slot> [page]: a tool bar slot', run: withCombat((c, a) => CC.useSlot(c, a)) },
  { ids: [0x60000062], words: ['assist'], help: '/assist [handle]: target what they target (81 50)', run: withCombat((c, a) => CC.assist(c, a)) },
  { ids: [0x600000c7], words: ['range'], help: 'how far your target is', run: withCombat((c) => CC.range(c)) },
  { ids: [0x6000005f], words: ['face'], help: 'turn to face your target', run: withCombat((c) => CC.face(c)) },
  // [parity] #35 /target <name> (0x600000d7, client.dll 0x62259ac8): nothing at all without a name; the name is looked
  // up (0x62234b10, case-insensitive) and a miss prints "Not a valid target." (0x600000d8), not the web's own lines
  { ids: [0x600000d7], words: ['target'], help: '/target <name>', run: (a, h) => { if (!blank(a) && !h.targetByName(a.trim())) h.sys(h.str(NOT_VALID_TARGET) ?? 'Not a valid target.'); } },
  // ---- stances (EmoteHandler 296-340: 34 <stance>, 33 stand)
  { ids: [0x2e00000f], words: ['sit'], help: 'sit down', run: (_a, h) => h.rpc(S.stanceRecord(S.STANCE.sit)) },
  { ids: [0x26000019], words: ['stand'], help: 'stand up', run: (_a, h) => h.rpc(S.standRecord()) },
  // [parity] #26 client.dll 0x622235e0(n): /dance1../dance5 (0x3a00000b, 0x3a000073..76) are stances 0x11 + n - 1; /dance
  // (0x3a00000a, n = 0) picks one of the five at random
  { ids: [0x3a00000a, 0x3a00000b, 0x3a000073, 0x3a000074, 0x3a000075, 0x3a000076], words: ['dance', 'dance1', 'dance2', 'dance3', 'dance4', 'dance5'], help: 'dance (stances 0x11..0x15)', run: (_a, h, w) => h.rpc(S.stanceRecord(danceStance(w))) },
  // ---- position and session
  { ids: [0x2e000014], words: ['whereami'], help: 'the server\'s idea of where you are', run: (_a, h) => h.rpc(G.whereAmIRecord()) },
  // /stuck (0x3a000052) sends 81 55. The stock client first runs a local check (0x62605da0) and says "You do not appear to
  // be stuck…" (0x3a000055) when it fails; that check isn't recovered, so the server's answer decides (ClientActionsHandler.Stuck).
  { ids: [0x3a000052], words: ['stuck'], help: 'stuck: back to the Loading Area (once per five minutes)', run: (_a, h) => h.rpc(G.stuckRecord()) },
  // /pvp (0x7a000295) sends 81 9e. No reply but the own flag: "You are now / no longer susceptible to PvP." comes from the
  // flag's change (HudState.onPvpFlag); off a PvP server the server sends "Cannot change flag. Not a PvP server." (0x7a000294).
  { ids: [0x7a000295], words: ['pvp'], help: 'toggle your PvP flag (PvP servers)', run: (_a, h) => h.rpc(G.pvpToggleRecord()) },
  // [parity] #26 /loc (0x62259647): "X: %I  Y: %I  Z: %I" (0x60000009) in metres; without a position the client prints nothing
  // [parity] #26 /version (0x600000f2, client.dll 0x62259a28): "Version: %s" with the build's own version (../parity/app-version.ts)
  { ids: [0x600000f2], words: ['version'], help: 'the client version', run: (_a, h) => h.sys(versionText((id) => h.str(id))) },
  { ids: [0x600000bd], words: ['loc'], help: 'your position', run: (_a, h) => { const p = h.position(); if (p) for (const l of CC.locLines(p, h.combat?.district?.() ?? null, (id) => h.str(id))) h.sys(l); } },
  { ids: [0x2e000015], words: ['time'], help: 'the time', run: (_a, h) => h.sys(new Date().toLocaleTimeString()) },
  { ids: [0x6000008f], words: ['reconstruct'], help: 'return to the Loading Area after death', run: (_a, h) => h.rpc(G.respawnRecord()) },
  { ids: [0x600000b7], words: ['jackout'], help: 'jack out', run: (_a, h) => (h.jackOut ? h.jackOut() : h.sys('Jack out from a hardline.')) },
  { ids: [0x2e000061, 0x2e000063], words: ['exit', 'quit'], help: 'log out', run: (_a, h) => (h.logout ? h.logout() : h.sys('Close the tab to quit.')) },
  { ids: [0x60000061], words: ['random'], help: '/random [n]: roll 1..n', run: (a, h) => {
    const n = Number(a.trim() || 100);
    if (!(n >= 1 && n <= 1000000)) { h.sys((h.str(0xd8000000) ?? '/random value must be between 1 and %d').replace('%d', '1000000')); return; }
    h.chat(`rolls ${1 + Math.floor(Math.random() * n)} (1-${n})`, G.CHANNEL.area);
  } },
  // ---- windows (web additions, the client opened these from its menus)
  { ids: [0x02000191], words: ['mail'], help: 'your mail (Phone > Email)', run: (_a, h) => h.open('mail') },
  // CS Assist (client.dll's command switch 0x62256838 / 0x62257870 → 0x6223ce60): /bug at New Ticket with Bug checked,
  // /ccr and /report (and the Options tab's Support) at the page last chosen. /ccr is not crew chat (that is /cc).
  { ids: [0x3e000006], words: ['bug'], help: 'CS Assist: report a bug', run: (_a, h) => (h.support ? h.support(true) : h.sys('CS Assist is not available.')) },
  { ids: [0x2e000011, 0x02000133], words: ['ccr', 'report'], help: 'CS Assist: help, the knowledge base and your tickets', run: (_a, h) => (h.support ? h.support(false) : h.sys('CS Assist is not available.')) },
  // [parity] #35 /details is your own Info: client.dll's case (0x6225a08f) reads no argument, closes views 0x4a 0x49 0x4b
  // 0x4c and opens 0x49 (the Info panel; the 3D menu's Info opens it on the target, 0x620238f1) on your own character.
  // Another player's Info is the 3D / Target right-click menu's Info. Here: 81 92 <your handle> → InfoPanel_Player.uia.
  { ids: [0xc60027c5], words: ['details'], help: "your own Info (a player's Info is on their right-click menu)", run: (_a, h) => {
    if (h.playerInfo) h.playerInfo('details', h.selfName()); else h.sys('Player Info is not available.');
  } },
  { ids: [0xc60027bb], words: ['setbackground'], help: 'edit your background', run: (_a, h) => (h.playerInfo ? h.playerInfo('set', '') : h.sys('The Background Editor is not available.')) },
  { ids: [0xc60027ba], words: ['getbackground'], help: 'your background, in chat', run: (_a, h) => (h.playerInfo ? h.playerInfo('get', '') : h.sys('Backgrounds are not available.')) },
  { ids: [], words: ['crewwindow'], help: 'the crew window', run: (_a, h) => h.open('crew') },
  { ids: [], words: ['factionwindow'], help: 'the faction window', run: (_a, h) => h.open('faction') },
  { ids: [], words: ['teamwindow'], help: 'the team management window', run: (_a, h) => h.open('team') },
  { ids: [], words: ['trade'], help: 'trade with your target', run: (_a, h) => h.trade() },
  { ids: [], words: ['vendor'], help: 'open the Mara tools vendor (dev: ?clientactions vendor)', run: (_a, h) => h.chat('?clientactions vendor', G.CHANNEL.area) },
  { ids: [0xb2000010], words: ['listemotes'], help: 'list the emotes', run: (_a, h) => { h.open('emotes'); h.sys(`Emotes: ${emoteWords(h).join(' ')}`); } },
  { ids: [0x2e000017, 0xb2000043, 0xb2000045], words: ['commands', 'help', 'helpmore'], help: 'this list', run: (_a, h) => h.sys(`Commands: ${COMMANDS.map((c) => '/' + wordsOf(c, h)[0]).join(' ')} — and /<emote>, ?<server command>. ${h.str(0xb2000044) ?? ''}`) },
];

const handle = (t: { view: number; spawn: number }) => ((t.view & 0xffff) | ((t.spawn & 0xff) << 16)) >>> 0;

/** A command's words: the install's strings first (first word of each), then the fallbacks. */
export function wordsOf(c: Command, h: Pick<CommandHost, 'str'>): string[] {
  const out: string[] = [];
  for (const id of c.ids) { const s = h.str(id); const w = s && /^\/(\S+)/.exec(s)?.[1].toLowerCase(); if (w && !out.includes(w)) out.push(w); }
  for (const w of c.words) if (!out.includes(w)) out.push(w);
  return out;
}

/** The emote command words the install names (without the slash). */
export function emoteWords(h: Pick<CommandHost, 'str'>): string[] {
  const out = new Set<string>();
  for (const [id] of EMOTES) { const s = h.str(id); if (s) out.add(commandWord(s)); }
  for (const id of PAIRED_IDS) { const s = h.str(id); if (s) out.add(commandWord(s)); }
  return [...out].sort();
}

/**
 * Runs one typed line if it is a slash command. Returns false for plain text (the caller sends it on the current
 * channel) and for `?…` server commands.
 */
export function runCommand(text: string, h: CommandHost): boolean {
  const m = /^\/(\S+)\s*(.*)$/s.exec(text.trim());
  if (!m) return false;
  const word = m[1].toLowerCase(), args = m[2];
  for (const c of COMMANDS) if (wordsOf(c, h).includes(word)) { c.run(args, h, word); return true; }
  // An emote: the command's own string id is the emote id (client 30).
  for (const id of PAIRED_IDS) { const s = h.str(id); if (s && commandWord(s) === word) { h.emote(id, true); return true; } }
  for (const [id] of EMOTES) { const s = h.str(id); if (s && commandWord(s) === word) { h.emote(id, false); return true; } }
  // client.dll 0x6225a73d: a line starting with '/' that no command takes prints string 0x2e000002, nothing else.
  h.sys(h.str(UNRECOGNIZED) ?? 'Unrecognized command.  Please try again.');
  return true;
}
