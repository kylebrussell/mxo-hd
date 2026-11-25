import { Reader } from './bin';

/**
 * resource/music/music.mfb: the client's music graph (themes of DirectMusic segments, and which themes each designer
 * "music group" uses). Little-endian; `pstr` = u8 length + Latin-1 chars. The 7.6005 file (200,341 bytes) parses
 * exactly to EOF with this layout (tools/probe-music.ts):
 *
 *   u16 version (4), u16 magic 0xdead, u16 themeCount (41)
 *   theme x themeCount:
 *     pstr name                                   e.g. "Combat", "RichlandAM", "Loading Area"
 *     u16 n, n x u32 entry node ids               Combat lists 24 (one per intro); most themes 0 = start at node 1
 *     u16 nodeCount, node x nodeCount:
 *       u32 id, u32 a (always 0), u32 next node id, u32 b (0 on the 28 intro/entry nodes, else 1), u32 c (always 1),
 *       u8 d (always 0)
 *       u16 n (always 1), n x pstr segment file   e.g. "GrillD1.sgt"
 *       u16 n, n x { pstr target theme, u16 (always 1), u32 (always 1), pstr transition segment }
 *   u16 0, u16 groupCount (77)
 *   group x groupCount: pstr designer name, char[4] code (the sector property Boundary/Info/Music Group as text),
 *     pstr indoor theme, pstr combat theme, pstr day theme, pstr night theme, u32 p, u32 q
 *     (p/q are string ids: p on district/archive groups, q on clubs, dungeons and subways).
 */
export interface MusicTransition { target: string; segment: string; u16: number; u32: number }
export interface MusicNode { id: number; a: number; next: number; b: number; c: number; d: number; segments: string[]; transitions: MusicTransition[] }
export interface MusicTheme { name: string; entries: number[]; nodes: Map<number, MusicNode>; order: number[] }
export interface MusicGroup { code: string; name: string; indoor: string; combat: string; day: string; night: string; p: number; q: number }
export interface MusicFile { version: number; themes: Map<string, MusicTheme>; groups: Map<string, MusicGroup> }

export const MFB_MAGIC = 0xdead;

export function parseMusicMfb(bytes: Uint8Array): MusicFile {
  const r = new Reader(bytes);
  const pstr = () => { let s = ''; for (const c of r.bytesAt(r.u8())) s += String.fromCharCode(c); return s; };
  const version = r.u16();
  if (r.u16() !== MFB_MAGIC) throw new Error('mfb: bad magic');
  const themes = new Map<string, MusicTheme>();
  for (let t = r.u16(); t > 0; t--) {
    const name = pstr();
    const entries: number[] = [];
    for (let n = r.u16(); n > 0; n--) entries.push(r.u32());
    const nodes = new Map<number, MusicNode>();
    const order: number[] = [];
    for (let n = r.u16(); n > 0; n--) {
      const node: MusicNode = { id: r.u32(), a: r.u32(), next: r.u32(), b: r.u32(), c: r.u32(), d: r.u8(), segments: [], transitions: [] };
      for (let k = r.u16(); k > 0; k--) node.segments.push(pstr());
      for (let k = r.u16(); k > 0; k--) {
        const target = pstr();
        const u16 = r.u16(), u32 = r.u32();
        node.transitions.push({ target, u16, u32, segment: pstr() });
      }
      nodes.set(node.id, node); order.push(node.id);
    }
    themes.set(name, { name, entries, nodes, order });
  }
  r.u16();
  const groups = new Map<string, MusicGroup>();
  for (let n = r.u16(); n > 0; n--) {
    const name = pstr();
    let code = '';
    for (const c of r.bytesAt(4)) code += String.fromCharCode(c);
    groups.set(code, { code, name, indoor: pstr(), combat: pstr(), day: pstr(), night: pstr(), p: r.u32(), q: r.u32() });
  }
  return { version, themes, groups };
}

/** Every segment file the graph names (nodes and transitions). */
export function mfbSegments(m: MusicFile): Set<string> {
  const out = new Set<string>();
  for (const t of m.themes.values()) for (const n of t.nodes.values()) {
    for (const s of n.segments) out.add(s);
    for (const x of n.transitions) out.add(x.segment);
  }
  return out;
}
