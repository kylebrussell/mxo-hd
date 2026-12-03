/**
 * Stage 8 lane C model: vendors, money, secure trade, crafting, crews, factions, team roles, the ignore list, chat
 * rooms and paired emotes, built only from the server's RPCs (src/net/economy.ts, src/net/social.ts). The HUD's
 * HudState (src/ui/state.ts) keeps what it already had: inventory, information (money), the team and chat lines.
 */
import type { ProxyClient, ProxyEvent } from '../../net/client';
import * as G from '../../net/game';
import * as E from '../../net/economy';
import * as S from '../../net/social';
import { parseDuel, type DuelEvent } from '../../net/duel';
import * as C from '../../net/compile';
import { parseStorageAdd, parseItemRemoved } from '../../net/items';
import { AutoIgnore } from '../parity/autoignore';

export interface MoneyChange { at: number; delta: number; reason: number; total?: number }
export interface TradeSide { info: number; items: { slot: number; goid: number; descriptor: number; quantity: number }[]; accepted: boolean }
export interface Trade {
  partner: string;
  /** The partner's view (as targeted) when we started it. */
  partnerView?: number;
  mine: TradeSide;
  theirs: TradeSide;
  status: 'open' | 'complete' | 'cancelled' | 'aborted';
  result?: { given: number; received: number; infoChange: number };
  log: string[];
}
export interface Invite { kind: 'crew' | 'faction'; inviter: string; group: string; org?: number; at: number }

export class SocialModel {
  vendor: { items: number[]; pos: [number, number, number]; openedAt: number } | null = null;
  /** The last sale the vendor can buy back (81 12 with appraise 0), cleared by a buy back (81 0f final byte 1). */
  lastSale: { goid: number; descriptor: number; price: number } | null = null;
  /** Appraisal quotes by goid (81 12 appraise 1). */
  quotes = new Map<number, number>();
  vendorLog: { at: number; kind: 'buy' | 'sell' | 'appraise' | 'buyback' | 'refused'; goid: number; price: number }[] = [];
  money: MoneyChange[] = [];
  trade: Trade | null = null;
  /** The last finished trade, for the e2e and the summary line. */
  lastTrade: Trade | null = null;
  compile: { open: boolean; toolSlot: number | null; record?: number } = { open: false, toolSlot: null };
  compileResults: { at: number; result: number; slot: number; item: number }[] = [];
  /** The code archive's codes (../../net/compile.ts archiveCode), by slot: margin 07 at login, then 5e / 5f / 69 00. */
  archive = new Map<number, C.ArchiveCode>();
  private archiveSeed: unknown = null;
  /** The Compile window's answers (61 <ResultCode>). */
  compileDone: { at: number; result: number }[] = [];
  learned: { goid: number; complexity: number }[] = [];
  crew: S.CrewInfo | null = null;
  faction: { factionId: number; name: string; alignment: number; master: number; money: number; crews: Extract<S.FactionRecord, { mode: 2 }>['crews'] } | null = null;
  /** Faction id → name cache populated from 7c mode 1 and 80 f5 replies (live nameplate tags). */
  factionNames = new Map<number, string>();
  invites: Invite[] = [];
  /** [parity] /autoignore (../parity/autoignore.ts): requests of an ignored kind are answered "no" without asking. */
  autoIgnore = new AutoIgnore();
  /** [parity] Requests /autoignore answered, for tests. */
  autoDeclined: { kind: string; from: string | number; at: number }[] = [];
  /** The team leader (75 03 moves it; the Stage 5 state keeps the members). */
  teamLeader: number | null = null;
  lootMode: number | null = null;
  /** Your ignore list: lower-case handle → handle (80 e1 / 80 e3 and the stored list at login). */
  ignored = new Map<string, string>();
  rooms = new Map<string, { joined: boolean; topic?: string; occupants?: number }>();
  roomFinds: { name: string; topic: string; occupants: number }[] = [];
  who: S.WhoPlayer[] = [];
  /** [parity] Each /who answer (81 53), for the mount to print as client.dll does (../parity/who-lines.ts). */
  whoResults: { at: number; players: S.WhoPlayer[]; tooMany: boolean }[] = [];
  emoteRequests: { emoteId: number; from: number; at: number }[] = [];
  emoteAnswers: { result: number; emoteId: number; at: number }[] = [];
  /** Duel records (51 … 57, and the 81 9d result and kill notices), in order: the mount prints and answers them. */
  duels: { at: number; e: DuelEvent }[] = [];
  /** The duel opponent's handle (55 sets it, 56 clears it). */
  duelOpponent: number | null = null;
  /** Group replies and refusals worth a chat line: the mount turns these into system lines. */
  notices: { at: number; text: string }[] = [];
  /** Stock OK refusal dialogs (MessageBox.uia) queued for 6f, 80 85, 80 81, 74 and 7b failures. */
  dialogs: { at: number; kind: 'crew' | 'faction' | 'team'; title: string; text: string; status: number }[] = [];
  /** [parity] Crew member online/offline transitions (RPC 0x76, client.dll 0x621c09f0 -> 0x621a9d10), gated by crewNotices. */
  crewStatuses: { at: number; handle: string; online: boolean }[] = [];
  /** What the model decoded, for evidence. */
  stats = { rpcs: 0, decoded: 0 };
  version = 0;
  private listeners = new Set<() => void>();
  private off: () => void;

