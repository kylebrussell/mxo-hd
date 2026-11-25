/**
 * ?e2e=mission (Stage 8 lane B): a real server mission from start to reward, through the client's own windows,
 * checking every server step on the way. Default: Tyndall's Courier (mxo-hd data/missions/standard_zion_courier.xml:
 * two generated sites, Talk + Get from Leto, Talk + Give to Neris, an elevator ride up and down at each);
 * `&mission=<title>` picks another of Tyndall's.
 *
 *   Contacts List → Call Tyndall (80 94) → offers (80 95/96/97) → the mission's details (80 98 → 80 99) → Confirm
 *   (MissionMoreInfo) → Accept (80 9b) → 80 9c + own-view MissionKey; per phase: the briefing (80 a3), waypoint
 *   (80 9e), goals (80 a0) → walk to the street door of the site (nav route) → use the elevator door (80 c8) → the
 *   operator's line (80 a1) and the ride (own-view teleport) → walk to the NPC → Talk / Get / Give (80 c7 09/0d/0e) →
 *   goal done (80 a0 … 01), item in (5e) or out (5f) → "Goals for this area are complete" (80 a1 0x2600000c) → ride
 *   down with the floor's door → next briefing; at the end 80 a2 (status 00), 80 e6 (mission XP), 80 e5, 80 e4,
 *   the summary box, a level up when one is crossed.
 *
 * Legs the nav mesh can't route are finished by placing the player (the server takes any position: docs/STAGE2.md);
 * the result counts walked and placed legs separately.
 */
import type { MissionState, MissionNpc, ObjectiveRow, Step } from './missions';
import type { MissionMountOptions } from './mission-mount';
import type { NavHit } from '../world/nav';
import * as M from '../net/mission';
import { pageSnapshot, saveEvidence } from './page-snap';

type V3 = [number, number, number];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const r0 = (p: V3 | null | undefined) => (p ? p.map((v) => Math.round(v)) : null);
const flat = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

export interface MissionE2eResult {
  mission: string; pass: boolean; error?: string; ms: number;
  ui: Record<string, unknown>;
  phases: Record<string, unknown>[];
  legs: { to: string; walked: number; placed: boolean; from: number[] | null; end: number[] | null }[];
  end: Record<string, unknown> | null;
  returnedTo?: number[] | null;
  steps: string[];
  problems: string[];
}

