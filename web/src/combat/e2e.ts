/**
 * The scripted fight for `play.html?e2e=fight` (docs/COMBAT.md, "E2E"): against the disposable dev server
 * (MXO_DEV_COMMANDS=1 for ?weaken and ?additem). Close combat with the nearest hostile NPC (tactic change, an ability
 * from the bar), to its death or a withdraw; then a gunfight with a gun from `?additem`. Checks:
 *  - every clip the round entries scheduled played on the fighters' avatars (none missing, none without a character);
 *  - the damage numbers shown equal the server's (RPC 45 rounds, 81 68 shots), and the NPC's health drop matches;
 *  - the NPC died (its death clip played) or a withdraw resolved;
 *  - no decode failures: combat RPC layouts and every 03 list.
 */
import type { EntityStore } from '../game/entities';
import type { Hud } from '../ui';
import { Tactic } from '../net/combat';
import type { CombatChecks, CombatMount } from './mount';
import type { Vec3 } from './types';
import { killableAtLevel } from '../game/e2e-targets';

export interface FightHost {
  combat: CombatMount;
  world: EntityStore;
  hud: Hud;
  feet(): Vec3;
  walkTo(x: number, z: number): Promise<unknown>;
  chat(text: string): void;
  log(s: string): void;
  /**
   * Abilities to load before the fight, in order (prerequisites first: Cheap Shot 198 needs Awakened 2 at level 1,
   * data/ability_catalog.json), and the one to use in it.
   */
  abilities?: { id: number; level: number; slot: number }[];
  use?: number;
  gunGoid?: number;
  /** NPC health for ?weaken. */
  weaken?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | undefined | null | false, ms: number, step = 100): Promise<T | undefined> {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (performance.now() > end) return undefined; await sleep(step); }
}

/** Agents out-fight a level-10 test character in two rounds (they hit for ~300): the fight picks anything else first. */
const TOO_STRONG = /^Agent /;

function nearestNpc(h: FightHost, exclude: Set<number>) {
  const f = h.feet();
  return [...h.world.entities.values()]
    .filter((e) => e.kind === 'npc' && e.pos && !e.dead && !exclude.has(e.view) && !TOO_STRONG.test(e.name ?? '') && Math.abs(e.pos[1] - f[1]) < 200
      && (h.hud.state.entities.get(e.view)?.health ?? 1) > 0
      // not one far above us: the level 79 Crusader here paid a jump to level 50 (src/game/e2e-targets.ts)
      && killableAtLevel(h.hud.state.entities.get(e.view)?.level, h.hud.state.self.level))
    .map((e) => ({ e, d: Math.hypot(e.pos![0] - f[0], e.pos![2] - f[2]) }))
    .sort((a, b) => a.d - b.d)[0];
}

/** Walk to `stand` units from the NPC, on the line from us to it. */
async function approach(h: FightHost, view: number, stand: number) {
  const e = h.world.entities.get(view)!;
  const f = h.feet(), p = e.pos!;
  const d = Math.hypot(p[0] - f[0], p[2] - f[2]);
  if (d > stand) await h.walkTo(p[0] + (f[0] - p[0]) / d * stand, p[2] + (f[2] - p[2]) / d * stand);
  return Math.hypot(p[0] - h.feet()[0], p[2] - h.feet()[2]);
}

