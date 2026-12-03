/**
 * `play.html?e2e=throws` (docs/COMBAT.md, "At-rest special motions"): the abilities mxo-hd PR 1200 presents at rest
 * with the PlayThrow record and an action byte (src/net/combat.ts SPECIAL_MOTIONS), cast on NPCs against the disposable
 * dev server (MXO_DEV_COMMANDS=1 for ?addexp / ?additem / ?health, MXO_AGGRO=0):
 *
 *   279 Deadly Throw, 280 Crippling Throw   knife throw 0x40          Spy Style 1112
 *   130 Hindering Shot                      pistol 0x5d               Handguns 129, a handgun (IWHg) in hand
 *   454 Deadly Shot                         rifle 0x60                Rifles 147, a rifle (IWRf) in hand
 *
 * 1. `?addexp` to level 46: Deadly Shot's closure is 56 memory and Rifle Mastery 441 needs character level 33 (the seed,
 *    proxy/DevServer.cs SpyChain, trains every prerequisite at the level its dependants ask for);
 * 2. per ability: unload what its closure doesn't need, load the closure one root at a time, equip its weapon
 *    (`?additem`, then 63 to the weapon slot 0x69), switch to its style (80 b9 <style>), walk to 8 m of the non-Agent
 *    NPC nearest the observer, face it, `?weaken 1` (the ability kills it, so it doesn't retaliate), target, cast;
 * 3. check: our view got the record with the expected action and ability, aimed at the target; the action's Aggro clip
 *    started on our avatar; the observer got the same record for our player view (the clip it names is the same);
 *    no gunshot was counted for it;
 * 4. 130 and 454 roll a ranged hit / deflect contest first (mxo-hd PR 1205, PoisonKnifeContest; the caster's 81 67 line,
 *    0x7a0002d5 / 0x7a000217, src/net/ability-message.ts rangedCasterNotice). A deflected shot still sends the record (and spends the inner
 *    strength) but does nothing, so the 1-health target lives: like the items e2e's Logic Barrage (castUntilHit), cast
 *    again at it when the cooldown ends, at most 3 casts, and check that each deflected cast still sent its record;
 * 5. a target that survived answers the hostile ability (MobAggro.Retaliate): withdraw / run out of range, back home.
 */
import type { EntityStore } from '../game/entities';
import type { Hud } from '../ui';
import type { ProxyClient } from '../net/client';
import { combatEventsFromView, specialMotionClip, SpecialMotionAction } from '../net/combat';
import { parseItemAdd } from '../net/game';
import { EQUIP, equipRecord } from '../net/items';
import { yawTowards } from './choreography';
import type { CombatMount } from './mount';
import { disengage } from './opener-e2e';
import type { Vec3 } from './types';
import { abilities, raiseLevel, sleep, until } from './e2e-abilities';
import { RANGED_CONTEST_ABILITIES, rangedCasterNotice, type RangedContestNotice } from '../net/ability-message';

export interface ThrowsHost {
  combat: CombatMount;
  world: EntityStore;
  /** The dev observer's view of the world (what other players see of us). */
  watch: EntityStore;
  hud: Hud;
  client: ProxyClient;
  selfId: number;
  feet(): Vec3;
  walkTo(x: number, z: number): Promise<unknown>;
  runTo(x: number, z: number): Promise<unknown>;
  face(yaw: number): void;
  chat(text: string): void;
  log(s: string): void;
  observerView(): number | null;
  /** Only these abilities ("279", "130,454"). */
  only?: string;
  /** Where to cast from: next to the observer, whose view of us is one of the checks (default: where we start). */
  home?: Vec3;
}

