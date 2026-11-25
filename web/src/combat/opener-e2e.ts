/**
 * `play.html?e2e=opener` (docs/COMBAT.md, "Sneak openers"): at-rest sneak openers on NPCs against the disposable dev
 * server (MXO_DEV_COMMANDS=1 for ?stealth, MXO_AGGRO=0 so nothing fights back). For each opener (286 Twist Throw,
 * then 387 Running Bulldog, a running opener):
 *  1. load it and its prerequisites one by one, prerequisites first (each load is its own root: the server's batch
 *     rule refuses archived parents trained above the character's level, AbilityLoadQualification); 387 replaces 286's
 *     own branch, so both fit level 10's 40 memory (the shared Spy core is 28);
 *  2. Spy Style (1112) on, walk behind an NPC (outside its 50° view, CastOutsideTargetFOVAngle), `?stealth invis`, cast;
 *  3. check: the round named the opener's move (19593 Twist Throw / 19591 Running Bulldog) and every clip it planned
 *     played on its fighter; no fight started (no combatStart, never `inFight`) and no combat view is left; after
 *     the end both fighters face the heading the server re-sent (NPC `0e` update, our player view as the observer
 *     sees it) within 3°, and stand on their own positions; after the running opener our position is where the root
 *     motion ended, on the nav floor, and the server's stance reset echoes it.
 * Casting the second opener after the first is the "next opener can be cast" check.
 *
 * The seeded characters own the Spy chain at the levels its prerequisites need (proxy/DevServer.cs SpyChain).
 */
import type { EntityStore } from '../game/entities';
import type { Avatars } from '../game/avatars';
import type { Hud } from '../ui';
import type { NavWorld } from '../world/nav';
import { POSITION_ABOVE_FLOOR } from '../world/nav';
import { byteToYaw } from '../net/protocol';
import { yawTowards } from './choreography';
import type { CombatMount, OpenerRecord } from './mount';
import type { Vec3 } from './types';

export interface OpenerHost {
  combat: CombatMount;
  world: EntityStore;
  /** The dev observer's view of the world (what other players see of us). */
  watch: EntityStore;
  hud: Hud;
  avatars: Avatars;
  nav: NavWorld;
  selfId: number;
  feet(): Vec3;
  walkTo(x: number, z: number): Promise<unknown>;
  /** The same at running speed. */
  runTo(x: number, z: number): Promise<unknown>;
  /** Turn the camera (our heading) and send it. */
  face(yaw: number): void;
  chat(text: string): void;
  log(s: string): void;
  observerView(): number | null;
  lastSentYaw(): number | null;
  /** Positional own-view updates (stance resets, corrections), newest last. */
  ownPositions(): { at: number; pos: Vec3; flags: number }[];
  /** Where the frame loop draws an entity now (interlock override, else its own pose); the avatars' last placement
   *  goes stale while the page runs in the background (no animation frames). */
  pose(id: number): { pos: Vec3; yaw: number } | null;
  /** Only these openers ("286", "387", "286,387"). */
  only?: string;
}

/** Load orders from hds data/ability_catalog.json (prerequisites first; tools: the closure of each opener). */
const SPY_CORE = [2, 113, 130, 185, 143, 151, 1112, 152, 123, 121, 1125, 155];
const OPENERS: { ability: number; branch: number[]; move: number; name: string; travel: boolean }[] = [
  { ability: 286, branch: [164, 141, 153, 118, 284, 286], move: 19593, name: 'Twist Throw', travel: false },
  { ability: 387, branch: [120, 142, 292, 131, 175, 387], move: 19591, name: 'Running Bulldog', travel: true },
];
const SPY_STYLE = 1112;
const HEALTH = 30000;
/** NPC health that survives an opener (Twist Throw 80 + 300 stealth, Running Bulldog's base + stealth bonus). */
const STURDY = 900;
const TOO_STRONG = /^Agent /;
const DEG = Math.PI / 180;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | undefined | null | false, ms: number, step = 100): Promise<T | undefined> {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (performance.now() > end) return undefined; await sleep(step); }
}
const angle = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const r1 = (v: number) => Math.round(v * 10) / 10;

