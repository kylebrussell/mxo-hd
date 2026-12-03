/** PARITY-GAPS #37: no movement input while dead (src/game/dead-gate.ts, the jump gate in src/input/world-moves.ts). */
import { describe, expect, it } from 'vitest';
import { canMoveSelf } from '../src/game/dead-gate';
import { mountMovement, type MovementHost } from '../src/input/world-moves';
import type { V3 } from '../src/input/movement';

describe('dead gate (client.dll 0x62224ab7)', () => {
  it('lets a living character move and stops a dead one', () => {
    expect(canMoveSelf({ isDead: false })).toBe(true);
    expect(canMoveSelf({})).toBe(true);
    expect(canMoveSelf(null)).toBe(true);
    expect(canMoveSelf({ isDead: true })).toBe(false);
  });

  it('refuses a jump and a hyper jump while dead and sends nothing', () => {
    let dead = true;
    const sent: Uint8Array[] = [];
    const handlers = new Map<string, () => void>();
    const nav = {
      current: null as unknown, vy: 0,
      move(_from: V3, to: V3) { return { pos: [to[0], 95, to[2]] as V3, hit: { sector: { info: { index: 9 } }, polygon: 1 } }; },
      locate() { return { sector: { info: { index: 9 } }, polygon: 1 }; },
    };
    const host: MovementHost = {
      input: { register: (a: string, f: () => void) => { handlers.set(a, f); return () => handlers.delete(a); } } as unknown as MovementHost['input'],
      send: (r) => sent.push(r), log: () => {}, nav, serverRegion: () => 4,
      feet: () => [0, 95, 0], inWorld: () => true, forward: () => [0, 1], flyMode: () => false, inFight: () => false,
      canMove: () => !dead,
      moveInput: () => ({ dx: 0, dz: 1, run: true }),
    };
    const moves = mountMovement(host);
    expect(moves.jump('jump')).toBe('dead');
    expect(moves.jump('hyper')).toBe('dead');
    handlers.get('move.jump')!();
    expect(sent).toHaveLength(0);
    expect(moves.controller.busy).toBe(false);
    dead = false;
    expect(typeof moves.jump('jump')).not.toBe('string');
    expect(sent.length).toBeGreaterThan(0);
    moves.dispose();
  });
});
