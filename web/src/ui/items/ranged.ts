/**
 * `?e2e=items`, ranged phase: upgrade the ranged ability one level, load it, weaken the NPCs (dev ?weaken 1) and kill
 * one with it from range. The waits follow the server's answers instead of a fixed time.
 *
 * Why the final sweep's cast at an NPC 126 units away didn't kill it (mxo-hd aef3bbaca, read-only; checked live,
 * docs/STAGE8-ITEMS.md):
 *  - Logic Barrage is a free-cast viral attack. When the cast lands (AbilityTargets.Land → LandOne), the server first
 *    rolls the caster's viral accuracy against the NPC's defence (FreeCastViralContest.Npc). A lost roll is a deflect:
 *    the 81 67 line 0x240000f2, the deflect FX on the NPC, no damage and no refusal.
 *  - The NPC is at 1 health of its full health (?weaken), so even a deflected cast makes it fight back
 *    (AbilityTargets.Land → MobAggro.Retaliate). E Pluribus Neo Crusader is a gunman: it opens fire (81 68 lines, the
 *    sweep's record list had them) and the old phase sent no second cast within its fixed 12 s.
 *  - Distance doesn't change the roll or the retaliation (the same NPC opened fire from 4.3 m and from 430 units). A
 *    cast at 64 units killed it on a hit. The 400–1,300 band is kept as the passing runs' setup.
 *
 * So the phase picks an NPC in the 400–1,300 band (or steps back from the nearest one until it is), casts, reads the
 * outcome from the 81 67 contest line (hit / deflect), the NPC's death or a refusal (80 ba), and on a deflect casts
 * again as soon as the cooldown (80 bd) ends, up to four casts.
 */
import type { ItemsHostOptions } from './mount';
import type { ItemsWindows } from '.';
import { opcodeOf } from '../../net/game';
import { isAbilityDescriptor } from '../../net/items';
import { viralOutcome } from '../../net/ability-message';

type V3 = [number, number, number];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const until = async <T>(f: () => T | undefined | null | false, ms: number, step = 100): Promise<T | undefined> => {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (performance.now() > end) return undefined; await sleep(step); }
};

/** Where the passing runs cast from: far enough that the NPC has to come to us, inside the ability's reach. */
export const RANGED_BAND = { min: 400, max: 1300 } as const;

export interface RangedCandidate { view: number; name?: string | null; dead?: boolean; pos: V3 }

/**
 * The NPC to cast at: the nearest one in the band, else the nearest one within `reach` (to stand off from). Agents
 * (level 50+ near the Slums), the dead and NPCs on another floor are left out.
 */
export function pickRangedTarget(f: V3, npcs: RangedCandidate[], band: { min: number; max: number } = RANGED_BAND, reach = 1500) {
  const c = npcs
    .filter((n) => n.pos && !n.dead && !/^Agent /.test(n.name ?? '') && Math.abs(n.pos[1] - f[1]) < 200)
    .map((npc) => ({ npc, d: Math.hypot(npc.pos[0] - f[0], npc.pos[2] - f[2]) }))
    .sort((a, b) => a.d - b.d);
  const inBand = c.find((x) => x.d >= band.min && x.d <= band.max);
  if (inBand) return { ...inBand, inBand: true };
  const near = c[0];
  return near && near.d <= reach ? { ...near, inBand: false } : null;
}

/** A spot `dist` from the target, on the line from it through us, turned by `turn` radians about the target (x, z). */
export function retreatPoint(f: V3, target: V3, dist: number, turn: number): [number, number] {
  let dx = f[0] - target[0], dz = f[2] - target[2];
  const l = Math.hypot(dx, dz);
  if (l < 1e-3) { dx = 1; dz = 0; } else { dx /= l; dz /= l; }
  const c = Math.cos(turn), s = Math.sin(turn);
  return [target[0] + (dx * c - dz * s) * dist, target[2] + (dx * s + dz * c) * dist];
}

/**
 * Casts `id` at an NPC until the viral contest hits (81 67 0x240000f1) or the NPC dies: on a deflect, again as soon as
 * the cooldown (80 bd) ends, at most `casts` times. Returns each cast's outcome ('hit', 'dead', 'deflect', 'refused',
 * or 'nothing' when the cast fizzled).
 */
