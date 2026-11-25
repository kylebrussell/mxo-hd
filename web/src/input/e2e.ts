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
import type { WorldObjects, StaticObject } from '../world/objects';
import type { NavWorld } from '../world/nav';
import type { Camera } from '../render/math';
import type { InputManager } from './manager';
import type { VirtualGamepad } from './gamepad-shim';
import type { FocusRing } from './focus-ring';

type V3 = [number, number, number];

export interface PadHost {
  pad: VirtualGamepad;
  input: InputManager;
  hud: Hud;
  world: EntityStore;
  objects: WorldObjects;
  nav?: NavWorld;
  combat(): CombatMount | undefined;
  cam: Camera;
  feet(): V3 | null;
  focusRing: FocusRing;
  chat(t: string): void;
  log(s: string): void;
  doorState(d: StaticObject): string;
  /** The server's last ?sector reply time (performance.now), to see a chat line sent from the pad answered. */
  sectorAt?(): number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | undefined | null | false, ms: number, step = 100): Promise<T | undefined> {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (performance.now() > end) return undefined; await sleep(step); }
}
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const TOO_STRONG = /^Agent /;

/**
 * Steer with the sticks to (x, z): the right stick turns the camera towards it, the left stick walks forward (runs
 * when far). Returns the distance left; stops when within `stop`, blocked for 2 s, or after `ms`.
 */
export async function steerTo(h: PadHost, x: number, z: number, stop: number, ms = 30000): Promise<{ left: number; walked: number; blocked: boolean }> {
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
    h.pad.stick('right', Math.max(-1, Math.min(1, err * 1.6)), 0);
    // Forward only when roughly facing it; full tilt (run) when far, a walk near the end.
    const ahead = Math.abs(err) < 0.5 ? (d > 900 ? 1 : 0.8) : Math.abs(err) < 1.2 ? 0.45 : 0;
    h.pad.stick('left', 0, -ahead);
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
      while (h.hud.state.target !== n.e.view && presses < 20) { await h.pad.tap('RB', 90); presses++; }
      const targeted = h.hud.state.target === n.e.view;
      // ---- 3. engage with X
      const before = c.checks();
      if (targeted) await h.pad.tap('X');
      const started = targeted ? await until(() => c.checks().fights.started > before.fights.started, 8000) : undefined;
      fights.push({ npc: n.e.view, name: n.e.name, distance: Math.round(d), walk, targetPresses: presses, targeted, started: !!started });
      if (started) engaged = n.e.view;
    }
    out.walkTargetEngage = fights;
    if (engaged < 0 || !c) { out.error = 'no NPC engaged from the pad'; out.pass = false; return out; }
    const before = c.checks();
    await until(() => c.checks().rounds.length >= before.rounds.length + 1, 15000);
    const rpcs0 = c.controller.stats.rpcs;
    await h.pad.tap('Up'); // Next Tactic
    h.pad.hold('LT', 1); await sleep(120); await h.pad.tap('B'); h.pad.release('LT'); // LT+B: ability slot 6 (Cheap Shot)
    await sleep(300);
    const tacticSent = c.controller.stats.rpcs >= rpcs0; // informational (the controller counts received RPCs)
    const low = () => (h.hud.state.self.health ?? 500) < (h.hud.state.self.maxHealth || 500) * 0.35;
    const ended = await until(() => { const k = c.checks(); return k.deaths.includes(engaged) || k.fights.ended > before.fights.ended || low(); }, 60000);
    let withdrew = false;
    if (!ended || (low() && c.checks().fights.ended === before.fights.ended)) {
      withdrew = true;
      await h.pad.tap('Left'); // Withdraw
      await until(() => c.checks().fights.ended > before.fights.ended, 60000);
    }
    await sleep(2500);
    const k = c.checks();
    out.fight = {
      npc: engaged, rounds: k.rounds.length - before.rounds.length, npcDied: k.deaths.includes(engaged), withdrew,
      ended: k.fights.ended > before.fights.ended, casts: [...casts], castFromPad: casts.includes(198), tacticSent,
      damageMatch: k.damage.match,
    };

    // ---- 4. menu navigation (Back), to the chat input; A sends a typed line
    await until(() => c.controller.fights.size === 0, 15000);
    await h.pad.tap('Back');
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
      if (group() === 'abilities' && !abilityClicked) { await h.pad.tap('A'); abilityClicked = true; }
      if (group() === 'chat') break;
      await h.pad.tap(dir, 100);
    }
    groups.add(group());
    const abilityFromRing = casts.length > castsBefore;
    let chatSent = false;
    if (group() === 'chat') {
      const inp = h.focusRing.current as HTMLInputElement;
      const t = performance.now();
      inp.value = '?sector'; // what a player would type; the pad sends it
      await h.pad.tap('A');
      chatSent = !!(await until(() => (h.sectorAt?.() ?? 0) >= t, 8000));
    }
    if (h.focusRing.active) await h.pad.tap('B');
    out.menu = { ringOpened, groups: [...groups], path: seen, abilityFromRing, chatSent, closed: !h.focusRing.active, log: h.focusRing.log.slice(-6) };

    // ---- 5. a door: route there over the nav mesh and steer along it, then A
    out.door = await padDoor(h);
  } finally {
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

async function padDoor(h: PadHost) {
  const f = h.feet()!;
  const doors = h.objects.doorsNear(f[0], f[1] - 95, f[2], 4000, 300).slice(0, 8);
  const r: Record<string, any> = { candidates: doors.length };
  for (const d of doors) {
    let waypoints: [number, number][] = [[d.pos[0], d.pos[2]]];
    if (h.nav) {
      const route = h.nav.route(h.feet()!, (n) => {
        const p = (n as any).poly as { edges: { x: number; z: number }[] } | undefined;
        if (!p) return null;
        const cx = p.edges.reduce((a, e) => a + e.x, 0) / p.edges.length + n.sector.originX, cz = p.edges.reduce((a, e) => a + e.z, 0) / p.edges.length + n.sector.originZ;
        return -Math.hypot(cx - d.pos[0], cz - d.pos[2]);
      }, 20000);
      if (route) waypoints = [...route.waypoints, [d.pos[0], d.pos[2]]];
    }
    let blocked = false;
    for (const [x, z] of waypoints) {
      const s = await steerTo(h, x, z, 60, 20000);
      const p = h.feet()!;
      if (Math.hypot(p[0] - d.pos[0], p[2] - d.pos[2]) < 180) break;
      if (s.blocked) { blocked = true; break; }
    }
    const p = h.feet()!;
    const dist = Math.hypot(p[0] - d.pos[0], p[2] - d.pos[2]);
    if (dist > 240) { r.tried = [...(r.tried ?? []), { mxoId: '0x' + d.mxoId.toString(16), dist: Math.round(dist), blocked }]; continue; }
    const before = h.doorState(d);
    const t = performance.now();
    await h.pad.tap('A'); // Use
    const opened = await until(() => /open/i.test(h.doorState(d)) && !/clos/i.test(h.doorState(d)) ? h.doorState(d) : null, 6000);
    Object.assign(r, { mxoId: '0x' + d.mxoId.toString(16), goid: d.goid, distance: Math.round(dist), before, after: h.doorState(d), opened: !!opened, ms: opened ? Math.round(performance.now() - t) : null });
    return r;
  }
  r.error = 'no door reached';
  return r;
}
