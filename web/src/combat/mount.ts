/**
 * Combat in the browser client: one call wires the Stage 6 controller into play.html (docs/COMBAT.md).
 *
 *   const combat = await mountCombat({ client, store, scene, avatars, world, hud, canvas, container, selfId, ... });
 *   // each frame, before drawing:  const p = combat.placement(id, now) ?? <the entity's own position>
 *   //                              combat.frame(now, dt, eye, forward)
 *   combat.dispose();               // before a new client / install
 *
 * What it plugs in:
 *  - inputs: the proxy's RPCs (`client.on`) and every 03 list the entity store parses (`world.parsed`, with the
 *    ILCombatHandler reader in `world.parts`), through `combatEventsFromView`;
 *  - animation: the Stage 3 avatars (`avatars.character(id).play(clip)`), with the clips' `.ana` events fed back to
 *    the controller (`mc hit_mf` → fx_handcombat_Hit_MF) and to the exact hit times (ClipEventCache);
 *  - placement: interlock positions and facing override the entities' own positions while a fight lasts;
 *  - FX: the scene's FX layer (an FxRenderer drawable on the page, or the render worker's: `CombatScene`), anchored on
 *    the fighters;
 *  - sound: WebAudio (CombatAudio), listener on the camera;
 *  - HUD: CombatHud panels through `hud.addPanel` (combat log, round/tactic display, buff bar at the client's own
 *    BuffsHud.uia rect, actions) and damage numbers over the fighters;
 *  - input: actions registered on the action layer (src/input, docs/INPUT.md): Select (click a character), Interlock
 *    (G), Next Tactic (T), Withdraw (Q), Free Attack (R), Stand Down (X), and their gamepad buttons; Tab cycles and
 *    the ability bar (1–0, `80 b9`) come from the HUD.
 */
import type { InputManager } from '../input/manager';
import type { AssetStore } from '../assets';
import { parseAnimTable } from '../formats/animtbl';
import { FxRenderer } from '../render/fx';
import type { FxApi } from '../render/fx';
import type { AvatarsApi } from '../game/avatars';
import type { EntityStore } from '../game/entities';
import type { ProxyClient } from '../net/client';
import {
  GOID_IL_COMBAT_HANDLER, Tactic, type TacticType, combatEventsFromView, combatParts, encodeCloseCombat, encodeCombatSelection,
  encodeCombatStance, encodeFreeAttackSelection, encodeLeaveCombat, encodeRangedAttack, encodeTactic, handleOf,
} from '../net/combat';
import { DEFAULT_FORCE_COMBAT, nextForceCombat } from '../ui/uia/toolbar-tactics';
import { combatPanelMounted, forwardCombatLogToSystem, type CombatPanelId } from '../ui/uia/combat-panels';
import { BUFF_HUD_RECT } from '../ui/uia/buff-hud';
import { parseExpGain, parseItemAdd } from '../net/game';
import { formatAbilityMessage, parseAbilityMessage } from '../net/ability-message';
import { attrUint } from '../net/attrs';
import type { Hud } from '../ui';
import { CombatHud } from '../ui/combat';
import { CombatAudio } from '../audio/combat-audio';
import { ClipEventCache, withClipEvents } from './clip-events';
import { CombatController } from './controller';
import { FxLibrary } from './fxlib';
import { ANIMATIONS_TBL_RID, loadInterlock } from './index';
import type { AnimationSink, EntityId, EntityResolver, HudEvent, HudSink, PlacementSink, PlayOptions, Vec3 } from './types';

/**
 * Where combat draws: the page's renderer, or (docs/RENDER-WORKER.md step 3c) the render worker. play.ts makes one.
 */
export interface CombatScene {
  /** This mount's FX layer, and how to take it out again (dispose). */
  fx(lib: FxLibrary): { fx: FxApi; remove(): void };
  /** The view-projection the last frame was drawn with (picking a character, the combat UI's anchors). */
  viewProj(): Float32Array | null;
}

