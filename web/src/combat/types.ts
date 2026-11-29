/**
 * The interfaces the combat controller drives. They are deliberately small so the real Stage 3 character player,
 * the Stage 4 entity store, the Stage 5 HUD and a WebAudio/FX runtime can plug in (see docs/STAGE6.md section 5),
 * and tests can use fakes.
 */
import type { IlCameraEvent, IlMove } from '../formats/ilb';

export type Vec3 = [number, number, number];
/** Whatever the host uses to identify an entity (Stage 4: the view id; the own player is view 2). */
export type EntityId = number;

export interface PlayOptions {
  /** Cross-fade in seconds. */
  fade?: number;
  loop?: boolean;
  /** Start this many ms into the clip (late arrival: the client's late-time correction). */
  offsetMs?: number;
  /** Keep the clip's root motion (interlock clips move the fighters). */
  keepRootMotion?: boolean;
  /** The clip's `.ana` event strings as playback crosses them (sounds, FX, `pronestate_end_faceup`, ...). */
  onEvent?: (text: string) => void;
}

/** Stage 3: `characters.add(...)` returns `c` with `c.play(name)`; the host maps entity ids to characters. */
export interface AnimationSink {
  play(entity: EntityId, clipName: string, opts?: PlayOptions): unknown;
  /** Start loading a clip that a scheduled step will play (round entries arrive ~200 ms ahead). */
  prefetch?(entity: EntityId, clipName: string): void;
}

/** Placement and facing (interlock positions fighters around the combat centre). Yaw in radians, 0 = +Z. */
export interface PlacementSink {
  place(entity: EntityId, position: Vec3, yaw: number, opts?: { overMs?: number }): void;
  position?(entity: EntityId): Vec3 | undefined;
  /** Stop overriding the entity: it goes back to its own (server) position and heading. Openers call it at their end. */
  release?(entity: EntityId): void;
  /**
   * A fighter's root motion ended here (the dive and running openers, OPENER_TRAVEL): the host takes it as the entity's
   * own position (the own player reports it to the server as ordinary movement).
   */
  arrive?(entity: EntityId, position: Vec3, yaw: number): void;
}

/** Effects by fx_packed.fxb id (0x28xxxxxx etc., src/formats/fxb.ts). The FX runtime plays their Sound keys too. */
export interface FxSink {
  play(fxId: number, opts: { entity?: EntityId; position?: Vec3 }): void;
}

/**
 * Sound. Every combat sound is a Sound key of an effect (fx_packed.fxb), so audio is driven by the same effect ids as
 * the visuals: server EffectIDs, and `.ana` clip events (`mc hit_mf` -> fx_handcombat_Hit_MF) resolved by name. A host
 * can implement this with WebAudio from fxb.decodeSoundKey + sound.toPlayable and leave FxSink for visuals.
 */
export interface AudioSink {
  playFx(fxId: number, opts: { entity?: EntityId; position?: Vec3 }): void;
}

/** Effect lookup by name (src/formats/fxb.ts FxNameIndex). */
export interface FxNames { find(name: string): number[] }

/** Camera moves and time dilation from interlock moves (CAME / DLTM events). Optional. */
export interface CameraSink {
  camera(e: IlCameraEvent, fighters: { aggressor?: EntityId; defender?: EntityId; centre: Vec3 }): void;
  dilateTime?(durationS: number, scale: number): void;
}

