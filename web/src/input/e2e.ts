/**
 * `play.html?e2e=pad` (docs/INPUT.md, "Gamepad e2e"): a session played on a gamepad. No physical controller is
 * needed or used: the run drives the scripted VirtualGamepad (gamepad-shim.ts), which stands in for
 * navigator.getGamepads(); from there on everything is the real path (InputManager.poll → bindings → actions → the
 * game). Every game action below is a pad input; the script only reads state, and uses dev chat (?weaken) and the
 * HUD's ability load to set the scene, as the fight e2e does.
 *
 *  1. walk: left stick forward, right stick steering, to an NPC (the client sends positions as with keys);
 *  2. target: RB cycles the HUD's nearby list to that NPC;
 *  3. fight: X engages, d-pad up changes tactic, LT+B fires ability slot 6 through the HUD's own key; to the NPC's
 *     death, or d-pad left to withdraw;
 *  4. menu: Back opens the focus ring; the d-pad reaches the ability bar, the target list and chat; A on the chat
 *     input sends a typed line (?sector, answered by the server);
 *  5. door: walk to the nearest door with the sticks along a nav route, A uses it, the server opens it.
 */
import type { Hud } from '../ui';
import type { EntityStore } from '../game/entities';
import type { CombatMount } from '../combat/mount';
import type { WorldObjectsApi, StaticObject } from '../world/objects';
import type { NavWorld } from '../world/nav';
import type { Camera } from '../render/math';
import type { InputManager } from './manager';
import type { VirtualGamepad } from './gamepad-shim';
import type { FocusRing } from './focus-ring';
import { climbingInterior } from '../world/objects-e2e';

type V3 = [number, number, number];

export interface PadHost {
  pad: VirtualGamepad;
  input: InputManager;
  hud: Hud;
  world: EntityStore;
  objects: WorldObjectsApi;
  nav?: NavWorld;
  combat(): CombatMount | undefined;
  cam: Camera;
  feet(): V3 | null;
  focusRing: FocusRing;
  chat(t: string): void;
  log(s: string): void;
  doorState(d: StaticObject): string;
  /**
   * Run an input step now if the frame loop hasn't lately (a hidden tab throttles rAF to a few frames a second, which
   * would make every stick walk crawl). Called every 30 ms during the run; the real frame loop is unchanged.
   */
  pump?(): void;
  /** The server's last ?sector reply time (performance.now), to see a chat line sent from the pad answered. */
  sectorAt?(): number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | undefined | null | false, ms: number, step = 100): Promise<T | undefined> {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (performance.now() > end) return undefined; await sleep(step); }
}
/**
 * A pad button press the game is sure to see: held until the InputManager's frame poll has read it, then released
 * until it has read that too (a fixed-length tap can fall between two polls when frames are slow, e.g. a hidden tab).
 */
async function tap(h: PadHost, b: Parameters<VirtualGamepad['hold']>[0]) {
  const seen = (on: boolean) => () => (h.input.padState?.held.has(b) ?? false) === on;
  h.pad.hold(b);
  await until(seen(true), 3000, 10);
  h.pad.release(b);
  await until(seen(false), 3000, 10);
}
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const TOO_STRONG = /^Agent /;

/**
 * Steer with the sticks to (x, z): the right stick turns the camera towards it, the left stick walks forward (runs
 * when far). Returns the distance left; stops when within `stop`, blocked for 2 s, or after `ms`.
 */