export async function missionE2e(o: MissionMountOptions, ms: MissionState, adopted: { at: number; pos: V3 }[], opts: { mission?: string } = {}): Promise<MissionE2eResult> {
  const title = opts.mission ?? 'Courier';
  const t0 = performance.now();
  const start = o.position() ? ([...o.position()!] as V3) : null;
  const out: MissionE2eResult = { mission: title, pass: false, ms: 0, ui: {}, phases: [], legs: [], end: null, steps: [], problems: [] };
  const problems = out.problems;
  const waitFor = <T>(f: () => T | null | undefined | false, what: string, ms_ = 15000) => o.client.waitFor(() => f() || null, what, ms_) as Promise<T>;
  const step = (op: string, since: number, pred: (s: Step) => boolean = () => true) => ms.steps.find((s) => s.at >= since && s.op === op && pred(s));
  const waitStep = (op: string, since: number, what: string, pred?: (s: Step) => boolean, t = 15000) => waitFor(() => step(op, since, pred), what, t);
  const holding = new URLSearchParams(location.search).has('hold');
  /** A screenshot of the 3D view (?snap), and with ?hold a pause for a page screenshot: window.mxoMissionHold names it until cleared. */
  const prefix = title === 'Courier' ? '' : title.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-';
  const snap = async (name_: string) => {
    const name = prefix + name_;
    if (o.snap) {
      // The whole page (3D view and the HUD's windows) when the frame can be had; else play.ts's 3D-only snap.
      const f = o.frame ? await o.frame().catch(() => null) : null;
      const saved = f ? await saveEvidence(name, await pageSnapshot(f.image, f.scene, { skip: ['#panel', '#hud'] }).catch(() => null)) : false;
      if (saved !== true) await o.snap(name);
    }
    if (!holding) return;
    (window as any).mxoMissionHold = name;
    for (let i = 0; i < 300 && (window as any).mxoMissionHold === name; i++) await sleep(100);
    (window as any).mxoMissionHold = null;
  };
  const hud = o.hud();
  const ui = ms.ui;

  // ---------------------------------------------------------------- walking
  /** Route on the nav mesh to within `near` of `to`, walk it; finish by placing the player when it can't. */
  async function go(to: V3, label: string, near = 150) {
    const from = o.position();
    if (!from) throw new Error('not in world');
    if (flat(from, to) <= near && Math.abs(from[1] - to[1]) < 200) return;
    const t = performance.now();
    const centre = (h: NavHit): [number, number] => {
      const e = h.poly.edges; let x = 0, z = 0;
      for (const p of e) { x += p.x; z += p.z; }
      return [x / e.length + h.sector.originX, z / e.length + h.sector.originZ];
    };
    let walked = 0;
    const r = o.nav.route(from, (h) => {
      if (Math.abs(h.floorY + 95 - to[1]) > 250) return null;
      const [cx, cz] = centre(h);
      const d = Math.hypot(cx - to[0], cz - to[2]);
      return d < near ? Infinity : -d;
    }, 40000);
    if (r) {
      for (const [wx, wz] of r.waypoints) {
        if (performance.now() - t > 30000) break; // a long detour: the rest is placed
        const before = o.position()!;
        await o.walkTo(wx, wz, 1600);
        const after = o.position()!;
        walked += flat(before, after);
        if (Math.hypot(after[0] - wx, after[2] - wz) > 40) break;
      }
      const f = o.position()!;
      if (flat(f, to) > near) { const s = o.position()!; await o.walkTo(to[0], to[2], 1600); walked += flat(s, o.position()!); }
    }
    const end = o.position()!;
    let placed = false;
    if (flat(end, to) > near * 1.5 || Math.abs(end[1] - to[1]) > 200) {
      // Off the mesh, or no route (another storey, a site's interior): stand beside the spot.
      const d = flat(end, to) || 1;
      const k = Math.min(1, (near * 0.6) / d);
      o.moveTo([to[0] + (end[0] - to[0]) * k, to[1], to[2] + (end[2] - to[2]) * k]);
      placed = true;
      await sleep(300);
    }
    out.legs.push({ to: label, walked: Math.round(walked), placed, from: r0(from), end: r0(o.position()) });
    o.log(`mission e2e: ${label}: walked ${Math.round(walked)} units${placed ? ', then placed' : ''} in ${Math.round(performance.now() - t)} ms`);
  }

  /** Waits for a server teleport after `since` (the elevator ride: 2 s after the door's use). */
  const ride = (since: number, what: string) => waitFor(() => ms.teleports.find((a) => a.at >= since && a.source === 'view'), what, 12000);

  try {
    // ---------------------------------------------------------------- a mission restored at login: abort it first
    await sleep(1500);
    if (ms.active) {
      const at = performance.now();
      out.ui.restored = ms.active.title;
      ms.abort();
      const r = await waitFor(() => ms.results.find((x) => x.at >= at), 'the abort (80 a2 status 08)', 10000);
      out.ui.abort = { status: r.status, ms: Math.round(r.at - at) };
      if (r.status !== M.END_STATUS.aborted) problems.push(`abort answered with status ${r.status}`);
      await sleep(1500);
      ui?.closeBox?.();
    }

    // ---------------------------------------------------------------- the Contacts List and the offers
    hud?.toggle('missions', true);
    await waitFor(() => ms.contacts.length > 0, 'sponsors.xml contacts', 15000).catch(() => null);
    const tyndall = ms.contactList().find((c) => c.id === 2000);
    out.ui.contacts = ms.contactList().map((c) => c.name);
    out.ui.windowShown = ui ? ui.visible('missionContact') : false;
    if (ui && tyndall) ui.pickContact(2000);
    await snap('00-contacts-list-tyndall');
    let since = performance.now();
    if (ui) ui.call(); else ms.call(1);
    const list = await waitFor(() => ms.lastList && ms.lastList.at >= since && ms.lastList.done && ms.lastList, 'the offers (80 95/96/97)');
    out.ui.offers = list.entries.map((e) => `${e.title}${e.plot ? ' (critical)' : ''}`);
    out.ui.selectionShown = ui ? ui.visible('missionSelect') : false;
    const entry = list.entries.find((e) => e.title === title);
    if (!entry) throw new Error(`${title} is not offered (${out.ui.offers})`);
    since = performance.now();
    if (ui) ui.pickMission(title); else ms.details(list.txn, entry.index);
    await waitStep('8099', since, 'the mission details (80 99)');
    out.ui.details = ms.info?.description;
    out.ui.firstDistanceM = ms.info ? Math.round(ms.info.firstDistance / 100) : null;
    await snap('01-mission-selection-details');
    if (ui) { ui.preview(); out.ui.moreInfoShown = ui.visible('missionMoreInfo'); await snap('02-mission-more-info-confirm'); }
    since = performance.now();
    if (ui) ui.accept(); else ms.accept();
    await waitStep('809c', since, 'the accept (80 9c)', (s) => s.detail.startsWith(title));
    await waitStep('missionKey', since, 'the own-view MissionKey', (s) => s.detail.startsWith('instance'), 5000).catch(() => problems.push('no own-view MissionKey update'));
    await waitStep('80a3', since, 'the first briefing (80 a3)');
    await waitStep('809e', since, 'the first waypoint (80 9e)');
    await waitStep('80a0', since, 'the first goal (80 a0)');
    await sleep(700); // the windows render on the next frames
    out.ui.statusShown = ui ? ui.visible('missionStatus') : false;
    out.ui.trackerShown = ui ? ui.visible('missionObjectives') : false;
    await snap('03-mission-status-accepted');
    hud?.toggle('missions', false);

    // ---------------------------------------------------------------- phases
    for (let phase = 0; phase < 8 && ms.active; phase++) {
      const a = ms.active;
      const ph: Record<string, unknown> = { phase, briefing: a.briefings[phase]?.text.slice(0, 80) };
      out.phases.push(ph);
      const br = a.briefings[phase];
      const wp = a.waypoints.get(0);
      if (!br || !wp) throw new Error(`phase ${phase}: no briefing or waypoint`);
      ph.waypoint = r0(wp.pos); ph.door = '0x' + wp.door.toString(16); ph.street = r0(br.areaA);
      const objects = o.objects();
      // The site's street entrance is the briefing's area point (a generated site's lobby elevator door). The 80 9e
      // waypoint is first the street guidance, then the mission floor's door once the server switches it.
      const street: V3 = [br.areaA[0], br.areaA[1] - 50, br.areaA[2]];
      await go(street, `phase ${phase}: to the street door`, 150);
      await sleep(800); // statics and views around the new spot
      // The elevator shaft at the entrance: its doors share x and z (MissionSites). Using the street floor's door rides
      // up when the site is on another floor (MissionElevatorTrips.Choose); a street-floor site gives no ride.
      // The statics around a spot just reached may still be loading: give them a few seconds.
      let near = objects?.elevatorDoorsNear(br.areaA[0], br.areaA[2], 800) ?? [];
      for (let i = 0; i < 25 && !near.length; i++) { await sleep(200); near = objects?.elevatorDoorsNear(br.areaA[0], br.areaA[2], 800) ?? []; }
      const shaft = near.filter((d) => Math.hypot(d.o.pos[0] - near[0].o.pos[0], d.o.pos[2] - near[0].o.pos[2]) < 50).map((d) => d.o);
      const lobbyY = br.areaA[1] - 145;
      const lobbyDoor = shaft.filter((d) => Math.abs(d.pos[1] - lobbyY) < 200).sort((x, y) => Math.abs(x.pos[1] - lobbyY) - Math.abs(y.pos[1] - lobbyY))[0];
      ph.shaft = shaft.length; ph.lobbyDoor = lobbyDoor ? '0x' + lobbyDoor.mxoId.toString(16) : null;
      let rode = false;
      if (lobbyDoor) {
        await go([lobbyDoor.pos[0] + 120, street[1], lobbyDoor.pos[2]], `phase ${phase}: to the elevator door`, 150);
        since = performance.now();
        ms.useStatic(lobbyDoor.mxoId, 3);
        const line = await waitStep('80a1', since, 'the elevator line (80 a1)', (s) => /elevator/i.test(s.detail), 4000).catch(() => null);
        if (line) {
          const up = await ride(since, 'the elevator ride up (own-view teleport)');
          ph.rideUp = { ms: Math.round(up.at - since), to: r0(up.pos), line: line.detail };
          rode = true;
          await sleep(1500);
          await snap(`04-phase${phase}-mission-floor-dialogue`);
        }
      }
      ph.generated = rode;

      // Goals: walk to the NPC (or object) each names and do what it asks.
      const goals: Record<string, unknown>[] = [];
      ph.goals = goals;
      for (let guard = 0; guard < 12; guard++) {
        const open = ms.openObjectives().filter((x) => x.phase === ms.phase);
        if (!open.length) break;
        const row: ObjectiveRow = open[0];
        const g: Record<string, unknown> = { goal: row.goal, text: row.text };
        goals.push(g);
        const npc: MissionNpc = await waitFor(() => ms.npcFor(row), `the NPC of "${row.text}"`, 20000);
        if (npc.hostile || /^(kill|defeat)\b/i.test(row.text)) {
          // A Defeat goal: target, engage, and let the interlock run (?weaken shortens it, as ?e2e=fight does).
          const c = o.combat?.();
          if (!c) throw new Error(`"${row.text}": combat is not mounted`);
          await go(npc.pos!, `goal ${row.goal}: to ${npc.name}`, 200);
          since = performance.now();
          g.use = 'fight'; g.npc = { name: npc.name, view: npc.view };
          o.client.chat('?weaken 30');
          hud?.send.target(npc.view); c.act.target(npc.view);
          for (let i = 0; i < 90 && !step('80a0', since, (s) => s.detail.startsWith(`${row.goal} done`)); i++) {
            if (!c.inFight) c.act.engage();
            await sleep(1000);
          }
          await waitStep('80a0', since, `"${row.text}" done (80 a0)`, (s) => s.detail.startsWith(`${row.goal} done`), 5000);
          g.doneMs = Math.round(step('80a0', since, (s) => s.detail.startsWith(`${row.goal} done`))!.at - since);
          await sleep(1500);
          g.dialogue = ms.dialogue.filter((d) => d.at >= since).map((d) => `${d.speaker || '#' + d.nameId.toString(16)}: ${d.clientString ? '0x' + d.textId.toString(16) : d.text.slice(0, 60)}`);
          await snap(`05-phase${phase}-goal${row.goal}-defeat-done`);
          continue;
        }
        await go(npc.pos!, `goal ${row.goal}: to ${npc.name}`, 150);
        const use = ui ? ui.defaultUse(npc) : /^get/i.test(row.text) ? 'get' : /^give/i.test(row.text) ? 'give' : 'talk';
        g.use = use; g.npc = { name: npc.name, view: npc.view, spawn: npc.spawn, giver: npc.giver, taker: npc.taker, missionKey: npc.missionKey };
        since = performance.now();
        if (ui) ui.interact(npc, use); else ms.use(npc.view, npc.spawn, M.USE[use as M.UseName]);
        await waitStep('80a0', since, `"${row.text}" done (80 a0 ${row.goal} 06 00 01)`, (s) => s.detail.startsWith(`${row.goal} done`), 10000);
        g.doneMs = Math.round(step('80a0', since, (s) => s.detail.startsWith(`${row.goal} done`))!.at - since);
        if (use === 'get') g.item = (await waitStep('5e', since, 'the mission item (5e)', undefined, 5000)).detail;
        if (use === 'give') g.item = (await waitStep('5f', since, 'the item handed over (5f)', undefined, 5000)).detail;
        await sleep(600); // the goal's lines (80 a1) come in the records after its 80 a0
        const said = ms.dialogue.filter((d) => d.at >= since);
        g.dialogue = said.map((d) => `${d.speaker || '#' + d.nameId.toString(16)}: ${d.clientString ? '0x' + d.textId.toString(16) : d.text.slice(0, 60)}`);
        if (said.length && !ph.dialogueSnap) { ph.dialogueSnap = true; await sleep(400); await snap(`05-phase${phase}-goal${row.goal}-${use}-dialogue`); }
        await sleep(300);
      }
      // All goals done: the operator's line, then leave (the floor's door rides down; the server then moves on).
      const doneAt = ms.steps.filter((s) => s.op === '80a0' && / done /.test(s.detail)).at(-1)?.at ?? performance.now();
      const leave = await waitStep('80a1', doneAt - 50, 'the goals-complete line (80 a1 0x2600000c / 0x26000004)', (s) => /string 0x2600000[c4]/.test(s.detail), 8000);
      ph.complete = leave.detail;
      await snap(`06-phase${phase}-goals-complete-tracker`);
      since = performance.now();
      if (/0x2600000c/.test(leave.detail)) {
        if (rode) {
          // Back down with the shaft's door on this floor (the 80 9e waypoint names it while on the floor).
          const f = o.position()!;
          const here = shaft.filter((d) => Math.abs(d.pos[1] - (f[1] - 95)) < 200)[0];
          const door = here?.mxoId ?? ms.active?.waypoints.get(0)?.door ?? wp.door;
          ph.floorDoor = '0x' + door.toString(16);
          if (here) await go([here.pos[0] + 120, f[1], here.pos[2]], `phase ${phase}: back to the elevator door`, 150);
          since = performance.now();
          ms.useStatic(door, 3);
          const down = await ride(since, 'the elevator ride down (own-view teleport)');
          ph.rideDown = { ms: Math.round(down.at - since), to: r0(down.pos) };
        } else {
          // Authored and ground-floor sites: 60 m or more from every way out (MissionExit.IsOutside); 70 m from the waypoint.
          const f = o.position()!; const d = flat(f, wp.pos) || 1;
          await go([wp.pos[0] + ((f[0] - wp.pos[0]) / d) * 7000, f[1], wp.pos[2] + ((f[2] - wp.pos[2]) / d) * 7000], `phase ${phase}: out of the area`, 300);
        }
      }
      // The next phase's briefing, or the end.
      await waitFor(() => step('80a3', since) || step('80a2', since), 'the next briefing (80 a3) or the end (80 a2)', 25000);
      if (step('80a2', since)) break;
    }

    // ---------------------------------------------------------------- the end and the reward
    const end = ms.results.at(-1);
    if (!end || end.at < t0) throw new Error('no mission end (80 a2)');
    await waitFor(() => end.expGain !== undefined && end.infoTotal !== undefined, 'the reward (80 e6, 80 e4)', 6000).catch(() => problems.push('reward records incomplete'));
    await sleep(1200);
    out.end = { status: end.status, exp: end.exp, info: end.info, seconds: end.seconds, expGain: end.expGain, expTotal: end.expTotal, infoTotal: end.infoTotal, levels: end.levels, summaryShown: ui ? ui.visible('missionBox') : null };
    await snap('07-mission-completed-summary');
    out.pass = end.status === M.END_STATUS.complete && end.exp > 0 && end.expGain === end.exp && end.infoTotal !== undefined && !ms.active
      && out.phases.every((p) => (p.goals as unknown[]).length > 0);
  } catch (e) {
    out.error = (e as Error).message;
    o.log('mission e2e: ' + out.error);
    await snap('99-mission-e2e-failure');
  }
  out.ms = Math.round(performance.now() - t0);
  // Back where the run started (the other e2e modes expect the character near the dev observer at Mara).
  ui?.closeBox?.();
  if (start) { o.moveTo(start); await sleep(500); out.returnedTo = r0(start); }
  out.steps = ms.steps.filter((s) => s.at >= t0).map((s) => `${Math.round(s.at - t0)} ${s.op} ${s.detail}`);
  return out;
}
