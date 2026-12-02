/**
 * Plays the server's emote animation blocks on the avatars: your own view (02 00 01 28 …) on your own body, other
 * players' views on theirs (src/ui/s8social/emotes.ts has the protocol and the action → clip rule). Also the emote
 * window (a framed panel listing the install's emote commands; the client listed them with /listemotes).
 */
import type { AssetStore } from '../../assets';
import { parseAnimTable } from '../../formats/animtbl';
import { parseIldb } from '../../formats/ilb';
import { MONOLITH_LTP_PATH, parsePycEmoteActions, readLtpEntry } from '../../formats/ltp';
import type { ViewParse } from '../../net/views';
import type { Hud } from '../index';
import {
  EMOTES, INTERACTIVE_EMOTES_ILDB, PAIRED_EMOTES,
  buildPairedEmoteClips, clipForEmote, commandWord, emoteActionOfId, emoteClipCoverage, emoteOfAction, resolveEmoteClip,
  type EmoteClipTable, type PairedEmoteClip, type ResolvedEmoteClip,
} from './emotes';
import { DEMEANORS, demeanorOfStance } from './moods';

/** animations.tbl (resource/Characters/animations.tbl), the same rid the combat module reads. */
export const ANIMATIONS_TBL = 0x2400002d;

const stancePrefix = (stance?: number): string => (stance === 0x0a ? 'sit' : 'stand');

export interface EmoteAvatars { character(id: number): { play(name: string, o?: { fade?: number; loop?: boolean }): Promise<boolean>; setDemeanor?(name: string | null): Promise<{ idle: string; walk: string } | null> } | undefined }
export interface ParsedSource { parsed: Set<(r: ViewParse, list: Uint8Array) => void> }

export interface PlayedEmote { at: number; view: number; action: number; emoteId?: number; name?: string; clip?: string; partnerClip?: string; played: boolean; partnerPlayed?: boolean; kind: number }

export class EmotePlayer {
  names = new Map<string, string>();
  actions: string[] = [];
  paired = new Map<string, PairedEmoteClip>();
  readonly played: PlayedEmote[] = [];
  /** [moods] Each view's demeanor as the server last gave it (02 00 01 01 00 <d> on yours, <view> 01 01 00 <d>), and what the avatar shows. */
  readonly demeanors = new Map<number, number>();
  readonly moodLog: { at: number; view: number; demeanor: number; idle?: string }[] = [];
  private offs: (() => void)[] = [];
  ready: Promise<void>;
  constructor(private o: { store?: AssetStore; str(id: number): string | undefined; avatars(): EmoteAvatars | undefined; selfId: number; world: ParsedSource; log?(s: string): void }) {
    this.ready = (async () => {
      if (!o.store?.has(ANIMATIONS_TBL)) return;
      const t = parseAnimTable(await o.store.read(ANIMATIONS_TBL));
      for (const n of t.ids.keys()) this.names.set(n.toLowerCase(), n);
      await Promise.all([
        (async () => {
          const ltp = await o.store!.readPath(MONOLITH_LTP_PATH);
          const pyc = await readLtpEntry(ltp, 'emotes.pyc');
          if (pyc) this.actions = parsePycEmoteActions(pyc);
        })().catch((e) => o.log?.(`emotes: no Monolith.ltp actions (${(e as Error).message})`)),
        (async () => {
          if (!o.store!.has(INTERACTIVE_EMOTES_ILDB)) return;
          const db = parseIldb(await o.store!.read(INTERACTIVE_EMOTES_ILDB));
          this.paired = buildPairedEmoteClips(db, t.names);
        })().catch((e) => o.log?.(`emotes: no Interactive Emotes ILDB (${(e as Error).message})`)),
      ]);
    })().catch((e) => o.log?.(`emotes: no animation table (${(e as Error).message})`));
    const f = (r: ViewParse) => this.onParsed(r);
    o.world.parsed.add(f);
    this.offs.push(() => o.world.parsed.delete(f));
  }
  destroy() { for (const f of this.offs) f(); }

  table(): EmoteClipTable { return { names: this.names, actions: this.actions, paired: this.paired }; }

  /** Resolve a server emote action number (`1..239`) to its actor (and optional paired partner) clip. */
  resolveAction(action: number, stance = 0): ResolvedEmoteClip | undefined {
    const em = emoteOfAction(action);
    const s = em && em.paired !== 'refuse' ? this.o.str(em.id) : undefined;
    return resolveEmoteClip(action, this.table(), stancePrefix(stance), s ? commandWord(s) : undefined);
  }

