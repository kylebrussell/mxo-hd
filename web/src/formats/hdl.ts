/**
 * .hdl hardline networks (packed, one per world: e.g. resource/worlds/final_world/slums_barrens_full.hdl). The client
 * draws its hardline map from these, so the ids, names and places are the ones the player picks from, and the ones the
 * server's 6c / 80 fb / 81 8e / 80 ff use (mxo-hd data/hardline_network.csv is made from the same files).
 *
 * Layout (mxo-hd research/world-data/hdl_network.py and docs/WORLD-DATA.md, read-only; checked against the install by
 * tools/probe-hdl.ts):
 *   u32 0x18faeb0a, u16 1, u16 1, padding, then a schema of named fields with defaults (Next Hardline ID, Next ID,
 *   Hardline { HID, Socket GUID, Position, Offset, Portals, Type, Destination ID, Flags, FriendlyNameID }).
 *   The data starts at the second `07 "Next ID"`: a node, then (u32 1, node "Hardline") per hardline to the end.
 *   node = u8 name length, name, u32 field count, then per field u32 index, u32 value count, values of
 *   (u32 type, value): 1 u8, 2 u32, 4 three f32, 5 a 16-byte GUID.
 * Hardline fields: 0 HID, 1 GUID, 2 Position (the booth), 3 Offset (arrival = Position + Offset), 4 Portals,
 * 5 Type, 6 Destination ID, 7 Flags, 8 FriendlyNameID (st_hardlinenames, src/ui/install/sta.ts STA.hardlineNames).
 */

export type HdlValue = number | [number, number, number] | string;

export interface Hardline {
  id: number;
  guid: string;
  /** The booth. */
  pos: [number, number, number];
  offset: [number, number, number];
  /** Where a player arriving here stands: booth + offset (retail; HardlineNetwork spot). */
  spot: [number, number, number];
  type: number;
  flags: number;
  /** st_hardlinenames string id, 0 for the unnamed test entries. */
  nameId: number;
  portals: [number, number, number][];
}

export interface HardlineNetwork { nextId: number; hardlines: Hardline[] }

const NEXT_ID = [0x07, ...Array.from('Next ID', (c) => c.charCodeAt(0))];

function findAll(d: Uint8Array, pat: number[]): number[] {
  const out: number[] = [];
  outer: for (let i = 0; i + pat.length <= d.length; i++) {
    for (let j = 0; j < pat.length; j++) if (d[i + j] !== pat[j]) continue outer;
    out.push(i);
  }
  return out;
}

interface Node { name: string; fields: Map<number, HdlValue[]>; end: number }

function node(d: Uint8Array, v: DataView, p: number): Node {
  const n = d[p];
  let name = '';
  for (let i = 0; i < n; i++) name += String.fromCharCode(d[p + 1 + i]);
  p += 1 + n;
  const nf = v.getUint32(p, true); p += 4;
  if (nf > 64) throw new Error(`hdl: ${nf} fields in node ${name}`);
  const fields = new Map<number, HdlValue[]>();
  for (let f = 0; f < nf; f++) {
    const idx = v.getUint32(p, true), cnt = v.getUint32(p + 4, true); p += 8;
    if (cnt > 4096) throw new Error(`hdl: ${cnt} values in field ${idx}`);
    const vals: HdlValue[] = [];
    for (let k = 0; k < cnt; k++) {
      const t = v.getUint32(p, true); p += 4;
      if (t === 1) { vals.push(d[p]); p += 1; }
      else if (t === 2) { vals.push(v.getUint32(p, true)); p += 4; }
      else if (t === 4) { vals.push([v.getFloat32(p, true), v.getFloat32(p + 4, true), v.getFloat32(p + 8, true)]); p += 12; }
      else if (t === 5) { vals.push(Array.from(d.subarray(p, p + 16), (b) => b.toString(16).padStart(2, '0')).join('')); p += 16; }
      else throw new Error(`hdl: value type ${t} at 0x${(p - 4).toString(16)}`);
      if (p > d.length) throw new RangeError('hdl: node overruns the file');
    }
    fields.set(idx, vals);
  }
  return { name, fields, end: p };
}

const num = (f: Map<number, HdlValue[]>, i: number) => { const x = f.get(i)?.[0]; return typeof x === 'number' ? x : 0; };
const vec = (f: Map<number, HdlValue[]>, i: number): [number, number, number] => {
  const x = f.get(i)?.[0];
  return Array.isArray(x) ? [x[0], x[1], x[2]] : [0, 0, 0];
};

function parseFrom(d: Uint8Array, start: number): HardlineNetwork {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const root = node(d, v, start);
  let p = root.end;
  const hardlines: Hardline[] = [];
  while (p < d.length) {
    p += 4; // u32 1
    const h = node(d, v, p);
    if (h.name !== 'Hardline') throw new Error(`hdl: expected a Hardline node, got "${h.name}"`);
    p = h.end;
    const pos = vec(h.fields, 2), offset = vec(h.fields, 3);
    const guid = h.fields.get(1)?.[0];
    hardlines.push({
      id: num(h.fields, 0), guid: typeof guid === 'string' ? guid : '', pos, offset,
      spot: [pos[0] + offset[0], pos[1] + offset[1], pos[2] + offset[2]],
      type: num(h.fields, 5), flags: num(h.fields, 7), nameId: num(h.fields, 8) >>> 0,
      portals: (h.fields.get(4) ?? []).filter((x): x is [number, number, number] => Array.isArray(x) && (x[0] !== 0 || x[1] !== 0 || x[2] !== 0)),
    });
  }
  if (p !== d.length) throw new Error('hdl: trailing bytes');
  return { nextId: num(root.fields, 0), hardlines };
}

/** Parses a .hdl. The schema's own `Next ID` comes first; the data starts at a later occurrence. */
export function parseHdl(d: Uint8Array): HardlineNetwork {
  const at = findAll(d, NEXT_ID);
  let err: unknown = new Error('hdl: no "Next ID" node');
  // The second occurrence in every install file; try the later ones too (and the first, for a schema-less file).
  for (const p of [...at.slice(1), at[0]].filter((x) => x !== undefined)) {
    try { return parseFrom(d, p); } catch (e) { err = e; }
  }
  throw err;
}

/** The hardline whose booth is nearest to (x, z), as the server's HardlineNetwork.Nearest (named ones only by default). */
export function nearestHardline(list: readonly Hardline[], x: number, z: number, named = true): Hardline | undefined {
  let best: Hardline | undefined, bd = Infinity;
  for (const h of list) {
    if (named && !h.nameId) continue;
    const d = (h.pos[0] - x) ** 2 + (h.pos[2] - z) ** 2;
    if (d < bd) { bd = d; best = h; }
  }
  return best;
}