export async function steerTo(h: PadHost, x: number, z: number, stop: number, ms = 30000, precise = false): Promise<{ left: number; walked: number; blocked: boolean }> {
  const t0 = performance.now();
  let last = h.feet()!, lastMoveAt = t0, walked = 0, blocked = false;
  for (;;) {
    const f = h.feet()!;
    walked += Math.hypot(f[0] - last[0], f[2] - last[2]);
    if (Math.hypot(f[0] - last[0], f[2] - last[2]) > 1) lastMoveAt = performance.now();
    last = f;
    const d = Math.hypot(x - f[0], z - f[2]);
    if (d < stop || performance.now() - t0 > ms) break;
    if (performance.now() - lastMoveAt > 2000) { blocked = true; break; }
    const err = wrap(Math.atan2(x - f[0], z - f[2]) - h.cam.yaw);
    // Turn rate proportional to the error: invert the dead zone and response curve to get the stick tilt for it.
    const st = h.input.store.settings;
    const t = Math.min(1, Math.abs(err) * 4 / st.padLookSpeed);
    h.pad.stick('right', t < 0.004 ? 0 : Math.sign(err) * (st.stickDeadZone + 0.01 + (1 - st.stickDeadZone - 0.01) * Math.pow(t, 1 / st.padLookCurve)), 0);
    // Forward only when roughly facing it; full tilt (run) when far, a walk near the end.
    // Precise (along a nav route indoors): turn on the spot until lined up, so the walk follows the route's lines.
    const ahead = precise ? (Math.abs(err) < 0.12 ? (d > 300 ? 0.8 : 0.6) : 0)
      : Math.abs(err) < 0.5 ? (d > 900 ? 1 : 0.8) : Math.abs(err) < 1.2 ? 0.45 : 0;
    h.pad.stick('left', 0, -ahead);
    if (!ahead) lastMoveAt = performance.now(); // turning on the spot is not being blocked
    await sleep(40);
  }
  h.pad.stick('left', 0, 0); h.pad.stick('right', 0, 0);
  await sleep(150);
  const f = h.feet()!;
  return { left: Math.hypot(x - f[0], z - f[2]), walked: Math.round(walked), blocked };
}

function nearestNpc(h: PadHost, exclude: Set<number>) {
  const f = h.feet()!;
  return [...h.world.entities.values()]
    .filter((e) => e.kind === 'npc' && e.pos && !e.dead && !exclude.has(e.view) && !TOO_STRONG.test(e.name ?? '') && Math.abs(e.pos[1] - f[1]) < 200
      && (h.hud.state.entities.get(e.view)?.health ?? 1) > 0)
    .map((e) => ({ e, d: Math.hypot(e.pos![0] - f[0], e.pos![2] - f[2]) }))
    .sort((a, b) => a.d - b.d)[0];
}