/** Load orders from hds data/ability_catalog.json: each ability's prerequisite closure, prerequisites first. */
const SPY = [2, 113, 130, 185, 143, 151, 1112, 121, 1125, 152, 123, 155, 164, 141, 153, 118, 278];
const GUNS = [2, 113, 130, 185, 143, 116, 124, 105, 135, 145, 154, 125];
const THROWS: { ability: number; name: string; closure: number[]; style: number; action: number; weapon?: { goid: number; name: string } }[] = [
  { ability: 279, name: 'Deadly Throw', closure: [...SPY, 279], style: 1112, action: SpecialMotionAction.KnifeThrow },
  { ability: 280, name: 'Crippling Throw', closure: [...SPY, 280], style: 1112, action: SpecialMotionAction.KnifeThrow },
  // Revolver0 (2565, IWHg, no level requirement; hds data/weapons.csv): CombatSpecials.HinderingShotRefusal wants a handgun.
  { ability: 130, name: 'Hindering Shot', closure: [...GUNS, 129, 130], style: 129, action: SpecialMotionAction.PistolHinderingShot, weapon: { goid: 2565, name: 'Revolver0' } },
  // AutomaticRifle1 (692, IWRf, no level requirement).
  { ability: 454, name: 'Deadly Shot', closure: [...GUNS, 147, 176, 126, 128, 252, 253, 254, 251, 441, 450, 454], style: 147, action: SpecialMotionAction.RifleDeadlyShot, weapon: { goid: 692, name: 'AutomaticRifle1' } },
];
const LEVEL = 46;
const HEALTH = 30000;
const TOO_STRONG = /^Agent /;
const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const r1 = (v: number) => Math.round(v * 10) / 10;
const CONTESTED = new Set(Object.values(RANGED_CONTEST_ABILITIES));
const CASTS = 3;

