/**
 * Read-only check of the interior nav decoder against a local install. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-interior-nav.ts [MxO folder] [world] [x z y ...]
 * Per sector: parses the .sidi interior placements record by record, and compares their count and order with the
 * shape scan mxo-hd's navmesh.py uses (the server's region numbering comes from that scan). Parses every placed .iprf's
 * INAV, counts its edge links, and measures how indoor polygons meet outdoor ones (doorways). Then locates the points.
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { NavWorld, WALL, parseNav, type NavPolygon } from '../src/world/nav';
import { parseInteriorPlacements, parseIprfNav, placePolygons, type InteriorPlacement } from '../src/world/interior-nav';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[3] ?? 'slums';
const pts = process.argv.slice(4).map(Number);

const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[world]));

/** navmesh.py placements(): candidates found by shape. */
const PREFAB_PACKS = new Set([0x04, 0x06, 0x08, 0x0c, 0x1a, 0x2c, 0x32, 0x38, 0x70, 0x82, 0x8a, 0x8e, 0x92, 0x98, 0xa4, 0xa8, 0xac, 0xba]);
function scan(d: Uint8Array): number[] {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const out: number[] = [];
  let last = -24;
  for (let s = 0; s + 4 <= d.length; s++) {
    if (!(d[s] <= 3 && d[s + 1] === 0 && d[s + 2] === 0 && d[s + 3] === 0)) continue;
    const i = s - 22;
    if (i < last + 24 || i < 0 || i + 26 > d.length) continue;
    const b = Array.from({ length: 9 }, (_, k) => dv.getInt16(i + 4 + 2 * k, true));
    if (b[3] < b[6] && b[4] < b[7] && b[5] < b[8] && 0 < b[7] - b[4] && b[7] - b[4] <= 2000 && b[6] - b[3] <= 3300 &&
        b[8] - b[5] <= 3300 && (b[0] === b[3] || b[0] === b[6]) && (b[2] === b[5] || b[2] === b[8]) && b[1] === b[4]) {
      const rid = dv.getUint32(i, true);
      if (store.has(rid) || (PREFAB_PACKS.has(rid >>> 24) && !(rid & 0x00ff0000) &&
          [0, 1, 2].every((j) => (b[6 + j] - b[3 + j]) % 20 === 0))) { out.push(rid); last = i; }
    }
  }
  return out;
}

const st = { sectors: 0, withSidi: 0, sidiFailed: 0, placements: 0, scanEqual: 0, scanDiffer: 0, prefabs: 0, prefabsMissing: 0,
  iprfFailed: 0, withInav: 0, inavPolys: 0, inavEdges: 0, inavWalls: 0, inavLocal: 0, inavLocalOk: 0, inavOther: 0,
  doorEdges: 0, doorEdgesWall: 0, doorEdgesOpen: 0, overlapOutdoor: 0, ms: 0 };
const otherLinks = new Map<string, number>();
const errs = new Map<string, number>();
const scanKinds = new Map<string, number>();
const gaps: number[] = [];
const outdoorDoorLinks = new Map<string, number>();
const inavCache = new Map<number, NavPolygon[] | null>();
const nav = new NavWorld();
const t0 = performance.now();
// AREA=x,z,r limits the whole run to sectors within r of (x, z) (default: the district).
const area = process.env.AREA?.split(',').map(Number);
const near = (i: { min: number[]; max: number[] }, x: number, z: number, r: number) =>
  Math.max(i.min[0] - x, 0, x - i.max[0]) ** 2 + Math.max(i.min[2] - z, 0, z - i.max[2]) ** 2 <= r * r;
