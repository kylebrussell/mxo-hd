/**
 * View helpers: Hor+ field of view and device-pixel-exact canvas sizing.
 */

/** The aspect the original client's FOV is defined at (it shipped for 4:3 displays). */
export const REFERENCE_ASPECT = 4 / 3;

/**
 * Hor+ vertical field of view. The vertical FOV is fixed at `refFovY` for any aspect at least as wide as
 * `refAspect` (widescreen and ultrawide see more to the sides, never less above and below). Narrower windows
 * (portrait, split screen) keep the reference *horizontal* FOV instead, so they never crop the sides.
 */
export function horPlusFovY(refFovY: number, aspect: number, refAspect = REFERENCE_ASPECT): number {
  if (!(aspect > 0)) return refFovY;
  if (aspect >= refAspect) return refFovY;
  return 2 * Math.atan(Math.tan(refFovY / 2) * (refAspect / aspect));
}

/** Horizontal FOV for a vertical FOV and aspect. */
export function horizontalFov(fovY: number, aspect: number): number {
  return 2 * Math.atan(Math.tan(fovY / 2) * aspect);
}

/** Size of a scaled render target: at least 1 pixel, even dimensions are not required. */
export function scaledSize(width: number, height: number, scale: number, maxDim = 8192): [number, number] {
  const s = Math.max(0.01, scale);
  let w = Math.max(1, Math.round(width * s)), h = Math.max(1, Math.round(height * s));
  const over = Math.max(w / maxDim, h / maxDim);
  if (over > 1) { w = Math.max(1, Math.floor(w / over)); h = Math.max(1, Math.floor(h / over)); }
  return [w, h];
}

/**
 * Output size for a canvas of `w` x `h` device pixels: within the GPU's texture limit, and with `maxPixels` > 0 scaled
 * down (same aspect) to at most that many pixels (docs/PERF.md "High resolution").
 */
export function capSize(w: number, h: number, maxDim = 8192, maxPixels = 0): [number, number] {
  w = Math.max(1, w); h = Math.max(1, h);
  const over = Math.max(w / maxDim, h / maxDim);
  if (over > 1) { w = Math.floor(w / over); h = Math.floor(h / over); }
  if (maxPixels > 0 && w * h > maxPixels) {
    const k = Math.sqrt(maxPixels / (w * h));
    w = Math.max(1, Math.floor(w * k)); h = Math.max(1, Math.floor(h * k));
  }
  return [w, h];
}

/**
 * Keeps a canvas's backing store at exactly its displayed size in device pixels. Uses ResizeObserver's
 * device-pixel-content-box where available (exact at fractional DPRs such as 1.25 or 1.5, no blur, no per-frame
 * reallocation from rounding), else rounds clientWidth * devicePixelRatio. `maxDim` caps very large outputs
 * (the GPU texture limit). Call `apply()` once per frame before rendering: it returns true when the size changed.
 */
export class CanvasSizer {
  private want: [number, number] = [0, 0];
  private ro?: ResizeObserver;
  /** CSS size the last measurement was for: ResizeObserver only reports during rendering steps, which hidden or
   * throttled pages skip, so apply() re-measures when this changes. */
  private css: [number, number] = [0, 0];
  /**
   * Resolution cap (settings.maxPixels): at most this many output pixels, same aspect; 0 = none. The canvas's CSS size
   * doesn't change, so the browser scales the smaller backing store up to the screen.
   */
  maxPixels = 0;
  constructor(readonly canvas: HTMLCanvasElement, private maxDim = 8192) {
    this.measureFallback();
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver((entries) => {
        const e = entries[entries.length - 1];
        const dp = (e as ResizeObserverEntry & { devicePixelContentBoxSize?: ReadonlyArray<ResizeObserverSize> }).devicePixelContentBoxSize;
        if (dp && dp[0]) { this.want = [dp[0].inlineSize, dp[0].blockSize]; this.css = [canvas.clientWidth, canvas.clientHeight]; }
        else this.measureFallback();
      });
      try { this.ro.observe(canvas, { box: 'device-pixel-content-box' as ResizeObserverBoxOptions }); }
      catch { this.ro.observe(canvas); }
    }
    // DPR changes (moving the window between monitors, browser zoom) do not always resize the element.
    const watchDpr = () => {
      const mq = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      mq.addEventListener('change', () => { this.measureFallback(); watchDpr(); }, { once: true });
    };
    if (typeof matchMedia !== 'undefined') watchDpr();
  }
  private measureFallback(): void {
    const r = this.canvas.getBoundingClientRect();
    this.want = [Math.round(r.width * devicePixelRatio), Math.round(r.height * devicePixelRatio)];
    this.css = [this.canvas.clientWidth, this.canvas.clientHeight];
  }
  /** Output size in device pixels. */
  get size(): [number, number] { return capSize(this.want[0], this.want[1], this.maxDim, this.maxPixels); }
  private applied = 0;
  /**
   * The output size, re-measured as apply() would, without writing the canvas (docs/RENDER-WORKER.md: a canvas whose
   * control went to a worker can't be resized from the page; the size goes to the worker instead).
   */
  peek(): [number, number] {
    // docs/PERF.md: with the observer running, the clientWidth check (a forced layout when the page changed) runs every
    // 30th frame only; it is the fallback for pages the observer skipped (hidden, throttled).
    if ((!this.ro || ++this.applied % 30 === 0) && (this.canvas.clientWidth !== this.css[0] || this.canvas.clientHeight !== this.css[1])) this.measureFallback();
    return this.size;
  }
  apply(): boolean {
    const [w, h] = this.peek();
    if (this.canvas.width === w && this.canvas.height === h) return false;
    this.canvas.width = w; this.canvas.height = h;
    return true;
  }
  dispose(): void { this.ro?.disconnect(); }
}

/** What FrameHost needs from a sizer: the resolution cap, and apply() once per frame (true when the size changed). */
export interface OutputSizer { maxPixels: number; apply(): boolean }

/**
 * docs/RENDER-WORKER.md: the sizer of an OffscreenCanvas in the render worker. The page measures (CanvasSizer.peek,
 * cap applied there) and sends the size; apply() writes it to the canvas.
 */
export class FixedSizer implements OutputSizer {
  maxPixels = 0;
  private want: [number, number];
  constructor(readonly canvas: OffscreenCanvas, w = canvas.width, h = canvas.height) { this.want = [Math.max(1, w), Math.max(1, h)]; }
  setSize(w: number, h: number): void { this.want = [Math.max(1, Math.round(w)), Math.max(1, Math.round(h))]; }
  apply(): boolean {
    const [w, h] = this.want;
    if (this.canvas.width === w && this.canvas.height === h) return false;
    this.canvas.width = w; this.canvas.height = h;
    return true;
  }
}
