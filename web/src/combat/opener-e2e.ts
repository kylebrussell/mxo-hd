/**
 * `play.html?e2e=opener` (docs/COMBAT.md, "Sneak openers"): at-rest sneak openers on NPCs against the disposable dev
 * server (MXO_DEV_COMMANDS=1 for ?stealth / ?health / ?addexp, MXO_AGGRO=0). For each opener (286 Twist Throw, 387
 * Running Bulldog, a running opener, then 287 Suplex; `&openers=` picks):
 *  1. load it and its prerequisites one by one, prerequisites first (each load is its own root: the server's batch
 *     rule refuses archived parents trained above the character's level, AbilityLoadQualification); each opener
 *     replaces the others' own branches (the shared Spy core is 28 memory; Suplex's closure is 42, so `?addexp` takes
 *     the character to level 15 first);
 *  2. Spy Style (1112) on, walk behind an NPC (outside its 50° view, CastOutsideTargetFOVAngle), `?stealth invis`, cast;
 *  3. check: the round named the opener's move (19593 Twist Throw / 19591 Running Bulldog / 19597 Suplex) and every
 *     clip it planned played on its fighter; no fight started (no combatStart, never `inFight`) and no combat view is
 *     left; after the end both fighters face the heading the server re-sent (NPC `0e` update, our player view as the
 *     observer sees it) within 3°, and stand on their own positions; after the running opener our position is where
 *     the root motion ended, on the nav floor, and the server's stance reset echoes it;
 *  4. the NPC's retaliation (mxo-hd PR 1203) comes only after the round (its first shot or interlock no earlier than
 *     the round's end), the server's `retaliation held N s` line is recorded, and a recast during the round is refused
 *     by the opener's own rules but never with 21 MustBeOutsideCombat.
 * Casting the next opener after the retaliation is over is the "next opener can be cast" check.
 *
 * The seeded characters own the Spy chain at the levels its prerequisites need (proxy/DevServer.cs SpyChain).
 */
import type { EntityStore } from '../game/entities';
import type { AvatarsApi } from '../game/avatars';
import type { Hud } from '../ui';
import type { NavWorld } from '../world/nav';
import { POSITION_ABOVE_FLOOR } from '../world/nav';
import { byteToYaw } from '../net/protocol';
import { yawTowards } from './choreography';
import type { CombatMount, OpenerRecord } from './mount';
import type { Vec3 } from './types';
import { abilities, raiseLevel, sleep, until } from './e2e-abilities';

export interface OpenerHost {
  combat: CombatMount;
  world: EntityStore;
  /** The dev observer's view of the world (what other players see of us). */
  watch: EntityStore;
  hud: Hud;
  avatars: AvatarsApi;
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
  /** Only these openers ("286", "387", "287", "286,387,287"). */
  only?: string;
  /** The disposable server's log lines matching `q` (proxy /dev/debuglog: its DebugLog.txt). */
  serverLog?(q: string): Promise<string[]>;
}

/** Load orders from hds data/ability_catalog.json (prerequisites first; tools: the closure of each opener). */
const SPY_CORE = [2, 113, 130, 185, 143, 151, 1112, 152, 123, 121, 1125, 155];
const OPENERS: { ability: number; branch: number[]; move: number; name: string; travel: boolean }[] = [
  { ability: 286, branch: [164, 141, 153, 118, 284, 286], move: 19593, name: 'Twist Throw', travel: false },
  { ability: 387, branch: [120, 142, 292, 131, 175, 387], move: 19591, name: 'Running Bulldog', travel: true },
  // Suplex: through Wicked Aim 278 (at 27) and Crippling Throw 280; the closure is 42 memory, more than level 10's 40.
  { ability: 287, branch: [164, 141, 153, 118, 278, 280, 287], move: 19597, name: 'Suplex', travel: false },
];
/** Suplex's closure needs 42 memory (hds AbilityMemory: 45 at level 15); `?addexp` raises the level when it runs. */
const SUPLEX_LEVEL = 15;
const SPY_STYLE = 1112;
const HEALTH = 30000;
/** NPC health that survives an opener (Twist Throw 80 + 300 stealth, Running Bulldog's base + stealth bonus). */
const STURDY = 900;
const TOO_STRONG = /^Agent /;
const DEG = Math.PI / 180;

const angle = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const r1 = (v: number) => Math.round(v * 10) / 10;
const npcName = (h: OpenerHost, view: number) => h.world.entities.get(view)?.name ?? '?';

