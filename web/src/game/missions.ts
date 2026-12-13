/**
 * Mission state (Stage 8 lane B): everything the mission, contact, dialogue and objective windows show, built only
 * from server traffic (src/net/mission.ts) plus the install's sponsors.xml (src/game/contacts.ts). One per
 * ProxyClient (`missionsOf(client)`), so the HUD (which is rebuilt per character and per view) and the e2e read the
 * same model. It also keeps a timeline of every mission step the server sent, which `?e2e=mission` checks.
 *
 *   offers:   80 95 header, 80 96 entries, 80 97 end (per request txn)    info:      80 99 (for the last 80 98)
 *   accept:   80 9c, own-view MissionKey                                   phases:    80 a3 briefing, 80 9e waypoints,
 *   goals:    80 a0 (open / done)                                          dialogue:  80 a1, 81 45 voice, 81 8f prompts
 *   items:    5e with the mission key, 5f, 81 19 loot                      end:       80 a2, then 80 e6 / 80 e5 / 80 e4
 *   level:    own-view level-up update and its 2e line                     teleports: own-view 02 00 01 1c, 81 99
 */
import type { ProxyClient, ProxyEvent } from '../net/client';
import * as M from '../net/mission';
import { exitConfirmRecord } from '../net/session';
import { decodeBackground, marginRecords, MARGIN } from '../net/margin';
import { hexAttrUint, hexAttrText, findViewDeletes } from '../net/attrs';
import { attrPosition } from '../net/views';
import { unhex } from '../net/protocol';
import { parseSponsors, storyContacts, SPONSORS_PATH, type Contact } from './contacts';

type V3 = [number, number, number];

export interface OfferList { txn: number; header: M.ListHeader; entries: M.ListEntry[]; done: boolean; at: number }
export interface ObjectiveRow { goal: number; text: string; state: number; openedAt: number; doneAt?: number; phase: number }
export interface DialogueLine extends M.Dialogue { at: number; phase: number }
export interface MissionLog { at: number; kind: 'accept' | 'briefing' | 'objective' | 'done' | 'dialogue' | 'item' | 'end' | 'abort' | 'teleport' | 'level'; text: string }
export interface MissionNpc {
  view: number; spawn: number; goid: number; name: string; pos: V3 | null;
  /** Its MissionKey (the mission's key; `Give` shows when an item's descriptor matches with 0x80 on the last byte). */
  missionKey: number | null;
  talk: boolean; giver: boolean; taker: boolean; hostile: boolean; usable: boolean; follow: boolean;
  attrs: Record<string, string>;
}
export interface ActiveMission {
  title: string; instance: number; contact: number; nameId: number; portrait: number; org: number; templates: number[];
  acceptedAt: number;
  /** Briefings in order; phase = briefings.length - 1. */
  briefings: (M.Briefing & { at: number })[];
  waypoints: Map<number, M.Waypoint & { at: number }>;
  objectives: Map<number, ObjectiveRow>;
  items: Map<number, M.MissionItem>;
  description?: string;
}
export interface MissionResult extends M.MissionEnd { title: string; at: number; expGain?: number; expTotal?: number; infoTotal?: number; levels: number[] }
export interface Step { at: number; op: string; detail: string }
export interface MissionWorldHooks {
  guide?(): import('./mission-guide').MissionStep | null;
  inFight?(): boolean;
  viewProj(): Float32Array | undefined;
  size(): { w: number; h: number };
  canReach?(from: V3, to: V3): boolean;
}

export type MissionEvent =
  | { t: 'offers'; list: OfferList } | { t: 'info'; info: M.MissionInfo }
  | { t: 'accept'; mission: ActiveMission } | { t: 'briefing'; briefing: M.Briefing } | { t: 'waypoint'; waypoint: M.Waypoint }
  | { t: 'objective'; row: ObjectiveRow } | { t: 'dialogue'; line: DialogueLine } | { t: 'modal'; modal: M.Modal }
  | { t: 'item'; item: M.MissionItem; added: boolean } | { t: 'loot'; loot: M.Loot }
  | { t: 'end'; result: MissionResult } | { t: 'levelUp'; level: M.LevelUp } | { t: 'teleport'; pos: V3; source: 'view' | '8199'; teleport?: M.Teleport }
  | { t: 'npc'; npc: MissionNpc } | { t: 'contacts' } | { t: 'tutorialSkip'; shown: boolean };

