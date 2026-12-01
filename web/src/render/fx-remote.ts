/**
 * docs/RENDER-WORKER.md, step 3c: combat FX when the render worker draws. `FxRemote` is what combat and items hold
 * instead of `FxRenderer`. It forwards play, stop and preload in call order, and once a frame (its `update`, which
 * combat calls just before the frame) the current position of every anchored effect: anchors are page functions
 * (a fighter's interlock spot, a character's position), evaluated where they live. The worker's `FxRenderer` plays
 * the effects (`applyFxOps`) and reports, with every 8th frame, its numbers, the effects that finished (their anchors
 * are dropped here) and the effect ids that failed to load.
 */
import type { FxApi } from './fx';

type V3 = [number, number, number];

export type FxOp =
  | { o: 'play'; h: number; id: number; position?: V3; yaw?: number; anchored: boolean; at?: V3 }
  | { o: 'stop'; h: number }
  | { o: 'preload'; id: number }
  /** [handle, x, y, z] per anchored effect: where its owner is this frame. */
  | { o: 'anchors'; list: number[] };

export interface FxReport { stats: FxApi['stats']; done: number[]; failed: number[] }

export class FxRemote implements FxApi {
  readonly stats = { active: 0, sprites: 0, particles: 0, textures: 0, drawn: 0, failures: 0, framesDrawn: 0 };
  private next = 0;
  private anchors = new Map<number, () => V3 | undefined>();
  private live = new Set<number>();
  private failed = new Set<number>();
  private ops: FxOp[] = [];
  private flushQueued = false;

  constructor(private send: (ops: FxOp[]) => void) {}

  /** A page-side handle; undefined for an effect the worker already found it can't load (as FxRenderer answers). */
  play(fxId: number, at: { position?: V3; anchor?: () => V3 | undefined; yaw?: number }): number | undefined {
    if (this.failed.has(fxId)) return undefined;
    const h = ++this.next;
    this.live.add(h);
    if (at.anchor) this.anchors.set(h, at.anchor);
    const now = at.anchor?.();
    this.queue({ o: 'play', h, id: fxId, position: at.position, yaw: at.yaw, anchored: !!at.anchor, ...(now ? { at: [now[0], now[1], now[2]] as V3 } : {}) });
    return h;
  }

  stop(handle: number): void {
    if (!this.live.delete(handle)) return;
    this.anchors.delete(handle);
    this.queue({ o: 'stop', h: handle });
  }

  preload(fxId: number): void { this.queue({ o: 'preload', id: fxId }); }

  /** Once a frame, before it is sent: the anchored effects' positions now. */
  update(_dt: number): void {
    if (this.anchors.size) {
      const list: number[] = [];
      for (const [h, f] of this.anchors) { const p = f(); if (p) list.push(h, p[0], p[1], p[2]); }
      if (list.length) this.ops.push({ o: 'anchors', list });
    }
    this.flush();
  }

  /** Stops every effect this remote started (the worker's FX layer stays for the next one). */
  dispose(): void {
    for (const h of [...this.live]) this.stop(h);
    this.flush();
  }

  /** @internal the worker's report */
  report(r: FxReport): void {
    Object.assign(this.stats, r.stats);
    for (const h of r.done) { this.live.delete(h); this.anchors.delete(h); }
    for (const id of r.failed) this.failed.add(id);
  }

  /** Anchored effects whose owner is followed now (checks). */
  get anchored(): number { return this.anchors.size; }

  private queue(op: FxOp): void {
    this.ops.push(op);
    if (!this.flushQueued) { this.flushQueued = true; queueMicrotask(() => this.flush()); }
  }

  private flush(): void {
    this.flushQueued = false;
    if (!this.ops.length) return;
    const ops = this.ops;
    this.ops = [];
    this.send(ops);
  }
}

/** What applyFxOps needs of the worker's FxRenderer, and the page handles it is playing. */
export interface FxTarget {
  fx: Pick<FxApi, 'play' | 'stop' | 'preload'> & { alive(handle: number): boolean };
  /** page handle -> the worker's handle and its owner's last position */
  playing: Map<number, { wh: number | undefined; pos: V3 | undefined; id: number }>;
  /** Whether an effect id failed to load (FxLibrary.failures). */
  failedId(id: number): boolean;
}

/** In the render worker: a batch onto its FxRenderer, in order. */
export function applyFxOps(t: FxTarget, ops: FxOp[]): void {
  for (const op of ops) {
    switch (op.o) {
      case 'play': {
        const e: { wh: number | undefined; pos: V3 | undefined; id: number } = { wh: undefined, pos: op.at, id: op.id };
        e.wh = t.fx.play(op.id, { position: op.position, yaw: op.yaw, anchor: op.anchored ? () => e.pos : undefined });
        t.playing.set(op.h, e);
        break;
      }
      case 'stop': { const e = t.playing.get(op.h); if (e?.wh !== undefined) t.fx.stop(e.wh); t.playing.delete(op.h); break; }
      case 'preload': t.fx.preload(op.id); break;
      case 'anchors': {
        const l = op.list;
        for (let i = 0; i + 4 <= l.length; i += 4) { const e = t.playing.get(l[i]); if (e) e.pos = [l[i + 1], l[i + 2], l[i + 3]]; }
        break;
      }
    }
  }
}

/** In the render worker: the effects that finished since the last report (and the ids that failed), forgotten here. */
export function fxDone(t: FxTarget): { done: number[]; failed: number[] } {
  const done: number[] = [], failed = new Set<number>();
  for (const [h, e] of t.playing) {
    if (e.wh !== undefined && t.fx.alive(e.wh)) continue;
    if (e.wh === undefined && t.failedId(e.id)) failed.add(e.id);
    done.push(h);
    t.playing.delete(h);
  }
  return { done, failed: [...failed] };
}
