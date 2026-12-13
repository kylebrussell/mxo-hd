/**
 * Marketplace state from the server's records (../../net/market.ts): Buying (the category tree, then a leaf's listings
 * page by page) and Selling (your listings), listing an item (81 2b) and buying or de-listing (81 26).
 */
import * as K from '../../net/market';
import { MARKET_TREE, type MarketCategory } from './market-categories';

/** Same wait as ProxyClient.next before an unanswered request is dropped. */
const PENDING_MS = 20000;

export type MarketSort = 'name' | 'level' | 'stability' | 'org' | 'price' | 'time';

export interface MarketDeps {
  send(b: Uint8Array, note: string): void;
  sys(text: string): void;
  /** A free bag slot for a purchase (the server takes another if it is taken), or -1. */
  freeSlot(): number;
  changed?(): void;
}

export class MarketModel {
  open = false;
  tab: 'buy' | 'sell' = 'buy';
  /** The categories walked into; the last one is shown (a leaf: its listings). */
  path: MarketCategory[] = [];
  listings: K.Listing[] = [];
  more = false;
  mine: K.Listing[] = [];
  mineMore = false;
  loading = false;
  sort: { key: MarketSort; desc: boolean } = { key: 'price', desc: false };
  /** Listings asked for (81 26) and not answered yet. */
  buying = new Set<number>();
  placing = false;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  private placeTimer: ReturnType<typeof setTimeout> | null = null;
  private buyTimers = new Map<number, ReturnType<typeof setTimeout>>();
  log: { at: number; what: string }[] = [];
  constructor(private deps: MarketDeps) {}

  private note(what: string) { this.log.push({ at: performance.now(), what }); if (this.log.length > 200) this.log.shift(); }
  private changed() { this.deps.changed?.(); }
  private armLoad() {
    this.clearLoad();
    this.loadTimer = setTimeout(() => {
      this.loadTimer = null;
      if (!this.loading) return;
      this.loading = false;
      this.deps.sys('The marketplace did not answer.');
      this.changed();
    }, PENDING_MS);
  }
  private clearLoad() { if (this.loadTimer) { clearTimeout(this.loadTimer); this.loadTimer = null; } }
  private armPlace() {
    this.clearPlace();
    this.placeTimer = setTimeout(() => {
      this.placeTimer = null;
      if (!this.placing) return;
      this.placing = false;
      this.deps.sys('The listing did not finish.');
      this.changed();
    }, PENDING_MS);
  }
  private clearPlace() { if (this.placeTimer) { clearTimeout(this.placeTimer); this.placeTimer = null; } }
  private armBuy(id: number) {
    this.clearBuy(id);
    this.buyTimers.set(id, setTimeout(() => {
      this.buyTimers.delete(id);
      if (!this.buying.has(id)) return;
      this.buying.delete(id);
      this.deps.sys('The purchase did not finish.');
      this.changed();
    }, PENDING_MS));
  }
  private clearBuy(id: number) {
    const t = this.buyTimers.get(id);
    if (t === undefined) return;
    clearTimeout(t);
    this.buyTimers.delete(id);
  }
  /** Drop in-flight browse, buy and list waits (a disconnect). No system line and no record. */
  releasePending() {
    const pending = this.loading || this.placing || this.buying.size > 0;
    this.clearLoad();
    this.clearPlace();
    for (const id of [...this.buyTimers.keys()]) this.clearBuy(id);
    this.loading = false;
    this.placing = false;
    this.buying.clear();
    if (pending) this.changed();
  }
  get node(): MarketCategory | null { return this.path.at(-1) ?? null; }
  /** What the Buying list shows: the categories under the current one, or (at a leaf) null. */
  get categories(): MarketCategory[] | null { const n = this.node; return n ? n.children ?? null : MARKET_TREE; }