for (const s of sectors) {
  if (area && !near(s, area[0], area[1], area[2])) continue;
  st.sectors++;
  if (!s.nav || !store.has(s.nav)) continue;
  const n = parseNav(await store.read(s.nav));
  let placements: InteriorPlacement[] = [];
  if (s.sidi && store.has(s.sidi)) {
    st.withSidi++;
    const bytes = await store.read(s.sidi);
    try { placements = parseInteriorPlacements(bytes); } catch (e) {
      st.sidiFailed++; const k = (e as Error).message.slice(0, 50); errs.set(k, (errs.get(k) ?? 0) + 1);
    }
    const sc = scan(bytes);
    if (sc.length === placements.length && sc.every((r, i) => r === placements[i].rid)) st.scanEqual++;
    else {
      st.scanDiffer++;
      let k = 0;
      while (k < sc.length && k < placements.length && sc[k] === placements[k].rid) k++;
      const key = sc.length > placements.length ? (k === placements.length ? 'extra at end' : 'extra inside') : sc.length < placements.length ? (k === sc.length ? 'missing at end' : 'missing inside') : 'reordered';
      scanKinds.set(key, (scanKinds.get(key) ?? 0) + 1);
      if (st.scanDiffer <= 5) console.log('scan differs', s.name, s.index, 'scan', sc.length, 'exact', placements.length, 'first mismatch', k, key);
    }
  }
  st.placements += placements.length;
  const interiors: NavPolygon[][] = [];
  for (const p of placements) {
    let polys = inavCache.get(p.rid);
    if (polys === undefined) {
      st.prefabs++;
      if (!store.has(p.rid)) { st.prefabsMissing++; polys = null; }
      else try { polys = parseIprfNav(await store.read(p.rid)); } catch (e) {
        st.iprfFailed++; polys = null; const k = (e as Error).message.slice(0, 50); errs.set(k, (errs.get(k) ?? 0) + 1);
      }
      if (polys) {
        st.withInav++;
        for (const q of polys) {
          st.inavPolys++;
          q.edges.forEach((e, i) => {
            st.inavEdges++;
            if (e.region === WALL) { st.inavWalls++; return; }
            const t = polys![e.polygon];
            if (e.region === 0 && t) {
              st.inavLocal++;
              const u = q.edges[(i + 1) % q.edges.length];
              if (t.edges.some((f, j) => { const g = t.edges[(j + 1) % t.edges.length]; return Math.hypot(f.x - u.x, f.z - u.z) < 0.5 && Math.hypot(g.x - e.x, g.z - e.z) < 0.5; })) st.inavLocalOk++;
              return;
            }
            st.inavOther++;
            const k = `r${e.region.toString(16)}`;
            otherLinks.set(k, (otherLinks.get(k) ?? 0) + 1);
          });
        }
      }
      inavCache.set(p.rid, polys);
    }
    interiors.push(polys ? placePolygons(polys, p) : []);
  }
  nav.add(s, { regions: [...n.regions, ...interiors] }, n.regions.length);
}
// Doorways: an indoor polygon edge whose midpoint, stepped 5 units outward, lies on an outdoor polygon at about the same floor.
const [cx, cz, radius] = (process.env.DOOR_AREA ?? '17620,3093,8000').split(',').map(Number);
for (const sec of nav.sectors) {
  const i = sec.info;
  if (Math.max(i.min[0] - cx, 0, cx - i.max[0]) ** 2 + Math.max(i.min[2] - cz, 0, cz - i.max[2]) ** 2 > radius * radius) continue;
  const out = sec.outdoorRegions;
  for (let g = out; g < sec.nav.regions.length; g++) for (const q of sec.nav.regions[g]) q.edges.forEach((e, i) => {
    const u = q.edges[(i + 1) % q.edges.length];
    const ex = u.x - e.x, ez = u.z - e.z, len = Math.hypot(ex, ez);
    if (len < 1) return;
    const nx = (q.winding * ez) / len, nz = (-q.winding * ex) / len;
    const mx = (e.x + u.x) / 2 + nx * 5 + sec.originX, mz = (e.z + u.z) / 2 + nz * 5 + sec.originZ;
    const floor = -(q.a * (mx - sec.originX - nx * 5) + q.c * (mz - sec.originZ - nz * 5) + q.d) / q.b;
    const h = nav.locateFeet(mx, floor, mz, 30);
    if (h && h.region < h.sector.outdoorRegions) {
      st.doorEdges++;
      if (e.region === WALL) st.doorEdgesWall++; else st.doorEdgesOpen++;
      // Gap between the indoor edge and the outdoor floor, along the outward normal (0.25-unit steps).
      let gap = 0;
      for (; gap <= 5; gap += 0.25) {
        const g2 = nav.locateFeet(mx - nx * (5 - gap), floor, mz - nz * (5 - gap), 30);
        if (g2 && g2.region < g2.sector.outdoorRegions) break;
      }
      gaps.push(gap);
      // The outdoor polygon's edge nearest the indoor edge's midpoint: what does it link to?
      const p = h.poly, lx = mx - h.sector.originX, lz = mz - h.sector.originZ;
      let best = Infinity, link = '';
      p.edges.forEach((f, j) => {
        const g2 = p.edges[(j + 1) % p.edges.length];
        const d = Math.hypot((f.x + g2.x) / 2 - lx, (f.z + g2.z) / 2 - lz);
        if (d < best) { best = d; link = f.region === WALL ? 'wall' : f.region >= 0x1000 ? 'side' : 'open'; }
      });
      outdoorDoorLinks.set(link, (outdoorDoorLinks.get(link) ?? 0) + 1);
      if (st.doorEdges <= +(process.env.SHOW ?? 4)) console.log('door edge', sec.info.name, 'region', g, 'link', e.region.toString(16), e.polygon.toString(16), 'at', mx.toFixed(0), floor.toFixed(0), mz.toFixed(0));
    }
  });
}
st.ms = Math.round(performance.now() - t0);
console.log(JSON.stringify(st));
console.log('doorway gaps', gaps.sort((a, b) => a - b).join(' '));
console.log('scan vs exact', Object.fromEntries(scanKinds), 'outdoor edge at doorways', Object.fromEntries(outdoorDoorLinks));
console.log('other links', Object.fromEntries([...otherLinks].sort((a, b) => b[1] - a[1]).slice(0, 20)));
if (errs.size) console.log('errors', Object.fromEntries(errs));
for (let i = 0; i + 2 < pts.length; i += 3) {
  const [x, z, y] = [pts[i], pts[i + 1], pts[i + 2]];
  const h = nav.locate(x, y, z);
  console.log(`(${x}, ${y}, ${z}):`, h
    ? `sector ${h.sector.info.index} ${h.sector.info.name} ${h.region >= h.sector.outdoorRegions ? 'indoor' : 'outdoor'} region ${h.region} polygon ${h.polygon} floor ${h.floorY.toFixed(2)}`
    : 'no polygon');
}
