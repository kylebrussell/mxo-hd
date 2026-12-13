import { afterEach, describe, expect, it, vi } from 'vitest';
import * as K from '../src/net/market';
import { MarketModel } from '../src/ui/parity/market-model';
import { MARKET_TREE, leafOf, leaves } from '../src/ui/parity/market-categories';

// Synthetic records laid out as hds MarketplacePackets builds them (BrowseResult, MyListings, Listed, Bought, SaleNotice).
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const u32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
const u16 = (n: number) => [n & 0xff, n >>> 8];
const CODE_BIT = 7332, FCB0 = K.tagOf('FCB0');
function browse(more: boolean, rows: K.Listing[]) {
  return new Uint8Array([0x81, 0x25, ...u16(9), more ? 1 : 0, ...u32(0), ...u16(22 * rows.length),
    ...rows.flatMap((l) => [...u32(l.goid), ...u32(l.descriptor), ...u32(l.id), ...u32(l.price), l.rep, ...u32(l.listed), 0])]);
}
function mine(more: boolean, rows: K.Listing[]) {
  return new Uint8Array([0x81, 0x2a, ...u16(9), more ? 1 : 0, ...u32(0), ...u16(24 * rows.length),
    ...rows.flatMap((l) => [...u32(l.goid), ...u32(l.descriptor), ...u32(l.id), ...u32(l.price), ...u32(l.fee ?? 0), ...u32(l.listed)])]);
}
const placed = (id: number, price: number, fee: number, slot: number, status = 0) =>
  new Uint8Array([0x81, 0x2c, ...u32(id), ...u32(CODE_BIT), ...u32(0x0c000000), ...u32(price), ...u32(fee), 1, ...u16(slot), ...u32(0), ...u32(status)]);
const bought = (id: number, slot: number, price: number, status = 0) => new Uint8Array([0x81, 0x27, ...u32(id), slot, ...u32(CODE_BIT), ...u32(0x0c000000), ...u32(price), ...u32(status)]);
const sold = (id: number, price: number, fee: number) => new Uint8Array([0x81, 0x28, ...u32(id), ...u32(CODE_BIT), ...u32(0x0c000000), ...u32(price), ...u32(price - fee)]);
const listing = (id: number, price: number, o: Partial<K.Listing> = {}): K.Listing => ({ goid: CODE_BIT, descriptor: 0x0c000000, id, price, rep: 2, listed: 1000 + id, ...o });

describe('marketplace records', () => {
  it('parses the server records', () => {
    expect(K.parseMarket(browse(true, [listing(5, 300), listing(6, 100)]))).toEqual({ kind: 'browse', more: true, status: 0, listings: [listing(5, 300), listing(6, 100)] });
    expect(K.parseMarket(mine(false, [listing(7, 1000, { fee: 30, rep: 0 })]))).toEqual({ kind: 'mine', more: false, status: 0, listings: [listing(7, 1000, { fee: 30, rep: 0 })] });
    expect(K.parseMarket(placed(7, 1000, 30, 4))).toEqual({ kind: 'placed', id: 7, goid: CODE_BIT, descriptor: 0x0c000000, price: 1000, fee: 30, container: 1, slot: 4, status: 0 });
    expect(K.parseMarket(bought(7, 4, 30))).toEqual({ kind: 'bought', id: 7, slot: 4, goid: CODE_BIT, descriptor: 0x0c000000, price: 30, status: 0 });
    expect(K.parseMarket(sold(7, 1000, 30))).toEqual({ kind: 'sold', id: 7, goid: CODE_BIT, descriptor: 0x0c000000, price: 1000, net: 970 });
  });

  it('builds the client records as the server parses them', () => {
    const b = K.browseRecord(FCB0, 12);
    expect(b.length - 2).toBe(23); // MarketplaceRequests.TryParseSearch: exactly 23 bytes without an organization array
    expect(hex(b)).toBe('81 24 46 43 42 30 00 00 00 00 00 00 00 00 00 00 ff ff ff ff 0c 00 00 00 01');
    expect(hex(K.sellingRecord())).toBe('81 29 00 00 00 00 01');
    // Retail's SWAT disguise listing: "49 54 4f 74 e8 03 00 00 01 1a 00 00 00 00 00" (slot 26, 1000).
    expect(hex(K.placeRecord(K.tagOf('ITOt'), 1000, 26))).toBe('81 2b 49 54 4f 74 e8 03 00 00 01 1a 00 00 00 00 00');
    expect(hex(K.buyRecord(0x12d1ca, 4))).toBe('81 26 ca d1 12 00 04'); // retail's "ca d1 12 00 04"
    expect([K.listingFee(1000), K.listingFee(1), K.listingFee(300), K.listingFee(101000)]).toEqual([30, 1, 9, 3030]);
    expect([K.descriptorCount(0x0c000000), K.descriptorCount(0x0c240000)]).toEqual([1, 10]);
    expect(K.tagText(FCB0 | 0x80000000)).toBe('FCB0');
    expect(K.sameCategory(FCB0, (FCB0 | 0x80000000) >>> 0)).toBe(true);
  });
});

