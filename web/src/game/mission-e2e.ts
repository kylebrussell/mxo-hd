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
 * The lobby car and the floor's door are found as the server defines them (./mission-site.ts): elevator doors near the
 * area point or a waypoint, each used in turn until the server's elevator line answers. A finished floor is left
 * by riding down, or else by going 6000 + 1500 units from all its ways out (MissionExit). The e2e then waits for the
 * next briefing or the end, with a ceiling.
 *
 * Legs the nav mesh can't route are finished by placing the player (the server takes any position: docs/STAGE2.md);
 * the result counts walked and placed legs separately.
 */
import type { MissionState, MissionNpc, ObjectiveRow, Step } from './missions';
import type { MissionMountOptions } from './mission-mount';
import type { NavHit } from '../world/nav';
import * as M from '../net/mission';
import { pageSnapshot, saveEvidence } from './page-snap';
import type { StaticObject } from '../world/objects';
import * as S from './mission-site';
import { giveDrop, itemDescriptor, npcTakes } from '../ui/parity/give-to-npc';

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
  /** [parity] #27 &give=drag: Give goals by dragging the item onto the NPC (66) instead of the menu's Give (80 c7 … 0e). */
  const dragGive = new URLSearchParams(location.search).get('give') === 'drag';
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
  const hex = (n: number) => '0x' + n.toString(16);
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

  // ---------------------------------------------------------------- the site's elevator (./mission-site.ts)
  /** Every 80 9e of the run: the street guidance names the public door, the lobby car, then the floor's door. */
  const waypoints: { at: number; pos: V3; door: number }[] = [];
  const offWaypoints = ms.on((e) => { if (e.t === 'waypoint' && e.waypoint.index === 0) waypoints.push({ at: performance.now(), pos: [...e.waypoint.pos] as V3, door: e.waypoint.door }); });
  const phaseWaypoints = (since: number) => waypoints.filter((w) => w.at >= since - 50);
  const elevatorDoors = (): StaticObject[] => (o.objects()?.statics ?? []).filter((d) => S.ELEVATOR_GOIDS.has(d.goid));
  /** The lobby car: one the waypoint names, else the elevator doors at the area point's height nearest it. */
  const lobbyCandidates = (area: V3, since: number) => {
    const w = phaseWaypoints(since);
    return S.elevatorCandidates(elevatorDoors(), { floorY: area[1] - S.DOOR_BELOW_SERVER, near: [area, ...w.map((x) => x.pos)], named: w.map((x) => x.door).reverse() });
  };
  /** The floor's car: the shaft's door on this floor, one the waypoint names (the floor's door while on it), else the nearest. */
  const floorCandidates = (f: V3, shaft: StaticObject[], since: number) => {
    const w = phaseWaypoints(since);
    return S.elevatorCandidates(elevatorDoors(), { floorY: f[1] + 50 - S.DOOR_BELOW_SERVER, near: [f, ...shaft.map((d) => d.pos)], named: [...shaft.map((d) => d.mxoId), ...w.map((x) => x.door).reverse()] });
  };
  type Ride = { door: StaticObject; ms: number; to: V3; line: string; tries: string[] };
  /**
   * Uses elevator doors, best candidate first, standing beside each at `standY` (as a player walks up and presses E),
   * until the server answers with the operator's elevator line (80 a1), then waits for the ride (own-view teleport).
   * The server rides only for its site's door on the player's floor (MissionElevatorTrips.Choose); another door just
   * opens. Candidates are re-ranked before each try: walking into the lobby switches the waypoint to the car.
   */
  async function rideFrom(cands: () => StaticObject[], standY: number, dir: 'up' | 'down', ph: Record<string, unknown>): Promise<Ride | null> {
    const tried = new Set<number>();
    const tries: string[] = [];
    for (let i = 0; i < 5; i++) {
      const d = cands().find((c) => !tried.has(c.mxoId));
      if (!d) break;
      tried.add(d.mxoId);
      await go([d.pos[0], standY, d.pos[2]], `phase ${ph.phase}: to the elevator door ${hex(d.mxoId)} (${dir})`, 150);
      await sleep(300);
      const t = performance.now();
      ms.useStatic(d.mxoId, 3);
      const line = await waitStep('80a1', t, 'the elevator line (80 a1)', (s) => /elevator/i.test(s.detail), 3000).catch(() => null);
      tries.push(`${hex(d.mxoId)}@${r0(d.pos as V3)}${line ? ' rides' : ' no answer'}`);
      if (!line) continue;
      const tp = await ride(t, `the elevator ride ${dir} (own-view teleport)`);
      return { door: d, ms: Math.round(tp.at - t), to: tp.pos, line: line.detail, tries };
    }
    ph[`tries${dir === 'up' ? 'Up' : 'Down'}`] = tries;
    return null;
  }
  /** Every point the server may measure "out of the area" from: the area points, the waypoints, the car's doors and rides. */
  const areaRefs = (br: { areaA: V3; areaB: V3 }, since: number, shaft: StaticObject[], ...rides: (Ride | null)[]): V3[] => [
    br.areaA, br.areaB, ...phaseWaypoints(since).map((w) => w.pos), ...shaft.map((d) => d.pos as V3),
    ...rides.flatMap((r) => (r ? [r.to, r.door.pos as V3] : [])),
  ];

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
      const phaseStart = br?.at ?? performance.now();
      const wp = a.waypoints.get(0);
      if (!br || !wp) throw new Error(`phase ${phase}: no briefing or waypoint`);
      ph.waypoint = r0(wp.pos); ph.door = '0x' + wp.door.toString(16); ph.street = r0(br.areaA);
      // The site's street entrance: the briefing's area point (a generated site's lobby car, from the data files' row).
      const street: V3 = [br.areaA[0], br.areaA[1] - 50, br.areaA[2]];
      await go(street, `phase ${phase}: to the street door`, 150);
      await sleep(800); // statics and views around the new spot
      // Is the mission floor upstairs? The goal's NPC, once in view, stands on it (MissionStaging puts them on the floor).
      const firstRow = ms.openObjectives().filter((x) => x.phase === ms.phase)[0];
      const firstNpc = firstRow ? await waitFor(() => { const n = ms.npcFor(firstRow); return n?.pos ? n : null; }, "the first goal's NPC in view", 6000).catch(() => null) : null;
      const upstairs = firstNpc?.pos ? Math.abs(firstNpc.pos[1] - street[1]) > S.FLOOR_TOLERANCE : null;
      ph.npcFloor = firstNpc?.pos ? Math.round(firstNpc.pos[1]) : null; ph.upstairs = upstairs;
      // Ride up with the lobby car (the statics around a spot just reached may still be loading: give them a few seconds).
      let up: Ride | null = null;
      if (upstairs !== false) {
        let any = lobbyCandidates(br.areaA, phaseStart);
        for (let i = 0; i < 25 && !any.length; i++) { await sleep(200); any = lobbyCandidates(br.areaA, phaseStart); }
        ph.lobbyCandidates = any.length;
        up = await rideFrom(() => lobbyCandidates(br.areaA, phaseStart), street[1], 'up', ph);
        if (up) {
          ph.rideUp = { ms: up.ms, door: hex(up.door.mxoId), doorAt: r0(up.door.pos as V3), to: r0(up.to), line: up.line, tries: up.tries };
          await sleep(1500);
          await snap(`04-phase${phase}-mission-floor-dialogue`);
        } else if (upstairs && any.length) problems.push(`phase ${phase}: the mission floor is upstairs (NPC at ${ph.npcFloor}), but no lobby car answered`);
      }
      const shaft = up ? S.shaftOf(elevatorDoors(), up.door) : [];
      ph.shaft = shaft.map((d) => `${hex(d.mxoId)}@${Math.round(d.pos[1])}`);
      const rode = !!up;
      // No elevator door at the area point: an authored interior (Welcome to the Matrix), reached by placement.
      ph.site = rode ? 'generated, upper floor (elevator)' : upstairs === false ? 'street floor (no ride)' : ph.lobbyCandidates === 0 ? 'authored (no elevator at the area point)' : 'no ride found';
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
        if (use === 'give' && dragGive) {
          // [parity] #27 &give=drag: drag the mission item from the bag onto the NPC (client.dll 0x621eb080: 66 <slot> <npc>)
          const slot = [...(ms.active?.items.values() ?? [])].find((it) => npcTakes(itemDescriptor(it), npc.missionKey))?.slot;
          const gd = giveDrop.current;
          if (slot == null || !gd) throw new Error(`"${row.text}": no mission item for ${npc.name} (slot ${slot}) or no 3D drop target`);
          const play = (window as any).mxoPlay, feet = o.position();
          // face it, and look down at it: from 150 units the first-person view has its middle below the screen
          if (play?.cam && feet && npc.pos) { play.cam.yaw = Math.atan2(npc.pos[0] - feet[0], npc.pos[2] - feet[2]); play.cam.pitch = -Math.atan2(150, Math.max(50, flat(npc.pos as V3, feet as V3))); }
          const p = await waitFor(() => gd.project(npc.view), `${npc.name} on screen`, 5000).catch((e) => {
            const r = gd.canvas.getBoundingClientRect();
            throw new Error(`${(e as Error).message} (${JSON.stringify({ pos: gd.where?.(npc.view) ?? null, npcPos: r0(npc.pos), feet: r0(o.position() as V3), yaw: play?.cam?.yaw, pitch: play?.cam?.pitch, canvas: [r.width, r.height] })})`);
          });
          const dt = new DataTransfer();
          dt.setData('application/x-mxo-slot', String(slot));
          gd.canvas.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, dataTransfer: dt }));
          g.drag = { slot, at: [Math.round(p.x), Math.round(p.y)] };
        } else if (ui) ui.interact(npc, use); else ms.use(npc.view, npc.spawn, M.USE[use as M.UseName]);
        await waitStep('80a0', since, `"${row.text}" done (80 a0 ${row.goal} 06 00 01)`, (s) => s.detail.startsWith(`${row.goal} done`), 10000);
        g.doneMs = Math.round(step('80a0', since, (s) => s.detail.startsWith(`${row.goal} done`))!.at - since);
        if (use === 'get') g.item = (await waitStep('5e', since, 'the mission item (5e)', undefined, 5000)).detail;
        if (use === 'give') g.item = (await waitStep('5f', since, 'the item handed over (5f)', undefined, 5000)).detail;
        if (use === 'give' && dragGive) {
          const said = hud?.state.chat.filter((c) => c.at >= since && c.line.kind === 'system').map((c) => c.line.text) ?? [];
          g.handOver = said.find((t) => /^You hand over the .+\.$/.test(t) && !/the item \d+\.$/.test(t)) ?? null; // the GOB's name, not "item <goid>"
          if (!g.handOver) problems.push(`goal ${row.goal}: no "You hand over the %s." line (${JSON.stringify(said)})`);
        }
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
      const leaveAt = performance.now();
      since = leaveAt;
      if (/0x2600000c/.test(leave.detail)) {
        // MissionProgress.IsExiting: a floor reached by a ride is left by riding down (HasGeneratedDeparture);
        // otherwise by being 60 m or more from all its ways out (MissionExit.IsOutside / HasLeft).
        let down: Ride | null = null;
        if (rode) {
          const f = o.position()!;
          down = await rideFrom(() => floorCandidates(f, shaft, phaseStart), f[1], 'down', ph);
          if (down) ph.rideDown = { ms: down.ms, door: hex(down.door.mxoId), to: r0(down.to), tries: down.tries };
          else problems.push(`phase ${phase}: no floor door answered for the ride down`);
        }
        // After the ride down the server moves on at its next tick; else (or if it doesn't) walk out of the area.
        const moved = () => step('80a3', leaveAt) || step('80a2', leaveAt);
        if (down) await waitFor(moved, 'the next briefing or the end after the ride down', 15000).catch(() => null);
        if (!moved()) {
          const refs = areaRefs(br, phaseStart, shaft, up, down);
          const f = o.position()!;
          const target = S.leaveTarget(refs, f, { margin: 1500 });
          ph.leaveFrom = { nearest: Math.round(S.nearestRef(refs, f)), refs: refs.length };
          await go(target, `phase ${phase}: out of the area`, 300);
          if (!S.isOutside(refs, o.position()!, S.FAR_UNITS + 300)) { o.moveTo(target); await sleep(400); }
          ph.leftAt = { pos: r0(o.position()), nearest: Math.round(S.nearestRef(refs, o.position()!)) };
          if (down) problems.push(`phase ${phase}: the ride down did not end the area; walked out`);
        }
      }
      // The next phase's briefing (the server's "Left the area"), or the end: on the server's events, with a ceiling.
      const next = await waitFor(() => step('80a3', leaveAt) || step('80a2', leaveAt), 'the next briefing (80 a3) or the end (80 a2)', 90000);
      ph.nextMs = Math.round(next.at - leaveAt);
      if (step('80a2', leaveAt)) break;
    }

    // ---------------------------------------------------------------- the end and the reward
    const end = ms.results.at(-1);
    if (!end || end.at < t0) throw new Error('no mission end (80 a2)');
    await waitFor(() => end.expGain !== undefined && end.infoTotal !== undefined, 'the reward (80 e6, 80 e4)', 6000).catch(() => problems.push('reward records incomplete'));
    await sleep(1200);
    out.end = { status: end.status, exp: end.exp, info: end.info, seconds: end.seconds, expGain: end.expGain, expTotal: end.expTotal, infoTotal: end.infoTotal, levels: end.levels, summaryShown: ui ? ui.visible('missionBox') : null };
    await snap('07-mission-completed-summary');
    out.pass = end.status === M.END_STATUS.complete && end.exp > 0 && end.expGain === end.exp && end.infoTotal !== undefined && !ms.active
      && out.phases.every((p) => (p.goals as unknown[]).length > 0)
      // An upstairs floor is reached and left by the elevator, as a player does (not by placing the character).
      && out.phases.every((p) => p.site !== 'no ride found' || p.upstairs !== true) && out.phases.every((p) => !p.rideUp || !!p.rideDown);
  } catch (e) {
    out.error = (e as Error).message;
    o.log('mission e2e: ' + out.error);
    await snap('99-mission-e2e-failure');
  }
  offWaypoints();
  out.ms = Math.round(performance.now() - t0);
  // Back where the run started (the other e2e modes expect the character near the dev observer at Mara).
  ui?.closeBox?.();
  if (start) { o.moveTo(start); await sleep(500); out.returnedTo = r0(start); }
  out.steps = ms.steps.filter((s) => s.at >= t0).map((s) => `${Math.round(s.at - t0)} ${s.op} ${s.detail}`);
  return out;
}
