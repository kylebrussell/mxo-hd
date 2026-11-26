/**
 * The combat controller: takes decoded combat traffic (src/net/combat.ts: server RPCs and view events) and drives the
 * animation, placement, FX, audio, camera and HUD interfaces (src/combat/types.ts).
 *
 * What it does with each input:
 *  - combat init (master-view sized message) -> a fight: centre, fighter slots -> handles -> entities; HUD combatStart.
 *  - combat view round record -> each new entry (deduplicated by sequence, as client.dll 625f7350 does) is planned
 *    (choreography.ts) and scheduled from the fight's anchor (local time of the init ~ the combat view's StartTime;
 *    entries carry startMs relative to it and arrive about 200 ms ahead). A late entry starts at once with its
 *    clips offset, like the client's late-time correction (entry flag bit). The final record (removal mask) or the
 *    combat view's delete ends the fight.
 *  - RPC 45 -> HUD round (outcome names, rolls, damage); its damage is shown at the hit time of the entry that comes
 *    with it (or after `damageFallbackMs`).
 *  - RPC 47 / 46 / 80 ac / 80 ba / 80 bc / 80 bd / 81 68 / 81 19 -> HUD events.
 *  - own/NPC/player view attributes -> HUD health, IS, death, conditions, combatant mode; EffectID with a new counter ->
 *    FX + audio on that entity; animation blocks with a target (gunshots) -> HUD shot; at-rest special motions
 *    (PlayThrow: knife throw, Hindering Shot, Deadly Shot …) -> the action's Aggro clip on the caster, its `.ana` FX,
 *    the weapon's muzzle flash at each `wc Weapon_Fire` key, HUD specialMotion.
 *  - `clipEvent(entity, command)` -> the host calls it for `.ana` event strings as Stage 3 plays clips
 *    (`mc hit_mf`, `wc Shot_MF`, `sound left_footstep`, `fx name`) -> FX + audio by name.
 */
import { animCommandCandidates, parseAnimFxCommands } from '../formats/fxb';
import {
  CombatRpc, CombatViewEvent, Condition, RoundEntry, RoundRecord, RoundResult, decodeCombatRpc, specialMotionClip, specialMotionWeapon,
} from '../net/combat';
import { ChoreographyPlan, HitSource, planEntry } from './choreography';
import { OPENER_TRAVEL, isOpenerEntry, rootTravel } from './opener';
import type { Clock, CombatSinks, EntityId, EntityResolver, FxNames, HudEvent, MoveSource, Vec3 } from './types';

export interface ControllerOptions {
  sinks: CombatSinks;
  moves: MoveSource;
  entities: EntityResolver;
  clock?: Clock;
  fxNames?: FxNames;
  /** Ground surface for footsteps until materials map to surfaces (fx_footsteps_*_<surface>). */
  surface?: string;
  /** Show a round's damage this long after RPC 45 when no round entry follows it. */
  damageFallbackMs?: number;
  /** Fraction of the main exchange at which the hit lands when the ILDB doesn't tell (choreography.hitTime). */
  hitFraction?: number;
  /** The own player's entity (view 2). */
  selfEntity?: EntityId;
  /** The player's current target (for gunfire damage when no shot named one yet). */
  currentTarget?: () => EntityId | undefined;
  /**
   * A combat view whose init carried no entry is a fight once this long has passed without one (its first entry
   * decides otherwise: an at-rest opener, src/combat/opener.ts).
   */
  firstEntryWaitMs?: number;
}

interface Fight {
  combatView: number;
  centre: Vec3;
  /** slot -> handle */
  slots: Map<number, number>;
  anchor: number;
  seen: Set<number>;
  timers: unknown[];
  plans: ChoreographyPlan[];
  /** Until the first entry (or firstEntryWaitMs): a fight, or an at-rest opener's one-round presentation. */
  kind: 'pending' | 'fight' | 'opener';
  waitTimer?: unknown;
  /** Openers: the move, and when the last clip ends (local ms). */
  opener?: { move: number; name: string; end: number; fighters: EntityId[] };
}

