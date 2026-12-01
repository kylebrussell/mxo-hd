import { describe, expect, it } from 'vitest';
import { PlatePool } from '../src/game/plate-pool';

// docs/PERF.md "HUD round 3": the frame's nameplates without a Map, Plate or position array per frame.
describe('plate pool', () => {
  it('reuses the map and each id\'s plate frame to frame, clearing the optional fields', () => {
    const pool = new PlatePool();
    pool.begin();
    const a = pool.take(7);
    Object.assign(a, { text: 'Agent Lee', kind: 'npc', relation: 'hostile', health: 300, maxHealth: 420, occluded: true });
    a.pos[0] = 1; a.pos[1] = 2; a.pos[2] = 3;
    pool.end();
    const map = pool.plates;
    expect(map.get(7)).toBe(a);

    pool.begin();
    expect(pool.plates).toBe(map);
    expect(pool.plates.size).toBe(0);
    const b = pool.take(7);
    expect(b).toBe(a);
    expect(b.pos).toBe(a.pos);
    expect([b.relation, b.health, b.maxHealth, b.occluded, b.levelDifference]).toEqual([undefined, undefined, undefined, undefined, undefined]);
    pool.end();
  });

  it('drops the plates of ids not drawn this frame', () => {
    const pool = new PlatePool();
    pool.begin(); const a = pool.take(1); pool.take(2); pool.end();
    pool.begin(); pool.take(2); pool.end();
    expect([...pool.plates.keys()]).toEqual([2]);
    pool.begin(); const again = pool.take(1); pool.end();
    expect(again).not.toBe(a);
  });
});