export async function castUntilHit(o: ItemsHostOptions, w: ItemsWindows, id: number, view: number, casts = 3): Promise<string[]> {
  const client = o.client(), hud = o.hud();
  if (!client || !hud) return ['refused'];
  const st = w.cx.core.state;
  const dead = () => !!o.world.entities.get(view)?.dead || !!o.combat()?.checks().deaths.includes(view);
  const outcomes: string[] = [];
  for (let n = 0; n < casts; n++) {
    await until(() => ((st.cooldowns.get(id)?.until ?? 0) <= performance.now() ? true : undefined), 8000, 50);
    hud.send.target(view);
    await sleep(300);
    const mark = client.rpcs.length;
    hud.send.cast(id);
    const outcome = await until(() => {
      const recs = client.rpcs.slice(mark).filter((r) => r.src === 'self').map((r) => r.bytes);
      if (recs.some((b) => b[0] === 0x80 && b[1] === 0xba)) return 'refused';
      for (const b of recs) { const v = viralOutcome(b, id); if (v) return v; }
      return dead() ? 'dead' : null;
    }, 10000, 50) ?? 'nothing';
    outcomes.push(outcome);
    if (outcome !== 'deflect' || dead()) break;
    await until(() => st.cooldowns.get(id), 2000, 50);
  }
  return outcomes;
}