export async function padE2e(h: PadHost) {
  const out: Record<string, any> = { pad: h.pad.id };
  const stats0 = { ...h.input.stats };
  const casts: number[] = [];
  const send = h.hud.send as { cast: (id: number) => void };
  const origCast = send.cast;
  send.cast = (id: number) => { casts.push(id); origCast.call(h.hud.send, id); };
  h.pad.reset();
  const pump = setInterval(() => h.pump?.(), 30);
  try {
    // ---- abilities (setup, as the fight e2e): Awakened in slot 1, Cheap Shot in slot 6
    const loaded = () => new Set([...h.hud.state.loaded.values()].map((a) => a.id));
    for (const a of [{ id: 2, level: 10, slot: 0 }, { id: 198, level: 1, slot: 5 }]) {
      if (!loaded().has(a.id)) { h.hud.send.load(a.id, a.level, a.slot); await until(() => loaded().has(a.id), 4000); }
    }
    h.chat('?weaken 12');
    await sleep(800);

    // ---- 1. walk to an NPC with the sticks
    const used = new Set<number>();
    const fights: any[] = [];
    let engaged = -1;
    const c = h.combat();
    for (let attempt = 0; attempt < 3 && engaged < 0 && c; attempt++) {
      const n = nearestNpc(h, used);
      if (!n) break;
      used.add(n.e.view);
      const f0 = h.feet()!;
      const p = n.e.pos!;
      const d = Math.hypot(p[0] - f0[0], p[2] - f0[2]);
      const stand = 200;
      const walk = d > stand + 20 ? await steerTo(h, p[0] + (f0[0] - p[0]) / d * stand, p[2] + (f0[2] - p[2]) / d * stand, 40) : { left: 0, walked: 0, blocked: false };
      // ---- 2. target with RB (cycles the HUD's nearby list)
      let presses = 0;
      while (h.hud.state.target !== n.e.view && presses < 20) { await tap(h, 'RB'); presses++; }
      const targeted = h.hud.state.target === n.e.view;
      // ---- 3. engage with X
      const before = c.checks();
      if (targeted) await tap(h, 'X');
      const started = targeted ? await until(() => c.checks().fights.started > before.fights.started, 8000) : undefined;
      fights.push({ npc: n.e.view, name: n.e.name, distance: Math.round(d), walk, targetPresses: presses, targeted, started: !!started });
      if (started) engaged = n.e.view;
    }
    out.walkTargetEngage = fights;
    if (engaged < 0 || !c) { out.error = 'no NPC engaged from the pad'; out.pass = false; return out; }
    const before = c.checks();
    await until(() => c.checks().rounds.length >= before.rounds.length + 1, 15000);
    const rpcs0 = c.controller.stats.rpcs;
    await tap(h, 'Up'); // Next Tactic
    // Cheap Shot from the ability bar: its bar position's slot action, on that slot's pad chord (RT+B for slot 2 …).
    const barIndex = h.hud.core.barAbilities().findIndex((a) => a?.[1].id === 198);
    const chord = barIndex >= 0 ? h.input.store.padOf(`hotbar.slot${barIndex + 1}`) : null;
    const m = chord && /^Pad:(LT|RT)\+(\w+)$/.exec(chord);
    if (m) { h.pad.hold(m[1] as 'LT' | 'RT', 1); await until(() => h.input.padState?.held.has(m[1] as 'RT'), 3000, 10); await tap(h, m[2] as 'A'); h.pad.release(m[1] as 'LT' | 'RT'); }
    else if (chord) await tap(h, chord.slice(4) as 'A');
    await sleep(300);
    const tacticSent = c.controller.stats.rpcs >= rpcs0; // informational (the controller counts received RPCs)
    const low = () => (h.hud.state.self.health ?? 500) < (h.hud.state.self.maxHealth || 500) * 0.35;
    const ended = await until(() => { const k = c.checks(); return k.deaths.includes(engaged) || k.fights.ended > before.fights.ended || low(); }, 60000);
    let withdrew = false;
    if (!ended || (low() && c.checks().fights.ended === before.fights.ended)) {
      withdrew = true;
      await tap(h, 'Left'); // Withdraw
      await until(() => c.checks().fights.ended > before.fights.ended, 60000);
    }
    await sleep(2500);
    const k = c.checks();
    out.fight = {
      npc: engaged, rounds: k.rounds.length - before.rounds.length, npcDied: k.deaths.includes(engaged), withdrew,
      ended: k.fights.ended > before.fights.ended, casts: [...casts], castFromPad: casts.includes(198), abilityChord: chord, tacticSent,
      damageMatch: k.damage.match,
    };

    // ---- 4. menu navigation (Back), to the chat input; A sends a typed line
    await until(() => c.controller.fights.size === 0, 15000);
    await tap(h, 'Back');
    const ringOpened = h.focusRing.active;
    const groups = new Set<string>();
    const seen: string[] = [];
    const group = () => {
      const el = h.focusRing.current;
      for (const [g, sel] of [['chat', '[data-name="Chat_Text_Input"] input, form input[maxlength="250"]'], ['target', '.uia-nearby .uia-row, .nearby > *'], ['abilities', '[data-name^="Button_Item"], .abar .slot']] as const) if (el?.matches(sel)) return g;
      return '?';
    };
    const castsBefore = casts.length;
    let abilityClicked = false;
    // Sweep: right along the bar, then down/left towards chat, up to the target list.
    for (const dir of ['Right', 'Right', 'Left', 'Down', 'Down', 'Left', 'Left', 'Left', 'Down', 'Up', 'Up', 'Up', 'Right', 'Right', 'Down', 'Left', 'Down', 'Left'] as const) {
      groups.add(group()); seen.push(group());
      if (group() === 'abilities' && !abilityClicked) { await tap(h, 'A'); abilityClicked = true; }
      if (group() === 'chat') break;
      await tap(h, dir);
    }
    groups.add(group());
    const abilityFromRing = casts.length > castsBefore;
    let chatSent = false;
    if (group() === 'chat') {
      const inp = h.focusRing.current as HTMLInputElement;
      const t = performance.now();
      inp.value = '?sector'; // what a player would type; the pad sends it
      await tap(h, 'A');
      chatSent = !!(await until(() => (h.sectorAt?.() ?? 0) >= t, 8000));
    }
    if (h.focusRing.active) await tap(h, 'B');
    out.menu = { ringOpened, groups: [...groups], path: seen, abilityFromRing, chatSent, closed: !h.focusRing.active, log: h.focusRing.log.slice(-6) };

    // ---- 5. a door: route there over the nav mesh and steer along it, then A
    out.door = await padDoor(h);
  } finally {
    clearInterval(pump);
    send.cast = origCast;
    h.pad.reset();
  }
  const s = h.input.stats;
  out.inputs = { pad: s.pad - stats0.pad, key: s.key - stats0.key, mouse: s.mouse - stats0.mouse, script: s.script - stats0.script };
  const w = out.walkTargetEngage.find((x: any) => x.started);
  out.passParts = {
    walked: !!w && (w.walk.walked > 50 || w.distance < 260), targeted: !!w?.targeted, engaged: !!w,
    foughtOut: out.fight.npcDied || (out.fight.withdrew && out.fight.ended) || out.fight.ended, abilityFromPad: out.fight.castFromPad,
    menu: out.menu.ringOpened && out.menu.groups.includes('abilities') && out.menu.groups.includes('chat'), chatSent: out.menu.chatSent,
    door: !!out.door?.opened, noKeys: out.inputs.key === 0 && out.inputs.mouse === 0,
  };
  out.pass = Object.values(out.passParts).every(Boolean);
  return out;
}