export async function fightE2e(h: FightHost) {
  const out: Record<string, unknown> = {};
  const c = h.combat;
  const used = new Set<number>();
  h.chat(`?weaken ${h.weaken ?? 60}`); // dev: nearby NPCs to this health, so the fight ends in a few rounds
  await sleep(800);

  // ---- abilities: test characters start with everything unloaded; load the one the fight uses
  const loadedIds = () => new Set([...h.hud.state.loaded.values()].map((a) => a.id));
  for (const a of h.abilities ?? []) {
    if (loadedIds().has(a.id)) continue;
    h.hud.send.load(a.id, a.level, a.slot);
    await until(() => loadedIds().has(a.id), 4000);
  }
  out.abilitiesLoaded = (h.abilities ?? []).map((a) => ({ id: a.id, loaded: loadedIds().has(a.id) }));

  // ---- close combat (an NPC that won't fight, e.g. a friendly one, is skipped: up to three tries)
  const tried: unknown[] = [];
  let npc = -1, standAt = 0, healthBefore: number | undefined, before = c.checks();
  for (let i = 0; i < 3 && npc < 0; i++) {
    const n = nearestNpc(h, used);
    if (!n) break;
    used.add(n.e.view);
    healthBefore = h.hud.state.entities.get(n.e.view)?.health;
    standAt = await approach(h, n.e.view, 220);
    h.combat.act.target(n.e.view);
    await sleep(400);
    before = c.checks();
    c.act.engage();
    const started = await until(() => c.checks().fights.started > before.fights.started, 8000);
    tried.push({ view: n.e.view, name: n.e.name, distance: Math.round(n.d), standAt: Math.round(standAt), started: !!started });
    if (started) npc = n.e.view;
  }
  out.melee = { npc, name: h.world.entities.get(npc)?.name, tried };
  if (npc < 0) { Object.assign(out.melee as object, { error: 'no NPC accepted close combat' }); out.pass = false; return out; }
  // two rounds at Speed, then Power and the ability
  await until(() => c.checks().rounds.length >= before.rounds.length + 2, 15000);
  c.act.tactic(Tactic.Power);
  if (h.use !== undefined && loadedIds().has(h.use)) h.hud.send.cast(h.use);
  // Withdraw rather than die (a dead test character would have to go through the Loading Area).
  const maxHealth = h.hud.state.self.maxHealth || 500;
  const low = () => (h.hud.state.self.health ?? maxHealth) < maxHealth * 0.35;
  const ended = await until(() => {
    const k = c.checks();
    return k.deaths.includes(npc) || k.fights.ended > before.fights.ended || low();
  }, 90000);
  let withdrew = false;
  if (!ended || (low() && c.checks().fights.ended === before.fights.ended)) {
    // too long: withdraw (44 01, rolled each round)
    withdrew = true;
    c.act.withdraw();
    await until(() => c.checks().fights.ended > before.fights.ended, 60000);
  }
  await sleep(3500); // the last exchange and the death pose play out
  const k1 = c.checks();
  const npcDied = k1.deaths.includes(npc);
  const withdrawResolved = k1.rounds.some((r) => r.names.includes('withdraw')) && k1.fights.ended > before.fights.ended;
  const healthAfter = h.hud.state.entities.get(npc)?.health;
  const toNpc = k1.damage.server.filter((d) => d.entity === npc).reduce((a, d) => a + d.amount, 0);
  Object.assign(out.melee as object, {
    standAt: Math.round(standAt), rounds: k1.rounds.length - before.rounds.length, results: k1.rounds.slice(before.rounds.length).map((r) => r.names.join('+') || 'oneHit'),
    entries: k1.controller.entries - before.controller.entries, hitSources: k1.controller.hitSources,
    npcDied, withdrew, withdrawResolved, healthBefore, healthAfter, damageToNpc: toNpc,
    // Informational: the server doesn't push an NPC's health when ?weaken sets it, so healthBefore can be stale.
    healthMatches: healthBefore !== undefined && healthAfter !== undefined ? healthBefore - toNpc === healthAfter || (npcDied && healthAfter === 0) : null,
  });

  // ---- gunfight
  if (h.gunGoid) {
    h.chat(`?additem ${h.gunGoid}`);
    const slot = await until(() => c.freeFireSlot !== 0x6b && c.freeFireSlot, 10000);
    const g: Record<string, unknown> = { gun: h.gunGoid, freeFireSlot: slot ?? null };
    out.gun = g;
    // Not an NPC the fight already saw die (it can still be listed alive for a moment), and on to the next nearest when
    // the server takes no shot at this one: "Target is out of sight" when a wall is between us after the straight-line
    // approach. Which NPC is nearest depends on where the last run left the character, so a run can start anywhere.
    const tried: { view: number; name: string | null; standAt: number; shots: number }[] = [];
    g.tried = tried;
    let t = slot ? nearestNpc(h, new Set([...used, ...c.checks().deaths])) : undefined;
    for (let attempt = 0; slot && t && attempt < 3; attempt++) {
      used.add(t.e.view);
      const view = t.e.view;
      g.npc = view; g.name = t.e.name;
      g.standAt = Math.round(await approach(h, view, 900));
      h.combat.act.target(view);
      await sleep(400);
      const b = c.checks();
      const diedSince = () => c.checks().deaths.slice(b.deaths.length).includes(view);
      c.act.fire();
      const first = await until(() => c.checks().shots > b.shots || diedSince(), 6000);
      if (first) await until(() => diedSince() || c.checks().shots - b.shots >= 4, 40000);
      await sleep(1500);
      c.act.standDown();
      const k = c.checks();
      g.shots = k.shots - b.shots;
      g.died = diedSince();
      g.shotDamage = k.damage.server.filter((d) => d.src === 'shot').map((d) => d.amount);
      tried.push({ view, name: t.e.name, standAt: g.standAt as number, shots: g.shots as number });
      if ((g.shots as number) > 0) break;
      await sleep(1000);
      t = nearestNpc(h, new Set([...used, ...c.checks().deaths]));
    }
    if (!slot) g.error = 'the gun never arrived (5e) or is not a gun';
    else if (!tried.length) g.error = 'no second NPC';
  }

  // Let every fight end and its scheduled steps (damage at the hit times, death poses) run out.
  await until(() => c.controller.fights.size === 0, 20000);
  await until(() => { const x = c.checks(); return x.damage.shown.length >= x.damage.server.length; }, 8000);
  await sleep(1000);
  const k = c.checks();
  out.checks = summary(k);
  out.decode = { combatRpcFailures: k.controller.decodeFailures, errors: k.controller.decodeErrors, viewErrors: h.world.stats.errors, viewLastErrors: h.world.lastErrors.slice(-5) };
  const m = out.melee as any, g = out.gun as any;
  const clipsOk = k.clips.requested > 0 && k.clips.played === k.clips.requested && k.clips.missing.length === 0 && k.clips.noCharacter === 0
    && k.controller.missingMoves === 0 && k.controller.missingAnimIds === 0;
  const meleeOk = m.entries > 0 && m.rounds > 0 && (m.npcDied || m.withdrawResolved);
  const gunOk = !h.gunGoid || (g?.shots > 0);
  out.pass = clipsOk && k.damage.match && meleeOk && gunOk && k.controller.decodeFailures === 0 && h.world.stats.errors === 0;
  out.passParts = { clipsOk, damageMatch: k.damage.match, meleeOk, gunOk };
  return out;
}

function summary(k: CombatChecks) {
  return {
    clips: { requested: k.clips.requested, played: k.clips.played, missing: k.clips.missing.slice(0, 10), noCharacter: k.clips.noCharacter, byEntity: k.clips.byEntity },
    damage: { server: k.damage.server.map((d) => `${d.src}:${d.entity}:${d.amount}`), shown: k.damage.shown.map((d) => `${d.entity}:${d.amount}`), match: k.damage.match },
    deaths: k.deaths, fights: k.fights, shots: k.shots,
    controller: { entries: k.controller.entries, steps: k.controller.steps, late: k.controller.lateEntries, missingMoves: k.controller.missingMoves, missingAnimIds: k.controller.missingAnimIds,
      hitSources: k.controller.hitSources, clipEvents: k.controller.clipEvents, deathPoses: k.controller.deathPoses, rpcs: k.controller.rpcs, viewEvents: k.controller.viewEvents },
    fx: k.fx, audio: k.audio, clipEventCache: k.clipEvents,
  };
}
