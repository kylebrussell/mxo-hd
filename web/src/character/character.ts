import { AnimationPlayer, Clip, groundIdle, Locomotion, PlayOptions } from './animation';
import type { CharacterModel } from './library';
import { Mat4, Vec3, fromRotTrans, yawQuat } from './math';

/** Clip names used for locomotion, first one that resolves wins. */
export const LOCOMOTION_CLIPS = {
  idle: ['Stand_Idle1', 'Stand', 'Base'],
  walk: ['Stand_WalkF', 'Walk', 'Stand_WalkF_Casual'],
  run: ['Stand_RunF', 'Run'],
};

export interface CharacterTransform {
  /** World position of the entity on the ground (units ~ cm). */
  position?: Vec3;
  /** Heading in radians: 0 faces +Z, positive turns towards +X (the server's yaw byte * 2pi / 256). */
  yaw?: number;
  scale?: number;
}

/**
 * One animated character in the world: a model, an animation player, idle/walk/run selection from the movement
 * speed, and one-shot clips by name (combat moves, emotes) that take over until they end.
 */
export class Character {
  readonly player: AnimationPlayer;
  position: Vec3 = [0, 0, 0];
  yaw = 0;
  scale = 1;
  visible = true;
  /** Raise the model so its feet rest on `position` (model origin is at hip height). */
  standOnGround = true;
  private locomotion?: Locomotion;
  private speed = 0;
  private override?: Clip;
  /** The mood the idle and walk play (src/ui/s8social/moods.ts), null for the plain ones. */
  demeanor: string | null = null;
  private demeanorToken = 0;
  private pendingLocomotion?: ConstructorParameters<typeof Locomotion>[1];
  /** Resolves once idle/walk/run are loaded (the character shows its bind pose until then). */
  readonly ready: Promise<void>;

  constructor(readonly model: CharacterModel, t: CharacterTransform = {}) {
    this.player = new AnimationPlayer(model.rig);
    this.setTransform(t);
    this.ready = this.loadLocomotion();
  }

  private async loadLocomotion(): Promise<void> {
    const first = async (names: string[]) => { for (const n of names) { const c = await this.model.loadClip(n); if (c) return c; } return undefined; };
    const [idle, walk, run] = await Promise.all([first(LOCOMOTION_CLIPS.idle), first(LOCOMOTION_CLIPS.walk), first(LOCOMOTION_CLIPS.run)]);
    if (!idle) return;
    this.locomotion = new Locomotion(this.player, { idle: groundIdle(idle, this.model.rig, this.model.groundOffset), walk, run });
    this.locomotion.setSpeed(this.speed);
  }

  /**
   * A mood's posture: `Stand_Idle1_<Name>` and `Stand_WalkF_<Name>` replace the idle and walk (each only when the
   * model has it); null or 'None' goes back to the plain ones. Run stays the same.
   */
  async setDemeanor(name: string | null): Promise<{ idle: string; walk: string } | null> {
    const want = name && name !== 'None' ? name : null;
    if (want === this.demeanor) return null;
    const token = ++this.demeanorToken;
    this.demeanor = want;
    const first = async (names: string[]) => { for (const n of names) { const c = await this.model.loadClip(n); if (c) return c; } return undefined; };
    const idle = await first(want ? [`Stand_Idle1_${want}`, ...LOCOMOTION_CLIPS.idle] : LOCOMOTION_CLIPS.idle);
    const walk = await first(want ? [`Stand_WalkF_${want}`, ...LOCOMOTION_CLIPS.walk] : LOCOMOTION_CLIPS.walk);
    const run = await first(LOCOMOTION_CLIPS.run);
    await this.ready;
    if (token !== this.demeanorToken || !idle) return null;
    // A Locomotion starts its idle at once: while a clip plays (an emote), swap when it ends.
    const clips = { idle, walk, run };
    if (this.override) this.pendingLocomotion = clips;
    else { this.locomotion = new Locomotion(this.player, clips); this.locomotion.setSpeed(this.speed); }
    return { idle: idle.name, walk: walk?.name ?? '' };
  }

  setTransform(t: CharacterTransform): void {
    if (t.position) this.position = [...t.position];
    if (t.yaw !== undefined) this.yaw = t.yaw;
    if (t.scale !== undefined) this.scale = t.scale;
  }

  /** Movement speed in units/s; selects idle (< 20), walk or run (>= 380) and scales the cycle rate. */
  setSpeed(unitsPerSecond: number): void {
    this.speed = unitsPerSecond;
    if (!this.override) this.locomotion?.setSpeed(unitsPerSecond);
  }

  get locomotionState(): string { return this.override ? `clip ${this.override.name}` : this.locomotion?.state ?? 'loading'; }

  /**
   * Play any clip by name (resolved through the model's animation groups). Non-looping clips return to locomotion
   * when they end. Resolves to false if the model has no such clip.
   */
  async play(name: string, o: PlayOptions = {}): Promise<boolean> {
    const clip = await this.model.loadClip(name);
    if (!clip) return false;
    this.playClip(clip, o);
    return true;
  }

  playClip(clip: Clip, o: PlayOptions = {}): void {
    const loop = o.loop ?? false;
    this.override = clip;
    this.player.play(clip, {
      ...o, loop, restart: o.restart ?? true,
      onEnd: () => { o.onEnd?.(); if (this.override === clip) this.stopClip(); },
    });
  }

  /** Leave a one-shot or looping override and go back to idle/walk/run. */
  stopClip(): void {
    this.override = undefined;
    if (this.pendingLocomotion) { this.locomotion = new Locomotion(this.player, this.pendingLocomotion); this.pendingLocomotion = undefined; }
    this.locomotion?.setSpeed(this.speed);
  }

  update(dt: number): void { this.player.update(dt); }

  /** Model-to-world matrix (column-major). */
  matrix(out: Mat4 = new Float32Array(16)): Mat4 {
    const y = this.standOnGround ? this.model.groundOffset * this.scale : 0;
    fromRotTrans(yawQuat(this.yaw), [this.position[0], this.position[1] + y, this.position[2]], out);
    if (this.scale !== 1) for (let i = 0; i < 12; i++) if (i % 4 !== 3) out[i] *= this.scale;
    return out;
  }
}
