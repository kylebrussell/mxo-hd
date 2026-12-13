/**
 * Stage 8 lane C in play.html, one call (docs/STAGE8-SOCIAL.md):
 *
 *   const social = mountSocial({ client, hud, store, input, world, avatars: () => avatars, selfId, position });
 *   social.destroy();   // with the HUD (destroy(true) + { model: social.model }: the same character's next world)
 *
 * Vendors, money, secure trade, crafting, crew / faction / team windows, the chat's slash commands, the ignore list,
 * chat rooms and emotes, all against the server (src/net/economy.ts, src/net/social.ts) in the client's own layouts.
 */
import { whoLines, whoTitleAbility } from '../parity/who-lines'; // [parity] the stock /who lines
import type { AssetStore } from '../../assets';
import type { ProxyClient } from '../../net/client';
import * as S from '../../net/social';
import * as E from '../../net/economy';
import type { InputManager } from '../../input/manager';
import type { Hud } from '../index';
import { COOKBOOK_PATH, parseCookbook, type Recipe } from '../../formats/cookbook';
import { SocialModel } from './model';
import { S8_CSS, layoutLoader, ownCtx, type WinHost } from './win';
import { CompileWindow, TradeWindow, VendorWindow, type EconCtx } from './economy-windows';
import { CrewWindow, FactionWindow, InviteBoxes, TeamWindow, type GroupCtx } from './group-windows';
import { TeamFindModel, TF_FALLBACK } from '../parity/team-find'; // [parity]
import { TeamFindWindows, TEAM_FIND_CSS } from '../parity/team-find-window';
import { FactionPanels } from '../parity/faction-windows'; // [parity] PARITY-GAPS #13
import { EmotePlayer, EmoteWindow, type EmoteAvatars, type ParsedSource } from './emote-player';
import { AFK_OFF, AFK_ON, runCommand, type CommandHost } from './commands';
import { hudPrefs } from '../prefs';
import { crewStatusNotice, IDLE_AFK_MS, SAFE_CHAT_STR } from '../parity/chat-options';
import { confirmBox } from './dialogs';
import { PAIRED_IDS } from './emotes';
import type { UiaCtx } from '../uia/render';
import { VendorNpcs, type StaticLike, type VendorNpc } from './vendor-npcs';
import { pickEntity } from '../../combat/mount';
import { DUEL_CONSIDER_MS, DUEL_FALLBACK, DUEL_STRINGS, duelChallengeText, duelLine } from '../../net/duel';
import { hexAttrUint } from '../../net/attrs';
import type { Win } from './win';
import { following } from '../parity/follow'; // [parity] PARITY-GAPS #36
import type { CombatCommandHost, CmdEntity } from '../parity/combat-commands'; // [parity] PARITY-GAPS #26
import { PVP_FLAG } from '../state';

type V3 = [number, number, number];
export interface SocialOptions {
  client: ProxyClient;
  /** [parity] Phone > Email (src/ui/parity/mail-window.ts), for /mail. */
  openMail?(): void;
  /** [parity] Player Info and backgrounds (/details, /setbackground, /getbackground). */
  playerInfo?(cmd: 'details' | 'set' | 'get', arg: string): void;
  support?(bug: boolean): void;
  hud: Hud;
  store?: AssetStore;
  input?: InputManager;
  /** The client's entity store (its parsed 03 lists carry the emote animation blocks). */
  world: ParsedSource;
  avatars(): EmoteAvatars | undefined;
  /** The avatar id of your own body (view 2 on the wire). */
  selfId: number;
  position(): V3 | null;
  /**
   * The previous mount's model (the same character after a world load), carried on instead of a new one replaying the
   * client's history, which holds only recent records (src/net/client.ts HISTORY_CAPS, docs/PERF.md frame round 25).
   */
  model?: SocialModel;
  /** The world's statics (vendor NPCs are designer statics the server opens with 80 c8 <id> 02): src/world/objects.ts. */
  statics?(): readonly StaticLike[];
  /** The last frame's view-projection and the game canvas, for clicking a vendor NPC to target it. */
  screen?(): { viewProj: Float32Array | null | undefined; canvas: HTMLElement } | null;
  jackOut?(): void;
  /** [parity] #26 /hardline (src/ui/parity/hardline-waypoint.ts). */
  hardline?(): void;
  /** [parity] #26 /attack, /fire, /face and the mission friends /targetenemy skips (src/ui/parity/combat-commands.ts). */
  combatCommands?: { engage(): void; fire(): void; face(pos: readonly number[]): void; friendly?(view: number): boolean };
  logout?(): void;
  log?(s: string): void;
}