export interface CombatHostOptions {
  client: ProxyClient;
  store: AssetStore;
  scene: CombatScene;
  avatars: AvatarsApi;
  /** The client's own entity store (views it sees). */
  world: EntityStore;
  hud?: Hud;
  canvas: HTMLCanvasElement;
  /** The canvas's CSS size without a layout read (docs/PERF.md); default canvas.clientWidth / clientHeight. */
  cssSize?: () => { w: number; h: number };
  /** Where the combat overlay (damage numbers, and panels while no HUD takes them) goes. */
  container: HTMLElement;
  /** The avatar id of the own body (view 2 on the wire). */
  selfId: EntityId;
  /** The own position as the client holds it (server position space: floor + 95). */
  selfPosition(): Vec3 | null;
  log?(s: string): void;
  /** A fight starts / ends for the own player (e.g. go third person). */
  onFight?(active: boolean): void;
  decodeBC?: (f: 1 | 2 | 3, d: Uint8Array, w: number, h: number) => Uint8Array;
  /**
   * [input] The action layer (src/input): combat registers its actions there (Interlock, Free Attack, Next Tactic,
   * Withdraw, Stand Down, Select) instead of reading keys; the player's bindings decide the keys and pad buttons.
   */
  input?: InputManager;
  /**
   * An at-rest opener's root motion ended with the own player here (dive / running openers, src/combat/opener.ts):
   * the host lands it on the nav mesh and reports it to the server as ordinary movement. Returns where it landed.
   */
  moveSelf?(pos: Vec3): Vec3 | null;
}

/** One at-rest opener as the checks see it (src/combat/opener.ts). */
export interface OpenerRecord {
  combatView: number; move: number; name: string; fighters: (EntityId | undefined)[]; startedAt: number; endedAt?: number;
  reason?: string; released?: EntityId[]; clips: { entity: EntityId; clip: string }[]; travel: boolean;
  /** Dive / running openers: where the root motion ended, and where the host landed the own player. */
  arrived?: { at: number; pos: Vec3; landed: Vec3 | null };
}

/** The client's buff bar (BuffsHud.uia rid 0x60000029, BuffHud_List): its 800×600 design rect (tools/probe-buffshud.ts). */
export const BUFF_LIST_RECT = { ...BUFF_HUD_RECT };
/** Ammo/gun internal names that make an arriving item the Free Fire weapon (retail auto-picks a new gun). I: by name. */
const GUN_NAME = /pistol|rifle|smg|submachine|shotgun|handgun|revolver|gun/i;

interface Placed { pos: Vec3; yaw: number; from?: Vec3; fromYaw?: number; t0: number; over: number }

/** Interlock placements: where a fighter stands while the fight lasts, and a short blend back afterwards. */
export class Placements implements PlacementSink {
  private items = new Map<EntityId, Placed>();
  private releasing = new Map<EntityId, { pos: Vec3; yaw: number; t0: number }>();
  constructor(private now: () => number = () => performance.now(), readonly releaseMs = 400) {}

  place(entity: EntityId, position: Vec3, yaw: number, opts?: { overMs?: number }) {
    const cur = this.current(entity, this.now());
    this.releasing.delete(entity);
    this.items.set(entity, { pos: [...position], yaw, from: cur?.pos, fromYaw: cur?.yaw, t0: this.now(), over: opts?.overMs ?? 0 });
  }
  position(entity: EntityId): Vec3 | undefined { return this.items.get(entity)?.pos; }
  has(entity: EntityId) { return this.items.has(entity); }
  ids() { return [...this.items.keys()]; }

  /** Stop overriding; the entity blends back to its own position over releaseMs. */
  release(entity: EntityId) {
    const p = this.current(entity, this.now());
    this.items.delete(entity);
    if (p) this.releasing.set(entity, { ...p, t0: this.now() });
  }
  clear() { this.items.clear(); this.releasing.clear(); }

  /** The override at `now`: approach blends from where the fighter was (or `own`, its own position). */
  current(entity: EntityId, now: number, own?: { pos: Vec3; yaw: number }): { pos: Vec3; yaw: number } | undefined {
    const p = this.items.get(entity);
    if (p) {
      const from = p.from ?? own?.pos;
      const t = p.over > 0 ? Math.min(1, (now - p.t0) / p.over) : 1;
      if (!from || t >= 1) return { pos: p.pos, yaw: p.yaw };
      return { pos: lerp3(from, p.pos, t), yaw: lerpAngle(p.fromYaw ?? own?.yaw ?? p.yaw, p.yaw, t) };
    }
    const r = this.releasing.get(entity);
    if (!r) return undefined;
    const t = (now - r.t0) / this.releaseMs;
    if (t >= 1 || !own) { if (t >= 1) this.releasing.delete(entity); return t >= 1 ? undefined : { pos: r.pos, yaw: r.yaw }; }
    return { pos: lerp3(r.pos, own.pos, t), yaw: lerpAngle(r.yaw, own.yaw, t) };
  }
}