  /** Views whose avatar wasn't loaded when their demeanor came: tried again on each parsed list. */
  private pendingMood = new Set<number>();
  private applyMood(view: number, rec?: (typeof this.moodLog)[number]) {
    const c = this.o.avatars()?.character(view === 2 ? this.o.selfId : view);
    if (!c?.setDemeanor) { this.pendingMood.add(view); return; }
    this.pendingMood.delete(view);
    const d = this.demeanors.get(view) ?? 0;
    void c.setDemeanor(DEMEANORS[d] ?? null).then((x) => { if (x && rec) rec.idle = x.idle; });
  }
  /** A demeanor from a view update, or a player's Demeanor creation attribute (a late joiner sees the mood). */
  onDemeanor(view: number, d: number) {
    if (this.demeanors.get(view) === d) return;
    this.demeanors.set(view, d);
    const rec: (typeof this.moodLog)[number] = { at: performance.now(), view, demeanor: d };
    this.moodLog.push(rec);
    if (this.moodLog.length > 100) this.moodLog.shift();
    this.applyMood(view, rec);
    this.o.log?.(`mood of view ${view}: ${DEMEANORS[d] ?? d}`);
  }

  /** The clip an emote command plays (by its string id). */
  clipOf(emoteId: number): string | undefined {
    const act = emoteActionOfId(emoteId);
    if (act !== undefined && this.actions.length) return resolveEmoteClip(act, this.table())?.clip;
    const s = this.o.str(emoteId);
    return s ? clipForEmote(commandWord(s), this.names) : undefined;
  }
  coverage() { return emoteClipCoverage(this.o.str, this.table()); }

  private onParsed(r: ViewParse) {
    for (const v of [...this.pendingMood]) this.applyMood(v);
    for (const e of r.events) {
      // [moods] The state part's flag-0x01 field carries the demeanor (not with a death pose's 0x10 block).
      if (e.type === 'update' && e.state && e.state.stance !== undefined && !e.state.b10) this.onDemeanor(e.view, demeanorOfStance(e.state.stance));
      if (e.type !== 'update' || !e.state?.block) continue;
      const b = e.state.block;
      if (b.action !== 0x25 || b.emote === undefined) continue;
      const em = emoteOfAction(b.emote);
      const id = e.view === 2 ? this.o.selfId : e.view;
      const rec: PlayedEmote = { at: performance.now(), view: e.view, action: b.emote, kind: b.kind, emoteId: em?.id, played: false };
      this.played.push(rec);
      if (!this.actions.length && (!em || em.paired === 'refuse')) continue;
      if (em) rec.name = this.o.str(em.id);
      const res = this.resolveAction(b.emote, b.stance);
      rec.clip = res?.clip;
      if (res?.partnerClip) rec.partnerClip = res.partnerClip;
      const c = this.o.avatars()?.character(id);
      if (rec.clip && c) void c.play(rec.clip, { fade: 0.2 }).then((ok) => { rec.played = ok; });
      // Paired emote accept (kind 0x02): the server animates only the requester's view with target = partner handle;
      // the stock client plays the ILDB DEFE track on the partner itself (EmoteHandler.cs:350).
      if (b.kind === 0x02 && res?.partnerClip && b.target) {
        const pv = b.target & 0xffff;
        const pid = pv === 2 ? this.o.selfId : pv;
        const pc = this.o.avatars()?.character(pid);
        if (pc) void pc.play(res.partnerClip, { fade: 0.2 }).then((ok) => { rec.partnerPlayed = ok; });
      }
      this.o.log?.(`emote ${rec.name ?? (em ? em.id.toString(16) : b.emote)} (action ${b.emote}) on view ${e.view}: ${rec.clip ?? 'no clip'}${rec.partnerClip ? ` / partner ${rec.partnerClip}` : ''}`);
    }
  }
}

/** The emote list as a framed panel: one chip per command, click to emote (at your target for paired emotes). */
export class EmoteWindow {
  private el = document.createElement('div');
  private remove: (() => void) | null = null;
  constructor(private hud: Hud, private str: (id: number) => string | undefined, private emote: (id: number, paired: boolean) => void) { this.el.className = 's8-emotes'; }
  get isOpen() { return !!this.remove; }
  toggle(open?: boolean) {
    const v = open ?? !this.remove;
    if (!v) { this.remove?.(); this.remove = null; return; }
    if (this.remove) return;
    const seen = new Set<string>();
    const chips: HTMLElement[] = [];
    const add = (id: number, paired: boolean) => {
      const s = this.str(id); if (!s) return;
      const w = commandWord(s); if (seen.has(w)) return; seen.add(w);
      const c = document.createElement('span');
      c.className = 's8-chip';
      c.title = paired ? `${s} (with your target)` : s;
      if (this.hud.skin?.text) this.hud.skin.text(c, '/' + w, { color: paired ? this.hud.skin.color('Text_Highlighted', '#ff0') : undefined }); else c.textContent = '/' + w;
      c.addEventListener('click', () => this.emote(id, paired));
      chips.push(c);
    };
    for (const [id] of EMOTES) add(id, false);
    for (const [id] of PAIRED_EMOTES) add(id, true);
    this.el.replaceChildren(...chips);
    this.remove = this.hud.addPanel('s8-emotes', this.el, { rect: { x: 520, y: 120, w: 270, h: 300 }, title: 'Emotes' });
  }
}