const NPC_GOID = 599;
/** Goals that are won by a kill. */
const DEFEAT = /^(kill|defeat|eliminate|destroy|take out)\b/i;
const CONTACT_GOID = 6520;
let txnSeed = 0x200;

export class MissionState {
  /** sponsors.xml, once the install is read. */
  contacts: Contact[] = [];
  /** The chat window's Skip Tutorial button is up: an 81 02 arrived since the last world load (../net/mission.ts SKIP_TUTORIAL). */
  tutorialSkip = false;
  /** The intro-state byte: bit org-1 shows that org's contact (margin 02, then each 80 a2). */
  storyMask: number | null = null;
  /** Neighbourhood contacts whose list the player has had (by using them in the world). */
  met = new Map<number, number>();
  lists = new Map<number, OfferList>();
  lastList: OfferList | null = null;
  info: (M.MissionInfo & { index: number; at: number }) | null = null;
  active: ActiveMission | null = null;
  /** Completion can arrive at the apartment exit, before the trip back down. */
  exitBriefing: M.Briefing | null = null;
  results: MissionResult[] = [];
  dialogue: DialogueLine[] = [];
  modals: M.Modal[] = [];
  loot: (M.Loot & { at: number })[] = [];
  log: MissionLog[] = [];
  steps: Step[] = [];
  npcs = new Map<number, MissionNpc>();
  /**
   * Hostile NPCs created while a mission is active. The server marks nothing on a mission's hostiles (Mob.cs gives
   * them no MissionKey, unlike its talkable NPCs, and 80 a0 names no target), so a Defeat goal's NPC is looked for
   * among these (npcFor). Ambient mobs are in here too.
   */
  hostiles = new Map<number, MissionNpc & { at: number }>();
  teleports: { at: number; pos: V3; source: string }[] = [];
  levels: (M.LevelUp & { at: number })[] = [];
  exp: number | null = null;
  info$: number | null = null;
  /** Hooks from the page (src/game/mission-mount.ts): the camera, for the world markers. */
  world: MissionWorldHooks | null = null;
  /** The mission window's controls while the .uia HUD shows it (src/ui/uia/missions.ts), for the e2e. */
  ui: any = null;
  private pendingInfo: { txn: number; index: number; title?: string } | null = null;
  private listeners = new Set<(e: MissionEvent) => void>();
  private off: () => void;
  private sponsorsLoading = false;

  constructor(readonly client: ProxyClient) {
    // What arrived before this state existed (world setup replays the active mission on login).
    for (const r of client.rpcs) if (r.src === 'self') this.onRpc(r.bytes, r.at);
    for (const v of client.views) if (v.src === 'self') this.onView(v.bytes, v.at);
    for (const c of client.creations) if (c.src === 'self') this.onCreation(c);
    this.off = client.on((e) => this.onEvent(e));
  }

  on(f: (e: MissionEvent) => void) { this.listeners.add(f); return () => this.listeners.delete(f); }
  private emit(e: MissionEvent) { for (const f of this.listeners) try { f(e); } catch (err) { console.warn('[missions]', err); } }
  private step(op: string, detail: string, at = performance.now()) { this.steps.push({ at, op, detail }); if (this.steps.length > 2000) this.steps.splice(0, 500); }
  private note(kind: MissionLog['kind'], text: string, at = performance.now()) { this.log.push({ at, kind, text }); if (this.log.length > 500) this.log.shift(); }
  dispose() { this.off(); this.listeners.clear(); }

