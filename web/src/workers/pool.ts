/**
 * A pool of asset workers with a priority queue. Lower priority numbers run first; queued jobs can be re-prioritised
 * or cancelled (a sector the camera has left), running jobs run to completion. `LocalExecutor` runs the same
 * handler on the calling thread (tests, Node tools, browsers without module workers).
 */
import type { InstallFS } from '../vfs';
import type { MxoWasm } from '../wasm';
import { createHandler, Handler } from './handler';
import type { FromWorker, InitOptions, Job, JobResult } from './protocol';

export interface Executor {
  /** Queue a job. `key` identifies it for re-prioritising / cancelling; reusing a queued key replaces that job. */
  submit(key: string, job: Job, priority: number): Promise<JobResult>;
  reprioritise(key: string, priority: number): void;
  cancel(key: string): boolean;
  readonly queued: number;
  readonly running: number;
  readonly size: number;
  /** Priorities below this are urgent: nothing else starts while one is queued or running (QueueExecutor). */
  urgentBelow: number;
  /** While set (not Infinity), jobs at or above this priority don't start at all: they wait in the queue (QueueExecutor). */
  holdAbove: number;
  /** Reject every queued job (running ones finish): a world leaving a shared pool. */
  cancelQueued(): void;
  dispose(): void;
}

interface Pending { key: string; job: Job; priority: number; resolve: (r: JobResult) => void; reject: (e: Error) => void; seq: number }

export class CancelledError extends Error { constructor() { super('cancelled'); } }

abstract class QueueExecutor implements Executor {
  protected queue = new Map<string, Pending>();
  protected seq = 0;
  running = 0;
  /**
   * docs/PERF.md: jobs with a priority below this are urgent (the sectors and textures the player waits for). While one
   * is queued or running no other job starts, so they don't share the disk and the 6 dev-route connections with far
   * work. Infinity (the default) turns it off.
   */
  urgentBelow = Infinity;
  private urgentRunning = 0;
  private hold = Infinity;
  /**
   * docs/PERF.md "Laptop load": while the near ring loads, the far sectors, silhouettes and the rest wait, even in the
   * gaps between the ring's jobs (a bundle's textures are asked for only once it arrives): over a network they shared
   * the link with the ring and pushed control back. Setting it back to Infinity starts what waited.
   */
  get holdAbove(): number { return this.hold; }
  set holdAbove(v: number) { this.hold = v; this.pump(); }
  abstract readonly size: number;
  protected abstract slotsFree(): boolean;
  protected abstract start(p: Pending): void;

  get queued(): number { return this.queue.size; }

  submit(key: string, job: Job, priority: number): Promise<JobResult> {
    const prev = this.queue.get(key);
    if (prev) { this.queue.delete(key); prev.reject(new CancelledError()); }
    return new Promise((resolve, reject) => {
      this.queue.set(key, { key, job, priority, resolve, reject, seq: this.seq++ });
      this.pump();
    });
  }

  reprioritise(key: string, priority: number): void { const p = this.queue.get(key); if (p) p.priority = priority; }

  cancel(key: string): boolean {
    const p = this.queue.get(key);
    if (!p) return false;
    this.queue.delete(key);
    p.reject(new CancelledError());
    return true;
  }

  protected pump(): void {
    while (this.queue.size && this.slotsFree()) {
      let best: Pending | undefined;
      for (const p of this.queue.values()) if (!best || p.priority < best.priority || (p.priority === best.priority && p.seq < best.seq)) best = p;
      if (best!.priority >= this.hold) return;
      const urgent = best!.priority < this.urgentBelow;
      if (!urgent && this.urgentRunning > 0) return;
      this.queue.delete(best!.key);
      if (urgent) {
        this.urgentRunning++;
        const done = () => { this.urgentRunning--; };
        const { resolve, reject } = best!;
        best!.resolve = (r) => { done(); resolve(r); };
        best!.reject = (e) => { done(); reject(e); };
      }
      this.start(best!);
    }
  }

  cancelQueued(): void {
    for (const p of this.queue.values()) p.reject(new CancelledError());
    this.queue.clear();
  }

  dispose(): void { this.cancelQueued(); }
}

/** Runs jobs in module workers (src/workers/asset-worker.ts), `perWorker` jobs at a time on each. */
export class WorkerPool extends QueueExecutor {
  private workers: { w: Worker; busy: number }[] = [];
  private inflight = new Map<number, { p: Pending; slot: { w: Worker; busy: number } }>();
  private nextId = 1;

  private constructor(private perWorker: number) { super(); }

  static async create(init: InitOptions, count: number, perWorker = 4): Promise<WorkerPool> {
    const pool = new WorkerPool(perWorker);
    const ready: Promise<void>[] = [];
    for (let i = 0; i < count; i++) {
      const w = new Worker(new URL('./asset-worker.ts', import.meta.url), { type: 'module', name: 'mxo-assets' });
      const slot = { w, busy: 0 };
      pool.workers.push(slot);
      w.onmessage = (e: MessageEvent<FromWorker>) => pool.onMessage(e.data);
      w.onerror = (e) => console.error('[mxo worker]', e.message);
      const id = pool.nextId++;
      ready.push(new Promise((resolve, reject) => {
        pool.inflight.set(id, {
          slot, p: { key: `init${i}`, job: null as unknown as Job, priority: 0, seq: 0,
            resolve: () => resolve(), reject },
        });
        w.postMessage({ id, init });
      }));
    }
    await Promise.all(ready);
    return pool;
  }

  get size(): number { return this.workers.length; }

  protected slotsFree(): boolean { return this.workers.some((s) => s.busy < this.perWorker); }

  protected start(p: Pending): void {
    let slot = this.workers[0];
    for (const s of this.workers) if (s.busy < slot.busy) slot = s;
    slot.busy++; this.running++;
    const id = this.nextId++;
    this.inflight.set(id, { p, slot });
    slot.w.postMessage({ id, job: p.job });
  }

  private onMessage(m: FromWorker) {
    const f = this.inflight.get(m.id);
    if (!f) return;
    this.inflight.delete(m.id);
    if (f.p.job) { f.slot.busy--; this.running--; }
    if (m.ok) f.p.resolve(m.result as JobResult);
    else f.p.reject(new Error(m.error));
    this.pump();
  }

  dispose(): void {
    super.dispose();
    for (const s of this.workers) s.w.terminate();
    this.workers = [];
  }
}

/** Same jobs on the calling thread, `concurrency` at a time (async I/O still overlaps). */
export class LocalExecutor extends QueueExecutor {
  private constructor(private h: Handler, private concurrency: number) { super(); }
  static async create(fs: InstallFS, supportsBC: boolean, wasm: MxoWasm | null, concurrency = 2): Promise<LocalExecutor> {
    return new LocalExecutor(await createHandler({ fs, supportsBC, wasm }), concurrency);
  }
  get size(): number { return 1; }
  protected slotsFree(): boolean { return this.running < this.concurrency; }
  protected start(p: Pending): void {
    this.running++;
    this.h.run(p.job).then((r) => p.resolve(r.result), (e) => p.reject(e)).finally(() => { this.running--; this.pump(); });
  }
}
