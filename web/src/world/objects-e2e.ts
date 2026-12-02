/**
 * The e2e's indoor and world-object check (play.html?e2e, docs/WORLDOBJ.md). From where we stand:
 *   1. pick the nearest interior placement whose INAV mesh climbs (one connected mesh over 300+ units of floor),
 *      route to its highest floor (NavWorld.route) and walk the route at walking speed, sending positions;
 *   2. where a closed door stops the walk (the nav gate), use it (CLIENT_OBJECTINTERACTION_STATIC 80 c8 <mxoId> 03),
 *      wait for the server's door view to say open, and walk on;
 *   3. compare our nav answer with the server's ?sector at the first indoor point, at every 400 units of climb and at
 *      the top, then walk into a wall up there and check we stop on the same floor;
 *   4. put ourselves back where we started (the server takes any position) and keep watching the door's view: the
 *      server closes it (closing, closed) and deletes it about 26 s after the open.
 */
import { NAV_EDGE_F_STRIDE, NAV_POLY_STRIDE, NavWorld, POSITION_ABOVE_FLOOR, floorAt } from './nav';
import { PASSABLE, doorStateName, staticUseRecord, type StaticObject, type WorldObjectsApi } from './objects';

type V3 = [number, number, number];

export interface IndoorContext {
  nav: NavWorld;
  objects: WorldObjectsApi;
  feet(): V3;
  /** Teleport (the next position update carries it). */
  setFeet(p: V3): void;
  walkTo(x: number, z: number): Promise<unknown>;
  navCheck(): Promise<{ match: boolean; [k: string]: unknown }>;
  rpc(bytes: Uint8Array): void;
  log(s: string): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The nearest climbing interior: sector, region and the floor span of its mesh. */
export function climbingInterior(nav: NavWorld, at: V3, minSpan = 300, radius = 8000) {
  let best: { sector: number; region: number; lo: number; hi: number; d: number } | null = null;
  for (const s of nav.sectors) {
    const packed = s.nav.packed;
    if (packed) {
      const { counts, polyStart, poly, edgeCounts, edgeStart, edgeF } = packed;
      for (let g = s.outdoorRegions; g < counts.length; g++) {
        const count = counts[g];
        if (!count) continue;
        const base = polyStart[g];
        let lo = Infinity, hi = -Infinity, cx = 0, cz = 0;
        for (let k = 0; k < count; k++) {
          const pi = base + k;
          const e0 = edgeStart[pi], ne = edgeCounts[pi];
          let sx = 0, sz = 0;
          for (let j = 0; j < ne; j++) {
            const ef = (e0 + j) * NAV_EDGE_F_STRIDE;
            sx += edgeF[ef + 2]; sz += edgeF[ef + 3];
          }
          const x = sx / ne, z = sz / ne;
          const o = pi * NAV_POLY_STRIDE, b = poly[o + 1];
          const f = b === 0 ? -poly[o + 3] : -(poly[o] * x + poly[o + 2] * z + poly[o + 3]) / b;
          lo = Math.min(lo, f); hi = Math.max(hi, f); cx += x; cz += z;
        }
        const d = Math.hypot(cx / count + s.originX - at[0], cz / count + s.originZ - at[2]);
        if (hi - lo >= minSpan && d <= radius && (!best || d < best.d)) best = { sector: s.info.index, region: g, lo, hi, d };
      }
      continue;
    }
    s.nav.regions.forEach((polys, g) => {
      if (g < s.outdoorRegions || !polys.length) return;
      let lo = Infinity, hi = -Infinity, cx = 0, cz = 0;
      for (const p of polys) {
        const x = p.edges.reduce((a, e) => a + e.x, 0) / p.edges.length, z = p.edges.reduce((a, e) => a + e.z, 0) / p.edges.length;
        const f = floorAt(p, x, z);
        lo = Math.min(lo, f); hi = Math.max(hi, f); cx += x; cz += z;
      }
      const d = Math.hypot(cx / polys.length + s.originX - at[0], cz / polys.length + s.originZ - at[2]);
      if (hi - lo >= minSpan && d <= radius && (!best || d < best.d)) best = { sector: s.info.index, region: g, lo, hi, d };
    });
  }
  return best as { sector: number; region: number; lo: number; hi: number; d: number } | null;
}

export async function indoorCheck(ctx: IndoorContext) {
  const { nav, objects } = ctx;
  const f0: V3 = [...ctx.feet()];
  const out: Record<string, any> = { from: f0.map((v) => +v.toFixed(1)), pass: false };
  const target = climbingInterior(nav, f0);
  if (!target) { out.error = 'no climbing interior near'; return out; }
  out.target = { sector: target.sector, region: target.region, floors: [+target.lo.toFixed(0), +target.hi.toFixed(0)], distance: +target.d.toFixed(0) };
  const inTarget = (h: { sector: { info: { index: number } }; region: number }) => h.sector.info.index === target.sector && h.region === target.region;
  // Phase 1: to the nearest polygon of the interior (the search stops there); phase 2: inside it, to its top floor.
  let t0 = performance.now();
  const entry = nav.route(f0, (h) => (inTarget(h) ? Infinity : null), 60000);
  if (!entry) { out.error = 'no route in'; return out; }
  out.route = { entry: { polygons: entry.polygons, searched: entry.searched, ms: Math.round(performance.now() - t0) } };
  ctx.log(`indoor: route into sector ${target.sector} region ${target.region}: ${entry.polygons} polygons (${entry.searched} searched)`);

  const checks: any[] = [];
  const doors: any[] = [];
  let used = null as StaticObject | null;
  let nextCheckFloor = -Infinity, wasIndoors = false, legsBlocked = 0;
  const gate0 = { ...objects.stats };
  const indoorsNow = () => { const p = ctx.feet(); const h = nav.locate(p[0], p[1], p[2]); return h && NavWorld.indoors(h) ? h : null; };
  const blockedAt: number[][] = [];
  const retried: number[][] = [];
  const walkRoute = async (waypoints: [number, number][]) => { for (const [wx, wz] of waypoints) {
    for (let attempt = 0; attempt < 3; attempt++) {
      await ctx.walkTo(wx, wz);
      const p = ctx.feet();
      if (Math.hypot(p[0] - wx, p[2] - wz) < 2) break;
      // Stopped short: a closed door here? Use it and wait for the server to open it.
      const d = objects.doorsNear(p[0], p[1] - POSITION_ABOVE_FLOOR, p[2], 200, 150)[0];
      if (!d) {
        // No door: a second go from where we stopped (a timer-dependent step can end on an edge). A leg that still
        // stops short is a nav fault and fails the check; the retry is reported either way.
        if (attempt === 0) { retried.push([...p.map(Math.round), Math.round(wx), Math.round(wz)]); continue; }
        legsBlocked++; blockedAt.push([...p.map(Math.round), Math.round(wx), Math.round(wz)]); break;
      }
      const before = objects.doorState(d);
      ctx.log(`indoor: stopped at ${p.map((v) => v.toFixed(0)).join(', ')} by door 0x${d.mxoId.toString(16)} (goid ${d.goid}, ${doorStateName(before)}): using it`);
      const sentAt = performance.now();
      ctx.rpc(staticUseRecord(d.mxoId, 3));
      used = d;
      let opened: number | null = null;
      for (let i = 0; i < 50 && opened === null; i++) {
        await sleep(100);
        const st = objects.doorState(d);
        if (st != null && PASSABLE.has(st)) opened = Math.round(performance.now() - sentAt);
      }
      const v = objects.viewOf(d);
      // The drawn door follows the view: update the layer (rAF may be throttled in a hidden tab), let the clip run.
      let drawnOpen: unknown = null;
      if (v?.statik) {
        for (let i = 0; i < 10; i++) { objects.update(0.1, ctx.feet()); await sleep(100); }
        drawnOpen = objects.info(v.statik);
      }
      doors.push({ drawnOpen, mxoId: '0x' + d.mxoId.toString(16), goid: d.goid, stateBefore: doorStateName(before), openedAfterMs: opened, view: v?.entity.view ?? null, viewGoid: v?.entity.goid ?? null, staticMatched: v?.statik?.mxoId === d.mxoId });
      if (opened === null) { legsBlocked++; break; }
    }
    const h = indoorsNow();
    if (h && (!wasIndoors || h.floorY >= nextCheckFloor)) {
      wasIndoors = true;
      nextCheckFloor = h.floorY + 400;
      await sleep(250);
      checks.push(await ctx.navCheck());
    }
  } };
  await walkRoute(entry.waypoints);
  t0 = performance.now();
  const up = nav.route(ctx.feet(), (h) => (inTarget(h) ? h.floorY : null), 60000, undefined, inTarget);
  if (!up) { out.error = 'no route up'; return out; }
  out.route.up = { polygons: up.polygons, searched: up.searched, ms: Math.round(performance.now() - t0), endFloor: +up.end.floorY.toFixed(1) };
  await walkRoute(up.waypoints);
  const top = indoorsNow();
  out.top = top ? { floor: +top.floorY.toFixed(1), region: top.region, serverRegion: NavWorld.serverRegion(top), polygon: top.polygon } : null;
  await sleep(250);
  checks.push(await ctx.navCheck());
  // Walls: walk 3,000 units in each axis direction; a wall (or stairs down, walked on the mesh) must stop us inside.
  const walls: any[] = [];
  if (top) {
    for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      const s: V3 = [...ctx.feet()];
      await ctx.walkTo(s[0] + dx * 3000, s[2] + dz * 3000);
      const e = ctx.feet(), h = nav.locate(e[0], e[1], e[2]);
      walls.push({ dir: [dx, dz], walked: +Math.hypot(e[0] - s[0], e[2] - s[2]).toFixed(1), indoors: !!h && NavWorld.indoors(h), sameMesh: !!h && h.sector === top.sector && h.region === top.region, floorDelta: h ? +(h.floorY - top.floorY).toFixed(1) : null });
      await ctx.walkTo(s[0], s[2]);
    }
    checks.push(await ctx.navCheck());
  }
  out.walls = walls;
  out.checks = checks;
  out.legsBlocked = legsBlocked; out.blockedAt = blockedAt; out.retriedLegs = retried;
  out.gate = { blocks: objects.stats.gateBlocks - gate0.gateBlocks, passes: objects.stats.gatePasses - gate0.gatePasses };
  // Back to the start, then watch the used door's view to its delete.
  ctx.setFeet(f0);
  out.doors = doors;
  if (used) {
    const d = used;
    const t = performance.now();
    while (performance.now() - t < 30000 && objects.viewOf(d)) await sleep(250);
    const v = objects.viewOf(d) ?? [...objects.past].reverse().find((x) => x.statik?.mxoId === d.mxoId);
    const hist = v ? v.history.map((x) => doorStateName(x.state)) : [];
    out.doorLifecycle = { history: hist, deleted: !objects.viewOf(d), info: objects.info(v?.statik ?? d) };
    out.doorLifecycle.pass = hist[0] === 'open' && hist.includes('closed') && out.doorLifecycle.deleted;
  }
  const climbed = !!top && top.floorY - (target.lo) >= 300;
  out.pass = climbed && legsBlocked === 0 && checks.length >= 3 && checks.every((c) => c.match) &&
    walls.length === 4 && walls.every((w) => w.sameMesh && w.walked < 2999) &&
    doors.every((d) => d.openedAfterMs !== null) && (!used || out.doorLifecycle.pass);
  out.usedDoor = !!used;
  return out;
}