export async function throwsE2e(h: ThrowsHost) {
  const out: Record<string, unknown> = {};
  (globalThis as any).mxoThrows = out; // progress, for a look while it runs
  const c = h.combat, st = h.hud.state, ab = abilities(h.hud);

  // What the observer sees of us: special motion records on our player view (its own decode of its own lists).
  const seen: { at: number; view: number; action: number; ability: number; target: number }[] = [];
  const onWatch = (r: { events: Parameters<typeof combatEventsFromView>[0][] }, list: Uint8Array) => {
    for (const ev of r.events) for (const e of combatEventsFromView(ev, list)) {
      if (e.type === 'specialMotion') seen.push({ at: performance.now(), view: e.view, action: e.action, ability: e.ability, target: e.target });
    }
  };
  h.watch.parsed.add(onWatch);
  // Items the server adds (5e): the weapon from ?additem.
  const added: { at: number; slot: number; goid: number }[] = [];
  const offClient = h.client.on((e) => {
    if (e.t !== 'rpc' || e.src !== 'self') return;
    const a = parseItemAdd(h.client.rpcs[h.client.rpcs.length - 1]?.bytes ?? new Uint8Array());
    if (a) added.push({ at: performance.now(), slot: a.slot, goid: a.goid });
  });

  try {
    out.level = await raiseLevel(h.hud, h.chat, LEVEL);
    // The NPCs answer each hostile ability (MobAggro.Retaliate); dev health keeps us up through it.
    h.chat(`?health ${HEALTH}`);
    const wanted = h.only ? new Set(h.only.split(',').map(Number)) : undefined;
    const runs: Record<string, unknown>[] = [];
    out.runs = runs;
    const used = new Set<number>();
    // Where we start: next to the observer (its view of us is one of the checks), so every cast starts from here.
    const home: Vec3 = h.home ? [...h.home] : [...h.feet()];
    for (const t of THROWS) {
      if (wanted && !wanted.has(t.ability)) continue;
      const run: Record<string, unknown> = { ability: t.ability, name: t.name, expect: { action: t.action, clip: specialMotionClip(t.action) } };
      runs.push(run);
      await ab.unloadExcept(t.closure);
      run.loadFailed = await ab.load(t.closure);
      if (!ab.loadedIds().has(t.ability)) { run.error = `${t.ability} did not load`; run.pass = false; continue; }
      if (t.weapon) run.weapon = await equip(h, added, t.weapon);
      h.hud.send.target(null);
      await sleep(300);
      h.hud.send.cast(t.style); // 80 b9 <style>: CombatStyles.UseStyle
      await sleep(1200);

      await goHome(h, home);
      let motion: ReturnType<CombatMount['checks']>['motions'][number] | undefined, target = -1, castAt = 0, shotsAtCast = 0, rpcAt = 0;
      const tries: { view: number; name?: string | null; distance: number; motion: boolean; refused: number[]; timing?: unknown }[] = [];
      const motionsAtStart = c.checks().motions.length;
      // Ours, for this ability, since its first cast: a late record (a throttled background page) still counts.
      const ours = () => c.checks().motions.slice(motionsAtStart).find((m) => m.caster === h.selfId && m.ability === t.ability);
      for (let i = 0; i < 5 && !motion; i++) {
        const n = pick(h, used, home);
        if (!n) break;
        const p = n.pos!, f = h.feet(), d = flat(f, p) || 1;
        // 8 m away (SelectionRange 16 / 20 m), on our side of it.
        if (d > 900) await h.walkTo(p[0] + ((f[0] - p[0]) / d) * 800, p[2] + ((f[2] - p[2]) / d) * 800);
        const now = h.world.entities.get(n.view)?.pos ?? p;
        h.face(yawTowards(h.feet(), now));
        await sleep(500);
        // A target the ability kills doesn't answer it (MobAggro.Retaliate runs for a live, wounded NPC): a gunman's
        // return fire would hold us in combat (21) for the next cast, and running off loses the observer's view of us.
        h.chat('?weaken 1');
        h.hud.send.target(n.view);
        await sleep(400);
        shotsAtCast = c.controller.stats.shots;
        const refusals0 = st.refusals.length;
        rpcAt = h.client.rpcs.length;
        const timer = await castTimer(h, t.ability);
        castAt = performance.now();
        h.hud.send.cast(t.ability);
        // Casting time 2 s, then the landing's record.
        motion = await until(ours, 10000, 50);
        const timing = await timer.finish(castAt, motion?.at);
        const refused = st.refusals.slice(refusals0).map((r) => r.error);
        tries.push({ view: n.view, name: n.name, distance: r1(flat(h.feet(), now)), motion: !!motion, refused, timing });
        if (motion) run.timing = timing;
        // (A late record may answer an earlier try: its target is the one it names.)
        if (motion) { target = motion.target ?? n.view; used.add(n.view); break; }
        // 21: the last NPC's retaliation (a ranged session) still holds us in combat: let it lapse, same target again.
        if (refused.includes(21)) { await sleep(6000); continue; }
        used.add(n.view);
      }
      run.tries = tries;
      if (!motion) { run.error = 'no record'; run.pass = false; continue; }
      await sleep(1500); // the clip starts once its .ana is loaded; the observer's copy comes through the relay
      const k = c.checks();
      const clipPlayed = k.playedClips.some((p) => p.entity === h.selfId && p.clip === motion!.clip && p.at >= motion!.at - 50);
      const ov = h.observerView();
      const theirs = seen.filter((s) => s.at >= castAt && s.view === ov && s.ability === t.ability);
      run.motion = { action: motion.action, name: motion.name, clip: motion.clip, target: motion.target, afterCastMs: Math.round(motion.at - castAt),
        match: motion.action === t.action && tries.some((x) => x.view === motion!.target) };
      run.clip = { played: clipPlayed };
      run.observer = { view: ov, records: theirs.length, action: theirs[0]?.action ?? null, clip: theirs[0] ? specialMotionClip(theirs[0].action) ?? null : null,
        ok: theirs.length > 0 && theirs.every((s) => s.action === t.action) };
      // The ranged contest (130 / 454): on a deflect, cast again at the same target until it hits.
      let contestOk = true;
      if (CONTESTED.has(t.ability)) {
        const dead = () => !!h.world.entities.get(target)?.dead || c.checks().deaths.includes(target);
        const casts: Record<string, unknown>[] = [];
        let n: RangedContestNotice | undefined = await notice(h, t.ability, rpcAt);
        casts.push({ n: 1, outcome: n?.outcome ?? null, rolls: n ? [n.attack, n.defense] : null, motion: true });
        for (let i = 2; n?.outcome === 'deflect' && i <= CASTS && !dead(); i++) {
          const cd = await until(() => st.cooldowns.get(t.ability), 2000, 50);
          if (cd) await until(() => performance.now() >= cd.until + 150, 15000, 50);
          h.hud.send.target(target);
          await sleep(300);
          const m0 = c.checks().motions.length, ch0 = h.client.rpcs.length, r0 = st.refusals.length, t0 = performance.now();
          h.hud.send.cast(t.ability);
          const m = await until(() => c.checks().motions.slice(m0).find((x) => x.caster === h.selfId && x.ability === t.ability), 10000, 50);
          const refused = st.refusals.slice(r0).map((r) => r.error);
          n = m ? await notice(h, t.ability, ch0) : undefined;
          casts.push({ n: i, outcome: n?.outcome ?? null, rolls: n ? [n.attack, n.defense] : null, motion: !!m, afterCastMs: m ? Math.round(m.at - t0) : null, refused });
          if (!m) break;
        }
        if (n?.outcome === 'hit') await until(dead, 3000, 50);
        // Every cast the server answered sent its record, deflected or not, and each named its outcome. A recast it
        // refused (the deflected NPC's retaliation holding us in combat) ends the run without failing it.
        contestOk = casts.every((x) => x.motion === true || (x.refused as number[] | undefined)?.length) && casts.every((x) => !x.motion || x.outcome !== null);
        run.contest = { casts, deflects: casts.filter((x) => x.outcome === 'deflect').length, hit: n?.outcome === 'hit', ok: contestOk };
        h.log(`throws ${t.ability}: contest ${casts.map((x) => x.outcome ?? (x.motion ? '?' : 'no record')).join(', ')}`);
      }
      run.target = { view: target, name: h.world.entities.get(target)?.name ?? null, dead: h.world.entities.get(target)?.dead ?? null };
      run.pass = !!(run.motion as any).match && clipPlayed && !!(run.observer as any).ok && contestOk;
      h.log(`throws ${t.ability} (${t.name}) on ${h.world.entities.get(target)?.name}: ${run.pass ? 'pass' : 'FAIL'}`);
      run.retaliation = await disengage(h, target, shotsAtCast);
    }
    const k = c.checks();
    out.decodeFailures = k.controller.decodeFailures;
    out.viewErrors = h.world.stats.errors;
    out.viewClosings = h.world.stats.closings;
    out.observerViewErrors = h.watch.stats.errors;
    out.pass = runs.length > 0 && runs.every((r) => r.pass) && k.controller.decodeFailures === 0 && h.world.stats.errors === 0;
    return out;
  } finally {
    h.watch.parsed.delete(onWatch);
    offClient();
  }
}

