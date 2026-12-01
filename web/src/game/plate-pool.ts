/**
 * docs/PERF.md "HUD round 3": the frame's nameplates without allocating per frame. One map, cleared each frame, and one
 * Plate object per id (its `pos` array included), reused while the id is drawn and dropped the first frame it isn't.
 */
import type { Plate } from './nameplates';

export class PlatePool {
  /** This frame's plates (the same Map every frame: read it before the next `begin`). */
  readonly plates = new Map<number, Plate>();
  private pool = new Map<number, Plate>();

  /** Starts a frame: no plates. */
  begin() { this.plates.clear(); }

  /** The id's plate for this frame (the one it had last frame, if any), with its optional fields cleared. */
  take(id: number): Plate {
    let p = this.pool.get(id);
    if (!p) { p = { text: '', kind: '', pos: [0, 0, 0] }; this.pool.set(id, p); }
    p.relation = undefined; p.levelDifference = undefined; p.health = undefined; p.maxHealth = undefined; p.occluded = undefined;
    this.plates.set(id, p);
    return p;
  }

  /** Ends a frame: forgets the plates of ids not taken in it. */
  end() {
    if (this.pool.size === this.plates.size) return;
    for (const id of this.pool.keys()) if (!this.plates.has(id)) this.pool.delete(id);
  }
}
