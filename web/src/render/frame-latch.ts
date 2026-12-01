/**
 * docs/RENDER-WORKER.md "Late latch": the render worker's frame start with 'raf' pacing. Each vblank (`vblank()`):
 * draw now if the page's camera for it has arrived (`hasFresh()`), else wait up to `latchMs` for it and draw when it
 * comes (`camera()`) or when the wait runs out (with the camera of the previous vblank). A wait still running at the
 * next vblank is that vblank's frame too (never two draws for one).
 */
export interface FrameLatchHost {
  /** A camera newer than the one last drawn is there. */
  hasFresh(): boolean;
  draw(): void;
  setTimer(f: () => void, ms: number): unknown;
  clearTimer(t: unknown): void;
}

export class FrameLatch {
  /** frames drawn; vblanks that waited; waits ended by the fresh camera (the rest ran out). */
  readonly stats = { frames: 0, waited: 0, caught: 0 };
  private timer: unknown = null;

  constructor(private host: FrameLatchHost, public latchMs = 4) {}

  /** The display's vblank (the worker's requestAnimationFrame). */
  vblank(): void {
    if (this.timer !== null) return;
    if (!this.host.hasFresh() && this.latchMs > 0) {
      this.stats.waited++;
      this.timer = this.host.setTimer(() => { this.timer = null; this.fire(); }, this.latchMs);
      return;
    }
    this.fire();
  }

  /** A camera arrived from the page: if the latch is waiting for one, draw now. */
  camera(): void {
    if (this.timer === null) return;
    this.host.clearTimer(this.timer);
    this.timer = null;
    this.stats.caught++;
    this.fire();
  }

  private fire(): void {
    this.stats.frames++;
    this.host.draw();
  }
}