/**
 * Where a cast's time went (SERVER-PROPOSALS 9), all in ms after the browser sent it: the proxy receiving it and
 * handing it to UDP (/dev/rpctrace), the server logging `[ABILITY] <id> (` (DebugLog.txt, written at once; polled back
 * to back with fetches, which a hidden page doesn't throttle), the cast bar (80 ac) and the motion record arriving.
 */
async function castTimer(h: ThrowsHost, ability: number) {
  const q = `/proxy/dev/debuglog?q=${encodeURIComponent(`[ABILITY] ${ability} (`)}&n=1000`;
  const count = async () => { try { return (await (await fetch(q)).text()).split(/\r?\n/).filter(Boolean).length; } catch { return -1; } };
  const base = await count(), sent = Date.now(), rpcs0 = h.client.rpcs.length;
  let logged: number | null = null, polls = 0;
  const loop = (async () => { while (Date.now() - sent < 12000) { polls++; if ((await count()) > base) { logged = Date.now(); return; } } })();
  const hex = `80B9${(ability & 0xff).toString(16).padStart(2, '0')}${(ability >> 8).toString(16).padStart(2, '0')}`.toUpperCase();
  return {
    async finish(castAt: number, motionAt?: number) {
      await loop;
      let proxy: { received: number; sent: number } | undefined, barAtProxy: { received: number; sent: number } | undefined;
      try { proxy = ((await (await fetch('/proxy/dev/rpctrace')).json()) as { received: number; sent: number; hex: string }[]).find((x) => x.received >= sent - 50 && x.hex.startsWith(hex)); } catch { /* older proxy */ }
      try {
        const want = `80AC${hex.slice(4)}`;
        barAtProxy = ((await (await fetch('/proxy/dev/castbartrace')).json()) as { received: number; sent: number; hex: string }[]).find((x) => x.received >= sent - 50 && x.hex === want);
      } catch { /* older proxy */ }
      const bar = h.client.rpcs.slice(rpcs0).find((r) => r.src === 'self' && r.bytes[0] === 0x80 && r.bytes[1] === 0xac && (r.bytes[2] | (r.bytes[3] << 8)) === ability);
      return {
        proxyReceived: proxy ? proxy.received - sent : null, proxySent: proxy ? proxy.sent - sent : null,
        serverLogged: logged !== null ? logged - sent : null, polls,
        castBarAtProxy: barAtProxy ? barAtProxy.received - sent : null, castBarSentByProxy: barAtProxy ? barAtProxy.sent - sent : null,
        castBar: bar ? Math.round(bar.at - castAt) : null, motion: motionAt !== undefined ? Math.round(motionAt - castAt) : null,
      };
    },
  };
}

/** The caster's contest line for `ability` among the RPCs since `from` (it comes with the landing, by the record). */
async function notice(h: ThrowsHost, ability: number, from: number): Promise<RangedContestNotice | undefined> {
  return until(() => {
    for (const r of h.client.rpcs.slice(from)) {
      const n = r.src === 'self' ? rangedCasterNotice(r.bytes) : null;
      if (n && n.ability === ability) return n;
    }
    return undefined;
  }, 3000, 50);
}

/**
 * Back beside the observer: running when it is near, else the dev `?gotopos` (metres; a disengage ran 45 m off, and the
 * way back may be walled). The server's own-view teleport moves us.
 */
async function goHome(h: ThrowsHost, home: Vec3) {
  const d = flat(h.feet(), home);
  if (d < 300) return;
  if (d < 2500) { await h.runTo(home[0], home[2]); return; }
  h.chat(`?gotopos ${Math.round(home[0] / 100)} ${Math.round(home[1] / 100)} ${Math.round(home[2] / 100)}`);
  await until(() => flat(h.feet(), home) < 300, 5000);
  await sleep(1500); // the observer's view of us catches up
}

/** `?additem <goid>`, then 63 <bag slot> 69 (the weapon slot): EquippedItemID is what the server's gun checks read. */
async function equip(h: ThrowsHost, added: { at: number; slot: number; goid: number }[], w: { goid: number; name: string }) {
  const t0 = performance.now();
  h.chat(`?additem ${w.goid}`);
  const a = await until(() => added.find((x) => x.at >= t0 && x.goid === w.goid), 5000);
  if (!a) return { goid: w.goid, error: 'no item add' };
  h.client.rpc(equipRecord(a.slot, EQUIP.weapon));
  await sleep(1200);
  return { goid: w.goid, name: w.name, bagSlot: a.slot };
}

/** The live NPC nearest `home` that isn't an Agent, not tried yet, on our floor. */
function pick(h: ThrowsHost, used: Set<number>, home: Vec3) {
  const f = home;
  const health = (v: number) => h.hud.state.entities.get(v)?.health;
  return [...h.world.entities.values()]
    .filter((e) => e.kind === 'npc' && e.pos && !e.dead && !used.has(e.view) && Math.abs(e.pos[1] - f[1]) < 200 && (health(e.view) ?? 1) > 0 && !TOO_STRONG.test(e.name ?? ''))
    .map((e) => ({ e, d: flat(e.pos!, f) })).sort((a, b) => a.d - b.d)[0]?.e;
}
