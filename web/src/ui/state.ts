/**
 * The HUD's model of the game, built only from server traffic the proxy forwards: the margin character data, RPCs
 * (src/net/game.ts) and 03 view lists (creations from the proxy, attribute updates from src/net/attrs.ts).
 */
import { History, type ProxyClient, type ProxyEvent } from '../net/client';
import { CHAT_MODEL_LINES } from './chat-cap';
import { parsePosition, findStateUpdates } from '../net/protocol';
import { decodeMargin, marginRecords, ATTRIBUTE_NAMES, type MarginCharacter, type InventoryEntry, type AbilityEntry } from '../net/margin';
import * as G from '../net/game';
import { parseAbilityMessage, type AbilityMessage } from '../net/ability-message';
import { parseInfoDelta } from '../net/economy';
import { parseBuddy, parsePing } from './social';
import { applyBuddyRecord, applyIgnoreRecord, type Buddy } from './parity/buddy-list';
import { pendingInvites } from './parity/invite-boxes';
import { parseIgnore } from '../net/social';
import { SELF_VIEW_ATTRS, PLAYER_VIEW_ATTRS, NPC_VIEW_ATTRS, findAttributeUpdates, findViewDeletes, attrUint, hexAttrUint, hexAttrText, type AttrValues } from '../net/attrs';

type V3 = [number, number, number];
export type EntityKind = 'player' | 'npc' | 'object';
export interface Entity {
  view: number; spawn: number; goid: number; kind: EntityKind; name: string;
  level?: number; health?: number; maxHealth?: number; isDead?: boolean; pos: V3 | null; seen: number; moved?: number;
  /** The view's ConditionStateFlags (the target window's condition icons, src/ui/uia/conditions.ts). */
  conditions?: number;
  /** Remote player group affiliations (Object12 creation & OtherViewUpdate attributes). */
  crewId?: number; factionId?: number; teamId?: number;
  attrs: Record<string, string>;
}
export interface ChatEntry { at: number; line: G.ChatLine; mine?: boolean }
export interface MissionOffer { org: number; index: number; title: string; contact: number }
export interface Mission {
  txn: number; title: string; description?: string; accepted: boolean;
  objectives: Map<number, { text: string; state: number }>; locations: Map<number, V3>;
}

export const PLAYER_GOID = 12;

/** ConditionStateFlags bit of the PvP flag (hds PvpFlag.Bit; web/src/net/combat.ts Condition.PVP). */
export const PVP_FLAG = 0x01000000;

