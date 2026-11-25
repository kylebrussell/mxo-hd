/**
 * Stage 8 lane C in play.html, one call (docs/STAGE8-SOCIAL.md):
 *
 *   const social = mountSocial({ client, hud, store, input, world, avatars: () => avatars, selfId, position });
 *   social.destroy();   // with the HUD
 *
 * Vendors, money, secure trade, crafting, crew / faction / team windows, the chat's slash commands, the ignore list,
 * chat rooms and emotes, all against the server (src/net/economy.ts, src/net/social.ts) in the client's own layouts.
 */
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
import { EmotePlayer, EmoteWindow, type EmoteAvatars, type ParsedSource } from './emote-player';
import { runCommand, type CommandHost } from './commands';
import { confirmBox } from './dialogs';
import { PAIRED_IDS } from './emotes';
import type { UiaCtx } from '../uia/render';

type V3 = [number, number, number];
export interface SocialOptions {
  client: ProxyClient;
  hud: Hud;
  store?: AssetStore;
  input?: InputManager;
  /** The client's entity store (its parsed 03 lists carry the emote animation blocks). */
  world: ParsedSource;
  avatars(): EmoteAvatars | undefined;
  /** The avatar id of your own body (view 2 on the wire). */
  selfId: number;
  position(): V3 | null;
  /** World statics near you (vendor NPCs are static objects the server opens with 80 c8 <id> 02). */
  statics?(): { mxoId: number; goid: number; pos: V3 }[];
  jackOut?(): void;
  logout?(): void;
  log?(s: string): void;
}

export type SocialMount = ReturnType<typeof mountSocial>;

let cssDone = false;

