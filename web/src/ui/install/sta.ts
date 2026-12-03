/**
 * .sta string tables (mxo-research tools/client-data/sta.py): `u32 header`, then records of
 * `u32 id, u32 byte length, UTF-16LE text` (the length includes the terminator) to the end of the file.
 * The tables are packed (zmisc_1.pkb) under fixed rids; ids are not unique across tables.
 */
export const STA = {
  /** ~30k strings: ability and item names and descriptions, UI, chat, missions. */
  client: 0x02000016,
  hardlineNames: 0x060001c5,
  neighborhoodNames: 0x060001fd,
} as const;

/** Chat channel names in stringtable_client (ID_CHAT_*). */
export const CHAT_STRINGS = { area: 0x010003dd, faction: 0x010003de, crew: 0x010003df, tell: 0x010003e1, system: 0x010003e2, admin: 0x010003e3 } as const;

export interface StaStore {
  read(rid: number): Promise<Uint8Array>;
}

const utf16le = new TextDecoder('utf-16le', { ignoreBOM: true });

/** docs/PERF.md frame round 23: false (`&stacache=0`) reverts to uncached char-by-char parseSta for A/B. */
let staOptEnabled = true;
export function setStaOptEnabled(enabled: boolean): void { staOptEnabled = enabled; }
export function isStaOptEnabled(): boolean { return staOptEnabled; }

/** Legacy char-by-char decoder (allocates V8 ConsString trees); kept only for `&stacache=0` A/B. */
export function parseStaLegacy(b: Uint8Array): Map<number, string> {
  const m = new Map<number, string>();
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 4;
  while (p + 8 <= b.length) {
    const id = v.getUint32(p, true), n = v.getUint32(p + 4, true);
    p += 8;
    if (p + n > b.length) break;
    let s = '';
    for (let i = 0; i + 1 < n; i += 2) {
      const c = v.getUint16(p + i, true);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    m.set(id >>> 0, s);
    p += n;
  }
  return m;
}

/**
 * docs/PERF.md frame round 23: pack all UTF-16LE record payloads into one contiguous buffer, run a single
 * TextDecoder('utf-16le') call (avoiding 30,000+ Blink WebIDL crossings under CPU throttling and avoiding
 * V8 ConsString trees from char-by-char `+=`), then slice each entry out of the decoded text.
 */
export function parseSta(b: Uint8Array): Map<number, string> {
  if (!staOptEnabled) return parseStaLegacy(b);
  const m = new Map<number, string>();
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const packed = new Uint8Array(b.length);
  const ids: number[] = [];
  const ends: number[] = [];
  let p = 4, out = 0;
  while (p + 8 <= b.length) {
    const id = v.getUint32(p, true), n = v.getUint32(p + 4, true);
    p += 8;
    if (p + n > b.length) break;
    const limit = n & ~1;
    let end = 0;
    while (end < limit && (b[p + end] | b[p + end + 1]) !== 0) end += 2;
    if (end > 0) {
      packed.set(b.subarray(p, p + end), out);
      out += end;
    }
    ids.push(id >>> 0);
    ends.push(out >>> 1);
    p += n;
  }
  if (!ids.length) return m;
  const all = out > 0 ? utf16le.decode(packed.subarray(0, out)) : '';
  let start = 0;
  for (let i = 0; i < ids.length; i++) {
    const end = ends[i];
    m.set(ids[i], end === start ? '' : all.slice(start, end));
    start = end;
  }
  return m;
}

const staCache = new WeakMap<StaStore, Map<number, Promise<Map<number, string>>>>();

/**
 * Shared per-store string-table loader: GameData, HUD (loadUiaAssets), and character creation all need
 * STA.client (~30k entries), so caching by (store, rid) parses and stores it once per install.
 */
export function loadSta(store: StaStore, rid: number): Promise<Map<number, string>> {
  if (!staOptEnabled) return store.read(rid).then(parseStaLegacy);
  let byRid = staCache.get(store);
  if (!byRid) { byRid = new Map(); staCache.set(store, byRid); }
  let p = byRid.get(rid);
  if (!p) {
    p = store.read(rid).then(parseSta);
    p.catch(() => { if (byRid!.get(rid) === p) byRid!.delete(rid); });
    byRid.set(rid, p);
  }
  return p;
}