const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Gunshot presentation by the weapon class byte of the shot's animation block. */
export const SHOT_CLASSES: Record<number, { name: string; clip: string; muzzle: string }> = {
  0x37: { name: 'rifle', clip: 'Aggro_FreeAttackWeaponRifle', muzzle: 'fx_weapon_automaticrifle1_muzzle_flash' },
  0x38: { name: 'handgun', clip: 'Aggro_FreeAttackWeaponPistol', muzzle: 'fx_weapon_semiauto_pistol1_muzzle_flash' },
  0x39: { name: 'SMG', clip: 'Aggro_FreeAttackWeaponSubM', muzzle: 'fx_weapon_submachinegun1_muzzle_flash' },
  0x3a: { name: 'dual handguns', clip: 'Aggro_FreeAttackWeaponDualPistol', muzzle: 'fx_weapon_semiauto_pistol1_muzzle_flash' },
  0x3b: { name: 'dual SMGs', clip: 'Aggro_FreeAttackWeaponDualSubM', muzzle: 'fx_weapon_submachinegun1_muzzle_flash' },
};

export const RESULT_NAMES: [number, string][] = [
  [RoundResult.ONE_HIT, 'oneHit'], [RoundResult.NO_HIT, 'noHit'], [RoundResult.BOTH_HIT, 'bothHit'], [RoundResult.DRAW, 'draw'],
  [RoundResult.FINISHING_MOVE, 'finishingMove'], [RoundResult.SPECIAL_MOVE, 'specialMove'], [RoundResult.WITHDRAW, 'withdraw'],
  [RoundResult.OPPORTUNITY_ATTACK, 'opportunityAttack'],
];
export const resultNames = (r: number) => RESULT_NAMES.filter(([b]) => r & b).map(([, n]) => n);
export const conditionNames = (f: number) => ([
  [Condition.DAZE, 'dazed'], [Condition.OFF_BALANCE, 'offBalance'], [Condition.STAGGERED, 'staggered'], [Condition.IN_COMBAT, 'inCombat'],
  [Condition.SITTING, 'sitting'], [Condition.PVP, 'pvp'],
] as [number, string][]).filter(([b]) => f & b).map(([, n]) => n);

export class CombatController {
  readonly fights = new Map<number, Fight>();
  /** Diagnostics: entries planned, steps run, moves / animation ids the data couldn't resolve. */
  readonly stats = { entries: 0, steps: 0, lateEntries: 0, missingMoves: 0, missingAnimIds: 0, rpcs: 0, viewEvents: 0,
    /** Where each entry's damage time came from (choreography.hitTiming). */
    hitSources: {} as Partial<Record<HitSource, number>>, clipEvents: 0, deathPoses: 0, revives: 0, shots: 0, specialMotions: 0,
    /** At-rest openers shown (src/combat/opener.ts), and their root-motion travels (moved / clip root not loaded). */
    openers: 0, travels: 0, travelsMissing: 0,
    /** Combat RPCs whose layout didn't decode (CombatDecodeError), with the first few reasons. */
    decodeFailures: 0, decodeErrors: [] as string[] };
  /** Who the own player last shot at (81 68 lines carry names, not handles). */
  private lastShotTarget: EntityId | undefined;
  /** Per entity: when its scheduled clips end (local ms), and its last prone state from clip events. */
  private busyUntil = new Map<EntityId, number>();
  private prone = new Map<EntityId, 'faceup' | 'facedown'>();
  private dead = new Map<EntityId, boolean>();
  private readonly clock: Clock;
  private readonly effectCounters = new Map<EntityId, number>();
  private pendingDamage: { amount: number; absorbed: number; entity: EntityId }[] = [];
  private damageTimer: unknown;
  private readonly self: EntityId;

  constructor(private readonly o: ControllerOptions) {
    this.clock = o.clock ?? realClock;
    this.self = o.selfEntity ?? 2;
  }

  // ---------------------------------------------------------------- inputs

