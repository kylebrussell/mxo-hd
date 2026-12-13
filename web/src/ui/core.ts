/**
 * The HUD's model and actions, shared by both views (the .uia view in src/ui/uia/*, and the CSS fallback in css.ts):
 * HudState (server traffic), GameData (install names/icons/maps), the client RPCs, and helpers the panels need.
 */
import type { AssetStore } from '../assets';
import type { ProxyClient } from '../net/client';
import * as G from '../net/game';
import { abilityIdFromGoid, abilityIdOf, formatAbilityMessage, type AbilityMessage } from '../net/ability-message';
import { formatAbilityRefusal, formatExpGain, formatInfoDelta } from '../net/combat-feedback';
import { castInterruptMessage } from './uia/casting-bar';
import { HYPER_JUMP_ABILITY, HYPER_JUMP_BETA } from '../input/movement';
import { HudState, type Entity } from './state';
import { GameData, type Named } from './data';
import { buddyAddRecord, buddyRemoveRecord, pingRecord } from './social';
import { ignoreRecord } from '../net/social';
import { friendRefusal, ignoreRefusal } from './parity/buddy-list';
import { pendingInvites, sentText, teamInviteRefusal } from './parity/invite-boxes';
import { missionsOf } from '../game/missions';

export function cycleTargets<T extends Pick<Entity, 'view' | 'kind' | 'health' | 'isDead'>>(list: T[], preferred?: number): T[] {
  const alive = list.filter(x => x.kind !== 'object' && !x.isDead && x.health !== 0);
  const index = alive.findIndex(x => x.view === preferred);
  if (index > 0) alive.unshift(...alive.splice(index, 1));
  return alive;
}

/** [s8social] The stock client's local refusal of a tell to someone you ignore (stringtable_client 0x02000148). */
export const BLOCKING_STRING = 0x02000148;
export const BLOCKING_TEXT = 'You are currently blocking communication with this user. Check your ignore list or your chat options.';
import type { SettingsStore } from '../render/settings';
import type { PostChain } from '../render/post/chain';

type V3 = [number, number, number];
export interface HudGame {
  /** Hyper Jump needs a navigation destination, not an ability cast on a target. */
  hyperJump?(): void;
  onMissionsOpen?(): void;
  /** The install (names, icons, maps); optional. */
  store?: AssetStore;
  /** Your feet position as the client holds it (what it sends the server), or null before the spawn. */
  position(): V3 | null;
  /** Camera yaw in radians (0 = +Z, increasing towards +X). */
  yaw(): number;
  /** The opponent in an observed two-person interlock, when the server has supplied both fighters. */
  opponent?(view: number): number | undefined;
  /** Whether the player is currently in an interlock fight (client.dll combat+0xae, gates Force Combat / Free Fire). */
  inFight?(): boolean;
  /** A view's ConditionStateFlags as the world's view parser has them (its updates carry them with the state part). */
  conditions?(view: number): number | undefined;
  /** A view's latest world position as the world's view parser has it (tracks moving NPCs/players). */
  entityPos?(view: number): V3 | null | undefined;
  /** The Free Fire weapon's bag slot (0x6b: none, fists), as the combat layer chose it (src/combat/mount.ts). */
  freeFireSlot?(): number | undefined;
  /** The Force Combat selection (combat component +0x100: starts at 17 = Self Defense; high bit = bag slot). */
  forceCombat?(): number | undefined;
  /** ToolBar.uia Button_Force_Combat (client.dll 0x62103680): initiate close combat with the current target. */
  forceCombatAct?(): void;
  /** ToolBar.uia Button_Free_Fire (client.dll 0x62103570): initiate free fire against the current target. */
  freeFireAct?(): void;
  /** CombatPicker.uia close-combat selection (client.dll 0x6219f460 -> 3e): fighting style ability or bag weapon slot. */
  selectForceCombat?(sel: { ability?: number; slot?: number }): void;
  /** CombatPicker.uia free-fire selection (client.dll 0x6219f340 -> 3f): bag weapon slot (or 0x6b for fists). */
  selectFreeFire?(slot: number): void;
  /** The graphics settings (render scale, HUD scale …), hosted in the HUD's options window when given. */
  settings?: SettingsStore;
  /** The post chain, for the graphics panel's frame-time readout. */
  chain?: () => PostChain | undefined;
  /** [parity] #18 Options popup -> Support (0x620ff001 -> 0x6223ce60(0), CS Assist #17). */
  openSupport?(bug?: boolean): void;
  /** [parity] #18 Options popup -> Jackout (0x620feee4 -> 0x6214d180(1), 80 fc 02). */
  jackOut?(): void;
  /** Chat_Text_Button_Community (ChcX, 0x620707b0) -> Crew (`TCrw`). */
  toggleCrew?(): void;
  /** Chat_Text_Button_Community (ChcX, 0x620707b0) -> Faction (`TFac`). */
  toggleFaction?(): void;
  /** Compass Character menu (`CmpC`, 0x6207ed00) -> Background (`TBac`, EditBackground.uia). */
  openBackground?(): void;
  /** Compass Character menu (`CmpC`, 0x6207ee7b) -> whether the player currently has an active simulacrum. */
  hasSimulacra?(): boolean;
  /** Compass Character menu (`CmpC`, 0x6207eecd) -> Simulacra (`TSim`, Simulacra.uia). */
  toggleSimulacra?(): void;
  /** Compass Operations menu (`CmpM`, 0x6207ec1b) -> Email (`TEml`, MAIL_Your_Mail.uia). */
  openMail?(): void;
  /** Compass Operations menu (`CmpM`, 0x6207ec51) -> Team (`Team`, Mission Team window). */
  toggleTeam?(): void;
  /** [parity] Intercept client-side abilities before sending 80 b9 (e.g. Hyper-Jump 11 / 566 click-aim mode). */
  onAbilityCast?(id: number): boolean;
}

