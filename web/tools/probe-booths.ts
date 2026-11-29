/**
 * Read-only: hardline booths (goid 592) and elevator panels (goid 6952) among a world's statics (src/world/objects.ts),
 * their gob models, and the elevator shafts as the objects layer groups them (elevatorShaft) against mxo-hd's
 * data/elevator_panels.csv (read-only), which has the client's own TransportGroup/TransportSpace numbering.
 * Prints only.   npx vite-node tools/probe-booths.ts [MxO folder] [world] [max sectors]
 */
import { readFileSync } from 'node:fs';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { ObjectCatalog, ObjectIndex, sectorStatics } from '../src/world/objects';
import { BOOTH_GOID, PANEL_GOID, DISTRICTS } from '../src/net/session';
import { cookedChunks, parseCodf, transportSpaces } from '../src/formats/codf';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[3] ?? 'slums';
const maxSectors = Number(process.argv[4] ?? 100000);
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[world]));
const catalog = await ObjectCatalog.open(store);
for (const g of [BOOTH_GOID, PANEL_GOID]) console.log('goid', g, JSON.stringify(await catalog.look(g)));

const metrId = DISTRICTS.find((d) => d.key === world)?.map ?? 1;
const hd = process.env.MXO_HD ?? 'C:/Users/russe/Developer/mxo-hd';
const csv = new Map<string, { shaft: number; floor: number; floors: number; y: number; region: number }>();
for (const l of readFileSync(`${hd}/hds/bin/Release/net8.0/data/elevator_panels.csv`, 'utf8').split('\n').slice(1)) {
  const f = l.trim().split(',');
  if (f.length < 10 || +f[0] !== metrId) continue;
  // mxoId column: the id's bytes in order (little-endian hex)
  const b = f[2].match(/../g)!.map((x) => parseInt(x, 16));
  const id = (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
  csv.set(`${f[1]}:${id}`, { shaft: +f[4], floor: +f[5], floors: +f[6], y: +f[8], region: +f[3] });
}

const idx = new ObjectIndex();
const chunks = cookedChunks(await store.readPath(WORLDS[world].replace(/\.metr$/, '.cooked_cod')));
console.log(`cooked_cod: ${chunks.length} chunks for ${sectors.length} sectors`);
let booths = 0, panels = 0, n = 0;
for (const s of sectors) {
  if (n++ >= maxSectors) break;
  const read = async (rid: number) => (rid && store.has(rid) ? store.read(rid) : null);
  const list = sectorStatics(s, await read(s.sid), await read(s.sidi));
  idx.addStatics(s.index, list);
  if (chunks[s.index]) idx.setTransportSpaces(s.index, transportSpaces(parseCodf(chunks[s.index])));
  booths += list.filter((o) => o.goid === BOOTH_GOID).length;
  panels += list.filter((o) => o.goid === PANEL_GOID).length;
}
console.log(`${world}: ${n} sectors, ${booths} booth statics, ${panels} panel statics; csv has ${csv.size} panels`);

// Each panel's shaft and floor (from the bottom) by the layer's grouping, against the csv.
let known = 0, floorOk = 0, countOk = 0, missing = 0, regionOk = 0;
const bad: string[] = [];
const seen = new Set<number>();
for (const o of idx.statics) {
  if (o.goid !== PANEL_GOID || seen.has(o.mxoId)) continue;
  seen.add(o.mxoId);
  const row = csv.get(`${o.sector}:${o.mxoId}`);
  if (!row) { missing++; continue; }
  known++;
  const shaft = idx.elevatorShaft(o);
  const me = shaft.find((p) => p.panel.mxoId === o.mxoId);
  const i = me ? me.button - 1 : -1;
  if (i === row.floor) floorOk++;
  if (shaft.length === row.floors) countOk++;
  if (me?.region === row.region) regionOk++;
  if ((i !== row.floor || shaft.length !== row.floors) && bad.length < 12)
    bad.push(`0x${o.mxoId.toString(16)} sector ${o.sector} at ${o.pos.map((v) => v.toFixed(0))}: ours floor ${i}/${shaft.length}, csv ${row.floor}/${row.floors} (y ${row.y})`);
}
console.log(`panels with a csv row: ${known} (${missing} without); floor matches ${floorOk}/${known}, shaft size ${countOk}/${known}, region ${regionOk}/${known}`);
for (const b of bad) console.log('  ' + b);
