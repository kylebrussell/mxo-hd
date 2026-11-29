/**
 * Dynamic resolution: picks a render scale that holds a frame-time target (pure logic, unit-tested).
 *
 * Feed it one frame time per frame. With GPU timestamps the measurement is the GPU work of the frame, so headroom
 * is visible directly and the controller scales up as soon as there is room. With CPU frame intervals only (no
 * timestamp-query), a vsync-locked frame looks exactly on target and hides headroom; the controller then probes one
 * step up now and then, and backs off for longer each time a probe misses.
 *
 * GPU cost is roughly proportional to pixel count = scale^2, so a step down jumps straight to
 * sqrt(target / measured) of the current scale. Scales are quantised to `step` so targets are not reallocated for
 * tiny changes, and there is a cooldown after every change.
 */
export interface DynResOptions {
  /** Target frame time in ms (1000 / fps). */
  targetMs: number;
  min: number;
  max: number;
  /** Quantisation step of the scale. */
  step?: number;
  /** Is the measurement GPU time (true) or the CPU frame interval (false)? */
  gpuTimed?: boolean;
  /** Fraction of the budget that GPU time must stay under to step up. */
  headroom?: number;
}

export class DynamicResolution {
  scale: number;
  private ema = 0;
  private n = 0;
  private cooldown = 0;
  private probeWait = 120;
  private backoff = 120;
  private probing = false;
  private o: Required<DynResOptions>;

  constructor(o: DynResOptions) {
    this.o = { step: 0.05, gpuTimed: false, headroom: 0.8, ...o };
    this.scale = this.o.max;
  }

  configure(o: Partial<DynResOptions>): void {
    Object.assign(this.o, o);
    this.scale = this.clamp(this.scale);
  }
  get options(): Readonly<Required<DynResOptions>> { return this.o; }

  reset(scale = this.o.max): void {
    this.scale = this.clamp(scale); this.ema = 0; this.n = 0; this.cooldown = 10; this.probing = false;
  }

  private clamp(s: number): number {
    const { min, max, step } = this.o;
    const q = Math.round(s / step) * step;
    return Math.min(max, Math.max(min, +q.toFixed(4)));
  }

  /** Feed one frame's time (ms); returns the scale for the next frame. */
  update(frameMs: number): number {
    if (!(frameMs > 0) || !isFinite(frameMs)) return this.scale;
    const { targetMs, step, gpuTimed, headroom, min, max } = this.o;
    // Spikes (a hitch, a tab switch) count less than sustained load.
    const sample = Math.min(frameMs, targetMs * 3);
    this.ema = this.n === 0 ? sample : this.ema + (sample - this.ema) * 0.12;
    this.n++;
    if (this.cooldown > 0) { this.cooldown--; return this.scale; }
    if (this.n < 8) return this.scale;
    const over = this.ema > targetMs * (gpuTimed ? 0.95 : 1.08);
    if (over && this.scale > min) {
      // GPU time scales with pixels: jump to the predicted scale. A vsync-quantised CPU interval does not, so
      // it only ever says "over": step down one notch at a time.
      const ideal = gpuTimed ? this.scale * Math.sqrt((targetMs * 0.9) / this.ema) : this.scale - step;
      const next = this.clamp(Math.min(this.scale - step, Math.floor(ideal / step + 1e-6) * step));
      if (next < this.scale) {
        const prev = this.scale;
        this.scale = next; this.cooldown = 20;
        if (this.probing) { this.backoff = Math.min(1800, this.backoff * 2); this.probing = false; }
        this.probeWait = this.backoff;
        // Expect the cheaper frame right away rather than waiting for the average to decay.
        this.ema = gpuTimed ? this.ema * (next * next) / (prev * prev) : targetMs;
      }
      return this.scale;
    }
    if (this.scale >= max) { this.probing = false; return this.scale; }
    if (gpuTimed) {
      // Predicted cost one step up must stay within the headroom.
      const up = this.clamp(this.scale + step);
      const predicted = this.ema * (up * up) / (this.scale * this.scale);
      if (predicted < targetMs * headroom) { this.scale = up; this.cooldown = 30; }
      return this.scale;
    }
    // CPU intervals: probe upwards occasionally.
    if (!over) {
      if (this.probing) { this.probing = false; this.backoff = 120; }
      if (--this.probeWait <= 0) {
        this.scale = this.clamp(this.scale + step); this.cooldown = 45; this.probing = true; this.probeWait = this.backoff;
      }
    }
    return this.scale;
  }
}