export class HudState {
  margin: MarginCharacter | null = null;
  marginTypes: { type: number; name: string; bytes: number }[] = [];
  self = { view: 2, name: '', first: '', last: '', charId: 0, level: 0, health: 0, maxHealth: 0, is: 0, isMax: 0, factionId: 0, crewId: 0, teamId: 0, missionKey: 0, isDead: false, pos: null as V3 | null,
    /** The own view's ConditionStateFlags (null until the own view's creation); `pvp` is its bit 0x01000000. */
    conditions: null as number | null, pvp: false };
  exp = 0; info = 0;
  attributes = new Map<number, number>();
  /** Ability bar: slot → ability (margin 06, then 80 b2 / 80 b3). */
  loaded = new Map<number, { id: number; level: number }>();
  known: AbilityEntry[] = [];
  inventory = new Map<number, InventoryEntry>();
  entities = new Map<number, Entity>();
  target: number | null = null;
  /** [s8social] A static NPC you clicked (a vendor: no server view, so not `target`); cleared by any `send.target`. */
  staticTarget: { mxoId: number; name: string; pos: V3 } | null = null;
  /** [s8social] Your ignore list (80 e1 / 80 e3, kept by the social model): lower-case handle → handle. */
  ignored = new Map<string, string>();
  /** The chat lines, newest last, the last CHAT_MODEL_LINES kept (./chat-cap.ts: client.dll's ChatScrollBackLines per pane). */
  chat = new History<ChatEntry>(CHAT_MODEL_LINES);
  casting: { id: number; seconds: number; at: number; interruptedAt?: number; reason?: number } | null = null;
  castInterrupts: { at: number; id: number; reason: number }[] = [];
  cooldowns = new Map<number, { until: number; seconds: number }>();
  refusals: { at: number; ability: number; error: number; isDeficit: number }[] = [];
  abilityMessages: { at: number; msg: AbilityMessage }[] = [];
  infoDeltas: { at: number; delta: number; reason: number }[] = [];
  expGains: { at: number; gain: number; type: number }[] = [];
  offers = new Map<number, { txn: number; contact: number; nameId: number; list: MissionOffer[]; done: boolean }>();
  mission: Mission | null = null;
  missionInfo: { txn: number; index: number; org: number; description: string } | null = null;
  team: { teamId: number; name: string; leader: number; members: Map<number, string> } | null = null;
  invites: { inviter: string; team: string; at: number }[] = [];
  crew: { crewId: number; name: string; members: { charId: number; handle: string; online: boolean }[] } | null = null;
  serverPos: { pos: V3; at: number } | null = null;
  /** Buddy list (80 d7 / 80 de / 80 df / 80 db): handle → online, and client.dll's status (./parity/buddy-list.ts). */
  buddies = new Map<string, Buddy>();
  /** [parity] Tells sent and not yet answered (2c), by their counter: their line is drawn with the answer. */
  pendingTells = new Map<number, { handle: string; text: string }>();
  /** [parity] Stock client strings for the buddy / ignore lines (set by the HUD core once the install is read). */
  strings?: (id: number) => string | undefined;
  /** Round trips of the 81 4d echo: token → when it was sent; the last measured latency in ms. */
  pings = new Map<number, number>();
  latency: { ms: number; at: number } | null = null;
  /** Counters for evidence: what the HUD decoded. */
  stats = { rpcs: 0, decoded: 0, views: 0, selfUpdates: 0, otherUpdates: 0, deletes: 0, unknownOps: new Map<number, number>() };
  version = 0;
  /** [s8social] Chat lines pass every filter to be kept (the ignore list: the server leaves ignoring to the client). */
  chatFilters: ((l: G.ChatLine) => boolean)[] = [];
  /** [parity] The stock ReleaseTimer.uia is up on death (src/ui/parity/release-timer.ts): no plain Respawn button. */
  stockRelease = false;
  /** [parity] /autoignore, set by the social layer: whether a request of this kind is declined without asking. */
  autoDecline?: (kind: 'joinmission') => boolean;
  /** [parity] True once the social layer asks team invitations in the stock MessageBox (../parity/invite-boxes.ts). */
  stockInviteBoxes = false;
  /** [s8social] True once SocialModel is mounted and owns group refusal notices/dialogs (6f). */
  socialHandlesGroupReplies = false;
  private listeners = new Set<() => void>();
  private pvpListeners = new Set<(on: boolean) => void>();
  private pendingInfo: { txn: number; index: number; org: number } | null = null;

  constructor(readonly client: ProxyClient) {
    // anything that arrived before the HUD was mounted
    for (const c of client.creations) this.onCreation(c);
    for (const r of client.rpcs) if (r.src === 'self') this.onRpc(r.bytes, r.at);
    client.on((e) => this.onEvent(e));
  }

  on(f: () => void) { this.listeners.add(f); return () => this.listeners.delete(f); }
  changed() { this.version++; for (const f of this.listeners) f(); }
  /** The own PvP flag changed after world entry (client.dll 0x625fdca0 prints a line for each change). */
  onPvpFlag(f: (on: boolean) => void) { this.pvpListeners.add(f); return () => this.pvpListeners.delete(f); }

  /**
   * The own view's ConditionStateFlags. The own view's creation sets the baseline silently (a new world, a respawn);
   * a later update that flips bit 0x01000000 (PvpFlag.Bit) is a change the stock client announces.
   */
  private setConditions(flags: number, announce: boolean) {
    const s = this.self, pvp = (flags & PVP_FLAG) !== 0, was = s.conditions === null ? null : s.pvp;
    s.conditions = flags; s.pvp = pvp;
    if (announce && was !== null && was !== pvp) for (const f of this.pvpListeners) f(pvp);
  }

  private onEvent(e: ProxyEvent) {
    if (e.t === 'margin') this.onMargin(e as any);
    else if (e.t === 'creation') this.onCreation(e);
    else if (e.t === 'rpc' && e.src === 'self') { const r = this.client.rpcs.at(-1)!; this.onRpc(r.bytes, r.at); }
    else if (e.t === 'view' && e.src === 'self') {
      const view = this.client.views.at(-1)!;
      // Play already applied this list (and called changed() where values moved). A stale or incomplete parse is unmarked.
      if (view.parsed) return;
      this.onView(view.bytes);
    }
    else return;
    this.changed();
  }

