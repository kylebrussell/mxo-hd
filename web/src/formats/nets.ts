/**
 * The subway networks of a district: the `NETS` chunk of its `.metr` (mxo-hd docs/WORLD-DATA.md "Subway network",
 * research/world-data/subway_network.py). client.dll's subway map (viewsubwaymap.cpp) reads this chunk and numbers
 * lines and connectors in file order; `81 3c <world> <line> <connector>` sends those numbers.
 *
 *   chunk: <tag 4> <size u32: bytes after the 12-byte header> <info u32: 0x01000000 | children, or 0x8?000000 | size>
 *   NETS:  one CNET per line
 *   CNET:  NDAT  <0x32000518 u32> <line name id u32, st_subway_networks>
 *          CORS  <count u32> count × 52-byte connectors
 *          CTNS  <count u32> count × <a u32> <b u32>: connectors the track joins
 *   connector: <0x32000519 u32> <name id u32, st_subway_locations> <x y z i32> <rotation 4 × f32>
 *              <map_a i32> <map_b i32> <linked universe world i32: 0 for a station> <0 i32>
 */
export type V3 = [number, number, number];

export interface SubwayConnector {
  /** Index in its line: the client's ConnectorID. */
  index: number;
  /** st_subway_locations string id (0 on the test lines). */
  nameId: number;
  pos: V3;
  /** Two small numbers per connector, meaning unknown (docs/WORLD-DATA.md: "its place on the map drawing", a guess). */
  mapA: number;
  mapB: number;
  /** The universe world a link connector leads to ("Downtown", "Richland" …); 0 for a station. */
  link: number;
}

export interface SubwayLine {
  /** Index in the file: the client's NetworkID. */
  index: number;
  /** st_subway_networks string id; 0 on the unnamed test lines. */
  nameId: number;
  connectors: SubwayConnector[];
  /** Track segments as connector index pairs (CTNS). */
  tracks: [number, number][];
}

/** String table rids: their ids are the u32 the records carry in front of each name id. */
export const SUBWAY_STRINGS = { networks: 0x32000518, locations: 0x32000519 } as const;
const CONNECTOR_BYTES = 52;

const tag = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

function* chunks(b: Uint8Array, dv: DataView, o: number, end: number) {
  while (o + 12 <= end) {
    const size = dv.getUint32(o + 4, true);
    const body = o + 12;
    if (body + size > end) return;
    yield { tag: tag(b, o), info: dv.getUint32(o + 8, true), body, end: body + size };
    o = body + size;
  }
}

/** The byte offset of the `NETS` container (the first `NETS` whose header is a container that fits), or -1. */
export function findNets(b: Uint8Array): number {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = b.indexOf(0x4e); i >= 0 && i + 12 <= b.length; i = b.indexOf(0x4e, i + 1)) {
    if (b[i + 1] !== 0x45 || b[i + 2] !== 0x54 || b[i + 3] !== 0x53) continue;
    const size = dv.getUint32(i + 4, true), info = dv.getUint32(i + 8, true);
    if ((info & 0xff000000) === 0x01000000 && i + 12 + size <= b.length) return i;
  }
  return -1;
}

/** Every line of a district's `.metr` (empty when it has no NETS chunk, e.g. the constructs). */
export function parseSubwayNets(b: Uint8Array): SubwayLine[] {
  const at = findNets(b);
  if (at < 0) return [];
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: SubwayLine[] = [];
  for (const net of chunks(b, dv, at + 12, at + 12 + dv.getUint32(at + 4, true))) {
    if (net.tag !== 'CNET') continue;
    const line: SubwayLine = { index: out.length, nameId: 0, connectors: [], tracks: [] };
    for (const c of chunks(b, dv, net.body, net.end)) {
      if (c.tag === 'NDAT' && c.end - c.body >= 8) line.nameId = dv.getUint32(c.body + 4, true);
      else if (c.tag === 'CORS' && c.end - c.body >= 4) {
        const n = dv.getUint32(c.body, true);
        for (let i = 0; i < n && c.body + 4 + (i + 1) * CONNECTOR_BYTES <= c.end; i++) {
          const r = c.body + 4 + i * CONNECTOR_BYTES;
          line.connectors.push({
            index: i,
            nameId: dv.getUint32(r + 4, true),
            pos: [dv.getInt32(r + 8, true), dv.getInt32(r + 12, true), dv.getInt32(r + 16, true)],
            mapA: dv.getInt32(r + 36, true), mapB: dv.getInt32(r + 40, true), link: dv.getInt32(r + 44, true),
          });
        }
      } else if (c.tag === 'CTNS' && c.end - c.body >= 4) {
        const n = dv.getUint32(c.body, true);
        for (let i = 0; i < n && c.body + 4 + (i + 1) * 8 <= c.end; i++) line.tracks.push([dv.getUint32(c.body + 4 + i * 8, true), dv.getUint32(c.body + 8 + i * 8, true)]);
      }
    }
    out.push(line);
  }
  return out;
}

/**
 * The connector the map opens at: the client looks for the line and connector within 2000 units of the position
 * the server sent (81 3a); with none the map stays shut (mxo-hd docs/CLIENT-ACTIONS.md "Subway in detail").
 */
export function connectorNear(lines: SubwayLine[], p: readonly number[], within = 2000): { line: SubwayLine; connector: SubwayConnector; d: number } | null {
  let best: { line: SubwayLine; connector: SubwayConnector; d: number } | null = null;
  for (const line of lines) for (const c of line.connectors) {
    const d = Math.hypot(c.pos[0] - p[0], c.pos[1] - p[1], c.pos[2] - p[2]);
    if (d <= within && (!best || d < best.d)) best = { line, connector: c, d };
  }
  return best;
}

/** The three cities' universe world ids (resource/worlds/universe.btb), which `81 3c` sends, by `.metr` path. */
export const SUBWAY_WORLDS: { world: number; metr: string; name: string }[] = [
  { world: 12, metr: 'resource/worlds/final_world/slums_barrens_full.metr', name: 'Richland / Westview' },
  { world: 7, metr: 'resource/worlds/final_world/downtown/dt_world.metr', name: 'Downtown' },
  { world: 169, metr: 'resource/worlds/final_world/international/it.metr', name: 'International District' },
];
export const subwayWorldOfMetr = (metr: string | null | undefined) => {
  const m = (metr ?? '').toLowerCase().replace(/\\/g, '/');
  return SUBWAY_WORLDS.find((w) => m.endsWith(w.metr.split('/').pop()!)) ?? null;
};
export const subwayWorld = (world: number) => SUBWAY_WORLDS.find((w) => w.world === world) ?? null;
