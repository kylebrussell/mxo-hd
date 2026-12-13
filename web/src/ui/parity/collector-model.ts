/**
 * A collector dialog's state, from the server's records (../../net/collector.ts): 81 15 opens a session at a place
 * with a range, 81 13 names its texts, 81 14 rows fill the item sets until the empty final row, and 81 17 ends it.
 *
 * An item set is what one Accept exchanges: the rows of one set index. Azuna's one set is ten rows that each require a
 * Function Data, the first also giving her Surveillance; the story collector's sets require nothing and give one
 * mission ticket each, with their own texts. Give lists the required items (counted against the bag), Get the prizes.
 * The client closes the dialog itself when the player walks out of its range (81 17 00 00 00 00 00, as Close).
 */
import * as C from '../../net/collector';

/** Same wait as ProxyClient.next before an unanswered exchange is dropped. */
const PENDING_MS = 20000;

type V3 = [number, number, number];
export interface CollectorSet { index: number; required: Map<number, number>; prizes: number[]; texts: C.CollectorTexts | null }
export interface CollectorView { session: string; pos: V3; distance: number; texts: C.CollectorTexts | null; sets: CollectorSet[] }

export interface CollectorDeps {
  send(b: Uint8Array, note: string): void;
  /** How many of an item the bag holds (slots 1..96). */
  count(goid: number): number;
  changed?(): void;
  sys?(text: string): void;
}

export class CollectorModel {
  /** The dialog being filled (81 15 … until the final 81 14). */
  private pending: CollectorView | null = null;
  view: CollectorView | null = null;
  selected = 0;
  /** Accept was sent; the server's 81 17 answers it. */
  exchanging = false;
  private exchangeTimer: ReturnType<typeof setTimeout> | null = null;
  /** The closing text to show after an exchange (81 17 … 01), until dismissed. */
  closing: number | null = null;
  log: { at: number; what: string }[] = [];
  constructor(private deps: CollectorDeps) {}

  get isOpen() { return !!this.view; }
  count(goid: number) { return this.deps.count(goid); }
  private note(what: string) { this.log.push({ at: performance.now(), what }); if (this.log.length > 100) this.log.shift(); }
  private changed() { this.deps.changed?.(); }
  private armExchange() {
    this.clearExchange();
    this.exchangeTimer = setTimeout(() => {
      this.exchangeTimer = null;
      if (!this.exchanging) return;
      this.exchanging = false;
      this.deps.sys?.('The exchange did not finish.');
      this.changed();
    }, PENDING_MS);
  }
  private clearExchange() { if (this.exchangeTimer) { clearTimeout(this.exchangeTimer); this.exchangeTimer = null; } }
  /** Drop the in-flight exchange (a disconnect). No system line and no 81 17. The dialog stays. */
  releasePending() {
    const was = this.exchanging;
    this.clearExchange();
    this.exchanging = false;
    if (was) this.changed();
  }

  /** Every server record; true when it was a collector record. */
  onRpc(b: Uint8Array): boolean {
    const r = C.parseCollector(b);
    if (!r) return false;
    if (r.kind === 'open') {
      this.pending = { session: r.open.session, pos: r.open.pos, distance: r.open.distance, texts: null, sets: [] };
      this.note(`<- 81 15 at ${r.open.pos.map((v) => v.toFixed(0)).join(', ')} within ${r.open.distance}`);
      return true;
    }
    if (r.kind === 'close') {
      const v = this.view;
      this.note(`<- 81 17 ${r.stringId.toString(16)} ${r.showClosing ? 'closing text' : 'no text'}`);
      this.clearExchange();
      this.pending = null; this.view = null; this.exchanging = false;
      const set = v?.sets.find((s) => s.index === this.selected);
      const id = r.stringId || set?.texts?.closing || v?.texts?.closing || 0;
      this.closing = r.showClosing && id ? id : null;
      this.changed();
      return true;
    }
    const p = this.pending;
    if (!p) return true;
    if (r.kind === 'text') {
      if (r.session === p.session) p.texts = r.texts;
      return true;
    }
    const row = r.row;
    if (row.session !== p.session) return true;
    if (row.final) {
      this.clearExchange();
      this.view = p; this.pending = null;
      this.selected = p.sets[0]?.index ?? 0;
      this.exchanging = false; this.closing = null;
      this.note(`dialog: ${p.sets.length} set(s)`);
      this.changed();
      return true;
    }
    let set = p.sets.find((s) => s.index === row.set);
    if (!set) { set = { index: row.set, required: new Map(), prizes: [], texts: null }; p.sets.push(set); }
    if (row.required) set.required.set(row.required, (set.required.get(row.required) ?? 0) + 1);
    if (row.prize) set.prizes.push(row.prize);
    if (row.texts.initial || row.texts.complete) set.texts = row.texts;
    return true;
  }

  set(index = this.selected) { return this.view?.sets.find((s) => s.index === index) ?? null; }
  /** Every required item of the set is in the bag. */
  ready(index = this.selected) {
    const s = this.set(index);
    return !!s && [...s.required].every(([goid, n]) => this.deps.count(goid) >= n);
  }
  /** The text the dialog shows: the set's own, else the dialog's; complete when the bag holds the set's items. */
  text(): number {
    const t = this.set()?.texts ?? this.view?.texts;
    if (!t) return 0;
    return (this.ready() ? t.complete : t.incomplete) || t.initial;
  }
  select(index: number) { if (this.set(index)) { this.selected = index; this.changed(); } }

  accept(): boolean {
    if (!this.view || this.exchanging || !this.ready()) return false;
    this.exchanging = true;
    this.armExchange();
    this.deps.send(C.collectorExchangeRecord(this.selected), `81 16 exchange set ${this.selected}`);
    this.changed();
    return true;
  }
  close(why = 'close') {
    if (!this.view) return;
    this.clearExchange();
    this.deps.send(C.collectorCloseRecord(), `81 17 close (${why})`);
    this.view = null; this.pending = null; this.exchanging = false;
    this.note(`closed (${why})`);
    this.changed();
  }
  dismissClosing() { if (this.closing !== null) { this.closing = null; this.changed(); } }
  /** Out of the dialog's range (81 15 distance, horizontal): the client closes it. */
  checkRange(feet: readonly number[] | null) {
    const v = this.view;
    if (!v || !feet) return;
    if (Math.hypot(feet[0] - v.pos[0], feet[2] - v.pos[2]) > v.distance) this.close('out of range');
  }
}