  onMargin(e: { charId: number; records?: { type: number; name: string; hex: string }[] }) {
    const recs = marginRecords(e.records);
    this.marginTypes = [...recs.values()].map((r) => ({ type: r.type, name: r.name, bytes: r.bytes.length }));
    this.margin = decodeMargin(recs);
    this.self.charId = e.charId;
    this.loaded.clear();
    for (const a of this.margin.loaded) this.loaded.set(a.slot, { id: a.id, level: a.level });
    this.known = this.margin.known;
    this.inventory.clear();
    for (const i of this.margin.inventory) this.inventory.set(i.slot, i);
    if (this.margin.background) { this.exp = this.margin.background.exp; this.info = this.margin.background.cash; }
  }

  onCreation(e: Extract<ProxyEvent, { t: 'creation' }>) {
    if (e.src !== 'self') return;
    const a = e.attrs;
    if (e.view === 2) {
      const s = this.self;
      s.name = hexAttrText(a.CharacterName) ?? s.name;
      s.first = hexAttrText(a.RealFirstName) ?? s.first;
      s.last = hexAttrText(a.RealLastName) ?? s.last;
      s.level = hexAttrUint(a.Level) ?? s.level;
      s.health = hexAttrUint(a.Health) ?? s.health;
      s.maxHealth = hexAttrUint(a.MaxHealth) ?? s.maxHealth;
      s.is = hexAttrUint(a.InnerStrengthAvailable) ?? s.is;
      s.isMax = hexAttrUint(a.InnerStrengthMax) ?? s.isMax;
      s.factionId = hexAttrUint(a.FactionID) ?? s.factionId;
      s.crewId = hexAttrUint(a.CrewID) ?? s.crewId;
      s.charId = hexAttrUint(a.CharacterID) ?? s.charId;
      s.pos = parsePosition(a.Position) ?? s.pos;
      this.setConditions(hexAttrUint(a.ConditionStateFlags) ?? 0, false);
      return;
    }
    const kind: EntityKind = e.goid === PLAYER_GOID ? 'player' : (a.Health !== undefined || a.NPCRank !== undefined || a.IsEnemy !== undefined) ? 'npc' : 'object';
    this.entities.set(e.view, {
      view: e.view, spawn: e.spawn, goid: e.goid, kind, name: e.name ?? hexAttrText(a.CharacterName) ?? `goid ${e.goid}`,
      level: hexAttrUint(a.Level), health: hexAttrUint(a.Health), maxHealth: hexAttrUint(a.MaxHealth), isDead: hexAttrUint(a.IsDead) === 1,
      conditions: hexAttrUint(a.ConditionStateFlags),
      crewId: hexAttrUint(a.CrewID), factionId: hexAttrUint(a.FactionID), teamId: hexAttrUint(a.MissionTeamID),
      pos: parsePosition(a.Position), seen: performance.now(), attrs: a,
    });
  }

  /**
   * [items] Own-view vitals from an update the world's view parser decoded (src/net/views.ts). The pattern search in
   * onView only finds attribute-only updates (part mask 02); a jump reply carries state and attributes (mask 03), so
   * a Hyper Jump's Inner Strength debit (100 → 80) reaches the HUD only this way.
   */
  onSelfAttrs(attrs: Record<string, Uint8Array | undefined>) {
    const s = this.self;
    const before = [s.health, s.maxHealth, s.is, s.isMax, s.level, s.teamId, s.missionKey, s.crewId, s.factionId, s.isDead].join();
    const n = (k: string, max: number) => { const v = attrUint(attrs[k]); return v !== undefined && v <= max ? v : undefined; };
    const id = (k: string) => attrUint(attrs[k]);
    s.is = n('InnerStrengthAvailable', 65000) ?? s.is;
    s.isMax = n('InnerStrengthMax', 65000) ?? s.isMax;
    const health = n('Health', 65000);
    if (health !== undefined) s.health = health;
    s.maxHealth = n('MaxHealth', 65000) || s.maxHealth;
    s.level = n('Level', 255) ?? s.level;
    s.teamId = id('MissionTeamID') ?? s.teamId;
    s.missionKey = id('MissionKey') ?? s.missionKey;
    s.crewId = id('CrewID') ?? s.crewId;
    s.factionId = id('FactionID') ?? s.factionId;
    const dead = id('IsDead');
    if (dead !== undefined) s.isDead = dead === 1;
    else if (health !== undefined && s.health > 0) s.isDead = false; // the respawn heal sets Health without IsDead
    const flags = id('ConditionStateFlags'), pvpBefore = s.pvp, condBefore = s.conditions;
    if (flags !== undefined) this.setConditions(flags, true);
    const after = [s.health, s.maxHealth, s.is, s.isMax, s.level, s.teamId, s.missionKey, s.crewId, s.factionId, s.isDead].join();
    if (after !== before || s.pvp !== pvpBefore || s.conditions !== condBefore) this.changed();
  }

