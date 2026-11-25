/**
 * `.ana` event times for the choreography's exact hit times (choreography.hitTiming): `MoveSource.prepare` loads the
 * events of the animation ids an exchange uses, `clipEvents` answers from the cache. Clip names come from
 * animations.tbl and resolve through the "shared" (default) group, the same .ana every humanoid body falls back to;
 * per-body overrides in other groups are retimed copies of the same moves (docs/COMBAT.md, "Hit times").
 */
import type { AnimTable } from '../formats/animtbl';
import { resolveClip } from '../formats/animtbl';
import { parseAna } from '../formats/ana';
import type { ClipEvent, ClipRoot, MoveSource } from './types';
import type { Ana } from '../formats/ana';

export interface AnaReader { has(rid: number): boolean; read(rid: number): Promise<Uint8Array> }

export class ClipEventCache {
  private cache = new Map<number, ClipEvent[] | null>();
  private roots = new Map<number, ClipRoot>();
  private pending = new Map<number, Promise<void>>();
  readonly stats = { loaded: 0, missing: 0, failed: 0 };

  constructor(private store: AnaReader, private table: AnimTable, private groups: number[] = []) {}

  /** Events of an animation id's clip, if loaded (null if it has no .ana). */
  events(animId: number): ClipEvent[] | undefined {
    const e = this.cache.get(animId);
    return e === null ? [] : e;
  }

  /** The clip's root motion, if loaded (see rootMotion). */
  root(animId: number): ClipRoot | undefined { return this.roots.get(animId); }

  load(animIds: number[]): Promise<void> {
    return Promise.all(animIds.map((id) => this.one(id))).then(() => {});
  }

  private one(id: number): Promise<void> {
    if (this.cache.has(id)) return Promise.resolve();
    let p = this.pending.get(id);
    if (p) return p;
    p = (async () => {
      const name = this.table.names.get(id);
      const rid = name !== undefined ? resolveClip(this.table, name, this.groups) : undefined;
      if (rid === undefined || !this.store.has(rid)) { this.stats.missing++; this.cache.set(id, null); return; }
      try {
        const ana = parseAna(await this.store.read(rid));
        this.cache.set(id, ana.events.map((e) => ({ time: e.time, text: e.text })));
        const r = rootMotion(ana);
        if (r) this.roots.set(id, r);
        this.stats.loaded++;
      } catch { this.stats.failed++; this.cache.set(id, null); }
    })().finally(() => this.pending.delete(id));
    this.pending.set(id, p);
    return p;
  }
}

/**
 * The root track's displacement, first key to last: the track named `null` / `_null` (the root of every interlock
 * clip in the install, tools/probe-openers.ts), else the first. Its length is the track's last key time, the span
 * character/animation.ts bindClip removes the travel over (so a placement moved linearly over it restores the travel).
 */
export function rootMotion(ana: Ana): ClipRoot | undefined {
  const t = ana.tracks.find((x) => /^_?null$/i.test(x.name)) ?? ana.tracks[0];
  if (!t) return undefined;
  const n = t.pos.length / 3;
  if (n < 2) return { motion: [0, 0, 0], duration: ana.duration };
  const k = (n - 1) * 3;
  return { motion: [t.pos[k] - t.pos[0], t.pos[k + 1] - t.pos[1], t.pos[k + 2] - t.pos[2]], duration: Math.max(t.posTimes[n - 1], 1e-3) };
}

/** A MoveSource that also answers `.ana` events (exact hit times) and root motion (travel openers). */
export function withClipEvents<T extends MoveSource>(moves: T, cache: ClipEventCache): T {
  return { ...moves, clipEvents: (id: number) => cache.events(id), prepare: (ids: number[]) => cache.load(ids), clipRoot: (id: number) => cache.root(id) };
}