  /** A raw server RPC record; non-combat ones are ignored. */
  rpcRecord(rec: Uint8Array) {
    let d: CombatRpc | null;
    try { d = decodeCombatRpc(rec); } catch (e) {
      this.stats.decodeFailures++;
      if (this.stats.decodeErrors.length < 10) this.stats.decodeErrors.push((e as Error).message);
      return;
    }
    if (d) this.rpc(d);
  }

  rpc(r: CombatRpc) {
    this.stats.rpcs++;
    const hud = this.o.sinks.hud;
    switch (r.op) {
      case 'targetLock': hud?.emit({ type: 'targetLock', target: this.o.entities.entityOfHandle(r.target), locked: r.locked }); break;
      case 'roundState': {
        const m = r.next ?? r.move;
        hud?.emit({ type: 'nextMove', kind: r.kind, tactic: m.tactic, ability: m.ability || null, withdrawing: m.flag === 2 });
        break;
      }
      case 'roundResult': {
        const target = this.o.entities.entityOfHandle(r.target);
        // hds applies Math.Max(0, damage) but writes the round's damage fields as (UInt16)damage unclamped, so a negative
        // outcome arrives as e.g. 65493 (-43). Show what the server applied. SERVER-PROPOSALS.md #7.
        const applied = (v: number) => (v >= 0x8000 ? 0 : v);
        r = { ...r, damageToPlayer: applied(r.damageToPlayer), damageToTarget: applied(r.damageToTarget) };
        hud?.emit({ type: 'round', round: r.round, won: r.won === 1, result: r.result, resultNames: resultNames(r.result),
          damageToPlayer: r.damageToPlayer, playerAbsorbed: r.playerAbsorbed, damageToTarget: r.damageToTarget, targetAbsorbed: r.targetAbsorbed,
          playerTactic: r.player.tactic, opponentTactic: r.opponent.tactic, playerRoll: r.player.attackRoll, opponentRoll: r.opponent.attackRoll,
          ability: r.player.ability || null, target });
        if (r.damageToTarget > 0 && target !== undefined) this.pendingDamage.push({ entity: target, amount: r.damageToTarget, absorbed: r.targetAbsorbed });
        if (r.damageToPlayer > 0) this.pendingDamage.push({ entity: this.self, amount: r.damageToPlayer, absorbed: r.playerAbsorbed });
        if (this.pendingDamage.length) {
          if (this.damageTimer !== undefined) this.clock.clearTimeout(this.damageTimer);
          this.damageTimer = this.clock.setTimeout(() => this.flushDamage(), this.o.damageFallbackMs ?? 600);
        }
        break;
      }
      case 'castBar': hud?.emit({ type: 'cast', ability: r.ability, seconds: r.seconds }); break;
      case 'abilityRefused': hud?.emit({ type: 'refused', ability: r.ability, error: r.error }); break;
      case 'modifier': hud?.emit({ type: 'modifier', ability: r.ability, stat: r.stat, value: r.value, on: !r.off, record: r.record, kind: r.kind, seconds: r.seconds }); break;
      case 'timer': if (r.timerType === 1) hud?.emit({ type: 'cooldown', id: r.id, seconds: r.seconds, start: r.start }); break;
      case 'combatLog': {
        const hit = r.result === 3;
        hud?.emit({ type: 'combatLog', hit, damage: r.damage, attackerIsYou: r.attackerIsYou,
          text: `${r.attackerName} ${hit ? 'hits' : 'misses'} ${r.defenderName}${hit ? ` for ${r.damage}` : ''}` });
        // Gunfire: the line follows the shot (CombatHandler.ResolveRangedShot), so its damage shows at once on whoever
        // was shot: our last target when we fired, else us.
        if (hit && r.damage > 0) {
          const victim = r.attackerIsYou ? this.lastShotTarget ?? this.o.currentTarget?.() : this.self;
          if (victim !== undefined) hud?.emit({ type: 'damage', entity: victim, amount: r.damage, absorbed: r.modifier });
        }
        break;
      }
      case 'lootWindow': hud?.emit({ type: 'loot', info: r.info }); break;
      default: break;
    }
  }