  /**
   * [parity] Non-self entity vitals / death from the full view parser (src/net/views.ts). `SendNpcDies` sends part
   * mask 07 (flags + movement + attributes), which onView's attribute-only (04) scan does not match; feeding the
   * decoded IsDead / Health / ConditionStateFlags updates here keeps Target.uia and corpse right-click Search in sync.
   */
  onEntityAttrs(view: number, attrs?: Record<string, Uint8Array | undefined>, dead?: boolean, pos?: V3) {
    const en = this.entities.get(view);
    if (!en) return;
    const posKey = (p: V3 | null | undefined) => p ? `${p[0]},${p[1]},${p[2]}` : '';
    const before = [en.health, en.maxHealth, en.isDead, en.conditions, en.level, en.crewId, en.factionId, en.teamId, posKey(en.pos)].join();
    if (attrs) {
      const n = (k: string, max: number) => { const v = attrUint(attrs[k]); return v !== undefined && v <= max ? v : undefined; };
      const id = (k: string) => attrUint(attrs[k]);
      en.health = n('Health', 65000) ?? en.health;
      en.maxHealth = n('MaxHealth', 65000) || en.maxHealth;
      const lvl = id('Level');
      if (lvl !== undefined && lvl <= 255) en.level = lvl;
      const d = id('IsDead');
      if (d !== undefined) en.isDead = d === 1;
      const flags = id('ConditionStateFlags');
      if (flags !== undefined) en.conditions = flags;
      const crew = id('CrewID'); if (crew !== undefined) en.crewId = crew;
      const faction = id('FactionID'); if (faction !== undefined) en.factionId = faction;
      const team = id('MissionTeamID'); if (team !== undefined) en.teamId = team;
    }
    if (dead !== undefined) {
      en.isDead = dead;
      if (dead) en.health = 0;
    }
    if (pos) { en.pos = pos; en.moved = performance.now(); }
    const after = [en.health, en.maxHealth, en.isDead, en.conditions, en.level, en.crewId, en.factionId, en.teamId, posKey(en.pos)].join();
    if (after !== before) this.changed();
  }

  /** Parsed delete entries (view list part 01). View 2 is the own view and is never dropped here. */
  onParsedDeletes(views: number[]) {
    let any = false;
    for (const view of views) {
      if (view === 2 || !this.entities.has(view)) continue;
      this.entities.delete(view);
      this.stats.deletes++;
      if (this.target === view) this.target = null;
      any = true;
    }
    if (any) this.changed();
  }