export async function openerE2e(h: OpenerHost) {
  const out: Record<string, unknown> = {};
  (globalThis as any).mxoOpener = out; // progress, for a look while it runs
  const c = h.combat, st = h.hud.state;
  const loadedIds = () => new Set([...st.loaded.values()].map((a) => a.id));
  const loadedSlot = (id: number) => [...st.loaded].find(([, a]) => a.id === id)?.[0];
  const known = (id: number) => st.known.find((k) => k.id === id && (k.descriptor >>> 0) >= 0x80000000);

  /** One root at a time, in order; returns what didn't load. */
  const load = async (ids: number[]) => {
    const failed: { id: number; why: string }[] = [];
    for (const id of ids) {
      if (loadedIds().has(id)) continue;
      const k = known(id);
      if (!k) { failed.push({ id, why: 'not owned' }); continue; }
      const chat0 = st.chat.length;
      h.hud.send.load(id, k.level, k.slot);
      const ok = await until(() => loadedIds().has(id), 4000);
      if (!ok) failed.push({ id, why: st.chat.slice(chat0).map((x) => x.line.text).filter(Boolean).join(' | ') || 'no answer' });
    }
    return failed;
  };
  const unload = async (ids: number[]) => {
    for (const id of [...ids].reverse()) {
      const slot = loadedSlot(id);
      if (slot === undefined) continue;
      h.hud.send.unload(id, slot);
      await until(() => !loadedIds().has(id), 3000);
    }
  };

  // Abilities: the shared Spy core, then Spy Style on (80 b9 1112: the server switches the style, CombatStyles.UseStyle).
  out.load = { core: await load(SPY_CORE) };
  h.hud.send.target(null);
  await sleep(300);
  h.hud.send.cast(SPY_STYLE);
  await sleep(1200);

  const wanted = h.only ? new Set(h.only.split(',').map(Number)) : undefined;
  const runs: Record<string, unknown>[] = [];
  out.runs = runs;
  const used = new Set<number>();
  let fightsBefore = c.checks().fights.started;
  for (const op of OPENERS) {
    if (wanted && !wanted.has(op.ability)) continue;
    const run: Record<string, unknown> = { ability: op.ability, expect: { move: op.move, name: op.name } };
    runs.push(run);
    // The other openers' branches out first (both don't fit level 10's memory together).
    for (const other of OPENERS) if (other !== op) await unload(other.branch);
    const failed = await load(op.branch);
    run.loadFailed = failed;
    if (!loadedIds().has(op.ability)) { run.error = `${op.ability} did not load`; run.pass = false; continue; }

    const tries: unknown[] = [];
    let rec: OpenerRecord | undefined, target = -1, before: Vec3 = [...h.feet()];
    const openersBefore = c.checks().openers.length;
    let inFightSeen = false, shotsAtCast = c.controller.stats.shots;
    for (let i = 0; i < 5 && !rec; i++) {
      const n = pick(h, used);
      if (!n) break;
      // Stand behind it (its view is 50° either way of its heading), face it, then go invisible and cast.
      let p: Vec3 = [...n.pos!];
      for (let k = 0; k < 3; k++) {
        const yaw = byteToYaw((n.yaw ?? 0) & 0xff), back = 230;
        await h.walkTo(p[0] - Math.sin(yaw) * back, p[2] - Math.cos(yaw) * back);
        const now = h.world.entities.get(n.view)?.pos;
        if (!now || flat(now, p) < 40) break;
        p = [...now];
      }
      h.face(yawTowards(h.feet(), p));
      // An NPC hit outside a fight shoots back (its COMBAT state: free fire at the attacker); a level-10 body dies of
      // it in a few shots. Dev health keeps us standing (MXO_DEV_COMMANDS=1 ?health; MXO_AGGRO=0 stops only aggro).
      h.chat(`?health ${HEALTH}`);
      h.chat('?stealth invis');
      await sleep(900);
      h.hud.send.target(n.view);
      await sleep(400);
      before = [...h.feet()];
      const refusals0 = st.refusals.length;
      shotsAtCast = c.controller.stats.shots;
      h.hud.send.cast(op.ability);
      const started = await until(() => c.checks().openers.length > openersBefore, 5000);
      tries.push({ view: n.view, name: n.name, distance: r1(flat(h.feet(), p)), started: !!started,
        refused: st.refusals.slice(refusals0).map((r) => r.error) });
      if (!started) used.add(n.view); // a target that took one can take the next (if it is still sturdy)
      if (started) { rec = c.checks().openers.at(-1); target = n.view; }
    }
    run.tries = tries;
    if (!rec) { run.error = 'no NPC took the opener'; run.pass = false; continue; }

    // While it plays: never a fight.
    const ended = await until(() => { if (c.inFight) inFightSeen = true; return c.checks().openers.find((x) => x.combatView === rec!.combatView && x.endedAt !== undefined); }, 12000, 50);
    rec = ended ?? rec;
    await sleep(900); // the server's pose (it follows the delete) and the 400 ms release blend
    const k = c.checks();
    const self = h.selfId;

    // The named move and its clips.
    const playedAfter = k.playedClips.filter((p) => p.at >= rec!.startedAt - 50);
    const missingClips = rec.clips.filter((x) => !playedAfter.some((p) => p.entity === x.entity && p.clip === x.clip));
    run.move = { id: rec.move, name: rec.name, match: rec.move === op.move && rec.name === op.name };
    run.clips = { planned: rec.clips, missing: missingClips, casterClips: rec.clips.filter((x) => x.entity === self).length, targetClips: rec.clips.filter((x) => x.entity === target).length };

    // Facing and positions after the end: the NPC's `0e` update, our player view as the observer sees it.
    const npc = h.world.entities.get(target);
    const npcDrawn = h.pose(target);
    const npcServerYaw = npc?.yaw != null ? byteToYaw(npc.yaw & 0xff) : undefined;
    const npcSample = npc ? h.world.sample(npc, performance.now()) : null;
    const npcOk = !!npc && !npc.dead && npcServerYaw !== undefined && npcDrawn?.yaw != null && angle(npcDrawn.yaw, npcServerYaw) < 3 * DEG
      && !!npcSample && !!npcDrawn.pos && flat(npcDrawn.pos as Vec3, npcSample.pos) < 5;
    const ov = h.observerView();
    const seen = ov != null ? h.watch.entities.get(ov) : undefined;
    const selfServerYaw = seen?.yaw != null ? byteToYaw(seen.yaw & 0xff) : h.lastSentYaw() != null ? byteToYaw(h.lastSentYaw()!) : undefined;
    const selfDrawn = h.pose(self);
    const selfOk = selfServerYaw !== undefined && selfDrawn?.yaw != null && angle(selfDrawn.yaw, selfServerYaw) < 3 * DEG
      && !!selfDrawn.pos && flat(selfDrawn.pos as Vec3, h.feet()) < 2;
    run.facing = {
      npc: { view: target, name: npc?.name, dead: npc?.dead ?? null, serverYawByte: npc?.yaw ?? null, drawnDeg: r1((npcDrawn?.yaw ?? NaN) / DEG),
        serverDeg: r1((npcServerYaw ?? NaN) / DEG), updatedAfterEnd: !!npc && npc.updated >= (rec.endedAt ?? 0) - 1500, posOff: npcSample && npcDrawn?.pos ? r1(flat(npcDrawn.pos as Vec3, npcSample.pos)) : null, ok: npcOk },
      self: { serverYawByte: seen?.yaw ?? h.lastSentYaw(), from: seen ? 'observer' : 'last sent', drawnDeg: r1((selfDrawn?.yaw ?? NaN) / DEG),
        serverDeg: r1((selfServerYaw ?? NaN) / DEG), observerUpdatedAfterStart: !!seen && seen.updated >= rec.startedAt, ok: selfOk },
    };

    // The running opener: our position is the root motion's end, on the floor, and the server's echo of it.
    let travelOk = true;
    if (op.travel) {
      const f = h.feet();
      // The stance reset after the move (flags 0x28: animation block + position) at the spot we reported.
      const echoed = h.ownPositions().filter((x) => x.at >= (rec!.arrived?.at ?? Infinity));
      const echo = echoed.at(-1)?.pos ?? null;
      run.serverPositions = echoed.map((x) => ({ flags: x.flags.toString(16), pos: x.pos.map(r1) }));
      const hit = h.nav.locate(f[0], f[1], f[2]);
      const landed = rec.arrived?.landed ?? null;
      travelOk = !!rec.arrived && !!landed && flat(landed, f) < 1 && Math.abs(landed[1] - f[1]) < 1 && !!echo && flat(echo as Vec3, f) < 1
        && !!hit && Math.abs(hit.floorY + POSITION_ABOVE_FLOOR - f[1]) < 1 && flat(before, f) > 200
        && (!seen?.pos || flat(seen.pos, f) < 1);
      run.travel = {
        from: before.map(r1), rootEnd: rec.arrived?.pos.map(r1) ?? null, landed: landed?.map(r1) ?? null, feet: f.map(r1), moved: r1(flat(before, f)),
        serverEcho: echo ? (echo as Vec3).map(r1) : null, observerSees: seen?.pos?.map(r1) ?? null,
        floor: hit ? r1(hit.floorY + POSITION_ABOVE_FLOOR) : null, travels: k.controller.travels, travelsMissing: k.controller.travelsMissing, ok: travelOk,
      };
    }

    // No fight from the opener: its combat view never became one (no combatStart for it) and its presentation is over.
    // A melee NPC's retaliation (MobAggro.Retaliate) can open its own interlock at once: another combat view, reported.
    const newFights = k.fights.views.slice(fightsBefore);
    const noFight = !newFights.includes(rec.combatView) && rec.endedAt !== undefined && !c.inOpener
      && !c.controller.fights.has(rec.combatView);
    run.noFight = { openerView: rec.combatView, openerBecameFight: newFights.includes(rec.combatView), retaliationFights: newFights.length,
      inFightSeen, ok: noFight };
    fightsBefore = k.fights.started;
    run.ended = { reason: rec.reason ?? null, released: rec.released ?? [], ms: rec.endedAt ? Math.round(rec.endedAt - rec.startedAt) : null };
    run.pass = !!(run.move as any).match && missingClips.length === 0 && rec.clips.length > 0 && rec.endedAt !== undefined && noFight
      && npcOk && selfOk && travelOk;
    h.log(`opener ${op.ability} (${rec.name}) on ${npc?.name}: ${run.pass ? 'pass' : 'FAIL'}`);
    used.add(target);
    run.retaliation = await disengage(h, target, shotsAtCast);
    fightsBefore = c.checks().fights.started;
  }
  out.runs = runs;
  const k = c.checks();
  out.decodeFailures = k.controller.decodeFailures;
  out.viewErrors = h.world.stats.errors;
  out.pass = runs.length > 0 && runs.every((r) => r.pass) && k.controller.decodeFailures === 0 && h.world.stats.errors === 0;
  return out;
}