  constructor(
    readonly client: ProxyClient,
    private self: () => { charId: number; name: string },
    private str?: (id: number) => string | undefined,
  ) {
    for (const r of client.rpcs) if (r.src === 'self') this.onRpc(r.bytes, r.at);
    this.off = client.on((e: ProxyEvent) => {
      if (e.t !== 'rpc' || e.src !== 'self') return;
      const r = client.rpcs[client.rpcs.length - 1];
      if (this.onRpc(r.bytes, r.at)) this.changed();
    });
  }
  destroy() { this.off(); this.listeners.clear(); }
  on(f: () => void) { this.listeners.add(f); return () => this.listeners.delete(f); }
  changed() { this.version++; for (const f of this.listeners) f(); }
  note(text: string, at = performance.now()) { this.notices.push({ at, text }); }
  refusal(kind: 'crew' | 'faction' | 'team', title: string, text: string, status: number, at = performance.now()) {
    this.notices.push({ at, text });
    this.dialogs.push({ at, kind, title, text, status });
  }
  /**
   * Matches client.dll's local Leave sender (71 02 / 71 01): clears the local group immediately before waiting on the
   * server (the server sends no 72 02 / 77 02 back to a crew leaver, only SetOwnGroupIds(0, 0); on refusal the server
   * restores the committed roster via 80 86 / 7c).
   */
  localLeave(type: S.GroupType, at = performance.now()) {
    if (type === S.GROUP.crew) {
      const hadCrew = !!this.crew, hadFaction = !!this.faction;
      this.crew = null;
      this.faction = null;
      if (hadCrew) this.note(S.socialText(S.SOCIAL_STR.crewCleared, this.str), at);
      if (hadFaction) this.note(S.socialText(S.SOCIAL_STR.factionCleared, this.str), at);
      this.changed();
    } else if (type === S.GROUP.faction && this.faction) {
      this.faction = null;
      this.changed();
    }
  }

  /** Seeds the archive from a margin's archive list once per margin (a new login); later records keep it current. */
  syncArchive(margin: object | null | undefined, known: readonly { slot: number; descriptor: number }[]) {
    if (!margin || margin === this.archiveSeed) return;
    this.archiveSeed = margin;
    this.archive.clear();
    for (const k of known) { const c = C.archiveCode(k.slot, k.descriptor); if (c) this.archive.set(c.slot, c); }
  }

  /** Returns true when the record was one of ours. */
  onRpc(b: Uint8Array, at: number): boolean {
    const op = G.opcodeOf(b);
    this.stats.rpcs++;
    const hit = this.decode(op, b, at);
    if (hit) this.stats.decoded++;
    return hit;
  }