  onRpc(b: Uint8Array): boolean {
    const r = K.parseMarket(b);
    if (!r) return false;
    switch (r.kind) {
      case 'browse':
        this.clearLoad(); this.loading = false; this.more = r.more;
        for (const l of r.listings) if (!this.listings.some((x) => x.id === l.id)) this.listings.push(l);
        this.note(`<- 81 25 ${r.listings.length} listing(s)${r.more ? ', more' : ''}`);
        break;
      case 'mine':
        this.clearLoad(); this.loading = false; this.mineMore = r.more;
        for (const l of r.listings) if (!this.mine.some((x) => x.id === l.id)) this.mine.push(l);
        this.note(`<- 81 2a ${r.listings.length} of mine${r.more ? ', more' : ''}`);
        // The stock window asks for the next page itself (client.dll 0x622039b3).
        if (r.more && r.listings.length) this.deps.send(K.sellingRecord(r.listings.at(-1)!.id), '81 29 next page');
        break;
      case 'placed':
        this.clearPlace(); this.placing = false;
        this.note(`<- 81 2c ${r.status ? 'refused ' + r.status.toString(16) : 'listed ' + r.id + ' for ' + r.price + ' (fee ' + r.fee + ')'}`);
        if (!r.status) {
          this.mine.push({ id: r.id, goid: r.goid, descriptor: r.descriptor, price: r.price, fee: r.fee, rep: 0, listed: Math.floor(Date.now() / 1000) });
          const leaf = this.node;
          if (leaf?.tag !== undefined && !leaf.children) this.refresh();
        }
        break;
      case 'bought':
        this.clearBuy(r.id); this.buying.delete(r.id);
        this.note(`<- 81 27 ${r.id} ${r.status ? 'refused ' + r.status.toString(16) : 'bought for ' + r.price + ' into slot ' + r.slot}`);
        if (!r.status || r.status === K.MARKET_STATUS.notInMarketplace) {
          this.listings = this.listings.filter((l) => l.id !== r.id);
          this.mine = this.mine.filter((l) => l.id !== r.id);
        }
        if (r.status === K.MARKET_STATUS.notEnoughInformation) this.deps.sys('You do not have enough information.');
        else if (r.status === K.MARKET_STATUS.notInMarketplace) this.deps.sys('That item is no longer on the marketplace.');
        break;
      case 'sold':
        this.mine = this.mine.filter((l) => l.id !== r.id);
        this.listings = this.listings.filter((l) => l.id !== r.id);
        this.note(`<- 81 28 ${r.id} sold for ${r.price}`);
        break;
    }
    this.changed();
    return true;
  }

  show() { this.open = true; this.setTab(this.tab); }
  close() { this.open = false; this.changed(); }
  setTab(tab: 'buy' | 'sell') {
    this.tab = tab;
    if (tab === 'sell') { this.mine = []; this.loading = true; this.armLoad(); this.deps.send(K.sellingRecord(), '81 29 selling'); }
    this.changed();
  }
  /** Into a category: a leaf asks for its first page (81 24). */
  enter(c: MarketCategory) {
    this.path.push(c);
    this.listings = []; this.more = false;
    if (!c.children && c.tag !== undefined) this.search(c.tag, 0);
    this.changed();
  }
  back() { this.path.pop(); this.listings = []; this.more = false; this.changed(); }
  refresh() {
    if (this.tab === 'sell') return this.setTab('sell');
    const t = this.node?.tag;
    if (t === undefined || this.node?.children) return;
    this.listings = []; this.search(t, 0);
    this.changed();
  }
  /** More: the next page after the last listing shown (0x621ff430 sends its id). */
  nextPage() {
    const t = this.node?.tag, last = this.listings.at(-1);
    if (t === undefined || !last || !this.more) return;
    this.search(t, last.id);
  }
  private search(tag: number, after: number) {
    this.loading = true;
    this.armLoad();
    this.deps.send(K.browseRecord(tag, after), `81 24 ${K.tagText(tag)} after ${after}`);
  }

  buy(l: K.Listing) {
    if (this.buying.has(l.id)) return false;
    const slot = this.deps.freeSlot();
    if (slot < 0) { this.deps.sys('Your inventory is full. Make room and try again.'); return false; }
    this.buying.add(l.id);
    this.armBuy(l.id);
    this.deps.send(K.buyRecord(l.id, slot), `81 26 ${this.mine.some((m) => m.id === l.id) ? 'de-list' : 'buy'} ${l.id} into slot ${slot}`);
    this.changed();
    return true;
  }
  place(slot: number, category: number, price: number) {
    if (this.placing || price <= 0 || !category) return false;
    this.placing = true;
    this.armPlace();
    this.deps.send(K.placeRecord(category, price, slot), `81 2b ${K.tagText(category)} slot ${slot} for ${price}`);
    this.changed();
    return true;
  }

  /** Listings in the chosen order (the stock sort options: name, level, stability, organization, price, time). */
  sorted(list: K.Listing[], name: (l: K.Listing) => string, level: (l: K.Listing) => number): K.Listing[] {
    const { key, desc } = this.sort;
    const v = (l: K.Listing): string | number => key === 'name' ? name(l).toLowerCase() : key === 'level' ? level(l) : key === 'org' ? l.rep
      : key === 'time' ? l.listed : key === 'stability' ? (l.descriptor >>> 24) : l.price;
    const out = [...list].sort((a, b) => { const x = v(a), y = v(b); return x < y ? -1 : x > y ? 1 : a.id - b.id; });
    return desc ? out.reverse() : out;
  }
}
