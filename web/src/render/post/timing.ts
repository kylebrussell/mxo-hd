/**
 * Per-pass GPU timings with timestamp queries (when the adapter has 'timestamp-query'), else nothing: callers fall
 * back to CPU frame intervals. One readback in flight at a time; frames encoded while it is busy go untimed.
 *
 *   const t = timer.frame();             // undefined while the readback is busy or there are no timestamps
 *   pass = enc.beginRenderPass({ ..., timestampWrites: t?.pass('scene') });
 *   t?.resolve(enc); queue.submit(...); t?.collect();
 *   timer.last  -> { total: ms, passes: { scene: ms, taa: ms, ... } }
 */
export interface GpuTimes { total: number; passes: Record<string, number> }

export class GpuTimer {
  private set?: GPUQuerySet;
  private resolveBuf?: GPUBuffer;
  private readBuf?: GPUBuffer;
  private busy = false;
  private labels: string[] = [];
  readonly capacity = 32;
  /** Latest completed measurement. */
  last: GpuTimes | null = null;
  /** Smoothed total (ms). */
  smoothed: number | null = null;

  constructor(private device: GPUDevice) {
    if (!device.features.has('timestamp-query')) return;
    this.set = device.createQuerySet({ type: 'timestamp', count: this.capacity * 2 });
    this.resolveBuf = device.createBuffer({ size: this.capacity * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    this.readBuf = device.createBuffer({ size: this.capacity * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  }

  get available(): boolean { return !!this.set; }

  /** Start timing a frame, or undefined if timestamps are unavailable or the last readback is still pending. */
  frame(): TimedFrame | undefined {
    if (!this.set || this.busy) return undefined;
    this.labels = [];
    return new TimedFrame(this, this.set, this.labels);
  }

  /** @internal */
  finish(enc: GPUCommandEncoder): void {
    const n = this.labels.length;
    if (!n || !this.set) return;
    enc.resolveQuerySet(this.set, 0, n * 2, this.resolveBuf!, 0);
    enc.copyBufferToBuffer(this.resolveBuf!, 0, this.readBuf!, 0, n * 16);
  }

  /** @internal after submit */
  read(): void {
    const n = this.labels.length;
    if (!n || !this.readBuf) return;
    const labels = [...this.labels];
    this.busy = true;
    this.readBuf.mapAsync(GPUMapMode.READ, 0, n * 16).then(() => {
      const t = new BigInt64Array(this.readBuf!.getMappedRange(0, n * 16));
      const passes: Record<string, number> = {};
      let first = t[0], lastT = t[1], ok = true;
      for (let i = 0; i < n; i++) {
        const a = t[i * 2], b = t[i * 2 + 1];
        if (b < a || b === 0n) { ok = false; break; }
        passes[labels[i]] = (passes[labels[i]] ?? 0) + Number(b - a) / 1e6;
        if (a < first) first = a;
        if (b > lastT) lastT = b;
      }
      const total = Number(lastT - first) / 1e6;
      if (ok && total > 0 && total < 1000) {
        this.last = { total, passes };
        this.smoothed = this.smoothed == null ? total : this.smoothed + (total - this.smoothed) * 0.1;
      }
      this.readBuf!.unmap();
      this.busy = false;
    }).catch(() => { this.busy = false; });
  }
}

export class TimedFrame {
  constructor(private timer: GpuTimer, private set: GPUQuerySet, private labels: string[]) {}
  /** timestampWrites for one pass (undefined once the query set is full). */
  pass(label: string): GPURenderPassTimestampWrites | undefined {
    const i = this.labels.length;
    if (i >= this.timer.capacity) return undefined;
    this.labels.push(label);
    return { querySet: this.set, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 };
  }
  resolve(enc: GPUCommandEncoder): void { this.timer.finish(enc); }
  collect(): void { this.timer.read(); }
}
