/**
 * Read-only probe of interior prefabs: walks every sector's .sidi in a world, parses every referenced .iprf and
 * checks the placement transform against the sidi boxes and the INAV floors. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-iprf.ts [world] [MxO folder]
 *   npx vite-node tools/probe-iprf.ts all      (every .iprf in rezmap.ltb, no placements)
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { parseSid, quarterTurn } from '../src/formats/sid';
import { InteriorInstance, parseInteriorInstances } from '../src/formats/sidi';
import { Iprf, parseIprf } from '../src/formats/iprf';
import { mergeMaterialLibraries } from '../src/formats/mla';
import { parseTxa } from '../src/formats/txa';
import { ridHex } from '../src/formats/rezmap';

const world = process.argv[2] ?? 'tutorial';
const root = process.argv[3] ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const t0 = performance.now();
const store = await AssetStore.open(new NodeFS(root));
const errors = new Map<string, number>();
const err = (k: string) => errors.set(k, (errors.get(k) ?? 0) + 1);
const msg = (e: unknown) => (e as Error).message.replace(/0x[0-9a-f]+|\d+/g, '#').slice(0, 90);

const iprfs = new Map<number, Iprf | null>();
const lite = { rooms: 0, roomsWithLightmaps: 0, layers: 0, texels: 0, lit: 0, ownLayer: 0, lights: 0, dims: new Map<string, number>() };
async function getIprf(rid: number): Promise<Iprf | null> {
  if (iprfs.has(rid)) return iprfs.get(rid)!;
  let p: Iprf | null = null;
  if (!store.has(rid)) err('iprf rid missing from rezmap');
  else {
    try {
      p = parseIprf(await store.read(rid));
      for (const r of p.rooms) {
        lite.rooms++; lite.lights += r.lights.length;
        if (r.lightmaps.length) lite.roomsWithLightmaps++;
        if (r.lightmaps.some((l) => l.group === r.index)) lite.ownLayer++;
        for (const l of r.lightmaps) {
          lite.layers++; lite.texels += l.pixels.length;
          for (const v of l.pixels) if (v) lite.lit++;
          const k = `${l.width}x${l.height}`; lite.dims.set(k, (lite.dims.get(k) ?? 0) + 1);
        }
      }
    } catch (e) { err('iprf: ' + msg(e)); }
  }
  iprfs.set(rid, p);
  return p;
}

const lta = async () => {
  // every .iprf: the stale .lta still has correct rid -> path names
  const text = new TextDecoder('latin1').decode(await store.readPath('rezmap.lta'));
  return [...text.matchAll(/^([0-9A-F]{8}) [0-9A-F]{8} "[^"]*\.iprf"/gm)].map((m) => parseInt(m[1], 16));
};

if (world === 'all') {
  const rids = await lta();
  let fmt = new Map<string, number>(), tris = 0, meshes = 0, rooms = 0, inav = 0;
  for (const rid of rids) {
    const p = await getIprf(rid);
    if (!p) continue;
    rooms += p.rooms.length; meshes += p.meshes.length; if (p.inav) inav++;
    for (const m of p.meshes) { tris += m.triangleCount; const k = '0x' + m.format.toString(16); fmt.set(k, (fmt.get(k) ?? 0) + 1); }
  }
  const ok = [...iprfs.values()].filter(Boolean).length;
  console.log({ iprf: rids.length, ok, fail: rids.length - ok, rooms, meshes, formats: Object.fromEntries(fmt), triangles: tris, withInav: inav,
    lite: { ...lite, dims: Object.fromEntries(lite.dims), litFraction: +(lite.lit / lite.texels).toFixed(3) }, ms: Math.round(performance.now() - t0) });
  console.log('errors', Object.fromEntries(errors));
  process.exit(0);
}

const mats = mergeMaterialLibraries(await store.readMaterialLibraries());
const sectors = parseMetr(await store.readPath(WORLDS[world]));
const st = { sectors: sectors.length, sidi: 0, sidiFail: 0, noSidi: 0, instances: 0, roomsPerInstance: new Map<number, number>(), triangles: 0,
  slotsUsed: 0, slotsWithToken: 0, slotsEmpty: 0, slotsRoom0Fallback: 0, tokensResolved: 0, tokensNoBase: 0, tokensMissing: 0, gameObjects: 0, props: 0, imapMissing: 0 };
const textures = new Set<number>();
const missingTokens = new Map<string, number>();
// placement checks
const place = { checked: 0, boxWithin: 0, boxMaxErr: 0, boxSets: 0, boxCountEqual: 0, boxesChecked: 0, boxesFound: 0, roomChecked: 0, roomInBox: 0, roomMaxErr: 0, floorsChecked: 0, floorsOnMesh: 0, floorMaxErr: 0, inExterior: 0, exteriorChecked: 0 };
const examples: string[] = [];

function placedBounds(p: Iprf, ii: InteriorInstance): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const m of p.meshes) {
    for (let k = 0; k < m.vertices.length; k += 8) {
      const [x, z] = quarterTurn(m.vertices[k], m.vertices[k + 2], ii.rotation);
      const v = [x + ii.pivot[0], m.vertices[k + 1] + ii.pivot[1], z + ii.pivot[2]];
      for (let a = 0; a < 3; a++) { if (v[a] < min[a]) min[a] = v[a]; if (v[a] > max[a]) max[a] = v[a]; }
    }
  }
  return { min, max };
}
const turnBox = (min: number[], max: number[], ii: InteriorInstance) => {
  const c = [quarterTurn(min[0], min[2], ii.rotation), quarterTurn(max[0], max[2], ii.rotation)];
  return {
    min: [Math.min(c[0][0], c[1][0]) + ii.pivot[0], min[1] + ii.pivot[1], Math.min(c[0][1], c[1][1]) + ii.pivot[2]],
    max: [Math.max(c[0][0], c[1][0]) + ii.pivot[0], max[1] + ii.pivot[1], Math.max(c[0][1], c[1][1]) + ii.pivot[2]],
  };
};

for (const s of sectors) {
  if (!store.has(s.sidi)) { st.noSidi++; continue; }
  let list: InteriorInstance[];
  try { list = parseInteriorInstances(await store.read(s.sidi)); st.sidi++; } catch (e) { st.sidiFail++; err('sidi: ' + msg(e)); continue; }
  let exterior: { min: number[]; max: number[] }[] = [];
  if (list.length && store.has(s.sid)) {
    try { exterior = parseSid(await store.read(s.sid)).prefabs.map((e) => ({ min: e.boxMin, max: e.boxMax })); } catch { /* sid errors are probe-install's job */ }
  }
  for (const ii of list) {
    st.instances++;
    st.roomsPerInstance.set(ii.rooms.length, (st.roomsPerInstance.get(ii.rooms.length) ?? 0) + 1);
    st.gameObjects += ii.gameObjects.length; st.props += ii.props.length;
    if (!store.has(ii.imap)) st.imapMissing++;
    const p = await getIprf(ii.rid);
    if (!p) continue;
    st.triangles += p.meshes.reduce((a, m) => a + m.triangleCount, 0);
    if (ii.rooms.length !== p.rooms.length) err('sidi room count != iprf room count');
    for (const room of p.rooms) {
      for (const slot of new Set([...room.meshes, ...room.surfaces].map((m) => m.slot))) {
        st.slotsUsed++;
        const own = ii.rooms[room.index]?.tokens[slot] ?? '';
        if (!own) { st.slotsEmpty++; if (ii.rooms[0]?.tokens[slot]) st.slotsRoom0Fallback++; continue; }
        st.slotsWithToken++;
        const m = mats.get(own);
        if (m) { st.tokensResolved++; if (m.base) textures.add(m.base); else st.tokensNoBase++; }
        else { st.tokensMissing++; missingTokens.set(own, (missingTokens.get(own) ?? 0) + 1); }
      }
    }
    // 1. placed mesh bounds vs the sidi box (both sector-local)
    const b = placedBounds(p, ii);
    if (isFinite(b.min[0])) {
      place.checked++;
      let e = 0;
      for (let a = 0; a < 3; a++) e = Math.max(e, ii.boxMin[a] - b.min[a], b.max[a] - ii.boxMax[a]);
      if (e <= 10) place.boxWithin++;
      place.boxMaxErr = Math.max(place.boxMaxErr, e);
      if (examples.length < 6 && ii.rotation && p.meshes.length) {
        examples.push(`${s.name} ${ridHex(ii.rid)} rot ${ii.rotation} pivot ${ii.pivot} sidi box ${ii.boxMin}..${ii.boxMax} placed mesh ${b.min.map(Math.round)}..${b.max.map(Math.round)}`);
      }
    }
    // 2. the sidi boxes vs the iprf's IRBH room boxes, placed (sector-local)
    {
      const key = (b: { min: number[]; max: number[] }) => [...b.min, ...b.max].map(Math.round).join(',');
      const placed = new Set(p.rooms.flatMap((r) => r.boxes).map((b) => key(turnBox(b.min, b.max, ii))));
      place.boxSets++;
      if (ii.boxes.length === placed.size) place.boxCountEqual++;
      let found = 0;
      for (const b of ii.boxes) if (placed.has(key(b))) found++;
      place.boxesChecked += ii.boxes.length; place.boxesFound += found;
      // and every room's IBLK bounds, placed, should sit inside the sidi box
      for (const r of p.rooms) {
        if (!r.meshes.length) continue;
        const t = turnBox(r.min, r.max, ii);
        place.roomChecked++;
        let e = 0;
        for (let a = 0; a < 3; a++) e = Math.max(e, ii.boxMin[a] - t.min[a], t.max[a] - ii.boxMax[a]);
        if (e <= 10) place.roomInBox++;
        place.roomMaxErr = Math.max(place.roomMaxErr, e);
      }
    }
    // 3. INAV floors: every flat nav polygon should lie on an upward-facing triangle at the same height
    if (p.inav) {
      const floors: number[] = [];
      for (const m of p.meshes) for (let k = 0; k < m.vertices.length; k += 8) if (m.vertices[k + 4] > 0.99) floors.push(m.vertices[k + 1]);
      floors.sort((x, y) => x - y);
      for (const poly of p.inav.slice(0, 64)) {
        const [a, bb, c, d] = poly.plane;
        if (Math.abs(bb) < 0.99) continue;
        const [x, z] = poly.vertices[0];
        const y = -(a * x + c * z + d) / bb;
        let lo = 0, hi = floors.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (floors[mid] < y) lo = mid + 1; else hi = mid; }
        const near = Math.min(Math.abs((floors[lo] ?? Infinity) - y), Math.abs((floors[lo - 1] ?? Infinity) - y));
        place.floorsChecked++;
        if (near <= 1) place.floorsOnMesh++;
        if (isFinite(near)) place.floorMaxErr = Math.max(place.floorMaxErr, near);
      }
    }
    // 4. the interior should sit inside (or touch) some exterior prefab box of the same sector
    if (exterior.length) {
      place.exteriorChecked++;
      const c = [0, 1, 2].map((a) => (ii.boxMin[a] + ii.boxMax[a]) / 2);
      if (exterior.some((e) => [0, 1, 2].every((a) => c[a] >= e.min[a] - 10 && c[a] <= e.max[a] + 10))) place.inExterior++;
    }
  }
}

let texOk = 0, texFail = 0, texMissing = 0;
for (const t of textures) {
  if (!store.has(t)) { texMissing++; continue; }
  try { parseTxa(await store.read(t)); texOk++; } catch { texFail++; }
}
const ok = [...iprfs.values()].filter(Boolean).length;
console.log(world, {
  ...st, roomsPerInstance: Object.fromEntries([...st.roomsPerInstance].sort((a, b) => a[0] - b[0]).slice(0, 8)),
  uniqueIprf: iprfs.size, iprfOk: ok, iprfFail: iprfs.size - ok,
  textures: textures.size, texOk, texFail, texMissing,
  missingTokens: Object.fromEntries([...missingTokens].slice(0, 12)),
  lite: { ...lite, dims: Object.fromEntries(lite.dims), litFraction: +(lite.lit / Math.max(1, lite.texels)).toFixed(3) },
  placement: place,
  bytesRead: store.bytesRead, ms: Math.round(performance.now() - t0),
});
for (const e of examples) console.log('  ' + e);
console.log('errors', Object.fromEntries(errors));