  /** Reads sponsors.xml from the install (via the asset store's loose-file read). */
  async loadSponsors(readPath: (p: string) => Promise<Uint8Array>) {
    if (this.sponsorsLoading || this.contacts.length) return;
    this.sponsorsLoading = true;
    try { this.contacts = parseSponsors(new TextDecoder().decode(await readPath(SPONSORS_PATH))); this.emit({ t: 'contacts' }); }
    catch (e) { console.warn('[missions] sponsors.xml:', (e as Error).message); }
    finally { this.sponsorsLoading = false; }
  }
  contact(id: number) { return this.contacts.find((c) => c.id === id); }
  /** The Contacts List: the org contacts the intro mask allows, then the neighbourhood contacts met. */
  contactList(): Contact[] {
    const story = storyContacts(this.contacts, this.storyMask ?? 0x07);
    const met = [...this.met.keys()].map((id) => this.contact(id) ?? { id, org: 0, name: `Contact ${id}`, nameId: 0, portrait: 0 });
    return [...story, ...met];
  }

  // ---------------------------------------------------------------- actions
  private send(b: Uint8Array) { if (this.client.open) this.client.rpc(b); }
  /** Calls an org contact (80 94). Returns the request number the server will answer with. */
  call(org: number): number { const txn = txnSeed++ & 0xffff; this.step('send', `80 94 txn ${txn} org ${org}`); this.send(M.missionListRequest(txn, org)); return txn; }
  /** Asks for a mission's details (80 98); `txn` is the list's. */
  details(txn: number, index: number, difficulty = 1) {
    const l = this.lists.get(txn);
    this.pendingInfo = { txn, index, title: l?.entries.find((e) => e.index === index)?.title };
    this.step('send', `80 98 txn ${txn} index ${index}`);
    this.send(M.missionInfoRequest(txn, index, difficulty));
  }
  accept() { if (!this.info) return false; this.step('send', `80 9b txn ${this.info.txn}`); this.send(M.missionAcceptRequest(this.info.txn)); return true; }
  abort() { this.step('send', '80 a6'); this.send(M.missionAbortRequest()); }
  /** Skip Tutorial's Yes: 80 a6, then the client's own exit to the Loading Area, 80 fc 01 (as retail's client sent them). */
  skipTutorial() {
    this.step('send', '80 a6 skip tutorial, 80 fc 01');
    this.send(M.missionAbortRequest());
    this.send(exitConfirmRecord(1));
  }
  use(view: number, spawn: number, use: number) { this.step('send', `80 c7 view ${view} spawn ${spawn} use ${use.toString(16)}`); this.send(M.useRecord(view, spawn, use)); }
  useStatic(mxoId: number, use = 3) { this.step('send', `80 c8 0x${mxoId.toString(16)} use ${use}`); this.send(M.staticUse(mxoId, use)); }
  answer(message: number, left: boolean) { this.send(M.modalAnswer(message, left)); }
  takeAll() { this.send(M.lootAllRequest()); }

