/**
 * Stage 8 lane B in the page: one call from play.ts mounts the missions layer over a ProxyClient.
 *
 *   const missions = mountMissions({ client, hud: () => gameHud, input, position: () => net.feet, moveTo, … });
 *
 * - MissionState (./missions.ts) for the connection, read by the .uia module (src/ui/uia/missions.ts).
 * - Server teleports: the own-view teleport (02 00 01 1c, sent by a mission building's elevator ride and ?tp) and
 *   81 99 move the player (`moveTo`). A floor panel's ride also sends one, followed by its 81 42 ding, which play.ts
 *   already follows: then nothing is done here.
 * - The "use" action (E) on mission NPCs and objects, through the shared hook (src/world/interact.ts): the targeted
 *   one first, else the nearest within reach; the default use is the open goal's (Get / Give) or Talk.
 * - `e2e()`: ?e2e=mission (./mission-e2e.ts).
 */
import type { ProxyClient } from '../net/client';
import type { InputManager } from '../input/manager';
import type { Hud } from '../ui';
import type { NavWorld } from '../world/nav';
import type { ObjectIndex } from '../world/objects';
import { registerUsables, nearestUsable } from '../world/interact';
import { missionsOf, type MissionState } from './missions';
import { missionE2e, type MissionE2eResult } from './mission-e2e';
import { missionStep, type MissionStep } from './mission-guide';
import * as M from '../net/mission';

type V3 = [number, number, number];

export interface MissionMountOptions {
  client: ProxyClient;
  hud: () => Hud | undefined;
  input?: InputManager;
  /** The player's position as play.ts holds it (the server's convention: 95 above the floor). */
  position(): V3 | null;
  /** Puts the player there (and sends it): a server teleport. */
  moveTo(p: V3): void;
  /** Walks in a straight line with collision (play.ts walkTo); resolves where it stopped. */
  walkTo(x: number, z: number, speed?: number): Promise<V3 | null>;
  nav: NavWorld;
  objects(): ObjectIndex | undefined;
  viewProj(): Float32Array | undefined;
  size(): { w: number; h: number };
  log(s: string): void;
  /** A screenshot into the evidence folder (play.ts snap), when ?snap is given. */
  snap?(name: string): Promise<unknown>;
  /** The 3D view rendered now, copied to a 2D canvas, and the element it fills (for whole-page evidence snapshots). */
  frame?(): Promise<{ image: CanvasImageSource; scene: Element } | null>;
  /** Points the camera at a spot for a screenshot (optional). */
  look?(at: V3): void;
  /** Stage 6 combat (play.ts's mount), for Defeat goals in the e2e. */
  combat?(): { readonly inFight: boolean; act: { engage(): boolean; target(view: number | null): void; withdraw(): void } } | undefined;
}

export interface MissionMount {
  state: MissionState;
  e2e(o?: { mission?: string }): Promise<MissionE2eResult>;
  dispose(): void;
}

/** A floor panel's ride answers with the ding `81 42 2a 06 00 22 …` (PacketsUtils.BuildElevatorDing). */
const isDing = (b: Uint8Array) => b[0] === 0x81 && b[1] === 0x42 && b[2] === 0x2a && b[3] === 0x06;

export function mountMissions(o: MissionMountOptions): MissionMount {
  const ms = missionsOf(o.client);
  const canReach = (from: V3, to: V3) => {
    const dx = to[0] - from[0], dz = to[2] - from[2];
    return Math.abs(to[1] - from[1]) < 300 && Math.hypot(dx, dz) <= 600 &&
      o.nav.clearance(from, dx, dz) + 20 >= Math.hypot(dx, dz);
  };
  // Share the same route between the map, tracker, input and per-frame 3D marker.
  let next = 0, step: MissionStep | null = null;
  const guide = () => {
    const now = performance.now();
    if (!ms.active && !ms.exitBriefing) return null;
    if (now >= next) {
      const f = o.position(), objects = o.objects();
      step = f && objects ? missionStep(ms, o.nav, objects, f) : null;
      if (objects && f && !ms.active && !step) ms.exitBriefing = null;
      next = now + 200;
    }
    return step;
  };
  ms.world = { viewProj: o.viewProj, size: o.size, canReach, guide, inFight: () => !!o.combat?.()?.inFight };
  const offs: (() => void)[] = [];

  // ---------------------------------------------------------------- server teleports
  const adopted: { at: number; pos: V3; source: string }[] = [];
  offs.push(ms.on((e) => {
    next = 0;
    if (e.t !== 'teleport') return;
    const at = performance.now();
    setTimeout(() => {
      // A panel ride: play.ts moves by the floors' gap on the ding.
      if (o.client.rpcs.some((r) => r.src === 'self' && r.at >= at - 200 && isDing(r.bytes))) return;
      // play.ts may already have taken the position from the own view (onOwnCorrection); moveTo also drops the old
      // floor's nav polygon and sends the position back, so walking starts on the new floor.
      const f = o.position();
      const followed = !!f && Math.hypot(f[0] - e.pos[0], f[1] - e.pos[1], f[2] - e.pos[2]) < 1;
      adopted.push({ at, pos: e.pos, source: e.source });
      o.log(`missions: the server moved us to ${e.pos.map((v) => v.toFixed(0)).join(', ')} (${e.source === 'view' ? 'own-view teleport' : '81 99'}${followed ? ', already followed' : ''})`);
      o.moveTo([e.pos[0], e.pos[1], e.pos[2]]);
    }, 150);
  }));

  // ---------------------------------------------------------------- E on mission NPCs and objects
  const verbs: Partial<Record<M.UseName, string>> = { get: 'Get from', give: 'Give to' };
  offs.push(registerUsables((feet) => {
    const t = o.hud()?.state.target;
    return [...ms.npcs.values()].filter((n) => n.pos && !n.hostile && canReach(feet, n.pos)).map((n) => ({
      id: 'mission-' + n.view, kind: n.usable ? 'mission-object' : 'mission-npc', pos: n.pos!, reach: n.usable ? 300 : 600,
      priority: n.view === guide()?.npc?.view ? 12 : n.view === t ? 10 : 0, label: n.name,
      verb: ms.ui ? verbs[ms.ui.defaultUse(n) as M.UseName] : undefined,
      use: () => { const ui = ms.ui; if (ui) ui.interact(n); else ms.use(n.view, n.spawn, M.USE.talk); },
    }));
  }));
  if (o.input) offs.push(o.input.register('use', () => {
    const f = o.position();
    if (!f) return;
    const u = nearestUsable(f);
    if (u) { o.log(`use ${u.kind} ${u.label ?? u.id}`); u.use(); }
  }));

  return {
    state: ms,
    e2e: (opts) => missionE2e(o, ms, adopted, opts),
    dispose() { for (const f of offs) f(); if (ms.world) ms.world = null; },
  };
}