  view(events: CombatViewEvent[]) {
    for (const e of events) this.viewEvent(e);
  }

  viewEvent(e: CombatViewEvent) {
    this.stats.viewEvents++;
    const { hud, fx, audio } = this.o.sinks;
    const ent = (v: number) => this.o.entities.entityOfView(v);
    switch (e.type) {
      case 'combatInit': this.startFight(e.combatView, e.record); break;
      case 'combatView': if (e.record) this.roundRecord(e.view, e.record); break;
      case 'deleted': if (this.fights.has(e.view)) this.endFight(e.view, 'deleted'); break;
      case 'health': { const id = ent(e.view); if (id !== undefined) hud?.emit({ type: 'health', entity: id, health: e.health, max: e.max }); break; }
      case 'innerStrength': { const id = ent(e.view); if (id !== undefined) hud?.emit({ type: 'innerStrength', entity: id, value: e.value }); break; }
      case 'dead': {
        const id = ent(e.view);
        if (id === undefined) break;
        const was = this.dead.get(id) ?? false;
        this.dead.set(id, e.dead);
        if (e.dead && !was) { hud?.emit({ type: 'death', entity: id }); this.deathPose(id); }
        else if (!e.dead && was) { hud?.emit({ type: 'revive', entity: id }); this.revive(id); }
        break;
      }
      case 'conditions': { const id = ent(e.view); if (id !== undefined) hud?.emit({ type: 'conditions', entity: id, flags: e.flags, names: conditionNames(e.flags) }); break; }
      case 'combatantMode': { const id = ent(e.view); if (id !== undefined) hud?.emit({ type: 'combatantMode', entity: id, ready: e.mode === 0x21 }); break; }
      case 'effect': {
        const id = ent(e.view);
        if (id === undefined || !e.effectId) break;
        // A repeated EffectID with the same counter is the same effect (the counter changes per trigger).
        if (e.counter !== undefined && this.effectCounters.get(id) === e.counter) break;
        if (e.counter !== undefined) this.effectCounters.set(id, e.counter);
        fx?.play(e.effectId, { entity: id });
        audio?.playFx(e.effectId, { entity: id });
        break;
      }
      case 'action': {
        const id = ent(e.view);
        if (id !== undefined && e.target !== undefined && e.kind === 0x01) {
          const target = this.o.entities.entityOfHandle(e.target);
          this.stats.shots++;
          if (id === this.self && target !== undefined) this.lastShotTarget = target;
          hud?.emit({ type: 'shot', shooter: id, target, hit: e.hit });
          this.shot(id, target, e.action, e.hit);
        }
        break;
      }
      case 'specialMotion': {
        const id = ent(e.view);
        if (id === undefined) break;
        const target = this.o.entities.entityOfHandle(e.target);
        const clip = specialMotionClip(e.action)!;
        this.stats.specialMotions++;
        hud?.emit({ type: 'specialMotion', caster: id, target, action: e.action, name: e.name, ability: e.ability, clip });
        this.specialMotion(id, clip, e.action);
        break;
      }
      default: break;
    }
  }

  /**
   * An event string from a playing `.ana` clip (Stage 3 exposes clip events): plays the effects it names. Returns the
   * effect ids played.
   */
  clipEvent(entity: EntityId, command: string): number[] {
    this.stats.clipEvents++;
    const pr = /pronestate_end_(faceup|facedown)/i.exec(command);
    if (pr) this.prone.set(entity, pr[1].toLowerCase() as 'faceup' | 'facedown');
    else if (/pronestate_(begin|recover)/i.test(command)) this.prone.delete(entity);
    const names = this.o.fxNames;
    if (!names) return [];
    const played: number[] = [];
    for (const cmd of parseAnimFxCommands(command)) {
      for (const cand of animCommandCandidates(cmd, this.o.surface)) {
        const ids = names.find(cand);
        if (!ids.length) continue;
        const id = ids[0];
        this.o.sinks.fx?.play(id, { entity });
        this.o.sinks.audio?.playFx(id, { entity });
        played.push(id);
        break;
      }
    }
    return played;
  }