  private decode(op: number, b: Uint8Array, at: number): boolean {
    if ((op >= 0x51 && op <= 0x57) || op === 0x819d) {
      const e = parseDuel(b); if (!e) return false;
      if (e.kind === 'begin') this.duelOpponent = e.opponent;
      if (e.kind === 'stop') this.duelOpponent = null;
      this.duels.push({ at, e });
      return true;
    }
    switch (op) {
      // ---- money
      case 0x80e7: { const d = E.parseInfoDelta(b); if (!d) return false; this.money.push({ at, delta: d.delta, reason: d.reason }); return true; }
      case 0x80e4: { const x = G.parseInfo(b); if (!x) return false; const last = this.money[this.money.length - 1]; if (last && last.total === undefined && at - last.at < 2000) last.total = x.info; return true; }
      // ---- vendors
      case 0x810d: { const v = E.parseVendorOpen(b); if (!v) return false; this.vendor = { ...v, openedAt: at }; this.quotes.clear(); return true; }
      case 0x810f: {
        const a = E.parseVendorBuyAck(b); if (!a) return false;
        this.vendorLog.push({ at, kind: a.buyback ? 'buyback' : 'buy', goid: a.goid, price: a.price });
        if (a.buyback) this.lastSale = null;
        return true;
      }
      case 0x8112: {
        const s = E.parseVendorSellAck(b); if (!s) return false;
        if (s.appraise) this.quotes.set(s.goid, s.price); else this.lastSale = { goid: s.goid, descriptor: s.descriptor, price: s.price };
        this.vendorLog.push({ at, kind: s.appraise ? 'appraise' : 'sell', goid: s.goid, price: s.price });
        return true;
      }
      case 0x8110: { const r = E.parseVendorRefusal(b); if (!r) return false; this.vendorLog.push({ at, kind: 'refused', goid: 0, price: 0 }); if (r.close) this.vendor = null; return true; }
      // ---- trade
      case 0x8183: {
        const r = E.parseTradeRequestResult(b); if (!r) return false;
        if (r.status !== 0) { this.note(`Trade refused: ${E.TRADE_REQUEST[r.status] ?? '0x' + r.status.toString(16)}.`, at); return true; }
        this.trade = { partner: r.partner, mine: { info: r.info, items: [], accepted: false }, theirs: { info: 0, items: [], accepted: false }, status: 'open', log: [`request ok with ${r.partner}`] };
        if (r.slot !== E.NO_SLOT) this.trade.mine.items.push({ slot: r.slot, goid: 0, descriptor: 0, quantity: r.quantity });
        return true;
      }
      case 0x8184: {
        const o = E.parseTradeOffered(b); if (!o) return false;
        // [parity] /autoignore trade (client.dll 0x62176229): cancelled at once, no window
        if (this.autoIgnore.ignores('trade')) { this.client.rpc(E.tradeActionRecord(E.TRADE_ACTION.cancel)); this.autoDeclined.push({ kind: 'trade', from: o.partner, at }); return true; }
        this.trade = { partner: o.partner, mine: { info: 0, items: [], accepted: false }, theirs: { info: o.info, items: [], accepted: false }, status: 'open', log: [`offered by ${o.partner}`] };
        if (o.goid) this.trade.theirs.items.push({ slot: E.NO_SLOT, goid: o.goid, descriptor: o.descriptor, quantity: o.quantity });
        this.note(`${o.partner} wants to trade with you.`, at);
        return true;
      }
      case 0x8186: {
        const c = E.parseTradeChanged(b); if (!c || !this.trade) return !!c;
        const t = this.trade;
        // Any change resets both accepts (the client's 81 86 handler does the same before applying it).
        t.mine.accepted = t.theirs.accepted = false;
        const side = c.yours ? t.mine : t.theirs;
        if (c.info) side.info = Math.max(0, side.info + (c.add ? c.info : -c.info));
        if (c.yours && c.slot !== E.NO_SLOT) {
          if (c.add) side.items.push({ slot: c.slot, goid: 0, descriptor: 0, quantity: c.quantity });
          else side.items = side.items.filter((i) => i.slot !== c.slot);
        } else if (!c.yours && c.goid) {
          if (c.add) side.items.push({ slot: E.NO_SLOT, goid: c.goid, descriptor: c.descriptor, quantity: c.quantity });
          else { const i = side.items.findIndex((x) => x.goid === c.goid && x.quantity === c.quantity); if (i >= 0) side.items.splice(i, 1); }
        }
        t.log.push(`${c.add ? 'add' : 'remove'} ${c.yours ? 'mine' : 'theirs'} info ${c.info} slot ${c.slot} goid ${c.goid}`);
        return true;
      }
      case 0x8187: {
        const s = E.parseTradeStatus(b); if (!s) return false;
        const t = this.trade;
        if (!t) return true;
        const S_ = E.TRADE_STATUS;
        if (s.status === S_.youAccepted) t.mine.accepted = true;
        else if (s.status === S_.theyAccepted) t.theirs.accepted = true;
        else if (s.status === S_.youReset) t.mine.accepted = false;
        else if (s.status === S_.theyReset) t.theirs.accepted = false;
        else {
          t.status = s.status === S_.complete ? 'complete' : s.status === S_.cancelled ? 'cancelled' : 'aborted';
          t.result = { given: s.given, received: s.received, infoChange: s.infoChange };
          this.lastTrade = t;
          this.trade = null;
          this.note(t.status === 'complete' ? `Trade with ${t.partner} complete: you gave ${s.given} item(s), received ${s.received}, information ${s.infoChange >= 0 ? '+' : ''}${s.infoChange}.` : `Trade with ${t.partner} ${t.status}.`, at);
        }
        t.log.push('status 0x' + s.status.toString(16));
        return true;
      }
      // ---- crafting
      case 0x80bc: {
        const m = E.parseModifier(b); if (!m) return false;
        if (m.ability === E.COMPILE.ability && m.stat === E.COMPILE.attribute) { this.compile.open = !m.off; this.compile.record = m.record; if (m.off) this.compile.toolSlot = null; return true; }
        return false;
      }
      case 0x812f: { const r = E.parseCompileResult(b); if (!r) return false; this.compileResults.push({ at, ...r }); return true; }
      case 0x61: { const r = C.parseCompileDone(b); if (r === null) return false; this.compileDone.push({ at, result: r }); return true; }
      // ---- the code archive (the Compile window lists its codes)
      case 0x5e: { const a = parseStorageAdd(b); const c = a && C.archiveCode(a.slot, a.value); if (!c) return false; this.archive.set(c.slot, c); return true; }
      case 0x5f: { const r = parseItemRemoved(b); if (!r || r.bag || !this.archive.has(r.slot)) return false; this.archive.delete(r.slot); return true; }
      case 0x69: {
        if (b[1] !== 0x00 || b.length < 8) return false;
        const slot = b[2] | (b[3] << 8), value = (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0;
        const c = C.archiveCode(slot, value); if (!c) return false;
        this.archive.set(slot, c); return true;
      }
      case 0x8130: { const l = E.parseRecipeLearned(b); if (!l) return false; this.learned.push(l); return true; }
      // ---- crews and factions
      case 0x8086: { const c = S.parseCrewInfo(b); if (!c) return false; this.crew = c.crewId ? c : null; return true; }
      case 0x8088: { const i = S.parseCrewInvite(b); if (!i) return false; if (this.autoIgnore.ignores('joincrew')) { this.client.rpc(S.groupAnswerRecord(S.GROUP.crew, i.inviter, false)); this.autoDeclined.push({ kind: 'joincrew', from: i.inviter, at }); return true; } this.invites.push({ kind: 'crew', inviter: i.inviter, group: i.crew, org: i.org, at }); this.note(`${i.inviter} invites you to join the crew ${i.crew}.`, at); return true; }
      case 0x6e: { const i = S.parseFactionInvite(b); if (!i) return false; if (this.autoIgnore.ignores('joinfaction')) { this.client.rpc(S.groupAnswerRecord(S.GROUP.faction, i.inviter, false)); this.autoDeclined.push({ kind: 'joinfaction', from: i.inviter, at }); return true; } this.invites.push({ kind: 'faction', inviter: i.inviter, group: i.faction, at }); this.note(`${i.inviter} invites your crew to join the faction ${i.faction}.`, at); return true; }
      case 0x8085: {
        const c = S.parseCrewCreated(b); if (!c) return false;
        if (c.status === 0 && c.crewId) {
          this.note(`Crew ${c.name || ''} created.`, at);
          // Status 0 sets the crew up with the creator as its captain, as client.dll's 80 85 handler (0x621a9520) does
          // through CrewManager::AddMember; the server then sends 70 02 for the recruit, not 80 86 (which would make the
          // stock Crew window list the founder twice; hds SocialHandler.NotifyCrewFoundingToFounder, #1414).
          const me = this.self();
          this.crew = { crewId: c.crewId, org: c.org, captain: me.charId, firstMate: 0, money: 0, name: c.name, members: [{ charId: me.charId, handle: me.name, online: true }] };
        } else {
          this.refusal('crew', 'Crew', S.groupRefusalText(S.GROUP.crew, c.status, '', this.str, 'create'), c.status, at);
        }
        return true;
      }
      case 0x8087: { const id = S.parseFirstMate(b); if (id === null) return false; if (this.crew) this.crew.firstMate = id; return true; }
      case 0x7b: {
        const e = S.parseFactionCreateError(b); if (!e) return false;
        if (e.status !== 0) this.refusal('faction', 'Faction', e.name ? `Unable to create faction "${e.name}".` : 'Unable to create faction.', e.status, at);
        return true;
      }
      case 0x7c: {
        const f = S.parseFaction(b); if (!f) return false;
        if (f.mode === 0) this.faction = null;
        else {
          this.faction ??= { factionId: f.factionId, name: '', alignment: 0, master: 0, money: 0, crews: [] };
          this.faction.factionId = f.factionId;
          if (f.mode === 1) {
            Object.assign(this.faction, { name: f.name, alignment: f.alignment, master: f.master, money: f.money });
            if (f.name) this.factionNames.set(f.factionId, f.name);
          } else this.faction.crews = f.crews;
        }
        return true;
      }
      case 0x7d: {
        const added = S.parseFactionCrewAdded(b); if (!added) return false;
        if (this.faction) {
          const idx = this.faction.crews.findIndex((c) => c.crewId === added.crewId);
          if (idx >= 0) this.faction.crews[idx] = added;
          else this.faction.crews.push(added);
        }
        this.note(S.socialText(S.SOCIAL_STR.factionCrewJoined, this.str, added.name), at);
        return true;
      }
      case 0x7e: {
        const cap = S.parseFactionCrewCaptain(b); if (!cap) return false;
        if (this.faction) {
          const c = this.faction.crews.find((x) => x.crewId === cap.crewId);
          if (c) {
            const wasLeader = this.faction.master === c.master || c.rank === 1;
            c.master = cap.master;
            c.masterHandle = cap.masterHandle;
            c.online = cap.online;
            if (wasLeader) this.faction.master = cap.master;
          }
        }
        return true;
      }
      case 0x7f: { const r = S.parseFactionRank(b); if (!r) return false; const c = this.faction?.crews.find((x) => x.crewId === r.crewId); if (c) c.rank = r.rank; return true; }
      case 0x73: {
        const id = S.parseCrewRemoved(b); if (id === null) return false;
        const removed = this.faction?.crews.find((c) => c.crewId === id);
        if (this.crew && id === this.crew.crewId) {
          this.faction = null;
          this.note(S.socialText(S.SOCIAL_STR.factionCleared, this.str), at);
        } else if (this.faction) {
          this.faction.crews = this.faction.crews.filter((c) => c.crewId !== id);
          if (removed?.name) this.note(`${removed.name} has left the faction.`, at);
        }
        return true;
      }
      case 0x74: {
        const r = S.parseFactionRemoveFailed(b); if (!r) return false;
        this.refusal('faction', 'Faction', S.groupRefusalText(S.GROUP.faction, r.status, '', this.str, 'remove'), r.status, at);
        return true;
      }
      case 0x8081: {
        const r = S.parseRankRefused(b); if (!r) return false;
        this.refusal('faction', 'Faction', S.groupRefusalText(S.GROUP.faction, r.status, '', this.str, 'rank'), r.status, at);
        return true;
      }
      case 0x80f5: {
        const fn = S.parseFactionName(b); if (!fn) return false;
        if (fn.factionId) this.factionNames.set(fn.factionId, fn.name);
        return true;
      }
      case 0x79: {
        const k = S.parseBank(b); if (!k) return false;
        const target = k.type === 1 ? this.faction : this.crew;
        if (target) target.money = Math.max(0, target.money + (k.deposit ? k.amount : -k.amount));
        this.note(`${k.deposit ? 'Deposited' : 'Withdrew'} ${k.amount} information ${k.deposit ? 'into' : 'from'} the ${S.GROUP_NAME[k.type]} bank.`, at);
        return true;
      }
      case 0x70: {
        const j = S.parseMemberJoined(b); if (!j) return false;
        if (j.type === 2 && this.crew) {
          if (!this.crew.members.some((m) => m.charId === j.charId)) this.crew.members.push({ charId: j.charId, handle: j.handle, online: true });
          this.note(S.socialText(S.SOCIAL_STR.crewJoined, this.str, j.handle), at);
        }
        return j.type === 2;
      }
      case 0x72: {
        const l = S.parseMemberLeft(b); if (!l) return false;
        if (l.charId === 0) return true; // 72 02/03 00 00 00 00: ReleaseCrewRosterInput / ReleaseTeamRosterInput
        if (l.type === 2 && this.crew) {
          if (l.charId === this.self().charId) {
            const hadFaction = !!this.faction;
            this.crew = null;
            this.faction = null;
            this.note(S.socialText(S.SOCIAL_STR.crewCleared, this.str), at);
            if (hadFaction) this.note(S.socialText(S.SOCIAL_STR.factionCleared, this.str), at);
          } else {
            const name = this.handleOf(l.charId);
            this.crew.members = this.crew.members.filter((m) => m.charId !== l.charId);
            if (this.crew.firstMate === l.charId) this.crew.firstMate = 0;
            if (name) this.note(S.socialText(S.SOCIAL_STR.crewLeft, this.str, name), at);
          }
        }
        if (l.type === 3 && l.charId === this.self().charId) this.teamLeader = null;
        return l.type === 2;
      }
      case 0x75: {
        const n = S.parseNewLeader(b); if (!n) return false;
        if (n.type === 3) this.teamLeader = n.charId;
        if (n.type === 2 && this.crew) { this.crew.captain = n.charId; if (this.crew.firstMate === n.charId) this.crew.firstMate = 0; }
        const who = this.handleOf(n.charId) ?? 'character ' + n.charId;
        this.note(n.type === 3 ? `${who} is now the leader of your mission team.` : `${who} is now captain of the crew.`, at);
        return true;
      }
      case 0x76: {
        const s = S.parseGroupMemberOnline(b); if (!s) return false;
        if (s.type === 2 && this.crew) {
          const m = this.crew.members.find((x) => x.charId === s.memberId);
          if (m) { m.online = s.online; this.crewStatuses.push({ at, handle: m.handle, online: s.online }); }
        } else if (s.type === 1 && this.faction) {
          const c = this.faction.crews.find((x) => x.crewId === s.memberId);
          if (c) c.online = s.online;
        }
        return true;
      }
      case 0x77: {
        const d = S.parseDisbanded(b); if (!d) return false;
        if (d.type === 2) {
          // client.dll GroupManager::OnGroupDisbanded (0x621BF8F0 -> CrewManager::Clear 0x621A74D0):
          // clears Crew and cascades to FactionManager::Clear (0x621B9690), with NO bogus "booted from your team" line.
          const hadCrew = !!this.crew, hadFaction = !!this.faction;
          this.crew = null;
          this.faction = null;
          if (hadCrew) this.note(S.socialText(S.SOCIAL_STR.crewCleared, this.str), at);
          if (hadFaction) this.note(S.socialText(S.SOCIAL_STR.factionCleared, this.str), at);
          if (!hadCrew && !hadFaction) this.note(S.socialText(S.SOCIAL_STR.crewCleared, this.str), at);
        } else if (d.type === 1) {
          this.faction = null;
          this.note(S.socialText(S.SOCIAL_STR.factionCleared, this.str), at);
        } else if (d.type === 3) {
          this.teamLeader = null;
          this.note(S.socialText(S.SOCIAL_STR.teamDisbanded, this.str), at);
        }
        return true;
      }
      case 0x6f: {
        const a = S.parseGroupAnswer(b); if (!a) return false;
        if (a.result) {
          const kind = a.type === S.GROUP.faction ? 'faction' : a.type === S.GROUP.crew ? 'crew' : 'team';
          const title = kind === 'faction' ? 'Faction' : kind === 'crew' ? 'Crew' : 'Mission Team';
          this.refusal(kind, title, S.groupRefusalText(a.type, a.result, a.handle, this.str, 'invite'), a.result, at);
        }
        return true;
      }
      case 0x808d: { const t = G.parseTeamCreate(b); if (t?.teamId) this.teamLeader = this.self().charId; return false; }
      case 0x808e: { const j = G.parseTeamJoined(b); if (j) this.teamLeader = j.leader; return false; }
      case 0x8090: { const m = S.parseLootMode(b); if (m === null) return false; this.lootMode = m; return true; }
      // ---- ignore list, /who, rooms
      case 0x80e1: case 0x80e3: {
        const i = S.parseIgnore(b); if (!i) return false;
        if (i.add && (i.status === S.IGNORE_STATUS.ok || i.status === S.IGNORE_STATUS.stored)) this.ignored.set(i.handle.toLowerCase(), i.handle);
        else if (!i.add && i.status === S.IGNORE_STATUS.ok) this.ignored.delete(i.handle.toLowerCase());
        // The lines ("Ignoring %s.", "Un-ignoring %s." …) are the HUD state's, with the buddy list's (../parity/buddy-list.ts).
        return true;
      }
      case 0x8153: { const w = S.parseWho(b); if (!w) return false; this.who = w.players; this.whoResults.push({ at, ...w }); return true; }
      case 0x81e3: { const f = S.parseRoomFound(b); if (!f) return false; this.roomFinds.push(f); this.note(`Room ${f.name}${f.topic ? ' — ' + f.topic : ''}: ${f.occupants} occupant(s)${f.isPrivate ? ', private' : ''}.`, at); return true; }
      case 0x81e2: return true; // the count of 81 e3 rows that follow
      case 0x81bf: { const r = S.parseRoomLineRefused(b); if (!r) return false; this.note('You are not in that room.', at); return true; }
      // ---- emotes
      case 0x31: { const r = S.parseEmoteRequest(b); if (!r) return false; if (this.autoIgnore.ignores('emote')) { this.client.rpc(S.emoteAnswerRecord(r.emoteId, r.from, false)); this.autoDeclined.push({ kind: 'emote', from: r.from, at }); return true; } this.emoteRequests.push({ ...r, at }); return true; }
      case 0x32: { const a = S.parseEmoteAnswer(b); if (!a) return false; this.emoteAnswers.push({ ...a, at }); if (a.result !== 1) this.note(`Emote: ${S.EMOTE_ANSWER[a.result] ?? 'refused'}.`, at); return true; }
    }
    if (b[0] === 0x81 && b[1] >= 0xc0 && b[1] <= 0xe2) {
      const r = S.parseRoomReply(b); if (!r) return false;
      const room = S.bare(r.strings[r.strings.length - 1] ?? '');
      const ok = r.status === S.ROOM_OK;
      // 81 c3 <player off: 0 = you> <room off> <status> …: only your own entry joins you (others' entries are announced).
      if (ok && r.op === 0xc3 && r.strings.length === 1) this.rooms.set(room.toLowerCase(), { joined: true });
      if (ok && (r.op === 0xc8 || r.op === 0xca)) this.rooms.delete(room.toLowerCase());
      const what: Record<number, string> = { 0xc1: 'created', 0xc3: 'joined', 0xc8: 'left', 0xca: 'destroyed' };
      if (what[r.op] || !ok) this.note(ok ? `Room ${room}: ${what[r.op]}.` : `Room ${room || '(?)'}: refused (0x${r.status.toString(16)}).`, at);
      return true;
    }
    return false;
  }

  handleOf(charId: number): string | undefined {
    return this.crew?.members.find((m) => m.charId === charId)?.handle;
  }
}