  /** The current phase index (one per briefing). */
  get phase() { return this.active ? Math.max(0, this.active.briefings.length - 1) : 0; }
  openObjectives() { return this.active ? [...this.active.objectives.values()].filter((o) => o.state === M.OBJECTIVE.open) : []; }
  /**
   * The mission NPC a goal names, by the name in its text ("Talk to Leto", "Give the data disk to Neris"). A Defeat
   * goal often names none ("Kill the simulacrum"): then the hostile created since the accept that stands nearest the
   * mission's own NPCs (else its waypoint), within 40 m. That is our guess: the server sends no link (Server proposal).
   */
  npcFor(row: ObjectiveRow): MissionNpc | undefined {
    const named = (n: MissionNpc) => !!n.name && new RegExp(`\\b${n.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(row.text);
    const living = [...this.npcs.values(), ...this.hostiles.values()].sort((a, b) => b.view - a.view);
    const hit = living.find(named);
    if (hit || !DEFEAT.test(row.text) || !this.active) return hit;
    const friends = [...this.npcs.values()].filter((n) => n.pos && !n.usable);
    const anchor: V3 | null = friends.length
      ? ([0, 1, 2].map((i) => friends.reduce((t, n) => t + n.pos![i], 0) / friends.length) as V3)
      : this.active.waypoints.get(0)?.pos ?? null;
    if (!anchor) return undefined;
    const d = (n: MissionNpc) => Math.hypot(n.pos![0] - anchor[0], n.pos![1] - anchor[1], n.pos![2] - anchor[2]);
    const since = this.active.acceptedAt;
    return [...this.hostiles.values()].filter((n) => n.pos && n.at >= since && d(n) < 4000).sort((a, b) => d(a) - d(b))[0];
  }
  /** Uses a mission item may have: Give shows only with an item whose key matches the NPC's MissionKey (MISSIONS.md). */
  actionsFor(n: MissionNpc): M.UseName[] {
    const out: M.UseName[] = [];
    if (n.hostile) return out;
    if (n.talk || n.missionKey) out.push('talk');
    if (n.giver) out.push('get');
    const holds = this.active && [...this.active.items.values()].length > 0;
    if (n.taker || (holds && n.missionKey)) out.push('give');
    return out;
  }

  // ---------------------------------------------------------------- traffic
  private onEvent(e: ProxyEvent) {
    if (e.t === 'rpc' && e.src === 'self') { const r = this.client.rpcs.at(-1)!; this.onRpc(r.bytes, r.at); }
    else if (e.t === 'view' && e.src === 'self') { const v = this.client.views.at(-1)!; this.onView(v.bytes, v.at); }
    else if (e.t === 'creation' && e.src === 'self') this.onCreation(e);
    else if (e.t === 'margin') this.onMargin(e);
  }

  private onMargin(e: Extract<ProxyEvent, { t: 'margin' }>) {
    const bg = marginRecords(e.records).get(MARGIN.background);
    const d = bg ? decodeBackground(bg.bytes) : null;
    if (d) { this.storyMask = d.storyContactMask; this.emit({ t: 'contacts' }); }
  }

  private onCreation(c: Extract<ProxyEvent, { t: 'creation' }>) {
    const a = c.attrs;
    const flag = (n: string) => (hexAttrUint(a[n]) ?? 0) !== 0;
    if (c.goid === CONTACT_GOID) return; // street contacts: their list comes back on use (80 c7 … 02)
    this.noteHostile(c);
    if (c.goid !== NPC_GOID || !('MissionKey' in a || 'TalkActiveTracker' in a || 'GiverActiveTracker' in a)) {
      // Mission objects (computers, safes, boxes …): objects with a MissionKey and a use.
      if (a.MissionKey && c.goid !== NPC_GOID && c.goid !== 12) this.addNpc(c, false, flag);
      return;
    }
    this.addNpc(c, true, flag);
  }
  private noteHostile(c: Extract<ProxyEvent, { t: 'creation' }>) {
    const a = c.attrs;
    const flag = (n: string) => (hexAttrUint(a[n]) ?? 0) !== 0;
    if (!this.active || c.goid !== NPC_GOID || 'MissionKey' in a || !flag('IsEnemy') || flag('DontAttack')) return;
    this.hostiles.set(c.view, {
      view: c.view, spawn: c.spawn, goid: c.goid, name: c.name ?? hexAttrText(a.CharacterName) ?? `goid ${c.goid}`, pos: posOf(a.Position),
      missionKey: null, talk: false, giver: false, taker: false, hostile: true, usable: false, follow: false, attrs: a, at: performance.now(),
    });
  }
  private addNpc(c: Extract<ProxyEvent, { t: 'creation' }>, isNpc: boolean, flag: (n: string) => boolean) {
    const a = c.attrs;
    const key = hexAttrUint(a.MissionKey) ?? null;
    if (!key && !flag('TalkActiveTracker') && !flag('GiverActiveTracker')) return;
    const pos = posOf(a.Position);
    const npc: MissionNpc = {
      view: c.view, spawn: c.spawn, goid: c.goid, name: c.name ?? hexAttrText(a.CharacterName) ?? `goid ${c.goid}`, pos,
      missionKey: key, talk: flag('TalkActiveTracker') || flag('TalkDefaultable'), giver: flag('GiverActiveTracker'), taker: flag('TakerActiveTracker'),
      hostile: flag('IsEnemy') && !flag('DontAttack'), usable: !isNpc, follow: flag('FollowActiveTracker'), attrs: a,
    };
    this.npcs.set(c.view, npc);
    this.step('npc', `${npc.name} view ${npc.view} spawn ${npc.spawn}${npc.giver ? ' giver' : ''}${npc.taker ? ' taker' : ''}${npc.hostile ? ' hostile' : ''}`);
    this.emit({ t: 'npc', npc });
  }

  onView(b: Uint8Array, at: number) {
    const tp = M.findTeleport(b);
    if (tp) { this.teleports.push({ at, pos: tp.pos, source: 'view' }); this.step('teleport', tp.pos.map((v) => v.toFixed(0)).join(', '), at); this.note('teleport', 'Moved by the server.', at); this.emit({ t: 'teleport', pos: tp.pos, source: 'view', teleport: tp }); }
    const key = M.findMissionKey(b);
    if (key) this.step('missionKey', key.cleared ? 'cleared' : `instance ${key.instance}`, at);
    const lv = M.findLevelUp(b);
    if (lv) {
      this.levels.push({ ...lv, at });
      for (const r of this.results) if (at - r.at < 5000) r.levels.push(lv.level);
      this.step('levelUp', `level ${lv.level}`, at);
      this.note('level', `Level ${lv.level}.`, at);
      this.emit({ t: 'levelUp', level: lv });
    }
    // Deleted views: drop mission NPCs that went away (01 00 01 <count u16> <view u16>… on the master view).
    for (const v of findViewDeletes(b)) { this.npcs.delete(v); this.hostiles.delete(v); }
  }

  onRpc(b: Uint8Array, at: number) {
    const op = b[0] >= 0x80 && b.length >= 2 ? (b[0] << 8) | b[1] : b[0];
    switch (op) {
      case 0x8095: {
        const h = M.parseListHeader(b); if (!h) break;
        const list: OfferList = { txn: h.txn, header: h, entries: [], done: false, at };
        this.lists.set(h.txn, list); this.lastList = list;
        if (h.preview === 1 || h.org === 0) this.met.set(h.contact, at);
        this.step('8095', `contact ${h.contact} org ${h.org} count ${h.count}`, at);
        break;
      }
      case 0x8096: { const e = M.parseListEntry(b); const l = e && this.lists.get(e.txn); if (e && l) { l.entries.push(e); this.step('8096', `${e.index} ${e.title}${e.plot ? ' (critical)' : ''}`, at); } break; }
      case 0x8097: { const t = M.parseListEnd(b); const l = t !== null ? this.lists.get(t) : undefined; if (l) { l.done = true; this.step('8097', `txn ${t}`, at); this.emit({ t: 'offers', list: l }); } break; }
      case 0x8099: {
        const i = M.parseMissionInfo(b); if (!i) break;
        const p = this.pendingInfo;
        const title = i.title ?? p?.title ?? null;
        this.info = { ...i, index: p?.index ?? -1, title, at };
        this.step('8099', `${title ?? '?'}: ${i.description.slice(0, 60)}`, at);
        this.emit({ t: 'info', info: i });
        break;
      }
      case 0x809c: {
        const a = M.parseMissionAccept(b); if (!a) break;
        this.exitBriefing = null;
        const same = this.active && this.active.instance === a.instance && this.active.title === a.title;
        this.active = same ? { ...this.active!, ...a } : {
          ...a, acceptedAt: at, briefings: [], waypoints: new Map(), objectives: new Map(), items: new Map(),
          description: this.info?.title === a.title ? this.info.description : undefined,
        };
        if (!same) { this.npcs.clear(); this.hostiles.clear(); this.note('accept', `Accepted ${a.title}.`, at); }
        this.step('809c', `${a.title} instance ${a.instance} templates ${a.templates.join(',')}`, at);
        this.emit({ t: 'accept', mission: this.active });
        break;
      }
      case 0x80a3: {
        const br = M.parseBriefing(b); if (!br) break;
        const m = this.ensureActive(at);
        m.briefings.push({ ...br, at });
        this.note('briefing', br.text, at);
        this.step('80a3', `phase ${m.briefings.length - 1} sector ${br.sector}`, at);
        this.emit({ t: 'briefing', briefing: br });
        break;
      }
      case 0x809e: {
        const w = M.parseWaypoint(b); if (!w) break;
        this.ensureActive(at).waypoints.set(w.index, { ...w, at });
        this.step('809e', `${w.index}: ${w.pos.map((v) => v.toFixed(0)).join(', ')} door 0x${w.door.toString(16)}`, at);
        this.emit({ t: 'waypoint', waypoint: w });
        break;
      }
      case 0x80a0: {
        const o = M.parseObjective(b); if (!o) break;
        const m = this.ensureActive(at);
        const old = m.objectives.get(o.goal);
        // A goal id can come back in a later phase: a new row then.
        const row: ObjectiveRow = old && old.phase === this.phase && !(old.state === M.OBJECTIVE.done && o.state === M.OBJECTIVE.open)
          ? { ...old, text: o.text || old.text, state: o.state, doneAt: o.state === M.OBJECTIVE.done ? at : old.doneAt }
          : { goal: o.goal, text: o.text, state: o.state, openedAt: at, doneAt: o.state === M.OBJECTIVE.done ? at : undefined, phase: this.phase };
        m.objectives.set(o.goal, row);
        if (o.state === M.OBJECTIVE.done) this.note('done', o.text, at); else if (!old || old.state !== o.state) this.note('objective', o.text, at);
        this.step('80a0', `${o.goal} ${o.state === M.OBJECTIVE.done ? 'done' : 'open'} ${o.text}`, at);
        this.emit({ t: 'objective', row });
        break;
      }
      case 0x80a1: {
        const d = M.parseDialogue(b); if (!d) break;
        const line: DialogueLine = { ...d, at, phase: this.phase };
        this.dialogue.push(line); if (this.dialogue.length > 300) this.dialogue.shift();
        this.note('dialogue', `${d.speaker || (d.nameId ? '#' + d.nameId.toString(16) : '')}: ${d.clientString ? '[0x' + d.textId.toString(16) + ']' : d.text}`, at);
        this.step('80a1', `${d.speaker || '0x' + d.nameId.toString(16)}${d.clientString ? ' string 0x' + d.textId.toString(16) : ': ' + d.text.slice(0, 50)}`, at);
        this.emit({ t: 'dialogue', line });
        break;
      }
      case 0x8102: {
        const tv = M.parseToggleView(b); if (!tv) break;
        this.step('8102', `view 0x${tv.view.toString(16)} ${tv.show ? 'on' : 'off'}`, at);
        if (M.togglesSkipTutorial(tv.view) && !this.tutorialSkip) { this.tutorialSkip = true; this.emit({ t: 'tutorialSkip', shown: true }); }
        break;
      }
      // A world load re-creates the chat view, whose setup hides Skip again (0x6206b74b).
      case 0x06: if (this.tutorialSkip) { this.tutorialSkip = false; this.emit({ t: 'tutorialSkip', shown: false }); } break;
      case 0x818f: { const md = M.parseModal(b); if (md) { this.modals.push(md); this.step('818f', `message ${md.message}`, at); this.emit({ t: 'modal', modal: md }); } break; }
      case 0x8199: { const tp = M.parseMissionTeleport(b); if (tp) { this.teleports.push({ at, pos: tp.pos, source: '8199' }); this.step('8199', tp.pos.map((v) => v.toFixed(0)).join(', '), at); this.emit({ t: 'teleport', pos: tp.pos, source: '8199' }); } break; }
      case 0x5e: {
        const it = M.parseMissionItem(b);
        if (it && this.active) { this.active.items.set(it.slot, it); this.note('item', `Item ${it.goid} received.`, at); this.step('5e', `mission item ${it.goid} slot ${it.slot}`, at); this.emit({ t: 'item', item: it, added: true }); }
        break;
      }
      case 0x5f: {
        const slot = b.length >= 3 ? b[1] | (b[2] << 8) : -1;
        const it = this.active?.items.get(slot);
        if (it && this.active) { this.active.items.delete(slot); this.note('item', `Item ${it.goid} handed over.`, at); this.step('5f', `mission item ${it.goid} slot ${slot} removed`, at); this.emit({ t: 'item', item: it, added: false }); }
        break;
      }
      case 0x8119: { const l = M.parseLoot(b); if (l) { this.loot.push({ ...l, at }); this.step('8119', `${l.items.length} items`, at); this.emit({ t: 'loot', loot: l }); } break; }
      case 0x80a2: {
        const e = M.parseMissionEnd(b); if (!e) break;
        const result: MissionResult = { ...e, title: this.active?.title ?? '(mission)', at, levels: [] };
        this.results.push(result);
        if (e.contactMask !== null && e.status === M.END_STATUS.complete) { this.storyMask = e.contactMask; this.emit({ t: 'contacts' }); }
        this.note(e.status === M.END_STATUS.aborted ? 'abort' : 'end', e.status === M.END_STATUS.complete ? `Mission Completed! ${e.info} info, ${e.exp} XP.` : e.status === M.END_STATUS.aborted ? 'Mission aborted.' : 'Mission failed.', at);
        this.step('80a2', `status ${e.status} exp ${e.exp} info ${e.info} ${e.seconds} s`, at);
        const last = this.active?.briefings.at(-1);
        this.exitBriefing = last && e.status === M.END_STATUS.complete &&
          [...this.active!.waypoints.values()].some(w => Math.abs(w.pos[1] - last.areaA[1]) >= 300) ? last : null;
        this.active = null; this.npcs.clear(); this.hostiles.clear();
        this.emit({ t: 'end', result });
        break;
      }
      case 0x80e6: { // exp gain: <gain u32> <type u8>
        if (b.length >= 7) { const gain = new DataView(b.buffer, b.byteOffset).getUint32(2, true); const r = this.results.at(-1); if (r && at - r.at < 5000 && b[6] === 2) r.expGain = gain; this.step('80e6', `+${gain} type ${b[6]}`, at); }
        break;
      }
      case 0x80e5: { if (b.length >= 6) { const v = new DataView(b.buffer, b.byteOffset); const exp = v.getUint32(2, true); this.exp = exp; const r = this.results.at(-1); if (r && at - r.at < 5000) r.expTotal = exp; this.step('80e5', `exp ${exp}`, at); } break; }
      case 0x80e4: { if (b.length >= 6) { const v = new DataView(b.buffer, b.byteOffset); const info = v.getUint32(2, true); this.info$ = info; const r = this.results.at(-1); if (r && at - r.at < 5000) r.infoTotal = info; this.step('80e4', `info ${info}`, at); } break; }
      default: break;
    }
  }

  private ensureActive(at: number): ActiveMission {
    // Objectives and waypoints can arrive on login before any 80 9c (relog restore): keep them under a placeholder.
    this.active ??= { title: '(mission)', instance: 0, contact: 0, nameId: 0, portrait: 0, org: 0, templates: [], acceptedAt: at, briefings: [], waypoints: new Map(), objectives: new Map(), items: new Map() };
    return this.active;
  }

  /** Steps since `t` (performance.now()), for checks. */
  since(t: number, op?: string) { return this.steps.filter((s) => s.at >= t && (!op || s.op === op)); }
}

function posOf(hex: string | undefined): V3 | null {
  const p = hex ? attrPosition(unhex(hex)) : null;
  return p && p.every(Number.isFinite) ? p : null;
}

const states = new WeakMap<ProxyClient, MissionState>();
/** The mission state of a proxy connection (created on first use, kept for the connection's life). */
export function missionsOf(client: ProxyClient): MissionState {
  let s = states.get(client);
  if (!s) { s = new MissionState(client); states.set(client, s); }
  return s;
}