  /** Cancels every scheduled step (leaving the world, tests). */
  dispose() {
    for (const f of this.fights.values()) for (const t of f.timers) this.clock.clearTimeout(t);
    this.fights.clear();
    this.busyUntil.clear(); this.prone.clear(); this.dead.clear();
    if (this.damageTimer !== undefined) this.clock.clearTimeout(this.damageTimer);
  }

  // ---------------------------------------------------------------- fights

  private startFight(combatView: number, rec: RoundRecord) {
    let f = this.fights.get(combatView);
    if (!f) {
      f = { combatView, centre: rec.centre, slots: new Map(), anchor: this.clock.now(), seen: new Set(), timers: [], plans: [], kind: 'pending' };
      this.fights.set(combatView, f);
    }
    for (const s of rec.fighters) f.slots.set(s.slot, s.handle);
    // What the view is shows with its first entry: a fight's opening round, or an at-rest opener (no fight). An init
    // without one waits for it, and is a fight if none comes in time.
    if (f.kind === 'pending' && !rec.entries.length && f.waitTimer === undefined) {
      const fight = f;
      f.waitTimer = this.clock.setTimeout(() => { fight.waitTimer = undefined; if (fight.kind === 'pending') this.becomeFight(fight); }, this.o.firstEntryWaitMs ?? 1500);
    }
    this.entries(f, rec.entries);
  }

  /** An observed two-fighter interlock has an unambiguous opponent for either participant. */
  opponent(entity: EntityId): EntityId | undefined {
    for (const fight of this.fights.values()) {
      if (fight.kind !== 'fight' || fight.slots.size !== 2) continue;
      const [a, b] = this.fighterList(fight);
      if (a.entity === entity) return b.entity;
      if (b.entity === entity) return a.entity;
    }
    return undefined;
  }

  private fighterList(f: Fight) {
    return [...f.slots].map(([slot, handle]) => ({ slot, handle, entity: this.o.entities.entityOfHandle(handle) }));
  }

  private becomeFight(f: Fight) {
    f.kind = 'fight';
    if (f.waitTimer !== undefined) { this.clock.clearTimeout(f.waitTimer); f.waitTimer = undefined; }
    this.o.sinks.hud?.emit({ type: 'combatStart', combatView: f.combatView, centre: f.centre, fighters: this.fighterList(f) });
  }

  private roundRecord(view: number, rec: RoundRecord) {
    let f = this.fights.get(view);
    if (!f) { this.startFight(view, rec); return; } // joined mid-fight: the record names the changed fighters
    for (const s of rec.fighters) f.slots.set(s.slot, s.handle);
    for (const s of rec.removedSlots) f.slots.delete(s);
    this.entries(f, rec.entries);
    if (rec.removedSlots.length && f.slots.size === 0) this.endFight(view, 'final');
  }

  private endFight(view: number, reason: 'final' | 'deleted') {
    const f = this.fights.get(view);
    if (!f) return;
    // Scheduled steps keep running: the last exchange (often the finishing move) plays out after the teardown.
    this.fights.delete(view);
    if (f.waitTimer !== undefined) { this.clock.clearTimeout(f.waitTimer); f.waitTimer = undefined; }
    if (f.kind === 'opener') { this.endOpener(f, reason); return; }
    if (f.kind === 'pending') return; // a view that never showed an entry: nothing started
    this.o.sinks.hud?.emit({ type: 'combatEnd', combatView: view, reason });
  }