export async function openerE2e(h: OpenerHost) {
  const out: Record<string, unknown> = {};
  (globalThis as any).mxoOpener = out; // progress, for a look while it runs
  const c = h.combat, st = h.hud.state;
  const { loadedIds, load, unload } = abilities(h.hud);

  // Abilities: the shared Spy core, then Spy Style on (80 b9 1112: the server switches the style, CombatStyles.UseStyle).
  out.load = { core: await load(SPY_CORE) };
  h.hud.send.target(null);
  await sleep(300);
  h.hud.send.cast(SPY_STYLE);
  await sleep(1200);

  const wanted = h.only ? new Set(h.only.split(',').map(Number)) : undefined;
  if (!wanted || wanted.has(287)) out.level = await raiseLevel(h.hud, h.chat, SUPLEX_LEVEL);
  // The NPC answers after the round (PR 1203) and fights on until we leave: dev health keeps us up through the return
  // fire (a level-10 body dies of it in a few shots; MXO_AGGRO=0 stops only aggro).
  h.chat(`?health ${HEALTH}`);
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

    // While it plays: never a fight, and no retaliation (PR 1203 holds it for the move + 0.7 s). The first sign of it
    // (a shot from the NPC, or another combat view: its interlock) is timed against the round's end.
    const fightsAtCast = c.checks().fights.started, opener0 = rec;
    let retaliatedAt: number | undefined, retaliation = '';
    const watchRetaliation = () => {
      if (retaliatedAt !== undefined) return;
      if (c.controller.stats.shots > shotsAtCast) { retaliatedAt = performance.now(); retaliation = 'gunfire'; }
      else if (c.checks().fights.started > fightsAtCast) { retaliatedAt = performance.now(); retaliation = 'close combat'; }
    };
    // Recasting during the round: the server refuses it by the opener's own rules (stealth is gone, recast timer), but
    // never with 21 MustBeOutsideCombat: nothing is in combat until the round is over.
    const refusalsAtCast = st.refusals.length;
    let probedAt: number | undefined;
    const ended = await until(() => {
      if (c.inFight) inFightSeen = true;
      watchRetaliation();
      if (probedAt === undefined && performance.now() - opener0.startedAt > 1000) { probedAt = performance.now(); h.hud.send.cast(op.ability); }
      return c.checks().openers.find((x) => x.combatView === rec!.combatView && x.endedAt !== undefined);
    }, 12000, 50);
    rec = ended ?? rec;
    const endAt = rec.endedAt ?? Infinity;
    const duringRound = st.refusals.slice(refusalsAtCast).filter((r) => r.ability === op.ability && probedAt !== undefined && r.at >= probedAt - 50 && r.at <= endAt);
    const secondOpener = c.checks().openers.filter((x) => x.startedAt > opener0.startedAt).length;
    // The poses after the release (the server's pose follows the delete; the release blend is 400 ms). The NPC's
    // retaliation starts about then and turns it towards us (gunfire) or opens its interlock (melee), so the drawn pose
    // has to agree with the server's latest within 1.5 s of the end rather than at one fixed moment.
    await sleep(Math.max(0, endAt + 400 - performance.now()));
    const k = c.checks();
    const self = h.selfId;

    // The named move and its clips.
    const playedAfter = k.playedClips.filter((p) => p.at >= rec!.startedAt - 50);
    const missingClips = rec.clips.filter((x) => !playedAfter.some((p) => p.entity === x.entity && p.clip === x.clip));
    run.move = { id: rec.move, name: rec.name, match: rec.move === op.move && rec.name === op.name };
    run.clips = { planned: rec.clips, missing: missingClips, casterClips: rec.clips.filter((x) => x.entity === self).length, targetClips: rec.clips.filter((x) => x.entity === target).length };

    // Facing and positions after the end: the NPC's `0e` update, our player view as the observer sees it.
    const ov = h.observerView();
    const seen = ov != null ? h.watch.entities.get(ov) : undefined;
    const measure = () => {
      const npc = h.world.entities.get(target);
      const npcDrawn = h.pose(target);
      const npcServerYaw = npc?.yaw != null ? byteToYaw(npc.yaw & 0xff) : undefined;
      const npcSample = npc ? h.world.sample(npc, performance.now()) : null;
      const npcOk = !!npc && !npc.dead && npcServerYaw !== undefined && npcDrawn?.yaw != null && angle(npcDrawn.yaw, npcServerYaw) < 3 * DEG
        && !!npcSample && !!npcDrawn.pos && flat(npcDrawn.pos as Vec3, npcSample.pos) < 5;
      const selfServerYaw = seen?.yaw != null ? byteToYaw(seen.yaw & 0xff) : h.lastSentYaw() != null ? byteToYaw(h.lastSentYaw()!) : undefined;
      const selfDrawn = h.pose(self);
      const selfOk = selfServerYaw !== undefined && selfDrawn?.yaw != null && angle(selfDrawn.yaw, selfServerYaw) < 3 * DEG
        && !!selfDrawn.pos && flat(selfDrawn.pos as Vec3, h.feet()) < 2;
      return {
        npc: { view: target, name: npc?.name, dead: npc?.dead ?? null, serverYawByte: npc?.yaw ?? null, drawnDeg: r1((npcDrawn?.yaw ?? NaN) / DEG),
          serverDeg: r1((npcServerYaw ?? NaN) / DEG), updatedAfterEnd: !!npc && npc.updated >= (rec.endedAt ?? 0) - 1500, posOff: npcSample && npcDrawn?.pos ? r1(flat(npcDrawn.pos as Vec3, npcSample.pos)) : null, ok: npcOk },
        self: { serverYawByte: seen?.yaw ?? h.lastSentYaw(), from: seen ? 'observer' : 'last sent', drawnDeg: r1((selfDrawn?.yaw ?? NaN) / DEG),
          serverDeg: r1((selfServerYaw ?? NaN) / DEG), observerUpdatedAfterStart: !!seen && seen.updated >= rec!.startedAt, ok: selfOk },
      };
    };
    const facing = (await until(() => { const m = measure(); return m.npc.ok && m.self.ok ? m : undefined; }, Math.max(0, endAt + 1500 - performance.now()), 50)) ?? measure();
    run.facing = { ...facing, afterEndMs: Math.round(performance.now() - endAt) };
    // An opener that kills its target: the server re-sends no pose for it, and it keeps its spot for the death pose (not
    // released); a dead NPC doesn't retaliate either. The e2e prefers sturdy targets, but stealth damage can still kill.
    const killed = !!h.world.entities.get(target)?.dead;
    const npcOk = killed ? !(rec.released ?? []).includes(target) : facing.npc.ok, selfOk = facing.self.ok;
    if (killed) run.killed = { keptSpot: npcOk };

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
        // A hidden page's timers are throttled: the clip-end arrival can come after the server's stance reset (5.6 s).
        arrivedAfterStartMs: rec.arrived ? Math.round(rec.arrived.at - rec.startedAt) : null, page: document.visibilityState,
      };
    }

    await until(() => { watchRetaliation(); return retaliatedAt !== undefined; }, 4000, 50); // it starts as the round ends
    const held = h.serverLog ? (await h.serverLog('retaliation held').catch(() => [] as string[])).filter((l) => l.includes(npcName(h, target))).at(-1) ?? null : null;
    const heldS = held ? Number(/held ([\d.]+)\s*s/.exec(held)?.[1]) : NaN;
    run.retaliationHold = {
      serverLog: held, heldS: Number.isFinite(heldS) ? heldS : null,
      retaliation: retaliation || null, afterStartMs: retaliatedAt !== undefined ? Math.round(retaliatedAt - rec.startedAt) : null,
      afterEndMs: retaliatedAt !== undefined && rec.endedAt !== undefined ? Math.round(retaliatedAt - rec.endedAt) : null,
      // The round's end (final record, delete) and the retaliation leave the server on the same tick.
      ok: retaliatedAt === undefined || (rec.endedAt !== undefined && retaliatedAt >= rec.endedAt - 300),
    };
    run.recastDuringRound = { refusals: duringRound.map((r) => r.error), secondOpener, ok: !duringRound.some((r) => r.error === 21) && secondOpener === 0 };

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
      && npcOk && selfOk && travelOk && (run.retaliationHold as any).ok && (run.recastDuringRound as any).ok;
    h.log(`opener ${op.ability} (${rec.name}) on ${npcName(h, target)}: ${run.pass ? 'pass' : 'FAIL'}`);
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
export async function disengage(h: Pick<OpenerHost, 'combat' | 'world' | 'feet' | 'runTo'>, npc: number, shots0: number) {
  const c = h.combat, t0 = performance.now();
  // The retaliation starts as the round ends (PR 1203): a shot or the NPC's interlock shows within a second or two.
  await until(() => c.inFight || c.controller.stats.shots > shots0, 2500, 100);
  const fought = c.inFight, shot = c.controller.stats.shots > shots0;
  if (!fought && !shot) return { kind: 'none' };
  if (fought) {
    c.act.withdraw();
    await until(() => !c.inFight, 60000, 250);
  }
  if (c.controller.stats.shots > shots0 || shot) {
    // Away from it, else sideways (a wall in the way: runTo gives up after 20 s), until 25 m off (gun range is 16–22 m).
    const p = h.world.entities.get(npc)?.pos ?? h.feet();
    for (const turn of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
      const f = h.feet();
      if (Math.hypot(f[0] - p[0], f[2] - p[2]) > 2500) break;
      const a = Math.atan2(f[0] - p[0], f[2] - p[2]) + turn;
      await h.runTo(p[0] + Math.sin(a) * 4500, p[2] + Math.cos(a) * 4500);
    }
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