export type WindowName = 'abilities' | 'inventory' | 'team' | 'missions' | 'map' | 'character';
export const WINDOWS: [WindowName, string, string][] = [
  ['abilities', 'Abilities', 'K'], ['inventory', 'Inventory', 'I'], ['team', 'Team / Crew', 'P'],
  ['missions', 'Missions', 'J'], ['map', 'Map', 'M'], ['character', 'Character', 'U'],
];

export interface HudSend {
  chat(text: string, channel?: number, shout?: boolean): void; tell(handle: string, text: string): void; target(view: number | null): void;
  cast(id: number): void; load(id: number, level: number, slot: number): void; unload(id: number, slot: number): void;
  missions(org: number): void; missionInfo(txn: number, index: number, org: number): void; acceptMission(): void;
  invite(handle: string): void; answerInvite(inviter: string, accept: boolean): void; useItem(slot: number): void; moveItem(from: number, to: number): void;
  whereAmI(): void; respawn(): void; leaveTeam(): void;
  addBuddy(handle: string): void; removeBuddy(handle: string): void;
  /** [s8social] Buddy List > Ignore > Un-Ignore: 80 e2 (the stock client has no /ignorex command). */
  unignore(handle: string): void;
  /** [parity] /ignore and Buddy List > Ignore: 80 e0, after client.dll's own refusals (0x62253cf0). */
  ignore(handle: string): void;
  /** Sends the 81 4d echo; the reply sets state.latency. */
  ping(): void;
}

export const CHANNEL_OF: Record<string, number> = { area: G.CHANNEL.area, say: G.CHANNEL.area, team: G.CHANNEL.team, crew: G.CHANNEL.crew, faction: G.CHANNEL.faction };
export const CHANNEL_NAME: Record<number, string> = { [G.CHANNEL.area]: 'area', [G.CHANNEL.team]: 'team', [G.CHANNEL.crew]: 'crew', [G.CHANNEL.faction]: 'faction', [G.CHANNEL.tell]: 'tell', [G.CHANNEL.emote]: 'emote' };

export interface HudCore {
  client: ProxyClient;
  game: HudGame;
  state: HudState;
  data: GameData;
  send: HudSend;
  /** Name/icon lookups are async: returns what is known now and re-renders (`onChange`) when the rest arrives. */
  named(kind: 'ability' | 'item', id: number): Named;
  /** A system line given as a client string id: the install's text with its parameter, else the id. */
  clientString(id: number, param: string): string;
  nearby(): (Entity & { d: number })[];
  targets(): (Entity & { d: number })[];
  /** The bar shows the loaded abilities that can be cast (passives are loaded too); first ten by slot. */
  barAbilities(): [number, { id: number; level: number }][];
  /** Parses one line typed into a chat input (commands, tells, channel prefixes) and sends it. */
  submitChat(text: string, channel: string): void;
  /** [s8social] Other modules' slash commands, asked first: return true when the line was handled. */
  commands: ((text: string, channel: string) => boolean)[];
  /** Called (batched to one frame) whenever state or install data changed. */
  onChange(f: () => void): () => void;
  destroy(): void;
}