export async function rangedPhase(o: ItemsHostOptions, w: ItemsWindows, chat: (t: string) => void, rpcMark: () => number, rpcsSince: (m: number) => Uint8Array[], id: number) {
  const { cx } = w, st = cx.core.state, m = cx.model, hud = o.hud()!;
  const log = o.log ?? (() => {});
  const out: Record<string, any> = { ability: id };
  const known = () => st.known.find((k) => k.id === id && isAbilityDescriptor(k.descriptor));
  if (!known()) return { ...out, pass: false, error: 'ability not owned' };
  // Upgrade (the window's + then Accept), when it is below level 1.
  const level0 = known()!.level, info0 = st.info, up0 = m.upgrades.length;
  if (level0 < 1) {
    await cx.fields(id);
    w.levelup!.open(id, 'abilities');
    w.levelup!.request(id, 1);
    (w.levelup!.view.node('LevelUp_ApplyUpgrade')!.el as HTMLElement).click();
    await until(() => m.upgrades.length > up0, 8000);
    w.toggle('upgrade', false);
  }
  out.upgrade = { from: level0, to: known()!.level, info: [info0, st.info], reply: m.upgrades.slice(up0) };
  const loaded = () => [...st.loaded.values()].some((a) => a.id === id);
  if (!loaded()) { await w.abilities!.toggleLoad(id); await until(loaded, 8000); }
  out.loaded = loaded();
  if (!out.loaded) return { ...out, pass: false, error: 'not loaded', modal: m.modal.slice(-2) };

  chat('?weaken 1'); // dev: nearby NPCs to 1 health, so a hit kills (and drops loot)
  await sleep(1000);

  const npcs = (skip: Set<number>): RangedCandidate[] => [...o.world.entities.values()]
    .filter((e) => e.kind === 'npc' && e.pos && !skip.has(e.view))
    .map((e) => ({ view: e.view, name: e.name, dead: !!e.dead, pos: e.pos as V3 }));
  const dead = (view: number) => !!o.world.entities.get(view)?.dead || !!o.combat()?.checks().deaths.includes(view);
  const distTo = (view: number) => { const f = o.selfPosition()!, p = o.world.entities.get(view)?.pos; return p ? Math.round(Math.hypot(p[0] - f[0], p[2] - f[2])) : null; };

  // ---------------------------------------------------------------- the target, in the band
  const skip = new Set<number>();
  const pick = async () => {
    const t = pickRangedTarget(o.selfPosition()!, npcs(skip));
    if (!t) return null;
    const r = { view: t.npc.view, name: t.npc.name ?? null, distance: Math.round(t.d), steppedBack: null as null | { from: number; to: number | null; tries: number } };
    if (!t.inBand && o.walkTo) {
      // Stand off to the middle of the band: straight back from it, else turned a little either way (walls).
      const from = Math.round(t.d);
      let tries = 0;
      for (const turn of [0, 0.5, -0.5, 1, -1, 1.6, -1.6]) {
        tries++;
        const tp = o.world.entities.get(t.npc.view)?.pos as V3 | undefined ?? t.npc.pos;
        const [x, z] = retreatPoint(o.selfPosition()!, tp, 700, turn);
        await o.walkTo(x, z);
        const d = distTo(t.npc.view);
        if (d !== null && d >= RANGED_BAND.min && d <= RANGED_BAND.max) break;
      }
      r.steppedBack = { from, to: distTo(t.npc.view), tries };
      r.distance = distTo(t.npc.view) ?? r.distance;
      log(`items: ranged target ${t.npc.name} was ${from} away; stepped back to ${r.distance}`);
    }
    return r;
  };
  let npc = await pick();
  if (!npc) return { ...out, pass: false, error: 'no NPC in range' };
  out.npc = npc;

  // ---------------------------------------------------------------- cast until the server says it hit (or refuses)
  const loot0 = m.loot?.at ?? 0;
  const attempts: Record<string, any>[] = [];
  let last: { mark: number; feet0: V3; feetAtOutcome: V3 | null } | null = null;
  for (let n = 0; n < 4 && npc; n++) {
    hud.send.target(npc.view);
    await sleep(300);
    const mark = rpcMark(), t0 = performance.now(), feet0 = [...o.selfPosition()!] as V3;
    hud.send.cast(id);
    // The outcome: the contest line (81 67 hit / deflect), the NPC's death, or a refusal (80 ba). The cast bar (80 ac)
    // says how long the cast takes; the line comes when it ends.
    const outcome = await until(() => {
      const recs = rpcsSince(mark);
      if (recs.some((b) => b[0] === 0x80 && b[1] === 0xba)) return 'refused';
      for (const b of recs) { const v = viralOutcome(b, id); if (v) return v; }
      if (dead(npc!.view)) return 'dead';
      return null;
    }, 10000, 50) ?? 'nothing';
    const feetAtOutcome = o.selfPosition() ? [...o.selfPosition()!] as V3 : null;
    const a: Record<string, any> = { n: n + 1, view: npc.view, distance: distTo(npc.view), outcome, ms: Math.round(performance.now() - t0) };
    attempts.push(a);
    last = { mark, feet0, feetAtOutcome };
    if (outcome === 'refused') { a.refusals = rpcsSince(mark).filter((b) => b[0] === 0x80 && b[1] === 0xba).map(hex); break; }
    if (outcome === 'hit' || outcome === 'dead') {
      // A hit on a 1-health NPC kills it: the death update (and the loot) follow at once.
      await until(() => dead(npc!.view) || (m.loot && m.loot.at !== loot0), 5000, 50);
      a.died = dead(npc.view);
      break;
    }
    if (outcome === 'deflect') {
      // No damage; the NPC fights back. Cast again when the cooldown ends.
      const cd = await until(() => st.cooldowns.get(id), 2000, 50);
      if (cd) await until(() => performance.now() >= cd.until + 150, 8000, 50);
      if (dead(npc.view)) break;
      continue;
    }
    // Nothing: the cast fizzled (the target left range or sight, AbilityHandler / AbilityTargets.Land). Another NPC.
    skip.add(npc.view);
    npc = await pick();
    if (npc) out.npc = npc;
  }

  const recs = last ? rpcsSince(last.mark) : [];
  const cd = st.cooldowns.get(id);
  const view = (out.npc as { view: number }).view;
  out.cast = {
    attempts, deflects: attempts.filter((a) => a.outcome === 'deflect').length,
    rpc: [...new Set(recs.map((b) => opcodeOf(b).toString(16)))], castBar: recs.some((b) => b[0] === 0x80 && b[1] === 0xac),
    cooldown: cd ? +((cd.until - performance.now()) / 1000).toFixed(1) : null, refusals: recs.filter((b) => b[0] === 0x80 && b[1] === 0xba).map(hex),
    npcDead: dead(view), loot: !!(m.loot && m.loot.at !== loot0),
    // The cast-time animation (own view, action 0x29) must not move us: it carries our position (views.ts readState).
    // Measured from the last cast to its outcome (a deflected NPC's retaliation may move us after that).
    feetMoved: last?.feetAtOutcome ? +Math.hypot(...last.feetAtOutcome.map((v, i) => v - last!.feet0[i]) as [number, number, number]).toFixed(2) : null,
  };
  out.pass = out.upgrade.to >= 1 && !out.cast.refusals.length && out.cast.castBar && (out.cast.npcDead || out.cast.loot) && out.cast.feetMoved !== null && out.cast.feetMoved < 1;
  return out;
}