const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const lerpAngle = (a: number, b: number, t: number) => { const d = Math.atan2(Math.sin(b - a), Math.cos(b - a)); return a + d * t; };

/** Wire ids ↔ avatar ids: view 2 is the own body (selfId); every other view is its own id. Handles carry the view. */
export function entityResolver(selfId: EntityId): EntityResolver {
  const ofView = (v: number) => (v === 2 ? selfId : v);
  return { entityOfView: ofView, entityOfHandle: (h) => ofView(h & 0xffff) };
}

/**
 * The entity under a screen point: each candidate's column from feet to head top, projected; the nearest one within
 * `radius` px of the point wins. Pure, for tests.
 */
export function pickEntity(viewProj: Float32Array, width: number, height: number, x: number, y: number,
  cands: { id: number; feet: Vec3; top: number }[], radius = 28): number | undefined {
  const proj = (p: Vec3) => {
    const m = viewProj;
    const cx = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], cy = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    return w > 1 ? { x: (cx / w * 0.5 + 0.5) * width, y: (0.5 - cy / w * 0.5) * height, w } : null;
  };
  let best: number | undefined, bestD = Infinity;
  for (const c of cands) {
    const a = proj(c.feet), b = proj([c.feet[0], c.top, c.feet[2]]);
    if (!a || !b) continue;
    // distance from the point to the segment a-b
    const vx = b.x - a.x, vy = b.y - a.y, l2 = vx * vx + vy * vy;
    const t = l2 ? Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / l2)) : 0;
    const d = Math.hypot(x - (a.x + vx * t), y - (a.y + vy * t));
    // nearer characters win ties (smaller w)
    const score = d + a.w * 1e-4;
    if (d <= radius && score < bestD) { bestD = score; best = c.id; }
  }
  return best;
}

/** Everything the e2e and the HUD line check. */
export interface CombatChecks {
  clips: { requested: number; played: number; missing: { entity: EntityId; clip: string }[]; noCharacter: number; byEntity: Record<string, number> };
  /** Damage the server reported (RPC 45 per round, 81 68 per shot), and the numbers the HUD showed. */
  damage: { server: { entity: EntityId; amount: number; src: 'round' | 'shot' }[]; shown: { entity: EntityId; amount: number }[]; match: boolean };
  rounds: { round: number; result: number; names: string[]; damageToTarget: number; damageToPlayer: number }[];
  deaths: EntityId[];
  fights: { started: number; ended: number; reasons: string[]; views: number[] };
  /** At-rest openers (no fight): each one's move, clips and end. */
  openers: OpenerRecord[];
  /** The last clips the avatars actually started (entity, clip, local ms), newest last. */
  playedClips: { entity: EntityId; clip: string; at: number }[];
  shots: number;
  /** At-rest special motions (PlayThrow) on any caster, newest last (local ms). */
  motions: { at: number; caster: EntityId; target: EntityId | undefined; action: number; name: string; ability: number; clip: string }[];
  controller: CombatController['stats'];
  fx: FxRenderer['stats'] & { played: number; failures: number };
  audio: CombatAudio['stats'] & { state: string };
  clipEvents: ClipEventCache['stats'];
}

export interface CombatMount {
  controller: CombatController;
  ui: CombatHud;
  audio: CombatAudio;
  fx: FxApi;
  placements: Placements;
  readonly inFight: boolean;
  /** The own player is in an at-rest opener's presentation (no fight; the host holds walking meanwhile). */
  readonly inOpener: boolean;
  /** Interlock placement override for an entity this frame (pass its own position for the blends). */
  placement(id: EntityId, now: number, own?: { pos: Vec3; yaw: number }): { pos: Vec3; yaw: number } | undefined;
  /** Each frame: FX simulation, audio listener, damage numbers. */
  frame(now: number, dt: number, eye: Vec3, forward: Vec3): void;
  /** Actions (also on the buttons and keys). */
  act: { engage(): boolean; tactic(t: Tactic, setting?: TacticType | number): void; nextTactic(): void; withdraw(): void; fire(): boolean; standDown(): void; target(view: number | null): void };
  /** Whether the pending move is a withdraw (asked for, or the server's next move says so) until a tactic or the end. */
  readonly withdrawing: boolean;
  /** The Free Fire weapon's inventory slot (0x6b = none, fists). */
  readonly freeFireSlot: number;
  /** Force Combat selection (combat component +0x100: starts at 17 = Self Defense; high bit = bag slot). */
  readonly forceCombat: number;
  /** Selects a Close Combat style ability or bag weapon slot (client.dll 0x6219f460 -> 3e). */
  selectForceCombat(sel: { ability?: number; slot?: number }): void;
  /** Selects a Free Fire bag weapon slot (or 0x6b for fists; client.dll 0x6219f340 -> 3f). */
  selectFreeFire(slot: number): void;
  checks(): CombatChecks;
  dispose(): void;
}

