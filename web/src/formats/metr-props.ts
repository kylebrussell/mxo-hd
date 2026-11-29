import { Reader } from './bin';

/**
 * Per-sector designer properties of a .metr world (a port of mxo-hd research/world-data/metr_sectors.py, which
 * generated the server's sector_properties.csv). Inside each SCIN (see src/formats/metr.ts), after the resource ids:
 *   DSHD (property schema) { DSST strings, DSIT items, DSPD types }, u32 next free id, ISHD { ISPI values }.
 *   Chunk header: tag, u32 version (0x101), u32 size (bytes after this 16-byte header), u32 0xffffffff.
 *   DSST: u32 n, n x { u32 id, u32 k, k x (u16 len + chars), u32 k, k x u16, u32 0 }.
 *   DSIT: u32 n, n x { u32 item id, u32 a, a x { u32 k, k x (u16 string id, u16 part) }, u32 a, a x u16, u32 0 }:
 *         each of the a paths names a property, e.g. Boundary/Info/Music Group.
 *   DSPD: u32 n, n x u32 id, n x { u32 id, u32 type, u64 0 }; id = item id | path index << 16.
 *   ISPI: u32 n, n x u32 (item id | path index << 16), then the values in that order:
 *         type 1 u32, 2 f32, 3 string (u16 len + chars), 4 GUID (16 bytes, as hex), 6 colour (u32 0x00BBGGRR).
 */
export type MetrPropValue = number | string;
export interface SectorProps { index: number; path: string; props: Map<string, MetrPropValue>; types: Map<string, number> }

export const MUSIC_GROUP_PROP = 'Boundary/Info/Music Group';

function chunk(r: Reader, tag: string): number {
  const t = r.tag();
  if (t !== tag) throw new Error(`metr props: expected ${tag} at 0x${(r.pos - 4).toString(16)}, got ${JSON.stringify(t)}`);
  r.u32(); const size = r.u32(); r.u32();
  return size;
}
function s16(r: Reader): string { let s = ''; for (const c of r.bytesAt(r.u16())) s += String.fromCharCode(c); return s; }
function find(bytes: Uint8Array, tag: string, from: number, to: number): number {
  const a = tag.charCodeAt(0), b = tag.charCodeAt(1), c = tag.charCodeAt(2), d = tag.charCodeAt(3);
  for (let i = from; i + 4 <= to; i++) if (bytes[i] === a && bytes[i + 1] === b && bytes[i + 2] === c && bytes[i + 3] === d) return i;
  return -1;
}

/** Read one sector's schema and values from the DSHD at `r.pos`. */
function readSector(r: Reader): { props: Map<string, MetrPropValue>; types: Map<string, number> } {
  const size = chunk(r, 'DSHD');
  const end = r.pos + size;
  chunk(r, 'DSST');
  const strs = new Map<number, string[]>();
  for (let n = r.u32(); n > 0; n--) {
    const id = r.u32();
    const parts: string[] = [];
    for (let k = r.u32(); k > 0; k--) parts.push(s16(r));
    r.skip(2 * r.u32()); r.u32();
    strs.set(id, parts);
  }
  chunk(r, 'DSIT');
  const items = new Map<number, string[]>();
  for (let n = r.u32(); n > 0; n--) {
    const id = r.u32();
    const paths: string[] = [];
    for (let a = r.u32(); a > 0; a--) {
      const path: string[] = [];
      for (let k = r.u32(); k > 0; k--) { const s = r.u16(), part = r.u16(); path.push(strs.get(s)?.[part] ?? `?${s}.${part}`); }
      paths.push(path.join('/'));
    }
    r.skip(2 * r.u32() + 4);
    items.set(id, paths);
  }
  chunk(r, 'DSPD');
  const typeOf = new Map<number, number>();
  const n = r.u32();
  r.skip(4 * n);
  for (let i = 0; i < n; i++) { const id = r.u32(), t = r.u32(); r.skip(8); typeOf.set(id, t); }
  if (r.pos !== end) throw new Error(`metr props: DSHD ends at 0x${r.pos.toString(16)}, expected 0x${end.toString(16)}`);
  r.u32(); // next free item id
  chunk(r, 'ISHD');
  chunk(r, 'ISPI');
  const ids: number[] = [];
  for (let k = r.u32(); k > 0; k--) ids.push(r.u32());
  const props = new Map<string, MetrPropValue>();
  const types = new Map<string, number>();
  const nameOf = (id: number) => items.get(id & 0xffff)?.[id >>> 16] ?? `item ${id & 0xffff}.${id >>> 16}`;
  for (const [id, t] of typeOf) types.set(nameOf(id), t);
  for (const id of ids) {
    const t = typeOf.get(id);
    let v: MetrPropValue;
    if (t === 3) v = s16(r);
    else if (t === 2) v = r.f32();
    else if (t === 4) v = [...r.bytesAt(16)].map((b) => b.toString(16).padStart(2, '0')).join('');
    else if (t === 1 || t === 6) v = r.u32();
    else throw new Error(`metr props: type ${t} at 0x${r.pos.toString(16)}`);
    props.set(nameOf(id), v);
  }
  return { props, types };
}

/** Every sector's properties, in SCIN order. */
export function parseMetrProps(bytes: Uint8Array): SectorProps[] {
  const sins = find(bytes, 'SINS', 0, bytes.length);
  if (sins < 0) throw new Error('metr: no SINS');
  const count = new Reader(bytes, sins + 8).u32();
  let p = sins + 12;
  const out: SectorProps[] = [];
  for (let i = 0; i < count; i++) {
    const h = new Reader(bytes, p);
    if (h.tag() !== 'SCIN') throw new Error(`metr: expected SCIN at 0x${p.toString(16)}`);
    const end = p + 12 + h.u32();
    h.u32();
    const path = s16(h).replace(/\\/g, '/');
    const index = h.u16();
    const dshd = find(bytes, 'DSHD', h.pos, end);
    if (dshd < 0) out.push({ index, path, props: new Map(), types: new Map() });
    else out.push({ index, path, ...readSector(new Reader(bytes, dshd)) });
    p = end;
  }
  return out;
}

/** A u32 fourcc property as text ('' for 0): Music Group 0x63695244 is "DRic". */
export function fourccText(v: MetrPropValue | undefined): string {
  if (typeof v !== 'number' || !v) return '';
  return String.fromCharCode(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
}

/** Sector index -> music group code (only sectors that set one). */
export function musicGroups(bytes: Uint8Array): Map<number, string> {
  const out = new Map<number, string>();
  for (const s of parseMetrProps(bytes)) {
    const g = fourccText(s.props.get(MUSIC_GROUP_PROP));
    if (g) out.set(s.index, g);
  }
  return out;
}