  onView(section: Uint8Array) {
    this.stats.views++;
    const okVitals = (v: AttrValues) => {
      const h = attrUint(v.get('Health')), m = attrUint(v.get('MaxHealth')), lvl = attrUint(v.get('Level'));
      return (h === undefined || h <= 65000) && (m === undefined || m > 0) && (lvl === undefined || lvl <= 255);
    };
    for (const u of findAttributeUpdates(section, 2, 0x02, SELF_VIEW_ATTRS, okVitals)) {
      this.stats.selfUpdates++;
      const s = this.self, v = u.values;
      s.health = attrUint(v.get('Health')) ?? s.health;
      s.maxHealth = attrUint(v.get('MaxHealth')) ?? s.maxHealth;
      s.is = attrUint(v.get('InnerStrengthAvailable')) ?? s.is;
      s.isMax = attrUint(v.get('InnerStrengthMax')) ?? s.isMax;
      s.level = attrUint(v.get('Level')) ?? s.level;
      s.teamId = attrUint(v.get('MissionTeamID')) ?? s.teamId;
      s.missionKey = attrUint(v.get('MissionKey')) ?? s.missionKey;
      s.crewId = attrUint(v.get('CrewID')) ?? s.crewId;
      s.factionId = attrUint(v.get('FactionID')) ?? s.factionId;
      const dead = attrUint(v.get('IsDead'));
      if (dead !== undefined) s.isDead = dead === 1;
      else if (v.has('Health') && s.health > 0) s.isDead = false; // the respawn heal sets Health without IsDead
    }
    for (const [view, en] of this.entities) {
      const ups = en.kind === 'npc' ? findAttributeUpdates(section, view, 0x04, NPC_VIEW_ATTRS, okVitals)
        : en.kind === 'player' ? findAttributeUpdates(section, view, 0x02, PLAYER_VIEW_ATTRS, okVitals) : [];
      for (const u of ups) {
        this.stats.otherUpdates++;
        en.health = attrUint(u.values.get('Health')) ?? en.health;
        en.maxHealth = attrUint(u.values.get('MaxHealth')) ?? en.maxHealth;
        en.level = attrUint(u.values.get('Level')) ?? en.level;
        const dead = attrUint(u.values.get('IsDead'));
        if (dead !== undefined) en.isDead = dead === 1;
        en.conditions = attrUint(u.values.get('ConditionStateFlags')) ?? en.conditions;
        en.crewId = attrUint(u.values.get('CrewID')) ?? en.crewId;
        en.factionId = attrUint(u.values.get('FactionID')) ?? en.factionId;
        en.teamId = attrUint(u.values.get('MissionTeamID')) ?? en.teamId;
      }
      const moves = findStateUpdates(section, view);
      const last = moves[moves.length - 1];
      if (last?.pos) { en.pos = last.pos; en.moved = performance.now(); }
    }
    for (const view of findViewDeletes(section)) {
      if (view === 2 || !this.entities.has(view)) continue;
      this.entities.delete(view);
      this.stats.deletes++;
      if (this.target === view) this.target = null;
    }
  }

