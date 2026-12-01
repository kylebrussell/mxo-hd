/**
 * The marketplace (mxo-hd hds/world/Client/RpcHandlers/MarketPlaceHandler.cs, ServerPackets/MarketplacePackets.cs;
 * docs/CLIENT-ACTIONS.md and IGNORED-CLIENT-ACTIONS.md "Marketplace"). Retail's records, checked by the server's
 * MarketplacePacketTests against the captured bytes.
 *
 *   client 81 24 <category u32> <class u32> <instance u32> <orgs offset u16> <max price u32> <after id u32> 01   Browse
 *   server 81 25 <list offset u16> <more u8> <status u32> <u16 bytes> 22-byte rows: goid, descriptor, id, price, rep u8, listed, 00
 *   client 81 29 <after id u32> 01                                                    Selling: my listings
 *   server 81 2a <list offset u16> <more u8> <status u32> <u16 bytes> 24-byte rows: goid, descriptor, id, price, fee, listed
 *   client 81 2b <category u32> <price u32> <container u8> <slot u16> <client data u32>   list (container 1: the bag)
 *   server 81 2c <id> <goid> <descriptor> <price> <fee> <container u8> <slot u16> <client data> <status>   (5f, 80 e7, 80 e4 first)
 *   client 81 26 <id u32> <slot u8>                                                    buy, or de-list your own (for the fee)
 *   server 81 27 <id> <slot u8> <goid> <descriptor> <price> <status>                  (5e, 80 e7, 80 e4 first on success)
 *   server 81 28 <id> <goid> <descriptor> <price> <net>                                one of yours sold
 *
 * A category is the client's four-character tag as a little-endian u32 ("IAPS" pants, "FCB0" Code Bit): the item's
 * GOB `InvItem/GOCategoryID` (./../ui/parity/market-categories.ts). The server matches categories with the last
 * byte's top bit ignored (archive codes set it).
 */
export interface Listing { goid: number; descriptor: number; id: number; price: number; rep: number; listed: number; fee?: number }
export type MarketRecord =
  | { kind: 'browse'; more: boolean; status: number; listings: Listing[] }
  | { kind: 'mine'; more: boolean; status: number; listings: Listing[] }
  | { kind: 'placed'; id: number; goid: number; descriptor: number; price: number; fee: number; container: number; slot: number; status: number }
  | { kind: 'bought'; id: number; slot: number; goid: number; descriptor: number; price: number; status: number }
  | { kind: 'sold'; id: number; goid: number; descriptor: number; price: number; net: number };

/** Client Status ids (LTPS_SP*) the server answers with, and the refusals it borrows from Central Storage. */
export const MARKET_STATUS = { notInMarketplace: 0x0c000298, notEnoughInformation: 0x0c00029a, inventoryFull: 0x0c0002ca } as const;

const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function rows(b: Uint8Array, size: number, read: (v: DataView, at: number) => Listing): { more: boolean; status: number; listings: Listing[] } | null {
  if (b.length < 11) return null;
  const v = dv(b), at = v.getUint16(2, true);
  const more = b[4] !== 0, status = v.getUint32(5, true);
  if (at + 2 > b.length) return { more, status, listings: [] };
  const n = v.getUint16(at, true), out: Listing[] = [];
  for (let o = at + 2; o + size <= at + 2 + n && o + size <= b.length; o += size) out.push(read(v, o));
  return { more, status, listings: out };
}

export function parseMarket(b: Uint8Array): MarketRecord | null {
  if (b.length < 2 || b[0] !== 0x81) return null;
  const v = dv(b), u = (o: number) => v.getUint32(o, true);
  switch (b[1]) {
    case 0x25: {
      const r = rows(b, 22, (d, o) => ({ goid: d.getUint32(o, true), descriptor: d.getUint32(o + 4, true), id: d.getUint32(o + 8, true), price: d.getUint32(o + 12, true), rep: d.getUint8(o + 16), listed: d.getUint32(o + 17, true) }));
      return r && { kind: 'browse', ...r };
    }
    case 0x2a: {
      const r = rows(b, 24, (d, o) => ({ goid: d.getUint32(o, true), descriptor: d.getUint32(o + 4, true), id: d.getUint32(o + 8, true), price: d.getUint32(o + 12, true), fee: d.getUint32(o + 16, true), rep: 0, listed: d.getUint32(o + 20, true) }));
      return r && { kind: 'mine', ...r };
    }
    case 0x2c:
      return b.length >= 33 ? { kind: 'placed', id: u(2), goid: u(6), descriptor: u(10), price: u(14), fee: u(18), container: b[22], slot: v.getUint16(23, true), status: u(29) } : null;
    case 0x27:
      return b.length >= 23 ? { kind: 'bought', id: u(2), slot: b[6], goid: u(7), descriptor: u(11), price: u(15), status: u(19) } : null;
    case 0x28:
      return b.length >= 22 ? { kind: 'sold', id: u(2), goid: u(6), descriptor: u(10), price: u(14), net: u(18) } : null;
    default:
      return null;
  }
}

const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
/** 81 24: one category's listings after `afterId` (no class, instance or organization filter, no price cap). */
export const browseRecord = (category: number, afterId = 0, maxPrice = 0xffffffff) =>
  new Uint8Array([0x81, 0x24, ...le32(category), ...le32(0), ...le32(0), 0, 0, ...le32(maxPrice), ...le32(afterId), 1]);
export const sellingRecord = (afterId = 0) => new Uint8Array([0x81, 0x29, ...le32(afterId), 1]);
/** 81 2b from the bag (container 1). */
export const placeRecord = (category: number, price: number, slot: number, container = 1) =>
  new Uint8Array([0x81, 0x2b, ...le32(category), ...le32(price), container, slot & 0xff, (slot >>> 8) & 0xff, ...le32(0)]);
export const buyRecord = (id: number, slot: number) => new Uint8Array([0x81, 0x26, ...le32(id), slot & 0xff]);

/** The listing fee the stock Sell dialog shows and the server charges: ceil(price × 0.03). */
/** As the server computes it: (uint)(float)Math.Ceiling((double)(float)price * 0.03f). */
export const listingFee = (price: number) => Math.fround(Math.ceil(Math.fround(price) * Math.fround(0.03))) >>> 0;

/** A stack's count in a descriptor (00 00 <amount> <type>; amount 0 = one, else (amount >> 2) + 1). */
export function descriptorCount(descriptor: number): number {
  const a = (descriptor >>> 16) & 0xff;
  return a === 0 ? 1 : (a >> 2) + 1;
}

export const tagOf = (s: string) => (s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24)) >>> 0;
export const tagText = (t: number) => String.fromCharCode(t & 0x7f, (t >>> 8) & 0x7f, (t >>> 16) & 0x7f, (t >>> 24) & 0x7f);
export const sameCategory = (a: number, b: number) => ((a & 0x7fffffff) >>> 0) === ((b & 0x7fffffff) >>> 0);