/** The install's combat data (interlock master, FX library, animation table): read and parsed once per store. */
const combatData = new WeakMap<AssetStore, Promise<[Awaited<ReturnType<typeof loadInterlock>>, FxLibrary, ReturnType<typeof parseAnimTable>]>>();
/** docs/PERF.md: start loading the combat data early (at install time) so entering a world doesn't wait for it. */
export function preloadCombat(store: AssetStore) {
  let p = combatData.get(store);
  if (!p) {
    p = Promise.all([loadInterlock(store), FxLibrary.load(store), store.read(ANIMATIONS_TBL_RID).then(parseAnimTable)]);
    p.catch(() => combatData.delete(store));
    combatData.set(store, p);
  }
  return p;
}

export async function mountCombat(o: CombatHostOptions): Promise<CombatMount> {
  const log = o.log ?? (() => {});
  const { client, store, scene, avatars, world, hud } = o;
  const t0 = performance.now();
  const [moves0, fxLib, table] = await preloadCombat(store);
  const events = new ClipEventCache(store, table);
  const moves = withClipEvents(moves0, events);
  log(`combat: interlock master and fx_packed.fxb loaded in ${(performance.now() - t0).toFixed(0)} ms`);

  const resolver = entityResolver(o.selfId);
  const placements = new Placements();
  /** Server-space position (floor + 95) of an entity: its interlock spot, else where it stands. */
  const posOf = (id: EntityId): Vec3 | undefined => {
    const p = placements.position(id);
    if (p) return p;
    if (id === o.selfId) return o.selfPosition() ?? undefined;
    return (avatars.info(id)?.pos as Vec3 | null) ?? world.entities.get(id)?.pos ?? undefined;
  };
  const chest = (id: EntityId): Vec3 | undefined => { const p = posOf(id); return p && [p[0], p[1] + 30, p[2]]; };

  // ---------------------------------------------------------------- sinks
  const clipStats: CombatChecks['clips'] = { requested: 0, played: 0, missing: [], noCharacter: 0, byEntity: {} };
  const playedClips: CombatChecks['playedClips'] = [];
  const anim: AnimationSink = {
    play(entity: EntityId, clip: string, opts: PlayOptions = {}) {
      clipStats.requested++;
      const c = avatars.character(entity);
      if (!c) { clipStats.noCharacter++; return; }
      const onEvent = opts.onEvent;
      void c.play(clip, { fade: opts.fade, loop: opts.loop, startAt: opts.offsetMs ? opts.offsetMs / 1000 : undefined, restart: true,
        onEvent: onEvent ? (e) => onEvent(e.text) : undefined }).then((ok) => {
        if (ok) {
          clipStats.played++; clipStats.byEntity[entity] = (clipStats.byEntity[entity] ?? 0) + 1;
          playedClips.push({ entity, clip, at: performance.now() });
          if (playedClips.length > 400) playedClips.splice(0, 100);
        }
        else if (clipStats.missing.length < 50) clipStats.missing.push({ entity, clip });
      });
    },
    prefetch(entity, clip) { avatars.prefetchClip(entity, clip); },
  };

  const { fx, remove: removeFx } = scene.fx(fxLib);
  const fxStats = { played: 0, failures: 0 };
  const audio = new CombatAudio(store, fxLib, { positionOf: chest, selfEntity: o.selfId });

  // Server truth for the checks: RPC 45 round damage and 81 68 shot damage, as decoded by the controller's HUD events.
  const truth: CombatChecks['damage']['server'] = [];
  const rounds: CombatChecks['rounds'] = [];
  const deaths: EntityId[] = [];
  const fights = { started: 0, ended: 0, reasons: [] as string[], views: [] as number[] };
  const openers: OpenerRecord[] = [];
  const motions: CombatChecks['motions'] = [];
  let inFight = false;
  let currentTactic: Tactic = Tactic.Speed;
  let withdrawing = false;

  const name = (e: EntityId | undefined) => e === undefined ? 'someone' : e === o.selfId ? 'You' : world.entities.get(e)?.name ?? `#${e}`;
  const ui = new CombatHud(o.container, {
    name, self: o.selfId,
    ability: hud ? (id) => hud.data.ability(id) : undefined,
    abilityFields: hud ? (id) => hud.data.abilityFields(id) : undefined,
    item: hud ? (goid) => hud.data.item(goid) : undefined,
    str: hud ? (id) => hud.data.str(id) : undefined,
    anchor: (e) => { const p = posOf(e); if (!p) return undefined; const top = avatars.headTop(e); return [p[0], (top ?? p[1] + 85) + 20, p[2]]; },
    actions: { engage: () => { act.engage(); }, tactic: (t) => act.tactic(t), withdraw: () => act.withdraw(), fire: () => { act.fire(); }, standDown: () => act.standDown() },
    onLog: hud ? (text, cls) => {
      if (hud.mode === 'uia' && forwardCombatLogToSystem(cls)) {
        const ch = cls === 'hit' ? 'combat_hit' : cls === 'got' ? 'combat_got' : cls === 'miss' ? 'combat_miss' : cls === 'round' ? 'combat' : cls === 'buff' ? 'ability' : 'system';
        hud.state.sys(text, performance.now(), ch);
        hud.state.changed();
      }
    } : undefined,
  });
  const mountedPanels = new Map<CombatPanelId, () => void>();
  const syncPanels = () => {
    if (!hud) return;
    const stock = hud.mode === 'uia';
    for (const p of ui.panels()) {
      const id = p.id as CombatPanelId;
      const want = combatPanelMounted(id, stock, ui.inCombat);
      const off = mountedPanels.get(id);
      if (want && !off) {
        const rect = id === 'combat-buffs' ? BUFF_LIST_RECT : p.rect;
        mountedPanels.set(id, hud.addPanel(id, p.el, { rect, title: p.title, frame: id === 'combat-log' }));
      } else if (!want) {
        if (off) { off(); mountedPanels.delete(id); }
        p.el.remove(); // detach from ui.root so floating damage numbers re-attaching ui.root never reveal it
      }
    }
  };
  ui.seedHealth(o.selfId, hud?.state.self.health);
  for (const e of world.entities.values()) ui.seedHealth(e.view, attrUint(e.attrs.Health));
  const offHealth = world.on((what, e) => {
    if (what !== 'update') ui.seedHealth(e.view, what === 'add' ? attrUint(e.attrs.Health) : undefined);
  });
  const sink: HudSink = {
    emit(e: HudEvent) {
      switch (e.type) {
        case 'round':
          rounds.push({ round: e.round, result: e.result, names: e.resultNames, damageToTarget: e.damageToTarget, damageToPlayer: e.damageToPlayer });
          if (e.damageToTarget > 0 && e.target !== undefined) truth.push({ entity: e.target, amount: e.damageToTarget, src: 'round' });
          if (e.damageToPlayer > 0) truth.push({ entity: o.selfId, amount: e.damageToPlayer, src: 'round' });
          break;
        case 'combatLog':
          if (e.hit && e.damage > 0) truth.push({ entity: e.attackerIsYou ? lastTarget() ?? -1 : o.selfId, amount: e.damage, src: 'shot' });
          break;
        case 'combatStart': {
          fights.started++; fights.views.push(e.combatView);
          const mine = e.fighters.some((f) => f.entity === o.selfId);
          if (mine && !inFight) { inFight = true; o.onFight?.(true); }
          // The combat view itself is an object with a position (the centre): no marker for it.
          avatars.setHidden(e.combatView, true);
          break;
        }
        case 'combatEnd':
          fights.ended++; fights.reasons.push(e.reason);
          // Fighters stay on their spots until their last clips end, then blend back.
          setTimeout(() => {
            if (controllerFights() > 0) return;
            for (const id of placements.ids()) if (!deadNow(id)) placements.release(id);
            if (inFight) { inFight = false; o.onFight?.(false); }
          }, 2500);
          break;
        case 'openerStart':
          // No fight: no third person, walking only held while the move plays (CombatMount.inOpener).
          openers.push({ combatView: e.combatView, move: e.move, name: e.name, fighters: e.fighters.map((f) => f.entity), startedAt: performance.now(),
            clips: e.clips.map((c) => ({ entity: c.entity, clip: c.clip })), travel: e.travel });
          avatars.setHidden(e.combatView, true);
          break;
        case 'openerEnd': {
          const r = [...openers].reverse().find((x) => x.combatView === e.combatView && x.endedAt === undefined);
          if (r) { r.endedAt = performance.now(); r.reason = e.reason; r.released = e.released; }
          break;
        }
        case 'specialMotion':
          motions.push({ at: performance.now(), caster: e.caster, target: e.target, action: e.action, name: e.name, ability: e.ability, clip: e.clip });
          if (motions.length > 100) motions.splice(0, 50);
          break;
        case 'death': deaths.push(e.entity); break;
        case 'nextMove': currentTactic = e.tactic as Tactic; withdrawing = e.withdrawing; break;
        case 'combatEnd': withdrawing = false; break;
        default: break;
      }
      ui.emit(e);
      if (e.type === 'combatStart' || e.type === 'combatEnd') syncPanels();
    },
  };
  const deadNow = (id: EntityId) => (id === o.selfId ? false : !!world.entities.get(id)?.dead);
  const lastTarget = () => { const t = hud?.state.target; return t == null ? undefined : resolver.entityOfView(t); };

  const controller = new CombatController({
    moves, entities: resolver, fxNames: fxLib.names, selfEntity: o.selfId, surface: 'Concrete',
    currentTarget: lastTarget,
    sinks: {
      anim, hud: sink, audio,
      place: {
        place: (e, p, yaw, opts) => placements.place(e, p, yaw, opts),
        position: (e) => placements.position(e),
        release: (e) => placements.release(e),
        // The dive's end: the own player's new position (the release blends the body onto it); others keep theirs.
        arrive: (e, p) => {
          const r = [...openers].reverse().find((x) => x.fighters.includes(e) && x.endedAt === undefined);
          const landed = e === o.selfId ? o.moveSelf?.(p) ?? null : null;
          if (r) r.arrived = { at: performance.now(), pos: [...p], landed: landed && [...landed] };
          if (landed) log(`combat: ${r?.name ?? 'opener'} ended at ${p.map((v) => v.toFixed(1)).join(', ')}, landed on the floor at ${landed.map((v) => v.toFixed(1)).join(', ')}`);
        },
      },
      fx: { play(id, at) {
        fxStats.played++;
        const anchor = at.entity !== undefined ? () => posOf(at.entity!) : undefined;
        const h = fx.play(id, { position: at.position, anchor, yaw: at.entity !== undefined ? placementsYaw(at.entity) : 0 });
        if (h === undefined && fxLib.failures.has(id)) fxStats.failures++;
      } },
    },
  });
  const placementsYaw = (id: EntityId) => placements.current(id, performance.now())?.yaw ?? 0;
  const controllerFights = () => controller.fights.size;

  // ---------------------------------------------------------------- HUD panels (follow the css → uia swap)
  const removers: (() => void)[] = [];
  if (hud) {
    syncPanels();
    ui.applySkin(hud.skin);
    removers.push(hud.onViewChange(() => { ui.applySkin(hud.skin); syncPanels(); }));
  }

  // ---------------------------------------------------------------- inputs
  world.parts = { ...world.parts, [GOID_IL_COMBAT_HANDLER]: combatParts };
  let forceCombat = DEFAULT_FORCE_COMBAT;
  const onParsed = (r: { events: Parameters<typeof combatEventsFromView>[0][] }, list: Uint8Array) => {
    for (const ev of r.events) {
      const ce = combatEventsFromView(ev, list);
      if (ce.length) {
        for (const c of ce) if (c.type === 'combatStyle' && c.view === 2) forceCombat = nextForceCombat(forceCombat, c.ability);
        controller.view(ce);
      }
    }
  };
  world.parsed.add(onParsed);

  let freeFireSlot = 0x6b;
  const offClient = client.on((e) => {
    if (e.t !== 'rpc' || e.src !== 'self') return;
    const r = client.rpcs.at(-1)!;
    if (!r) return;
    controller.rpcRecord(r.bytes);
    const xp = parseExpGain(r.bytes);
    if (xp) ui.gainExperience(xp.gain);
    // 81 67 ability/DoT damage and viral/ranged deflects float over the target or self (heals already float on Health delta).
    const abMsg = parseAbilityMessage(r.bytes);
    if (abMsg) {
      const fl = formatAbilityMessage(abMsg, { str: (id) => hud?.data.str(id) })?.floater;
      if (fl) {
        let entity: EntityId | undefined = fl.isSelf ? o.selfId : undefined;
        if (entity === undefined) {
          const cur = lastTarget();
          const want = fl.targetName.trim().toLowerCase();
          const curName = cur !== undefined ? world.entities.get(cur)?.name?.trim().toLowerCase() : undefined;
          if (cur !== undefined && (!want || curName === want)) entity = cur;
          else if (want) {
            let fallback: EntityId | undefined;
            for (const en of world.entities.values()) {
              if (en.kind === 'object' || !en.name) continue;
              if (en.name.trim().toLowerCase() === want) {
                if (!en.dead) { entity = resolver.entityOfView(en.view); break; }
                fallback ??= resolver.entityOfView(en.view);
              }
            }
            entity ??= fallback;
          }
          entity ??= cur;
        }
        if (entity !== undefined) ui.abilityFloater(entity, fl.text, fl.kind, fl.amount);
      }
    }
    // Retail picks a newly arrived gun as the Free Fire weapon when none is chosen (ranged notes: 5e → 3f <slot>).
    const add = parseItemAdd(r.bytes);
    if (add && freeFireSlot === 0x6b && hud) {
      void hud.data.item(add.goid).then((n) => {
        if (freeFireSlot !== 0x6b || !GUN_NAME.test(`${n.internal ?? ''} ${n.name}`)) return;
        freeFireSlot = add.slot;
        client.rpc(encodeFreeAttackSelection({ slot: add.slot }));
        log(`combat: ${n.name} (bag slot ${add.slot}) is the Free Fire weapon (3f)`);
      });
    }
  });

  // ---------------------------------------------------------------- actions
  const send = (b: Uint8Array) => { if (client.open) client.rpc(b); };
  const targetHandle = (): number | undefined => {
    const v = hud?.state.target;
    if (v == null) return undefined;
    const en = world.entities.get(v);
    return en ? handleOf(v, en.spawn) : undefined;
  };
  const act: CombatMount['act'] = {
    target(view) { hud?.send.target(view); },
    engage() {
      const t = targetHandle();
      if (t === undefined) { ui.log('No target: click a character or press Tab.', 'miss'); return false; }
      send(encodeCloseCombat(t));
      ui.log(`Engaging ${name(resolver.entityOfHandle(t))}…`);
      void audio.resume();
      return true;
    },
    tactic(t, setting) { currentTactic = t; withdrawing = false; ui.setTactic(t); send(encodeTactic(t, setting ? { type: setting as TacticType } : {})); },
    nextTactic() { act.tactic(((currentTactic + 1) % 4) as Tactic); },
    withdraw() { withdrawing = true; send(encodeLeaveCombat(true)); ui.log('Trying to withdraw…'); },
    fire() {
      const t = targetHandle();
      if (t === undefined) { ui.log('No target to fire at.', 'miss'); return false; }
      // Retail batches these three (ranged notes, tutorial capture): draw, fire, and a 40 naming the Free Fire slot.
      send(encodeCombatStance(true)); send(encodeRangedAttack(t)); send(encodeCloseCombat(t, { forcedInterlock: 0, weaponSlot: freeFireSlot }));
      void audio.resume();
      return true;
    },
    standDown() { send(encodeCombatStance(false)); },
  };

  // [input] Actions, bound by the player (defaults: G engage, R fire, T tactic, Q withdraw, X stand down; pad X/Y/d-pad).
  const inputOffs = o.input ? [
    o.input.register('combat.engage', () => { act.engage(); }),
    o.input.register('combat.tactic', () => act.nextTactic()),
    o.input.register('combat.withdraw', () => act.withdraw()),
    o.input.register('combat.fire', () => { act.fire(); }),
    o.input.register('combat.standDown', () => act.standDown()),
    o.input.register('target.select', (e) => pick(e.x, e.y)),
  ] : [];
  // Click a character to target it: the cursor when the pointer is free, the screen centre when it is locked (or for
  // a select from a pad button or touch, which has no cursor).
  const pick = (cx?: number, cy?: number) => {
    void audio.resume();
    const vp = scene.viewProj();
    if (!vp || !hud) return;
    const rect = o.canvas.getBoundingClientRect();
    const centre = document.pointerLockElement === o.canvas || cx === undefined || cy === undefined;
    const x = centre ? rect.width / 2 : cx - rect.left, y = centre ? rect.height / 2 : cy - rect.top;
    const cands: { id: number; feet: Vec3; top: number }[] = [];
    for (const en of world.entities.values()) {
      if (en.kind === 'object') continue;
      const p = placements.current(en.view, performance.now())?.pos ?? (avatars.info(en.view)?.pos as Vec3 | null);
      const top = avatars.headTop(en.view);
      if (p && top !== null) cands.push({ id: en.view, feet: [p[0], p[1] - 95, p[2]], top });
    }
    const id = pickEntity(vp, rect.width, rect.height, x, y, cands);
    if (id !== undefined && id !== hud.state.target) { act.target(id); ui.log(`Target: ${name(id)}`); }
  };

  // ---------------------------------------------------------------- per frame
  const mount: CombatMount = {
    controller, ui, audio, fx, placements, act,
    get inFight() { return inFight; },
    get inOpener() { return openers.some((r) => r.endedAt === undefined && r.fighters.includes(o.selfId)); },
    get withdrawing() { return withdrawing; },
    get freeFireSlot() { return freeFireSlot; },
    get forceCombat() { return forceCombat; },
    selectForceCombat(sel) {
      if (sel.slot !== undefined) {
        forceCombat = nextForceCombat(forceCombat, (0x80000000 | (sel.slot & 0xff)) >>> 0);
        send(encodeCombatSelection({ slot: sel.slot }));
      } else if (sel.ability !== undefined) {
        forceCombat = nextForceCombat(forceCombat, sel.ability);
        send(encodeCombatSelection({ ability: sel.ability }));
      }
    },
    selectFreeFire(slot) {
      freeFireSlot = slot & 0xff;
      send(encodeFreeAttackSelection(freeFireSlot === 0x6b ? { slot: 0x6b, ability: 0 } : { slot: freeFireSlot }));
    },
    placement: (id, now, own) => placements.current(id, now, own),
    frame(now, dt, eye, forward) {
      fx.update(dt);
      audio.setListener(eye, forward);
      const sz = o.cssSize?.();
      ui.frame(scene.viewProj(), sz?.w ?? o.canvas.clientWidth, sz?.h ?? o.canvas.clientHeight);
    },
    checks() {
      const shown = ui.shown.damage.map((d) => ({ entity: d.entity, amount: d.amount }));
      // Amounts as a multiset: every number the server reported was shown once, and nothing else was. (The entity of a
      // shot's damage is our inference from the 81 68 line's names, so it isn't part of the comparison.)
      const a = truth.map((x) => x.amount).sort((x, y) => x - y), b = shown.map((x) => x.amount).sort((x, y) => x - y);
      return {
        clips: { ...clipStats, missing: [...clipStats.missing] },
        damage: { server: [...truth], shown, match: a.length === b.length && a.every((x, i) => x === b[i]) },
        rounds: [...rounds], deaths: [...deaths], fights: { ...fights, reasons: [...fights.reasons], views: [...fights.views] }, shots: controller.stats.shots,
        motions: [...motions], openers: openers.map((r) => ({ ...r, clips: [...r.clips] })), playedClips: [...playedClips],
        controller: { ...controller.stats }, fx: { ...fx.stats, ...fxStats }, audio: { ...audio.stats, state: audio.state }, clipEvents: { ...events.stats },
      };
    },
    dispose() {
      controller.dispose();
      world.parsed.delete(onParsed);
      offClient(); offHealth();
      for (const f of inputOffs) f();
      for (const r of mountedPanels.values()) r();
      mountedPanels.clear();
      for (const r of removers) r();
      ui.destroy();
      removeFx();
      fx.dispose();
      placements.clear();
      void audio.ctx?.close();
    },
  };
  return mount;
}