  /**
   * The opener's view is gone (final record or delete, after the move): once its clips are done, stop holding the
   * interlock pose, so each fighter takes the position and heading the server re-sends (or, after a travel, the spot
   * the host reported). A fighter the opener killed keeps its spot for the death pose.
   */
  private endOpener(f: Fight, reason: 'final' | 'deleted') {
    const o = f.opener!;
    const done = () => {
      const released: EntityId[] = [];
      for (const id of o.fighters) {
        if (this.dead.get(id)) continue;
        this.o.sinks.place?.release?.(id);
        released.push(id);
      }
      this.o.sinks.hud?.emit({ type: 'openerEnd', combatView: f.combatView, move: o.move, reason, released });
    };
    const wait = o.end - this.clock.now();
    if (wait > 0) this.clock.setTimeout(done, wait); else done();
  }

  private entries(f: Fight, entries: RoundEntry[]) {
    for (const e of [...entries].sort((a, b) => a.sequence - b.sequence)) {
      if (f.seen.has(e.sequence)) continue;
      f.seen.add(e.sequence);
      if (f.kind === 'pending') {
        const opener = isOpenerEntry(e, this.o.moves);
        if (!opener) this.becomeFight(f);
        else {
          f.kind = 'opener';
          if (f.waitTimer !== undefined) { this.clock.clearTimeout(f.waitTimer); f.waitTimer = undefined; }
          const plan = this.schedule(f, e);
          const fighters = [plan.first, plan.second].filter((x): x is EntityId => x !== undefined);
          const start = f.anchor + e.startMs;
          f.opener = { move: e.animation.id, name: opener.name, end: start + plan.end, fighters };
          this.stats.openers++;
          const clips: Extract<HudEvent, { type: 'openerStart' }>['clips'] = [];
          for (const s of plan.steps) if (s.kind === 'clip') clips.push({ entity: s.entity, clip: s.clip, at: start + s.at });
          this.o.sinks.hud?.emit({ type: 'openerStart', combatView: f.combatView, move: e.animation.id, name: opener.name,
            fighters: this.fighterList(f), clips, travel: OPENER_TRAVEL.has(opener.name) });
          continue;
        }
      }
      this.schedule(f, e);
    }
  }