describe('category tree', () => {
  it("has the 7.6005 client's leaves, and items find their leaf", () => {
    const all = leaves();
    expect(all.length).toBe(20 + 20 + 20 + 4); // items, item codes, 4 classes x 5 ability kinds, fragments
    expect(new Set(all.map((l) => l.node.tag)).size).toBe(all.length);
    expect(leafOf(FCB0)?.path).toEqual(['Code Fragments', 'Code Bit']);
    expect(leafOf(K.tagOf('IAPS'))?.path).toEqual(['Items', 'Apparel', 'Pants']);
    expect(leafOf(K.tagOf('AAB0'))?.path).toEqual(['Ability Codes', 'Awakened', 'Buff']);
    expect(leafOf((K.tagOf('IAPS') | 0x80000000) >>> 0)?.path[0]).toBe('Items');
    expect(leafOf(0)).toBeNull();
    expect(MARKET_TREE.map((c) => c.name)).toEqual(['Items', 'Codes', 'Ability Codes', 'Code Fragments']);
  });
});

describe('marketplace model', () => {
  afterEach(() => { vi.useRealTimers(); });
  function model(free = 4) {
    const sent: string[] = [], said: string[] = [];
    const m = new MarketModel({ send: (b, note) => sent.push(note), sys: (t) => said.push(t), freeSlot: () => free });
    return { m, sent, said };
  }
  const fragments = () => MARKET_TREE.find((c) => c.name === 'Code Fragments')!;

  it('walks the tree, pages a leaf, buys, and goes back', () => {
    const { m, sent } = model();
    m.show();
    expect(m.categories?.length).toBe(4);
    m.enter(fragments());
    expect(m.categories?.map((c) => c.name)).toEqual(['Code Bit', 'Class', 'Function', 'Variable']);
    m.enter(fragments().children![0]);
    expect(m.categories).toBeNull();
    m.onRpc(browse(true, [listing(5, 300), listing(6, 100)]));
    m.nextPage();
    m.onRpc(browse(false, [listing(9, 200)]));
    expect(m.sorted(m.listings, () => '', () => 0).map((l) => l.price)).toEqual([100, 200, 300]);
    expect(m.buy(m.listings[0])).toBe(true);
    expect(m.buy(m.listings[0])).toBe(false); // once, until 81 27
    m.onRpc(bought(5, 4, 300));
    expect(m.listings.map((l) => l.id)).toEqual([6, 9]);
    m.back();
    expect(m.categories?.length).toBe(4);
    expect(sent).toEqual(['81 24 FCB0 after 0', '81 24 FCB0 after 6', '81 26 buy 5 into slot 4']);
  });

  it('lists, pages Selling itself, de-lists and hears of a sale', () => {
    const { m, sent, said } = model();
    m.setTab('sell');
    m.onRpc(mine(true, [listing(1, 50, { fee: 2 })]));
    m.onRpc(mine(false, [listing(2, 60, { fee: 2 })]));
    expect(m.mine.map((l) => l.id)).toEqual([1, 2]);
    expect(m.place(3, FCB0, 1000)).toBe(true);
    expect(m.place(3, FCB0, 1000)).toBe(false); // waiting for 81 2c
    m.onRpc(placed(7, 1000, 30, 3));
    expect(m.mine.map((l) => l.id)).toEqual([1, 2, 7]);
    m.buy(m.mine[2]);
    m.onRpc(bought(7, 4, 30));
    m.onRpc(sold(1, 50, 2));
    expect(m.mine.map((l) => l.id)).toEqual([2]);
    m.buy(m.mine[0]);
    m.onRpc(bought(2, 4, 0, K.MARKET_STATUS.notEnoughInformation));
    expect(said).toEqual(['You do not have enough information.']);
    expect(sent).toEqual(['81 29 selling', '81 29 next page', '81 2b FCB0 slot 3 for 1000', '81 26 de-list 7 into slot 4', '81 26 de-list 2 into slot 4']);
  });

  it('says so when the bag is full', () => {
    const { m, sent, said } = model(-1);
    expect(m.buy(listing(5, 1))).toBe(false);
    expect([sent, said]).toEqual([[], ['Your inventory is full. Make room and try again.']]);
  });

  it('drops a buy the server never answers, and releasePending clears the rest at once', () => {
    vi.useFakeTimers();
    try {
      const { m, said } = model();
      expect(m.buy(listing(5, 300))).toBe(true);
      m.onRpc(bought(5, 4, 300));
      vi.advanceTimersByTime(20000);
      expect(m.buying.has(5)).toBe(false);
      expect(said).toEqual([]);

      expect(m.buy(listing(8, 300))).toBe(true);
      vi.advanceTimersByTime(19999);
      expect(m.buying.has(8)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(m.buying.has(8)).toBe(false);
      expect(said).toEqual(['The purchase did not finish.']);

      m.setTab('sell');
      vi.advanceTimersByTime(10000);
      m.setTab('sell');
      vi.advanceTimersByTime(10000);
      expect(m.loading).toBe(true);
      expect(m.place(3, FCB0, 1000)).toBe(true);
      expect(m.buy(listing(9, 10))).toBe(true);
      const n = said.length;
      m.releasePending();
      expect(m.loading).toBe(false);
      expect(m.placing).toBe(false);
      expect(m.buying.size).toBe(0);
      vi.advanceTimersByTime(20000);
      expect(said.length).toBe(n);

      let changes = 0;
      const quiet = new MarketModel({ send: () => {}, sys: () => {}, freeSlot: () => 4, changed: () => changes++ });
      quiet.releasePending();
      expect(changes).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
