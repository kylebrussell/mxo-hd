/**
 * [world8 movement] Jump, Hyper Jump and Run Lock as the client's own input actions, wired to the movement controller
 * (src/input/movement.ts) and the play page through a small host, so play.ts only forwards server records and asks
 * for the speed and the flight position.
 */
import type { InputManager } from './manager';
import { HYPER_AIMED_PEAK, HYPER_JUMP_COST, MovementController, navLanding, type JumpKind, type JumpRecord, type NavLike, type NavPoint, type V3 } from './movement';

export interface MovementHost {
  input: InputManager;
  send(rec: Uint8Array): void;
  log(s: string): void;
  notify?(s: string): void;
  hyperJumpLoaded?(): boolean;
  nav: NavLike;
  serverRegion(hit: unknown): number;
  /** The server position of our feet (floor + 95), null outside the world. */
  feet(): V3 | null;
  inWorld(): boolean;
  /** The camera's horizontal forward (x, z), unit length. */
  forward(): [number, number];
  flyMode(): boolean;
  inFight(): boolean;
  /** [parity] #37: false while our character is dead (src/game/dead-gate.ts); a jump is refused, nothing sent. */
  canMove?(): boolean;
  /** The walking direction the input asks for now (x, z; zero when standing) and whether run is held. */
  moveInput(): { dx: number; dz: number; run: boolean };
  /** Our current Inner Strength, when the HUD knows it. */
  innerStrength?(): number | null;
  /** Our own character's clip names and a way to play one (third person). */
  selfClips?(): string[] | null;
  playSelf?(name: string, loop?: boolean): void;
  stopSelf?(): void;
}

/** First clip whose name matches one of the patterns, in pattern order. */
export function pickClip(clips: readonly string[], patterns: RegExp[]): string | null {
  for (const p of patterns) { const c = clips.find((n) => p.test(n)); if (c) return c; }
  return null;
}
export const JUMP_CLIPS = { jump: [/^Stand_JumpF$/i, /^Stand_Jump$/i, /^Stand_Jump/i, /^Jump$/i, /jump/i], hyper: [/hyper.?jump/i, /super.?jump/i, /^Stand_JumpF$/i, /jump/i] };

export function mountMovement(h: MovementHost) {
  const m = new MovementController({
    send: (r) => h.send(r), log: (message) => {
      h.log(message);
      if (message === 'hyper jump: the server did not accept it') h.notify?.('Hyper Jump was not accepted. Check your loadout and try again.');
    },
    canHyperJump: () => {
      if (h.inFight()) return 'You cannot Hyper-Jump in combat.';
      if (h.hyperJumpLoaded?.() === false) return 'Load Hyper Jump in Abilities first.';
      const is = h.innerStrength?.();
      if (is != null && is < HYPER_JUMP_COST) return `Hyper Jump needs ${HYPER_JUMP_COST} Inner Strength.`;
      return true;
    },
  });
  const landing = navLanding(h.nav, h.serverRegion);
  const attempt = (kind: JumpKind): JumpRecord | string => {
    const f = h.feet();
    if (!f || !h.inWorld()) return 'not walking in the world';
    if (h.flyMode()) return 'Switch off flight mode before jumping.';
    if (h.inFight()) return 'You cannot jump in combat.';
    if (h.canMove && !h.canMove()) return 'dead';
    const mv = h.moveInput();
    let { dx, dz } = mv;
    if (kind === 'hyper' && Math.hypot(dx, dz) < 1e-3) [dx, dz] = h.forward(); // the stock CTRL+Space: a forward jump
    const moving = Math.hypot(dx, dz) < 1e-3 ? 0 : m.running(mv.run) ? 1 : 0.5;
    const r = m.jump(kind, f, [dx, dz], moving, landing);
    if (typeof r !== 'string') {
      const clips = h.selfClips?.();
      const clip = clips && pickClip(clips, JUMP_CLIPS[kind]);
      if (clip && kind === 'jump') h.playSelf?.(clip);
    }
    return r;
  };
  const start = (kind: JumpKind) => {
    const result = attempt(kind);
    if (typeof result === 'string') {
      h.log(`${kind === 'hyper' ? 'hyper jump' : 'jump'}: ${result}`);
      if (kind === 'hyper' && h.inWorld()) h.notify?.(result === 'dead' ? 'You cannot jump while dead.' : result);
    }
    return result;
  };
  const offs = [
    h.input.register('move.jump', () => { start('jump'); }),
    h.input.register('move.hyperJump', () => { start('hyper'); }),
    h.input.register('move.runLock', () => { m.toggleRunLock(); }),
  ];
  const startAimed = (dest: V3, navPt: NavPoint, peak = HYPER_AIMED_PEAK): JumpRecord | string => {
    const f = h.feet();
    if (!f || !h.inWorld() || h.flyMode()) return 'not walking in the world';
    if (h.inFight()) return 'interlocked';
    if (h.canMove && !h.canMove()) return 'dead';
    const r = m.jumpTo('hyper', f, dest, navPt, peak);
    if (typeof r === 'string') h.log(`hyper jump (aimed): ${r}`);
    return r;
  };
  let wasFlying = false;
  return {
    controller: m,
    jump: start,
    jumpTo: startAimed,
    /** How far a walk (peak 60: the walking step-up) or a jump of `peak` gets along (dx, dz) from here, over the nav. */
    probe(dx: number, dz: number, reach: number, peak = 60): number {
      const f = h.feet();
      if (!f) return 0;
      const l = landing.landing(f, [f[0] + dx * reach, f[1], f[2] + dz * reach], peak);
      return l ? Math.hypot(l.pos[0] - f[0], l.pos[2] - f[2]) : 0;
    },
    /** One frame: the flight position (null when walking) and whether this frame landed. */
    step(): { pos: V3 | null; landed: boolean } {
      const s = m.step();
      if (m.flying && !wasFlying && m.flight?.kind === 'hyper') {
        const clips = h.selfClips?.();
        const clip = clips && pickClip(clips, JUMP_CLIPS.hyper);
        if (clip) h.playSelf?.(clip);
      }
      wasFlying = m.flying;
      if (s.landed) h.stopSelf?.();
      return s;
    },
    dispose() { offs.forEach((f) => f()); },
  };
}