export function createCore(client: ProxyClient, game: HudGame): HudCore {
  const state = new HudState(client);
  const listeners = new Set<() => void>();
  let queued = false;
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; for (const f of listeners) f(); }); } };
  const names = new Map<string, Named>();
  const data = new GameData(() => game.store, () => { names.clear(); schedule(); });
  state.strings = (id) => data.str(id); // [parity] the buddy / ignore lines in the install's own words
  const named = (kind: 'ability' | 'item', id: number): Named => {
    const k = kind + id;
    const hit = names.get(k);
    if (hit) return hit;
    const fallback = { name: `${kind} ${id}` };
    names.set(k, fallback);
    (kind === 'ability' ? data.ability(id) : data.item(id)).then((n) => { names.set(k, n); schedule(); });
    return fallback;
  };
  const rpc = (b: Uint8Array) => { if (client.open) client.rpc(b); };
  let txn = 1;
  let tellCounter = 0;
  let pingToken = (Math.random() * 0x7fffffff) >>> 0;

  const send: HudSend = {
    chat(text, channel = G.CHANNEL.area, shout = false) {
      rpc(G.chatTo(channel, text, shout));
      if (!text.startsWith('?')) state.chat.push({ at: performance.now(), mine: true, line: { kind: 'player', type: channel, channel: CHANNEL_NAME[channel] ?? 'area', charId: state.self.charId, from: state.self.name || 'You', text, ...(shout ? { shout } : {}) } });
      else state.chat.push({ at: performance.now(), mine: true, line: { kind: 'system', type: 0, channel: 'self', charId: 0, from: null, text: '> ' + text } });
      state.changed();
    },
    tell(handle, text) {
      // [s8social] A tell to someone you ignore stays here, with the stock client's own line (stringtable 0x02000148).
      if (state.ignored.has(handle.toLowerCase())) { state.sys(data.str(BLOCKING_STRING) ?? BLOCKING_TEXT); state.changed(); return; }
      // [parity] the line "whisper to <handle>>text" is drawn when the server answers (2c, client.dll 0x622564b0)
      const counter = tellCounter++ & 0xff;
      state.pendingTells.set(counter, { handle, text });
      rpc(G.tellTo(handle, text, counter));
    },
    target(view) {
      state.staticTarget = null; // [s8social]
      const en = view == null ? undefined : state.entities.get(view);
      state.target = en ? en.view : null;
      rpc(G.targetRecord(en ? en.view : 0, en ? en.spawn : 0));
      state.changed();
    },
    cast(id) {
      if (game.hyperJump && (id === HYPER_JUMP_ABILITY || id === HYPER_JUMP_BETA)) {
        game.hyperJump();
        return;
      }
      if (game.onAbilityCast?.(id)) return;
      const en = state.target != null ? state.entities.get(state.target) : undefined;
      rpc(G.abilityCastRecord(id, en ? en.view : 2, en ? en.spawn : 0));
      data.ability(id).then((n) => { state.chat.push({ at: performance.now(), line: { kind: 'system', type: 0, channel: 'ability', charId: 0, from: null, text: `You use ${n.name}${en ? ' on ' + en.name : ''}.` } }); state.changed(); });
    },
    respawn() { rpc(G.respawnRecord()); },
    load(id, level, slot) { rpc(G.abilityLoadRecord([{ slot, id, level }])); },
    unload(id, slot) { rpc(G.abilityLoadRecord([{ slot, id, level: 0 }], true)); },
    missions(org) { rpc(G.missionRequestRecord(txn++, org)); },
    missionInfo(t, index, org) { state.noteMissionInfo(t, index, org); rpc(G.missionInfoRecord(t, index)); },
    acceptMission() { if (state.missionInfo) rpc(G.missionAcceptRecord(state.missionInfo.txn)); },
    // [parity] client.dll's team invitation (0x62215a90): its own refusals, then 80 8c and "Mission Team invitation sent."
    invite(handle) {
      const str = (id: number) => data.str(id);
      const wait = pendingInvites.seconds(3, handle, performance.now()); // [parity] #34
      const no = teamInviteRefusal(handle, state.self.name, state.team ? state.team.members.values() : null, str, wait);
      if (no) { state.sys(no); state.changed(); return; }
      rpc(G.teamInviteRecord(handle)); pendingInvites.add(3, handle, performance.now()); state.sys(sentText('team', str)); state.changed();
    },
    answerInvite(inviter, accept) { rpc(G.inviteAnswerRecord(inviter, accept)); state.invites = state.invites.filter((i) => i.inviter !== inviter); state.changed(); },
    useItem(slot) { rpc(G.useItemRecord(slot)); },
    moveItem(from, to) { rpc(G.itemMoveRecord(from, to)); },
    whereAmI() { rpc(G.whereAmIRecord()); },
    leaveTeam() { rpc(G.leaveGroupRecord(3)); },
    addBuddy(handle) {
      const no = friendRefusal(handle, state.self.name, state.buddies); // [parity] #35 0x622513d0's refusals
      if (no) { state.sys(no); state.changed(); return; }
      rpc(buddyAddRecord(handle.trim()));
    },
    // [parity] the row goes when 80 db says so (client.dll 0x62251c5f), with its "Removed %s from contact list." line
    removeBuddy(handle) { rpc(buddyRemoveRecord(handle)); },
    unignore(handle) { rpc(ignoreRecord(handle, false)); },
    ignore(handle) {
      const no = ignoreRefusal(handle, state.self.name, state.ignored, (id) => data.str(id));
      if (no) { state.sys(no); state.changed(); return; }
      rpc(ignoreRecord(handle, true));
    },
    ping() {
      if (!client.open) return;
      const now = performance.now();
      for (const [t, at] of state.pings) if (now - at > 30000) state.pings.delete(t);
      const token = (pingToken = (pingToken + 1) >>> 0);
      state.pings.set(token, now);
      rpc(pingRecord(token));
    },
  };

  function clientString(id: number, param: string) {
    const t = data.str(id);
    if (!t) return param || 'Message unavailable';
    return param ? (/%s|%1|\{0\}/.test(t) ? t.replace(/%s|%1|\{0\}/, param) : `${t} ${param}`) : t;
  }

  function nearby(): (Entity & { d: number })[] {
    const f = game.position();
    return [...state.entities.values()]
      .filter((e) => e.kind !== 'object' || e.name !== `goid ${e.goid}`)
      .map((e) => ({ ...e, d: f && e.pos ? Math.hypot(e.pos[0] - f[0], e.pos[2] - f[2]) / 100 : Infinity }))
      .sort((a, b) => a.d - b.d);
  }

  function targets() {
    const world = missionsOf(client).world;
    const step = world?.guide?.(), npc = step?.npc, f = game.position();
    const preferred = !step?.via && npc?.hostile && npc.pos && f && world?.canReach?.(f, npc.pos) ? npc.view : undefined;
    return cycleTargets(nearby(), preferred);
  }
  const barAbilities = () => [...state.loaded.entries()].sort((a, b) => a[0] - b[0]).slice(0, 10);

  const commands: ((text: string, channel: string) => boolean)[] = [];
  function submitChat(raw: string, channel: string) {
    const text = raw.trim();
    if (!text) return;
    for (const f of commands) if (f(text, channel)) return;
    const tell = /^\/(?:t|tell)\s+(\S+)\s+(.+)$/i.exec(text);
    const grp = /^\/(team|crew|faction|say)\s+(.+)$/i.exec(text);
    if (tell) send.tell(tell[1], tell[2]);
    else if (grp) send.chat(grp[2], CHANNEL_OF[grp[1].toLowerCase()]);
    else if (/^\/where/i.test(text)) send.whereAmI();
    else if (/^\/invite\s+(\S+)/i.test(text)) send.invite(text.split(/\s+/)[1]);
    else send.chat(text, CHANNEL_OF[channel] ?? G.CHANNEL.area);
  }

  // Stock combat, ability, refusal, and reward feedback lines (80 ba, 81 67, 80 e7, 80 e6).
  let destroyed = false;
  let refusalsShown = 0;
  let abilityMessagesShown = 0;
  let infoDeltasShown = 0;
  let expGainsShown = 0;
  let castInterruptsShown = 0;
  const pushFeedback = (at: number, channel: string, text: string) => {
    if (destroyed) return;
    state.sys(text, at, channel);
    schedule();
  };
  let abilityQueue = Promise.resolve();
  const emitAbilityMessage = (at: number, msg: AbilityMessage) => {
    const abId = abilityIdOf(msg);
    const goids = new Set<number>();
    if (abId === null && msg.abilityObject) goids.add(msg.abilityObject >>> 0);
    // Serialize resolution so rapid multi-packet 81 67 bursts (e.g. refresh + activation, hit + damage) stay in wire order.
    abilityQueue = abilityQueue.then(async () => {
      await data.ready;
      if (destroyed) return;
      const tpl = data.str(msg.stringId);
      const abIds = new Set<number>();
      if (abId !== null) abIds.add(abId);
      if (tpl) {
        for (const m of tpl.matchAll(/%([1-9])[+\-#0 ]*\d*(?:\.\d+)?o/g)) {
          const idx = Number(m[1]) - 4;
          if (idx >= 0 && idx < msg.values.length) {
            const raw = msg.values[idx] >>> 0;
            const aid = abilityIdFromGoid(raw);
            if (aid !== null) abIds.add(aid);
            else if (raw) goids.add(raw);
          }
        }
      }
      const abNames = new Map<number, string>();
      const objNames = new Map<number, string>();
      await Promise.all([
        ...[...abIds].map((id) => data.ability(id).then((n) => { abNames.set(id, n.name); }, () => {})),
        ...[...goids].map((g) => data.item(g).then((n) => { objNames.set(g, n.name); }, () => {})),
      ]);
      if (destroyed) return;
      const out = formatAbilityMessage(msg, {
        str: (id) => data.str(id),
        abilityName: (id) => abNames.get(id) ?? `ability ${id}`,
        objectName: (g) => objNames.get(g >>> 0) ?? `item ${g >>> 0}`,
      });
      if (out) pushFeedback(at, out.channel, out.text);
    }).catch(() => {});
  };
  const drainFeedback = () => {
    for (; refusalsShown < state.refusals.length; refusalsShown++) {
      const r = state.refusals[refusalsShown];
      const cd = state.cooldowns.get(r.ability);
      const cdRem = cd ? Math.max(0, (cd.until - r.at) / 1000) : undefined;
      void data.ability(r.ability).then((n) => {
        if (destroyed) return;
        const text = formatAbilityRefusal({ abilityName: n.name, error: r.error, isDeficit: r.isDeficit, cooldownSeconds: cdRem }, (id) => data.str(id));
        if (text) pushFeedback(r.at, 'ability', text);
      });
    }
    for (; abilityMessagesShown < state.abilityMessages.length; abilityMessagesShown++) {
      const a = state.abilityMessages[abilityMessagesShown];
      emitAbilityMessage(a.at, a.msg);
    }
    for (; infoDeltasShown < state.infoDeltas.length; infoDeltasShown++) {
      const d = state.infoDeltas[infoDeltasShown];
      const emit = () => {
        const text = formatInfoDelta(d.delta, d.reason, (id) => data.str(id));
        if (text) pushFeedback(d.at, 'system', text);
      };
      if (data.strings || !data.store) emit(); else void data.ready.then(emit);
    }
    for (; expGainsShown < state.expGains.length; expGainsShown++) {
      const g = state.expGains[expGainsShown];
      const emit = () => {
        const text = formatExpGain(g.gain, g.type, (id) => data.str(id));
        if (text) pushFeedback(g.at, 'system', text);
      };
      if (data.strings || !data.store) emit(); else void data.ready.then(emit);
    }
    for (; castInterruptsShown < state.castInterrupts.length; castInterruptsShown++) {
      const ci = state.castInterrupts[castInterruptsShown];
      const emit = () => {
        const text = castInterruptMessage(ci.reason, (id) => data.str(id));
        if (text) pushFeedback(ci.at, 'ability', text);
      };
      if (data.strings || !data.store) emit(); else void data.ready.then(emit);
    }
  };
  const offFeedback = state.on(drainFeedback);
  drainFeedback();
  const offState = state.on(schedule);

  return {
    client, game, state, data, send, named, clientString, nearby, targets, barAbilities, submitChat, commands,
    onChange(f) { listeners.add(f); return () => listeners.delete(f); },
    destroy() { destroyed = true; offState(); offFeedback(); listeners.clear(); },
  };
}
