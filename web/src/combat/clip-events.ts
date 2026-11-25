/**
 * `.ana` event times for the choreography's exact hit times (choreography.hitTiming): `MoveSource.prepare` loads the
 * events of the animation ids an exchange uses, `clipEvents` answers from the cache. Clip names come from
 * animations.tbl and resolve through the "shared" (default) group, the same .ana every humanoid body falls back to;
 * per-body overrides in other groups are retimed copies of the same moves (docs/COMBAT.md, "Hit times").
 */
import type { AnimTable } from '../formats/animtbl';
import { resolveClip } from '../formats/animtbl';
import { parseAna } from '../formats/ana';
import type { ClipEvent, MoveSource } from './types';

export interface AnaReader { has(rid: number): boolean; read(rid: number): Promise<Uint8Array> }

export class ClipEventCache {
  private cache = new Map<number, ClipEvent[] | null>();
  private pending = new Map<number, Promise<void>>();
  readonly stats = { loaded: 0, missing: 0, failed: 0 };

  constructor(private store: AnaReader, private table: AnimTable, private groups: number[] = []) {}

  /** Events of an animation id's clip, if loaded (null if it has no .ana). */
  events(animId: number): ClipEvent[] | undefined {
    const e = this.cache.get(animId);
    return e === null ? [] : e;
  }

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
        this.stats.loaded++;
      } catch { this.stats.failed++; this.cache.set(id, null); }
    })().finally(() => this.pending.delete(id));
    this.pending.set(id, p);
    return p;
  }
}

/** A MoveSource that also answers `.ana` events (exact hit times). */
export function withClipEvents<T extends MoveSource>(moves: T, cache: ClipEventCache): T {
  return { ...moves, clipEvents: (id: number) => cache.events(id), prepare: (ids: number[]) => cache.load(ids) };
}