  onRpc(b: Uint8Array, at: number) {
    this.stats.rpcs++;
    const op = G.opcodeOf(b);
    let ok = true;
    switch (op) {
      case 0x2e: { const l = G.parseChatLine(b); if (l) { if (!this.chatFilters.some((f) => !f(l))) this.chat.push({ at, line: l }); } else ok = false; break; }
      case 0x2c: {
        // [parity] your tell's line comes with its answer, as client.dll draws it (G.tellFailureText)
        const r = G.parseTellResult(b);
        if (!r) { ok = false; break; }
        const t = this.pendingTells.get(r.counter);
        if (!t) break;
        this.pendingTells.delete(r.counter);
        if (G.tellDelivered(r.status)) this.chat.push({ at, mine: true, line: { kind: 'player', type: G.CHANNEL.tell, channel: 'tell', charId: 0, from: `to ${t.handle}`, to: t.handle, text: t.text } });
        else this.sys(G.tellFailureText(t.handle, this.strings), at);
        break;
      }
      case 0x80e5: { const x = G.parseExp(b); if (x) this.exp = x.exp; break; }
      case 0x80e6: { const x = G.parseExpGain(b); if (x) this.expGains.push({ at, gain: x.gain, type: x.type }); else ok = false; break; }
      case 0x80e4: { const x = G.parseInfo(b); if (x) this.info = x.info; break; }
      case 0x80e7: {
        const d = parseInfoDelta(b);
        if (d) { this.info = Math.max(0, this.info + d.delta); this.infoDeltas.push({ at, delta: d.delta, reason: d.reason }); }
        else if (b.length >= 10) this.info = Math.max(0, this.info + Number(new DataView(b.buffer, b.byteOffset).getBigInt64(2, true)));
        else ok = false;
        break;
      }
      case 0x80b2: {
        for (const r of G.parseAbilityLoad(b) ?? []) {
          if (r.slot === G.HIDDEN_SLOT) { if (ATTRIBUTE_NAMES[r.id]) this.attributes.set(r.id, r.level); }
          else this.loaded.set(r.slot, { id: r.id, level: r.level });
        }
        break;
      }
      case 0x80b3: { for (const id of G.parseAbilityUnload(b) ?? []) for (const [slot, a] of this.loaded) if (a.id === id) this.loaded.delete(slot); break; }
      case 0x80ac: { const c = G.parseCastBar(b); if (c) this.casting = { ...c, at }; break; }
      case 0x80ad: {
        const x = G.parseCastInterrupt(b);
        if (x) {
          this.castInterrupts.push({ at, id: x.id, reason: x.reason });
          this.casting = this.casting ? { ...this.casting, interruptedAt: at, reason: x.reason } : { id: x.id, seconds: 0, at, interruptedAt: at, reason: x.reason };
        }
        break;
      }
      case 0x80bd: { const c = G.parseCooldown(b); if (c) { if (c.start) this.cooldowns.set(c.id, { until: at + c.seconds * 1000, seconds: c.seconds }); else this.cooldowns.delete(c.id); } break; }
      case 0x80ba: { const r = G.parseRefusal(b); if (r) this.refusals.push({ at, ability: r.ability, error: r.error, isDeficit: r.isDeficit }); break; }
      case 0x8167: { const m = parseAbilityMessage(b); if (m) this.abilityMessages.push({ at, msg: m }); else ok = false; break; }
      // Central storage adds (5e slot 00000000 value 00) and removes (5f slot 00) aren't bag items (src/ui/items).
      case 0x5e: { const i = G.parseItemAdd(b); if (i && i.goid) this.inventory.set(i.slot, { slot: i.slot, goid: i.goid, count: i.count, purity: 0 }); break; }
      case 0x5f: { const s = G.parseItemRemove(b); if (s !== null && b[3] !== 0) this.inventory.delete(s); break; }
      case 0x65: {
        const m = G.parseItemMove(b);
        if (m) { const a = this.inventory.get(m.from), c = this.inventory.get(m.to); this.inventory.delete(m.from); this.inventory.delete(m.to);
          if (a) this.inventory.set(m.to, { ...a, slot: m.to }); if (c) this.inventory.set(m.from, { ...c, slot: m.from }); }
        break;
      }
      case 0x69: { const s = G.parseStackCount(b); const it = s && this.inventory.get(s.slot); if (s && it) it.count = s.count; break; }
      case 0x8095: { const l = G.parseMissionList(b); if (l) this.offers.set(l.txn, { txn: l.txn, contact: l.contact, nameId: l.nameId, list: [], done: false }); break; }
      case 0x8096: { const n = G.parseMissionName(b); const o = n && this.offers.get(n.txn); if (n && o) o.list.push({ org: n.org, index: n.index, title: n.title, contact: n.contact }); break; }
      case 0x8097: { const t = G.parseMissionListEnd(b); const o = t !== null ? this.offers.get(t) : undefined; if (o) o.done = true; break; }
      case 0x8099: { const i = G.parseMissionInfo(b); if (i && this.pendingInfo) this.missionInfo = { ...this.pendingInfo, description: i.description }; break; }
      case 0x809c: {
        const n = G.parseMissionSetName(b);
        if (n) this.mission = { txn: this.pendingInfo?.txn ?? 0, title: n.title, accepted: true, description: this.missionInfo?.description, objectives: this.mission?.objectives ?? new Map(), locations: this.mission?.locations ?? new Map() };
        break;
      }
      case 0x80a0: { const o = G.parseObjective(b); if (o) { this.mission ??= { txn: 0, title: '(mission)', accepted: true, objectives: new Map(), locations: new Map() }; this.mission.objectives.set(o.id, { text: o.text, state: o.state }); } break; }
      case 0x809e: { const l = G.parseMissionLocation(b); if (l) { this.mission ??= { txn: 0, title: '(mission)', accepted: true, objectives: new Map(), locations: new Map() }; this.mission.locations.set(l.index, l.pos); } break; }
      case 0x808d: {
        const t = G.parseTeamCreate(b);
        if (t && t.teamId) this.team = { teamId: t.teamId, name: t.name, leader: this.self.charId, members: this.team?.members ?? new Map([[this.self.charId, this.self.name]]) };
        else if (t) this.sys('Team invite failed (no such player online).', at);
        break;
      }
      case 0x808f: {
        const i = G.parseTeamInvite(b);
        if (!i) break;
        // [parity] /autoignore joinmission (client.dll 0x621c2fe2): declined at once, nothing shown
        if (this.autoDecline?.('joinmission')) { this.client.rpc(G.inviteAnswerRecord(i.inviter, false)); break; }
        this.invites.push({ ...i, at });
        // [parity] with the social layer the invitation is asked in the stock box (no chat line, no chat popup)
        if (!this.stockInviteBoxes) this.sys(`${i.inviter} invites you to join a team.`, at);
        break;
      }
      case 0x808e: { const j = G.parseTeamJoined(b); if (j) this.team = { teamId: j.teamId, name: j.name, leader: j.leader, members: new Map(j.members.map((m) => [m.charId, m.handle])) }; break; }
      case 0x70: { const j = G.parseGroupJoin(b); if (j && j.type === 3) { this.team ??= { teamId: this.self.teamId, name: '', leader: this.self.charId, members: new Map([[this.self.charId, this.self.name]]) }; this.team.members.set(j.charId, j.handle); this.sys(`${j.handle} joined your team.`, at); } break; }
      case 0x72: {
        const l = G.parseGroupLeave(b);
        if (!l || l.charId === 0) break; // 0 = ReleaseTeamRosterInput / ReleaseCrewRosterInput
        if (l.type === 3 && this.team) {
          const h = this.team.members.get(l.charId);
          this.team.members.delete(l.charId);
          if (l.charId === this.self.charId) { this.team = null; this.self.teamId = 0; this.sys('You have been booted from your team.', at); }
          else this.sys(`${h ?? 'A member'} left the team.`, at);
        } else if (l.type === 2 && l.charId === this.self.charId) {
          this.crew = null; this.self.crewId = 0; this.self.factionId = 0;
        }
        break;
      }
      case 0x75: {
        if (b.length >= 6 && b[1] === 3 && this.team) {
          this.team.leader = new DataView(b.buffer, b.byteOffset).getUint32(2, true);
        }
        break;
      }
      case 0x77: {
        if (b.length >= 2) {
          if (b[1] === 3) { this.team = null; this.self.teamId = 0; }
          else if (b[1] === 2) { this.crew = null; this.self.crewId = 0; this.self.factionId = 0; }
          else if (b[1] === 1) { this.self.factionId = 0; }
        }
        break;
      }
      case 0x6f: {
        // [parity] #34 the answer for a handle ends its pending invitation (client.dll 0x621c17c0 -> 0x621c1950)
        if (b.length >= 10) { const h = G.readSized(b, new DataView(b.buffer, b.byteOffset).getUint16(2, true)); if (h) pendingInvites.clear(b[1], h.text); }
        if (!this.socialHandlesGroupReplies) {
          const h = G.readSized(b, 8);
          this.sys(`${h?.text ?? 'The player'} declined your invitation.`, at);
        }
        break;
      }
      case 0x8086: { const c = G.parseCrew(b); if (c) this.crew = c; break; }
      case 0x8154: { const p = G.parseWhereAmI(b); if (p) this.serverPos = { pos: p, at }; break; }
      case 0x80d7: case 0x80de: case 0x80df: case 0x80db: {
        // [parity] client.dll's friend results and presence lines (./parity/buddy-list.ts)
        const e = parseBuddy(b);
        if (!e) { ok = false; break; }
        const isIgnored = (h: string) => this.ignored.has(h.toLowerCase());
        for (const text of applyBuddyRecord(this.buddies, e, isIgnored, this.strings)) this.sys(text, at);
        break;
      }
      case 0x80e1: case 0x80e3: {
        // [parity] the ignore results' lines (0x62255bb0 / 0x6225aac4); the social model keeps its own copy of the set
        const i = parseIgnore(b);
        if (!i) { ok = false; break; }
        for (const text of applyIgnoreRecord(this.ignored, this.buddies, { add: i.add, handle: i.handle, code: i.status }, this.strings)) this.sys(text, at);
        break;
      }
      case 0x814d: {
        const t = parsePing(b);
        const sent = t !== null ? this.pings.get(t) : undefined;
        if (sent === undefined) { ok = false; break; }
        this.pings.delete(t!);
        this.latency = { ms: at - sent, at };
        break;
      }
      default: ok = false;
    }
    if (ok) this.stats.decoded++;
    else this.stats.unknownOps.set(op, (this.stats.unknownOps.get(op) ?? 0) + 1);
  }

  sys(text: string, at = performance.now(), channel = 'system') { this.chat.push({ at, line: { kind: 'system', type: 7, channel, charId: 0, from: null, text } }); }

  /** Outgoing actions remember what they asked for, so the replies can be matched. */
  noteMissionInfo(txn: number, index: number, org: number) { this.pendingInfo = { txn, index, org }; }
}