  private schedule(f: Fight, e: RoundEntry): ChoreographyPlan {
    const ent = (slot: number) => { const h = f.slots.get(slot); return h === undefined ? undefined : this.o.entities.entityOfHandle(h); };
    const fighters = { first: ent(e.firstSlot), second: ent(e.secondSlot) };
    const opts = { hitFraction: this.o.hitFraction };
    const plan = planEntry(e, fighters, f.centre, this.o.moves, opts);
    f.plans.push(plan);
    this.stats.entries++;
    this.stats.missingMoves += plan.missing.moves.length;
    this.stats.missingAnimIds += plan.missing.animIds.length;
    const start = f.anchor + e.startMs;
    const late = Math.max(0, this.clock.now() - start);
    if (late > 0) this.stats.lateEntries++;
    const { anim, place, camera } = this.o.sinks;
    for (const s of plan.steps) if (s.kind === 'clip') anim.prefetch?.(s.entity, s.clip);
    for (const id of [plan.first, plan.second]) if (id !== undefined) this.busyUntil.set(id, Math.max(this.busyUntil.get(id) ?? 0, start + plan.end));
    // Damage from the RPC 45 that came with this entry lands at the hit.
    const damage = this.pendingDamage;
    if (damage.length) {
      this.pendingDamage = [];
      if (this.damageTimer !== undefined) { this.clock.clearTimeout(this.damageTimer); this.damageTimer = undefined; }
    }
    const run = (fn: () => void, at: number) => {
      const delay = start + at - this.clock.now();
      if (delay <= 0) fn(); else f.timers.push(this.clock.setTimeout(fn, delay));
    };
    // A dive / running opener: the caster (first slot: the server presents the opener as the caster's win) travels by
    // its main clips' root motion. The clip plays in place (bindClip strips the travel linearly over the clip), so
    // moving its placement linearly over the clip puts the travel back; at the clip's end the host takes the spot.
    type ClipStep = Extract<ChoreographyPlan['steps'][number], { kind: 'clip' }>;
    const travelSteps: ClipStep[] = f.kind === 'opener' && plan.main && OPENER_TRAVEL.has(plan.main.name) && plan.first !== undefined && place
      ? plan.steps.filter((s): s is ClipStep => s.kind === 'clip' && s.entity === plan.first && s.phase === 'main') : [];
    if (travelSteps.length) void this.o.moves.prepare?.(travelSteps.map((s) => s.animId));
    let travelAt: { pos: Vec3; yaw: number } | undefined;
    const startTravel = (s: ClipStep, offsetMs: number) => {
      const placed = plan.steps.find((p) => p.kind === 'place' && p.entity === s.entity);
      if (!placed || placed.kind !== 'place') return;
      const root = this.o.moves.clipRoot?.(s.animId);
      if (!root) { this.stats.travelsMissing++; return; }
      const from = travelAt ?? { pos: placed.position, yaw: placed.yaw };
      const d = rootTravel(root.motion, from.yaw);
      const to: Vec3 = [from.pos[0] + d[0], from.pos[1], from.pos[2] + d[2]];
      travelAt = { pos: to, yaw: from.yaw };
      const ms = root.duration * 1000;
      place!.place(s.entity, to, from.yaw, { overMs: Math.max(0, ms - offsetMs) });
      this.stats.travels++;
      run(() => place!.arrive?.(s.entity, to, from.yaw), s.at + ms);
    };
    for (const s of plan.steps) {
      const offsetMs = Math.max(0, late - s.at);
      run(() => {
        this.stats.steps++;
        switch (s.kind) {
          case 'place': place?.place(s.entity, s.position, s.yaw, { overMs: Math.max(0, s.overMs - offsetMs) }); break;
          case 'clip':
            anim.play(s.entity, s.clip, { keepRootMotion: true, fade: 0.1, offsetMs: offsetMs || undefined, onEvent: (text) => this.clipEvent(s.entity, text) });
            if (travelSteps.includes(s)) startTravel(s, offsetMs);
            break;
          case 'camera': camera?.camera(s.event, { aggressor: plan.first, defender: plan.second, centre: f.centre }); break;
          case 'dilate': camera?.dilateTime?.(s.duration, s.scale); break;
          case 'hit': break;
        }
      }, s.at);
    }
    if (!damage.length) return plan;
    // The exact hit time needs the clips' .ana events (MoveSource.prepare / clipEvents). They usually arrive well before
    // the exchange starts; if not, the estimate stands. Damage is emitted once.
    let done = false;
    const emit = (src: HitSource, at: number) => {
      if (done) return;
      run(() => {
        if (done) return;
        done = true;
        this.stats.hitSources[src] = (this.stats.hitSources[src] ?? 0) + 1;
        for (const d of damage) this.o.sinks.hud?.emit({ type: 'damage', entity: d.entity, amount: d.amount, absorbed: d.absorbed });
      }, at);
    };
    const animIds = plan.main ? [...plan.main.aggressor, ...plan.main.defender].flatMap((x) => ((x.kind === 'anim' || x.kind === 'refAnim') && x.animId ? [x.animId] : [])) : [];
    const exact = plan.hitSource === 'marker' || plan.hitSource === 'abilityInvoke';
    if (exact || !this.o.moves.prepare || !animIds.length) { emit(plan.hitSource, plan.hitAt); return plan; }
    // Fall back to the estimate if the events aren't in by then.
    const fallback = this.clock.setTimeout(() => emit(plan.hitSource, plan.hitAt), Math.max(0, start + plan.hitAt - this.clock.now()));
    f.timers.push(fallback);
    this.o.moves.prepare(animIds).then(() => {
      if (done) return;
      const again = planEntry(e, fighters, f.centre, this.o.moves, opts);
      this.clock.clearTimeout(fallback);
      emit(again.hitSource, again.hitAt);
    }, () => {});
    return plan;
  }

