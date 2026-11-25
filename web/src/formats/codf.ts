/**
 * <world>.cooked_cod (loose, next to the .metr): one CODF chunk per sector, in sector index order. A CODF holds class
 * definitions and their instances; the elevators are its TransportGroup (one per shaft) and TransportSpace (one per
 * floor) classes. Layout from mxo-research tools/client-data/{cooked,codf,elevators}.py (read-only), checked against the
 * install and mxo-hd's data/elevator_panels.csv by tools/probe-booths.ts.
 *
 *   chunk:  4-byte magic (the file's first 4 bytes), u32 n, n bytes; the next chunk starts with the magic again.
 *   CODF:   header 0x20 bytes ('CODF' …), then 'CMLC' u32 len, u32 class count, then per class:
 *           'CODM' u32 len, u32 2; 'CMDC' u32 len, u32 len|0x80000000, u16 name length, name, u16 property count,
 *           count × (u32 type, 4cc); 'CILC' u32 len, u32 instance count; per instance 'CODI' u32 len, u32 len|0x80000000,
 *           u16 field count, u32 data length, u16 offsets[fields − 1], data.
 *   types:  0 f32, 1 u32 (or i32), 2 three f32, 3 string, 5 u16 list.
 *
 * Elevators (hds Elevators.cs): a sector's k-th ElevatorPanel static by static id is its k-th TransportSpace; the
 * space's TSPI is the region 81 3f sends, TSGI its shaft (TransportGroup TGID), TSSI its floor and TSSI + 1 the 81 40
 * button. TSRP is the floor's position relative to the shaft's floor 0.
 */
export type CodValue = number | number[] | string | Uint8Array;
export interface CodClass { props: { name: string; type: number }[]; instances: Record<string, CodValue>[] }

/** Splits a cooked_cod into its per-sector chunks (chunk i = sector index i of the .metr). */
export function cookedChunks(d: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  if (d.length < 8) return out;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const magic = d.subarray(0, 4);
  const isMagic = (q: number) => q + 4 <= d.length && d[q] === magic[0] && d[q + 1] === magic[1] && d[q + 2] === magic[2] && d[q + 3] === magic[3];
  let p = 0;
  while (p + 8 <= d.length) {
    let q = p + 8 + v.getUint32(p + 4, true);
    if (!isMagic(q)) {
      // padded: find the next magic
      q = -1;
      for (let i = p + 8; i + 4 <= d.length; i++) if (isMagic(i)) { q = i; break; }
      if (q < 0) q = d.length;
    }
    out.push(d.subarray(p, q));
    p = q;
  }
  return out;
}

const tag = (b: Uint8Array, p: number) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);

/** One CODF chunk's classes by name. The chunk starts with the cooked magic; 'CODF' is found within its first bytes. */
export function parseCodf(chunk: Uint8Array): Map<string, CodClass> {
  let b = chunk;
  if (tag(b, 0) !== 'CODF') {
    let at = -1;
    for (let i = 0; i + 4 <= Math.min(b.length, 64); i++) if (tag(b, i) === 'CODF') { at = i; break; }
    if (at < 0) throw new Error('codf: no CODF header');
    b = b.subarray(at);
  }
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 0x20;
  if (tag(b, p) !== 'CMLC') throw new Error('codf: no CMLC');
  const ncls = v.getUint32(p + 8, true);
  p += 12;
  const out = new Map<string, CodClass>();
  for (let c = 0; c < ncls; c++) {
    if (tag(b, p) !== 'CODM') throw new Error(`codf: expected CODM at 0x${p.toString(16)}`);
    p += 12;
    if (tag(b, p) !== 'CMDC') throw new Error('codf: expected CMDC');
    const nl = v.getUint16(p + 12, true);
    let name = '';
    for (let i = 0; i < nl; i++) name += String.fromCharCode(b[p + 14 + i]);
    let q = p + 14 + nl;
    const npr = v.getUint16(q, true); q += 2;
    const props: { name: string; type: number }[] = [];
    for (let i = 0; i < npr; i++) { props.push({ type: v.getUint32(q, true), name: tag(b, q + 4) }); q += 8; }
    p = q;
    if (tag(b, p) !== 'CILC') throw new Error(`codf: ${name}: expected CILC`);
    const ninst = v.getUint32(p + 8, true);
    p += 12;
    const instances: Record<string, CodValue>[] = [];
    for (let k = 0; k < ninst; k++) {
      if (tag(b, p) !== 'CODI') throw new Error(`codf: ${name}: expected CODI`);
      const nf = v.getUint16(p + 12, true), dl = v.getUint32(p + 14, true);
      const offs = [0];
      for (let i = 0; i < nf - 1; i++) offs.push(v.getUint16(p + 18 + 2 * i, true));
      const ds = p + 18 + 2 * (nf - 1);
      if (ds + dl > b.length) throw new RangeError('codf: instance overruns the chunk');
      const rec: Record<string, CodValue> = {};
      for (let i = 0; i < Math.min(nf, props.length); i++) {
        const val = b.subarray(ds + offs[i], ds + (i + 1 < nf ? offs[i + 1] : dl));
        rec[props[i].name] = decode(val, props[i].type);
      }
      instances.push(rec);
      p = ds + dl;
    }
    out.set(name, { props, instances });
  }
  return out;
}

function decode(v: Uint8Array, t: number): CodValue {
  const dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
  if (t === 1 && v.length === 4) return dv.getUint32(0, true);
  if (t === 0 && v.length === 4) return dv.getFloat32(0, true);
  if (t === 2 && v.length === 12) return [dv.getFloat32(0, true), dv.getFloat32(4, true), dv.getFloat32(8, true)];
  if (t === 3) { let s = ''; for (const c of v) { if (!c) break; s += String.fromCharCode(c); } return s; }
  if (t === 5 && v.length % 2 === 0) return Array.from({ length: v.length / 2 }, (_, i) => dv.getUint16(i * 2, true));
  return v.slice();
}

/** A sector's elevator floors in TransportSpace order (TSID 0..n-1). */
export interface TransportSpace { id: number; group: number; floor: number; region: number; rel: number[] }

export function transportSpaces(classes: Map<string, CodClass>): TransportSpace[] {
  const ts = classes.get('TransportSpace')?.instances ?? [];
  const n = (x: CodValue | undefined) => (typeof x === 'number' ? x : 0);
  return ts.map((s) => ({ id: n(s.TSID), group: n(s.TSGI), floor: n(s.TSSI), region: n(s.TSPI), rel: Array.isArray(s.TSRP) ? s.TSRP : [0, 0, 0] }))
    .sort((a, b) => a.id - b.id);
}