export function mountSocial(o: SocialOptions) {
  const { client, hud } = o;
  if (!cssDone && typeof document !== 'undefined') { const s = document.createElement('style'); s.textContent = S8_CSS; document.head.append(s); cssDone = true; }
  const state = hud.state, data = hud.data;
  const rpc = (b: Uint8Array) => { if (client.open) client.rpc(b); };
  const model = new SocialModel(client, () => ({ charId: state.self.charId, name: state.self.name }));
  const offs: (() => void)[] = [];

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
  const crew = new CrewWindow(group), faction = new FactionWindow(group), team = new TeamWindow(group), invites = new InviteBoxes(group);

  // ---- emotes
  const player = new EmotePlayer({ store: store(), str: (id) => data.str(id), avatars: o.avatars, selfId: o.selfId, world: o.world, log: o.log });
  offs.push(() => player.destroy());
  const targetEntity = () => { const t = state.target; return t != null ? state.entities.get(t) ?? null : null; };
  function emote(id: number, paired: boolean) {
    const t = targetEntity();
    if (paired && t?.kind !== 'player') { state.sys('Target a player for that emote.'); state.changed(); return; }
    rpc(S.emoteRecord(id, paired && t ? E.handleOf(t.view, t.spawn) : 0));
  }
  const emoteWin = new EmoteWindow(hud, (id) => data.str(id), emote);

  // ---- the chat: slash commands, ignore list
  const afk = { on: false };
  const cmd: CommandHost = {
    rpc, chat: (t, ch) => hud.send.chat(t, ch), tell: (h, t) => hud.send.tell(h, t),
    sys: (t) => { state.sys(t); state.changed(); }, str: (id) => data.str(id),
    target: () => { const t = targetEntity(); return t ? { view: t.view, spawn: t.spawn, name: t.name, kind: t.kind } : null; },
    targetByName: (name) => { const e = [...state.entities.values()].find((x) => x.name.toLowerCase() === name.toLowerCase()); if (e) hud.send.target(e.view); return !!e; },
    selfName: () => state.self.name || 'You', position: o.position,
    lastTeller: () => [...state.chat].reverse().find((e) => e.line.channel === 'tell' && !e.mine && e.line.from)?.line.from ?? null,
    emote, open: (w) => void openWindow(w), trade: () => startTrade(), afk, jackOut: o.jackOut, logout: o.logout,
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
  async function openWindow(w: 'crew' | 'faction' | 'team' | 'emotes' | 'vendor' | 'compile' | 'trade') {
    if (w === 'crew') await crew.toggle(true);
    else if (w === 'faction') await faction.toggle(true);
    else if (w === 'team') await team.toggle(true);
    else if (w === 'emotes') emoteWin.toggle(true);
    else if (w === 'vendor') await vendor.open();
    else if (w === 'compile') { if (!compile.isOpen) compile.activate(); }
    else if (w === 'trade') startTrade();
  }

  // ---- model → windows and chat
  let notices = model.notices.length;
  let seenRequests = model.emoteRequests.length;
  const sync = () => {
    for (; notices < model.notices.length; notices++) state.sys(model.notices[notices].text, model.notices[notices].at);
    if (model.vendor && !vendor.isOpen) void vendor.open();
    if (!model.vendor && vendor.isOpen) vendor.win!.show(false);
    vendor.render();
    void trade.sync();
    void compile.sync();
    void crew.sync(); void faction.sync(); team.render();
    invites.sync();
    for (; seenRequests < model.emoteRequests.length; seenRequests++) {
      const r = model.emoteRequests[seenRequests];
      const who = [...state.entities.values()].find((e) => E.handleOf(e.view, e.spawn) === r.from)?.name ?? 'Someone';
      void confirmBox(host, 'Emote', `${who} wants to ${(data.str(r.emoteId) ?? 'emote').replace(/^\//, '')} with you.`).then((yes) => rpc(S.emoteAnswerRecord(r.emoteId, r.from, yes)));
    }
    state.changed();
  };
  offs.push(model.on(sync));
  offs.push(hud.core.onChange(() => { vendor.render(); trade.render(); compile.render(); crew.render(); faction.render(); team.render(); }));
  offs.push(hud.onViewChange(() => {
    // The windows were drawn with the CSS view's context: draw them again with the client's art and fonts.
    for (const w of [vendor, trade, compile]) { w.win?.show(false); w.win = null; }
    for (const w of [crew, faction]) { w.win?.show(false); w.create?.show(false); w.win = null; w.create = null; }
    team.win?.show(false); team.win = null;
    sync();
  }));

  // ---- input actions (src/input/actions.ts)
  if (o.input) {
    const inp = o.input;
    offs.push(inp.register('social.trade', () => { startTrade(); }));
    offs.push(inp.register('ui.crew', () => { void crew.toggle(); }));
    offs.push(inp.register('ui.faction', () => { void faction.toggle(); }));
    offs.push(inp.register('ui.teamManage', () => { void team.toggle(); }));
    offs.push(inp.register('ui.emotes', () => emoteWin.toggle()));
    // E / Use: a vendor NPC static near you (the GOB names them …Merchant / …Vendor): 80 c8 <id> 02 00.
    offs.push(inp.register('use', () => { void useVendorNear(); }));
  }
  async function useVendorNear() {
    const f = o.position(), list = o.statics?.();
    if (!f || !list || !data.gob) return false;
    const near = list.filter((s) => Math.hypot(s.pos[0] - f[0], s.pos[2] - f[2]) < 300 && Math.abs(s.pos[1] - f[1]) < 300);
    for (const s of near) {
      const r = await data.gob.record(s.goid);
      if (r && /merchant|vendor/i.test(r.name)) { rpc(useVendorRecord(s.mxoId)); o.log?.(`talk to vendor 0x${s.mxoId.toString(16)} (${r.name})`); return true; }
    }
    return false;
  }

  sync();
  const api = {
    model, vendor, trade, compile, crew, faction, team, invites, emoteWin, player, commands: cmd,
    /** Opens a vendor through the server's static NPC interaction (80 c8 <vendor static id> 02 00). */
    talkToVendor(staticId: number) { rpc(useVendorRecord(staticId)); },
    emote, startTrade, openWindow, useVendorNear,
    /** Every chat channel byte this module sends on (for the e2e). */
    paired: PAIRED_IDS,
    destroy() {
      for (const f of offs) f();
      for (const w of [vendor, trade, compile]) w.win?.show(false);
      for (const w of [crew, faction]) { w.win?.show(false); w.create?.show(false); }
      team.win?.show(false); emoteWin.toggle(false);
      model.destroy();
    },
  };
  (window as any).mxoSocial = api;
  return api;
}

/** CLIENT_OBJECTINTERACTION_STATIC for a vendor NPC: 80 c8 <static id u32> 02 00 (ObjectInteractionHandler HUMAN_NPC). */
export function useVendorRecord(staticId: number): Uint8Array {
  return new Uint8Array([0x80, 0xc8, staticId & 0xff, (staticId >>> 8) & 0xff, (staticId >>> 16) & 0xff, (staticId >>> 24) & 0xff, E.USE_HUMAN_NPC, 0x00]);
}