export type HudEvent =
  | { type: 'combatStart'; combatView: number; fighters: { slot: number; entity?: EntityId; handle: number }[]; centre: Vec3 }
  | { type: 'combatEnd'; combatView: number; reason: 'final' | 'deleted' }
  /**
   * An at-rest sneak opener (mxo-hd SneakOpenerRound, PR 1194): a combat view with one round naming an ILDB "Sneak
   * Attacks" move, no fight. `clips` are the clips its plan plays; openerEnd comes once they are done and the view is gone.
   */
  | { type: 'openerStart'; combatView: number; move: number; name: string; fighters: { slot: number; entity?: EntityId; handle: number }[];
      clips: { entity: EntityId; clip: string; at: number }[]; travel: boolean }
  | { type: 'openerEnd'; combatView: number; move: number; reason: 'final' | 'deleted'; released: EntityId[] }
  | { type: 'targetLock'; target: EntityId | undefined; locked: boolean }
  | { type: 'round'; round: number; won: boolean; result: number; resultNames: string[]; damageToPlayer: number; playerAbsorbed: number;
      damageToTarget: number; targetAbsorbed: number; playerTactic: number; opponentTactic: number; playerRoll: number; opponentRoll: number;
      ability: number | null; target: EntityId | undefined }
  | { type: 'nextMove'; kind: number; tactic: number; ability: number | null; withdrawing: boolean }
  | { type: 'damage'; entity: EntityId; amount: number; absorbed: number }
  | { type: 'health'; entity: EntityId; health: number; max?: number }
  | { type: 'innerStrength'; entity: EntityId; value: number }
  | { type: 'death'; entity: EntityId }
  | { type: 'revive'; entity: EntityId }
  | { type: 'conditions'; entity: EntityId; flags: number; names: string[] }
  | { type: 'combatantMode'; entity: EntityId; ready: boolean }
  | { type: 'cast'; ability: number; seconds: number }
  | { type: 'cooldown'; id: number; seconds: number; start: boolean }
  | { type: 'refused'; ability: number; error: number }
  | { type: 'modifier'; ability: number; stat: number; value: number; on: boolean; record: number; kind: number; seconds: number }
  | { type: 'combatLog'; text: string; hit: boolean; damage: number; attackerIsYou: boolean }
  | { type: 'shot'; shooter: EntityId; target: EntityId | undefined; hit: boolean | undefined }
  /** An at-rest special motion (PlayThrow): the built-in action, the ability that caused it, the clip the caster plays. */
  | { type: 'specialMotion'; caster: EntityId; target: EntityId | undefined; action: number; name: string; ability: number; clip: string }
  | { type: 'loot'; info: number };

export interface HudSink { emit(e: HudEvent): void }

/** Timers: the real one wraps performance.now/setTimeout; tests step a fake. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Interlock data: the ILDB library (src/formats/ilb.ts InterlockLibrary) and animations.tbl names. */
export interface MoveSource {
  move(id: number, rid: number): IlMove | undefined;
  /** animations.tbl id -> clip name (the `.ana` the host resolves on the entity's model). */
  clipName(animId: number): string | undefined;
  /**
   * The `.ana` events of an animation id's clip (times in seconds), if already loaded: used for exact hit times
   * (see choreography.hitTime). Optional.
   */
  clipEvents?(animId: number): ClipEvent[] | undefined;
  /** Load the events of these animation ids (so clipEvents answers). Optional. */
  prepare?(animIds: number[]): Promise<void>;
  /** The root bone's displacement over an animation id's clip (model space, +Z forward) and its length, if loaded. */
  clipRoot?(animId: number): ClipRoot | undefined;
}

/** Root motion of a clip: what the `.ana`'s root ("null") track moves by, first key to last, over `duration` seconds. */
export interface ClipRoot { motion: Vec3; duration: number }

/** One `.ana` event: time in seconds from the clip's start, and its command string. */
export interface ClipEvent { time: number; text: string }

/** How the host names entities: views from the 03 lists, handles (view | spawn << 16) from RPCs and round records. */
export interface EntityResolver {
  entityOfView(view: number): EntityId | undefined;
  entityOfHandle(handle: number): EntityId | undefined;
}

export interface CombatSinks {
  anim: AnimationSink;
  place?: PlacementSink;
  fx?: FxSink;
  audio?: AudioSink;
  camera?: CameraSink;
  hud?: HudSink;
}