export type SocialMount = ReturnType<typeof mountSocial>;
/** "You are now susceptible to PvP." / "You are no longer susceptible to PvP." (client.dll 0x625fdca0 picks them). */
export const PVP_ON_STRING = 0xd8000009, PVP_OFF_STRING = 0xd800000a;

let cssDone = false;

export function mountSocial(o: SocialOptions) {
  const { client, hud } = o;
  if (!cssDone && typeof document !== 'undefined') { const s = document.createElement('style'); s.textContent = S8_CSS + TEAM_FIND_CSS; document.head.append(s); cssDone = true; }
  const state = hud.state, data = hud.data;
  const rpc = (b: Uint8Array) => { if (client.open) client.rpc(b); };
  const model = o.model ?? new SocialModel(client, () => ({ charId: state.self.charId, name: state.self.name }), (id) => data.str(id));
  state.socialHandlesGroupReplies = true;
  state.stockInviteBoxes = true; // [parity] invitations in the stock box
  state.autoDecline = (kind) => model.autoIgnore.ignores(kind); // [parity] /autoignore joinmission
  const offs: (() => void)[] = [() => { state.socialHandlesGroupReplies = false; state.autoDecline = undefined; state.stockInviteBoxes = false; }];

  // ---- windows over the client's layouts
  let own: UiaCtx | null = null;
  const store = () => o.store ?? data.store;
  const loader = (() => { let l: ReturnType<typeof layoutLoader> | null = null; return (k: Parameters<ReturnType<typeof layoutLoader>>[0]) => { const s = store(); if (!s) return Promise.resolve(null); l ??= layoutLoader(s); return l(k); }; })();
  const host: WinHost = {
    hud, get store() { return store()!; },
    ctx: () => hud.skin?.ctx ?? (own ??= ownCtx(store()!, (id) => data.str(id))),
    layout: loader,
  };
  let book: Promise<Map<number, Recipe> | null> | null = null;
  const econ: EconCtx = {
    host, hud, model, rpc,
    named: (goid) => hud.core.named('item', goid),
    cookbook: () => (book ??= (async () => { const s = store(); return s ? parseCookbook(await s.readPath(COOKBOOK_PATH)) : null; })().catch(() => null)),
  };
  const group: GroupCtx = { host, hud, model, rpc };
  const vendor = new VendorWindow(econ), trade = new TradeWindow(econ), compile = new CompileWindow(econ);
  // [parity] PARITY-GAPS #11: the team window's Find (MissionTeamFind.uia, 80 92 → 80 93) and Seek (80 91)
  const teamFind = new TeamFindWindows(host, new TeamFindModel({
    send: (b, note) => { rpc(b); o.log?.(`team find: ${note}`); }, sys: (t) => { state.sys(t); state.changed(); },
    str: (id) => data.str(id) ?? TF_FALLBACK[id] ?? '', level: () => state.self.level || 1, changed: () => { teamFind.render(); team.render(); },
  }), { invite: (h) => team.invite(h), discipline: (id) => (id ? hud.core.named('ability', id).name : '') });
  offs.push(client.on((e) => { if (e.t === 'rpc' && e.src === 'self') teamFind.m.onRpc(client.rpcs.at(-1)!.bytes); }));
  offs.push(client.onClose(() => { compile.releasePending(); teamFind.m.releasePending(); }));
  const factionPanels = new FactionPanels({ host, hud, model, rpc, log: o.log });
  const crew = new CrewWindow(group), faction = new FactionWindow(group, factionPanels), team = new TeamWindow(group, teamFind), invites = new InviteBoxes(group);

  // ---- emotes
  const player = new EmotePlayer({ store: store(), str: (id) => data.str(id), avatars: o.avatars, selfId: o.selfId, world: o.world, log: o.log });
  // [moods] A player already in a mood when we see them: the Object12 Demeanor creation attribute.
  const onCreation = (e: { view: number; attrs: Record<string, string> }) => { const d = hexAttrUint(e.attrs.Demeanor); if (d !== undefined) player.onDemeanor(e.view, d); };
  for (const c of client.creations) if (c.src === 'self') onCreation(c);
  offs.push(client.on((e) => { if (e.t === 'creation' && e.src === 'self') onCreation(e); }));
  offs.push(() => player.destroy());
  const targetEntity = () => { const t = state.target; return t != null ? state.entities.get(t) ?? null : null; };
  function emote(id: number, paired: boolean) {
    const t = targetEntity();
    if (paired && t?.kind !== 'player') { state.sys('Target a player for that emote.'); state.changed(); return; }
    rpc(S.emoteRecord(id, paired && t ? E.handleOf(t.view, t.spawn) : 0));
  }
  const emoteWin = new EmoteWindow(hud, (id) => data.str(id), emote);

  // ---- the chat: slash commands, ignore list, AFK auto-cancel & idle auto-AFK (client.dll 0x622507e0, 0x62224a26, 0x62173779)
  const afk = { on: false };
  let lastActivityAt = performance.now();
  let idleAfkMs = IDLE_AFK_MS;
  let lastMovePos: V3 | null = null;
  function setAfk(on: boolean) {
    if (afk.on === on) return;
    afk.on = on;
    rpc(S.afkRecord(on));
    state.sys(data.str(on ? AFK_ON : AFK_OFF) ?? (on ? 'You are now marked AFK.' : 'You are no longer marked AFK.'));
    state.changed();
  }
  function recordActivity(moved = false) {
    lastActivityAt = performance.now();
    if (moved && afk.on && hudPrefs().prefs.chatOptions.moveCancelsAfk) setAfk(false);
  }
  function checkIdle(now = performance.now()) {
    const p = o.position();
    if (p) {
      if (lastMovePos && Math.hypot(p[0] - lastMovePos[0], p[2] - lastMovePos[2]) > 5) recordActivity(true);
      lastMovePos = [p[0], p[1], p[2]];
    }
    if (!afk.on && hudPrefs().prefs.chatOptions.autoAfk && now - lastActivityAt >= idleAfkMs) setAfk(true);
  }
  const idleTimer = setInterval(() => checkIdle(), 1000);
  offs.push(() => clearInterval(idleTimer));
  if (typeof window !== 'undefined') {
    const onPointer = () => recordActivity(false);
    window.addEventListener('pointerdown', onPointer, true);
    offs.push(() => window.removeEventListener('pointerdown', onPointer, true));
  }
  function toggleSafeChat() {
    const prefs = hudPrefs();
    const next = !prefs.prefs.chatOptions.safeChat;
    prefs.set({ chatOptions: { ...prefs.prefs.chatOptions, safeChat: next } });
    state.sys(data.str(next ? SAFE_CHAT_STR.enabled : SAFE_CHAT_STR.disabled) ?? (next ? 'The chat profanity filter is now enabled.' : 'The chat profanity filter is now disabled.'));
    state.changed();
  }
  // [parity] #26 the targeting and combat commands' host (src/ui/parity/combat-commands.ts)
  const cc = o.combatCommands;
  const combatHost: CombatCommandHost | undefined = cc && {
    sys: (t) => { state.sys(t); state.changed(); }, str: (id) => data.str(id), rpc,
    self: () => ({ view: state.self.view, name: state.self.name, feet: o.position() }),
    entities: () => [...state.entities.values()].map((e) => ({ view: e.view, spawn: e.spawn, kind: e.kind, name: e.name, pos: e.pos, dead: e.isDead })),
    target: () => state.target ?? null,
    setTarget: (view) => hud.send.target(view),
    hostile: (e: CmdEntity) => {
      if (e.kind === 'npc') return !cc.friendly?.(e.view);
      if (e.kind !== 'player') return false;
      const duel = model.duelOpponent, conds = state.entities.get(e.view)?.conditions ?? 0;
      return (state.self.pvp && (conds & PVP_FLAG) !== 0) || (duel != null && (duel & 0xffff) === e.view);
    },
    engage: () => cc.engage(), fire: () => cc.fire(), face: (p) => cc.face(p),
    pane: () => hud.hotbar?.pane ?? 0,
    // The tool bar's page p holds the loaded abilities p*10 .. p*10+9 by slot, as ToolBar.uia draws them (../uia/hud.ts barAt)
    castSlot: (page, slot) => { const a = [...state.loaded.entries()].sort((x, y) => x[0] - y[0])[page * 10 + slot]; if (a) hud.send.cast(a[1].id); },
  };
  const cmd: CommandHost = {
    rpc, chat: (t, ch, shout) => { recordActivity(false); hud.send.chat(t, ch, shout); }, tell: (h, t) => { recordActivity(false); hud.send.tell(h, t); },
    sys: (t) => { state.sys(t); state.changed(); }, str: (id) => data.str(id),
    target: () => { const t = targetEntity(); return t ? { view: t.view, spawn: t.spawn, name: t.name, kind: t.kind } : null; },
    targetByName: (name) => { const e = [...state.entities.values()].find((x) => x.name.toLowerCase() === name.toLowerCase()); if (e) hud.send.target(e.view); return !!e; },
    selfName: () => state.self.name || 'You', position: o.position, ignore: (name) => hud.send.ignore(name), friend: (name) => hud.send.addBuddy(name), autoIgnore: model.autoIgnore, invite: (name) => hud.send.invite(name),
    lastTeller: () => [...state.chat].reverse().find((e) => e.line.channel === 'tell' && !e.mine && e.line.from)?.line.from ?? null,
    emote, open: (w) => void openWindow(w), trade: () => startTrade(), afk, setAfk, toggleSafeChat, jackOut: o.jackOut, logout: o.logout,
    level: () => state.self.level, demeanor: () => player.demeanors.get(2), playerInfo: o.playerInfo, support: o.support, hardline: o.hardline, combat: combatHost,
    // [parity] #36 /follow [handle] (client.dll 0x62258c4b): a named character nearby, else the target
    follow: (name) => {
      const f = following.current;
      if (!f) return;
      if (name) f.startByName(name, [...state.entities.values()].map((e) => ({ view: e.view, kind: e.kind, name: e.name, pos: e.pos, dead: e.isDead, conditions: e.conditions })));
      else f.start(state.target);
    },
  };
  const onLine = (text: string) => runCommand(text, cmd);
  hud.core.commands.unshift(onLine);
  offs.push(() => { const i = hud.core.commands.indexOf(onLine); if (i >= 0) hud.core.commands.splice(i, 1); });
  const ignoreFilter = (l: { kind: string; from: string | null }) => !(l.kind === 'player' && l.from && model.ignored.has(l.from.toLowerCase()));
  state.chatFilters.push(ignoreFilter);
  offs.push(() => { const i = state.chatFilters.indexOf(ignoreFilter); if (i >= 0) state.chatFilters.splice(i, 1); });

  function startTrade() {
    const t = targetEntity();
    if (t?.kind !== 'player') { state.sys('Target a player to trade with.'); state.changed(); return false; }
    trade.request(t.view, t.spawn);
    return true;
  }
  async function openWindow(w: 'crew' | 'faction' | 'team' | 'emotes' | 'vendor' | 'compile' | 'trade' | 'mail') {
    if (w === 'mail') { if (o.openMail) o.openMail(); else { state.sys('Email is not available.'); state.changed(); } return; }
    if (w === 'crew') await crew.toggle(true);
    else if (w === 'faction') await faction.toggle(true);
    else if (w === 'team') await team.toggle(true);
    else if (w === 'emotes') emoteWin.toggle(true);
    else if (w === 'vendor') await vendor.open();
    else if (w === 'compile') { if (!compile.isOpen) compile.activate(); }
    else if (w === 'trade') startTrade();
  }

  // ---- duels (src/net/duel.ts): the challenge dialog (51 → 52) and the client's own lines for 53 … 57 and 81 9d
  const entityOfHandle = (h: number) => { const view = h & 0xffff, spawn = (h >>> 16) & 0xff; return view === 2 ? null : [...state.entities.values()].find((e) => e.view === view && (e.spawn & 0xff) === spawn) ?? state.entities.get(view) ?? null; };
  const nameOfHandle = (h: number) => ((h & 0xffff) === 2 ? state.self.name || undefined : entityOfHandle(h)?.name);
  /** Open challenge dialogs (for tests: their MessageBox windows and what was answered). */
  const duelDialogs: { challenger: number; name: string; text: string; win?: Win; answer?: boolean; at: number }[] = [];
  async function answerDuel(challenger: number) {
    // [parity] /autoignore duel (client.dll 0x62236959): declined without the challenge box
    if (model.autoIgnore.ignores('duel')) { rpc(S.duelAnswerRecord(challenger, false)); model.autoDeclined.push({ kind: 'duel', from: challenger, at: performance.now() }); return; }
    const e = entityOfHandle(challenger);
    // The challenger must be in view: there is no name in 51. Without a view the client answers "not in view" (0, 2).
    if (!e) { rpc(S.duelAnswerRecord(challenger, false, 2)); return; }
    // The discipline: the challenger's title ability (TitleAbility on their view), named from the install.
    const titleId = hexAttrUint(e.attrs.TitleAbility);
    const discipline = titleId ? await data.ability(titleId).then((n) => n.name, () => undefined) : undefined;
    const str = (id: number) => data.str(id);
    const d = { challenger, name: e.name, text: duelChallengeText(str, e.name, e.level, discipline), at: performance.now() } as (typeof duelDialogs)[number];
    duelDialogs.push(d);
    const yes = await confirmBox(host, str(DUEL_STRINGS.challengeCaption) ?? DUEL_FALLBACK[DUEL_STRINGS.challengeCaption], d.text, false, { timeoutMs: DUEL_CONSIDER_MS, onOpen: (w) => { d.win = w; } });
    d.answer = yes;
    rpc(S.duelAnswerRecord(challenger, yes));
  }
  let seenDuels = model.duels.length;

  // ---- model → windows and chat
  let notices = model.notices.length;
  let seenDialogs = model.dialogs.length;
  let seenCrewStatuses = model.crewStatuses.length;
  let seenWho = model.whoResults.length;
  let whoQueue = Promise.resolve();
  let seenRequests = model.emoteRequests.length;
  /** Open/shown stock OK refusal dialogs (6f, 80 85, 80 81, 74, 7b), for inspection and e2e checks. */
  const refusalDialogs: { at: number; kind: 'crew' | 'faction' | 'team'; title: string; text: string; status: number; win?: Win; dismissed?: boolean }[] = [];
  const requestedFactionNames = new Set<number>();
  /** Live faction tag for a remote player's FactionID: returns cached name or requests it via 80 f4 -> 80 f5. */
  function factionTag(factionId: number): string | null {
    if (!factionId) return null;
    if (model.faction?.factionId === factionId && model.faction.name) return model.faction.name;
    const cached = model.factionNames.get(factionId);
    if (cached !== undefined) return cached || null;
    if (!requestedFactionNames.has(factionId) && client.open) {
      requestedFactionNames.add(factionId);
      rpc(S.factionNameRequest(factionId));
    }
    return null;
  }
  const sync = () => {
    // The ignore list for the HUD (Buddy List > Ignore, and core.send.tell's local block).
    if (state.ignored.size !== model.ignored.size || [...model.ignored.keys()].some((k) => !state.ignored.has(k))) state.ignored = new Map(model.ignored);
    for (; notices < model.notices.length; notices++) state.sys(model.notices[notices].text, model.notices[notices].at);
    // [parity] /who (81 53): client.dll's lines, each player's title the name of its discipline ability (0x621763d8)
    for (; seenWho < model.whoResults.length; seenWho++) {
      const r = model.whoResults[seenWho];
      whoQueue = whoQueue.then(async () => {
        const ids = [...new Set(r.players.map((p) => whoTitleAbility(p.discipline)))];
        const names = new Map<number, string>();
        await Promise.all(ids.map((id) => data.ability(id).then((n) => { names.set(id, n.name); }, () => {})));
        for (const text of whoLines(r, (id) => names.get(id) ?? '', (id) => data.str(id))) state.sys(text, r.at);
        state.changed();
      }).catch(() => {});
    }
    for (; seenDialogs < model.dialogs.length; seenDialogs++) {
      const d = model.dialogs[seenDialogs];
      const rec: (typeof refusalDialogs)[number] = { ...d };
      refusalDialogs.push(rec);
      void confirmBox(host, d.title, d.text, true, { onOpen: (w) => { rec.win = w; } }).then(() => { rec.dismissed = true; });
    }
    // [parity] CrewStatusChangeNotifications (client.dll 0x621a9d10): 0x76 crew online/offline chat notices.
    for (; seenCrewStatuses < model.crewStatuses.length; seenCrewStatuses++) {
      const ev = model.crewStatuses[seenCrewStatuses];
      if (hudPrefs().prefs.chatOptions.crewNotices) state.sys(crewStatusNotice(ev.handle, ev.online ? 1 : 2, (id) => data.str(id)), ev.at);
    }
    if (model.vendor && !vendor.isOpen) void vendor.open();
    if (!model.vendor && vendor.isOpen) vendor.win!.show(false);
    vendor.render();
    void trade.sync();
    void compile.sync();
    void crew.sync(); void faction.sync(); team.render();
    invites.sync();
    for (; seenDuels < model.duels.length; seenDuels++) {
      const { e, at } = model.duels[seenDuels];
      if (e.kind === 'challenged') { void answerDuel(e.challenger); continue; }
      const line = duelLine(e, nameOfHandle, (id) => data.str(id));
      if (line) state.sys(line, at);
    }
    for (; seenRequests < model.emoteRequests.length; seenRequests++) {
      const r = model.emoteRequests[seenRequests];
      const who = [...state.entities.values()].find((e) => E.handleOf(e.view, e.spawn) === r.from)?.name ?? 'Someone';
      void confirmBox(host, 'Emote', `${who} wants to ${(data.str(r.emoteId) ?? 'emote').replace(/^\//, '')} with you.`).then((yes) => rpc(S.emoteAnswerRecord(r.emoteId, r.from, yes)));
    }
    state.changed();
  };
  offs.push(model.on(sync));
  // The own PvP flag's changes, in the stock client's words (stringtable_client ID 0xd8000009 / 0xd800000a).
  offs.push(state.onPvpFlag((on) => { state.sys(data.str(on ? PVP_ON_STRING : PVP_OFF_STRING) ?? (on ? 'You are now susceptible to PvP.' : 'You are no longer susceptible to PvP.')); state.changed(); }));
  offs.push(hud.core.onChange(() => { vendor.render(); trade.render(); compile.render(); crew.render(); faction.render(); team.render(); invites.sync(); }));
  offs.push(hud.onViewChange(() => {
    // The windows were drawn with the CSS view's context: draw them again with the client's art and fonts.
    const reopen = { crew: crew.isOpen, faction: faction.isOpen, team: team.isOpen };
    for (const w of [vendor, trade, compile]) { w.win?.show(false); w.win = null; }
    for (const w of [crew, faction]) { w.win?.show(false); w.create?.show(false); w.win = null; w.create = null; }
    crew.closeMenu(); crew.menu = null;
    team.win?.show(false); team.win = null; teamFind.reset(); factionPanels.reset();
    sync();
    if (reopen.crew) void crew.toggle(true);
    if (reopen.faction) void faction.toggle(true);
    if (reopen.team) void team.toggle(true);
  }));

  // ---- input actions (src/input/actions.ts)
  if (o.input) {
    const inp = o.input;
    for (const act of ['move.forward', 'move.back', 'move.left', 'move.right', 'turn.left', 'turn.right', 'move.jump']) {
      offs.push(inp.register(act, () => recordActivity(true)));
    }
    offs.push(inp.register('social.trade', () => { startTrade(); }));
    offs.push(inp.register('ui.crew', () => { void crew.toggle(); }));
    offs.push(inp.register('ui.faction', () => { void faction.toggle(); }));
    offs.push(inp.register('ui.teamManage', () => { void team.toggle(); }));
    offs.push(inp.register('ui.emotes', () => emoteWin.toggle()));
    // E / Use: the vendor NPC you clicked (if near), else the nearest one: 80 c8 <id> 02 00.
    offs.push(inp.register('use', () => { void useVendorNear(); }));
    // Click a vendor NPC to target it (after the combat module's pick: a character under the cursor wins).
    offs.push(inp.register('target.select', (e: any) => {
      const before = state.target;
      const v = pickVendor(e?.x, e?.y);
      if (v) setTimeout(() => { if (state.target === before) targetVendor(v); }, 0);
    }));
  }

  // ---- vendor NPCs (./vendor-npcs.ts): drawn by the props layer; targeted, named and used here
  const vendors = new VendorNpcs(() => o.statics?.() ?? [], { record: async (g) => (data.gob ? data.gob.record(g) : null), str: (id) => data.str(id) });
  /** Vendors near you for E: within this many units (XZ) of your feet. */
  const USE_RANGE = 400;
  function targetVendor(v: VendorNpc) {
    if (state.target != null) hud.send.target(null);
    state.staticTarget = { mxoId: v.mxoId, name: v.label, pos: v.pos };
    state.sys(`Target: ${v.label}`);
    state.changed();
  }
  function pickVendor(cx?: number, cy?: number): VendorNpc | null {
    const sc = o.screen?.();
    if (!sc?.viewProj) return null;
    const rect = sc.canvas.getBoundingClientRect();
    const centre = document.pointerLockElement === sc.canvas || cx === undefined || cy === undefined;
    const x = centre ? rect.width / 2 : cx! - rect.left, y = centre ? rect.height / 2 : cy! - rect.top;
    const f = o.position();
    const list = f ? vendors.near(f, 4000, 1500) : vendors.all();
    const id = pickEntity(sc.viewProj, rect.width, rect.height, x, y, list.map((v, i) => ({ id: i, feet: v.pos, top: v.pos[1] + 150 })));
    return id === undefined ? null : list[id];
  }
  /** The vendor E uses: the targeted one within range, else the nearest within range. */
  function vendorForUse(): VendorNpc | null {
    const f = o.position();
    if (!f) return null;
    const t = state.staticTarget && vendors.byId(state.staticTarget.mxoId);
    if (t && Math.hypot(t.pos[0] - f[0], t.pos[2] - f[2]) <= USE_RANGE && Math.abs(t.pos[1] - f[1]) < 400) return t;
    return vendors.near(f, USE_RANGE, 400)[0] ?? null;
  }
  async function useVendorNear() {
    const v = vendorForUse();
    if (!v) return false;
    rpc(useVendorRecord(v.mxoId));
    o.log?.(`use vendor 0x${v.mxoId.toString(16)} (${v.label})`);
    return true;
  }
  /** Nameplates for the vendors near a point (play.ts adds them to the frame's plates). */
  function vendorPlates(eye: readonly number[], radius = 2500) {
    return vendors.near(eye, radius, 2000).map((v) => ({ mxoId: v.mxoId, text: v.label, pos: v.pos, targeted: state.staticTarget?.mxoId === v.mxoId }));
  }

  sync();
  const api = {
    model, vendor, trade, compile, crew, faction, team, invites, emoteWin, player, commands: cmd, teamFind,
    /** [tests only] Opens a vendor by id (80 c8 <id> 02 00) without walking to it; players use E on a drawn vendor. */
    talkToVendor(staticId: number) { rpc(useVendorRecord(staticId)); },
    emote, startTrade, openWindow, useVendorNear, vendors, vendorPlates, targetVendor, pickVendor, duelDialogs, refusalDialogs, factionTag,
    /** [parity] AFK state & idle helpers (client.dll AFK_Auto_cancel / AFK_Auto_On / cl_idleAFKTime). */
    afk, setAfk, recordActivity, checkIdle,
    setIdleAfkMs(ms: number) { idleAfkMs = ms; },
    /** Every chat channel byte this module sends on (for the e2e). */
    paired: PAIRED_IDS,
    /** `keepModel`: the model goes on to the next mount (`model` option) instead of stopping. */
    destroy(keepModel = false) {
      for (const f of offs) f();
      for (const w of [vendor, trade, compile]) w.win?.show(false);
      for (const w of [crew, faction]) { w.win?.show(false); w.create?.show(false); }
      crew.closeMenu();
      team.win?.show(false); teamFind.reset(); factionPanels.reset(); emoteWin.toggle(false);
      if (!keepModel) model.destroy();
    },
  };
  (window as any).mxoSocial = api;
  return api;
}

/** CLIENT_OBJECTINTERACTION_STATIC for a vendor NPC: 80 c8 <static id u32> 02 00 (ObjectInteractionHandler HUMAN_NPC). */
export function useVendorRecord(staticId: number): Uint8Array {
  return new Uint8Array([0x80, 0xc8, staticId & 0xff, (staticId >>> 8) & 0xff, (staticId >>> 16) & 0xff, (staticId >>> 24) & 0xff, E.USE_HUMAN_NPC, 0x00]);
}