/**
 * The door step, on the path the indoor check proved (src/world/objects-e2e.ts): route into the nearest climbing
 * interior over the nav mesh and steer along it with the sticks. Where a closed door stops us (the nav gate), A uses
 * it and the server's door view must go open; then on through it.
 */
async function padDoor(h: PadHost) {
  const r: Record<string, any> = { pass: false };
  if (!h.nav) { r.error = 'no nav'; return r; }
  const f0 = h.feet()!;
  const target = climbingInterior(h.nav, f0);
  if (!target) { r.error = 'no interior near'; return r; }
  const inTarget = (n: { sector: { info: { index: number } }; region: number }) => n.sector.info.index === target.sector && n.region === target.region;
  const route = h.nav.route(f0, (n) => (inTarget(n) ? Infinity : null), 60000);
  if (!route) { r.error = 'no route in'; return r; }
  r.route = { sector: target.sector, region: target.region, polygons: route.polygons, waypoints: route.waypoints.length };
  const doors: any[] = [];
  let blocked = 0;
  for (const [x, z] of route.waypoints) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const s = await steerTo(h, x, z, 20, 20000, true);
      if (s.left < 30) break;
      r.stoppedAt = { at: h.feet()!.map((v) => Math.round(v)), waypoint: [Math.round(x), Math.round(z)], left: Math.round(s.left), blocked: s.blocked };
      const p = h.feet()!;
      const d = h.objects.doorsNear(p[0], p[1] - 95, p[2], 220, 150)[0];
      if (!d) { blocked++; break; }
      const before = h.doorState(d);
      const t = performance.now();
      await tap(h, 'A'); // Use
      const opened = await until(() => (/open/.test(h.doorState(d)) ? h.doorState(d) : null), 6000);
      doors.push({ mxoId: '0x' + d.mxoId.toString(16), goid: d.goid, before, after: h.doorState(d), openedAfterMs: opened ? Math.round(performance.now() - t) : null });
      if (!opened) { blocked++; break; }
    }
    if (blocked) break;
    if (doors.some((d) => d.openedAfterMs !== null) && doors.length >= 1) {
      // through the first door and a step inside is enough for this check
      const p = h.feet()!, n = h.nav.locate(p[0], p[1], p[2]);
      if (n && inTarget(n)) { r.inside = true; break; }
    }
  }
  const p = h.feet()!, n = h.nav.locate(p[0], p[1], p[2]);
  r.inside = !!n && inTarget(n);
  r.doors = doors; r.blocked = blocked;
  r.opened = doors.some((d) => d.openedAfterMs !== null);
  r.pass = r.opened;
  return r;
}