/**
 * After the opener the NPC answers the hostile ability (hds MobAggro.Retaliate, whatever MXO_AGGRO says): a gun NPC
 * opens fire (a ranged session: the server refuses the next opener with 21 MustBeOutsideCombat while it lasts), a
 * melee one chases into close combat. Not the opener's doing, but it has to end before the next one: withdraw from
 * an interlock, run out of a gunman's range until it stops shooting (CombatHandler: 3 ticks out of range).
 */
async function disengage(h: OpenerHost, npc: number, shots0: number) {
  const c = h.combat, t0 = performance.now();
  await sleep(2500);
  const fought = c.inFight, shot = c.controller.stats.shots > shots0;
  if (!fought && !shot) return { kind: 'none' };
  if (fought) {
    c.act.withdraw();
    await until(() => !c.inFight, 60000, 250);
  }
  if (c.controller.stats.shots > shots0 || shot) {
    const f = h.feet(), p = h.world.entities.get(npc)?.pos ?? f;
    const d = Math.hypot(f[0] - p[0], f[2] - p[2]) || 1;
    await h.runTo(p[0] + ((f[0] - p[0]) / d) * 4500, p[2] + ((f[2] - p[2]) / d) * 4500);
    let last = c.controller.stats.shots, quietSince = performance.now();
    await until(() => {
      if (c.controller.stats.shots !== last) { last = c.controller.stats.shots; quietSince = performance.now(); }
      return performance.now() - quietSince > 6000;
    }, 45000, 250);
  }
  return { kind: fought ? 'close combat' : 'gunfire', shots: c.controller.stats.shots - shots0, endedAfterMs: Math.round(performance.now() - t0), inFight: c.inFight };
}

/** The nearest live NPC that isn't an Agent (any if none), not tried yet, on our floor. */
function pick(h: OpenerHost, used: Set<number>) {
  const f = h.feet();
  const health = (v: number) => h.hud.state.entities.get(v)?.health;
  const all = [...h.world.entities.values()].filter((e) => e.kind === 'npc' && e.pos && !e.dead && !used.has(e.view) && Math.abs(e.pos[1] - f[1]) < 200
    && (health(e.view) ?? 1) > 0);
  const by = (xs: typeof all) => xs.map((e) => ({ e, d: flat(e.pos!, f) })).sort((a, b) => a.d - b.d)[0]?.e;
  // One that outlives the opener (the server re-sends only a live NPC's pose): known health of STURDY or more first.
  const others = all.filter((e) => !TOO_STRONG.test(e.name ?? ''));
  return by(others.filter((e) => (health(e.view) ?? 0) >= STURDY)) ?? by(others) ?? by(all);
}