  /** The fighter lies where the finishing move left it: prone face up / down (`pronestate_end_*` events), else `Dead`. */
  private deathPose(id: EntityId) {
    const clip = this.prone.get(id) === 'facedown' ? 'ProneF' : this.prone.get(id) === 'faceup' ? 'Prone' : 'Dead';
    const at = Math.max(0, (this.busyUntil.get(id) ?? 0) - this.clock.now());
    this.stats.deathPoses++;
    const play = () => { if (this.dead.get(id)) this.o.sinks.anim.play(id, clip, { loop: true, fade: 0.3 }); };
    this.o.sinks.anim.prefetch?.(id, clip);
    if (at > 0) this.clock.setTimeout(play, at); else play();
  }

  private revive(id: EntityId) {
    this.stats.revives++;
    this.prone.delete(id);
    this.o.sinks.anim.play(id, 'Prone-Stand_Resurrect', { fade: 0.2 });
  }

  /**
   * A gunshot (own-view or NPC animation block with a target): the shooter's free-attack clip for its weapon class,
   * the muzzle flash on the shooter and, on a hit, the bullet impact on the target. Class bytes 0x37 rifle, 0x38
   * handgun, 0x39 SMG, 0x3a dual handguns, 0x3b dual SMGs (mxo-hd CombatPackets). The client picks muzzle and impact
   * effects per weapon item; these are the generic ones of each class (docs/COMBAT.md).
   */
  private shot(shooter: EntityId, target: EntityId | undefined, weaponClass: number, hit: boolean | undefined) {
    const w = SHOT_CLASSES[weaponClass] ?? SHOT_CLASSES[0x38];
    this.o.sinks.anim.play(shooter, w.clip, { fade: 0.1, onEvent: (text) => this.clipEvent(shooter, text) });
    const names = this.o.fxNames;
    const fire = names?.find(w.muzzle)[0];
    if (fire !== undefined) { this.o.sinks.fx?.play(fire, { entity: shooter }); this.o.sinks.audio?.playFx(fire, { entity: shooter }); }
    if (hit && target !== undefined) {
      const impact = names?.find('fx_weapon_bullet_impacts_shot_mf')[0];
      if (impact !== undefined) { this.o.sinks.fx?.play(impact, { entity: target }); this.o.sinks.audio?.playFx(impact, { entity: target }); }
    }
  }

  /**
   * An at-rest special motion (src/net/combat.ts SPECIAL_MOTIONS): the caster plays the action's Aggro clip. Its `.ana`
   * events name what goes with it: `fx knife_throw` (fx_weapon_knife_throw) on the knife throw, footsteps and swooshes,
   * and `WC Weapon_Fire 1 RGun|LGun NoHitFX` on the gun moves, where the weapon class's generic muzzle flash plays (the
   * client picks the flash per weapon item; NoHitFX: no impact).
   */
  private specialMotion(caster: EntityId, clip: string, action: number) {
    const weapon = specialMotionWeapon(action);
    const muzzle = weapon === 'rifle' ? SHOT_CLASSES[0x37].muzzle : weapon === 'smg' || weapon === 'dualSmg' ? SHOT_CLASSES[0x39].muzzle
      : weapon === 'pistol' ? SHOT_CLASSES[0x38].muzzle : undefined;
    this.o.sinks.anim.play(caster, clip, { fade: 0.15, onEvent: (text) => {
      this.clipEvent(caster, text);
      if (!muzzle || !/\bweapon_fire\b/i.test(text)) return;
      const id = this.o.fxNames?.find(muzzle)[0];
      if (id === undefined) return;
      // One flash per gun the key fires (`…RGun…; …LGun…` on the dual moves).
      for (let i = 0, n = (text.match(/weapon_fire/gi) ?? []).length; i < n; i++) { this.o.sinks.fx?.play(id, { entity: caster }); this.o.sinks.audio?.playFx(id, { entity: caster }); }
    } });
  }

  private flushDamage() {
    this.damageTimer = undefined;
    const d = this.pendingDamage;
    this.pendingDamage = [];
    for (const x of d) this.o.sinks.hud?.emit({ type: 'damage', entity: x.entity, amount: x.amount, absorbed: x.absorbed });
  }
}
