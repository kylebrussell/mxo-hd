/**
 * A scripted Gamepad API shim: a virtual standard-mapping pad that tests and the `?e2e=pad` run drive instead of a
 * physical controller. `install()` replaces navigator.getGamepads (the original is kept for `uninstall()`) and fires
 * `gamepadconnected`. The InputManager reads it exactly as it reads a real pad, so everything after
 * navigator.getGamepads() is the code a real controller goes through.
 *
 *   const pad = new VirtualGamepad();  pad.install();
 *   pad.stick('left', 0, -1);  await pad.tap('A');  pad.hold('RT'); await pad.tap('X'); pad.release('RT');
 */
import { PAD_BUTTONS, type PadButton } from './bindings';

interface MutableButton { pressed: boolean; touched: boolean; value: number }

export class VirtualGamepad {
  readonly id = 'mxo-web virtual gamepad (scripted shim, standard mapping)';
  readonly index = 0;
  readonly mapping = 'standard';
  connected = true;
  timestamp = 0;
  readonly buttons: MutableButton[] = PAD_BUTTONS.map(() => ({ pressed: false, touched: false, value: 0 }));
  readonly axes = [0, 0, 0, 0];
  private original?: () => (Gamepad | null)[];

  /** Snapshot as the Gamepad API returns it. */
  snapshot(): Gamepad {
    return { id: this.id, index: this.index, mapping: this.mapping, connected: this.connected, timestamp: this.timestamp,
      buttons: this.buttons.map((b) => ({ ...b })), axes: [...this.axes], vibrationActuator: null, hapticActuators: [] } as unknown as Gamepad;
  }

  install(nav: Navigator = navigator, win: Window | undefined = typeof window !== 'undefined' ? window : undefined): this {
    this.original = nav.getGamepads?.bind(nav);
    Object.defineProperty(nav, 'getGamepads', { configurable: true, value: () => [this.connected ? this.snapshot() : null, null, null, null] });
    try { win?.dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: this.snapshot() })); } catch { /* old browsers */ }
    return this;
  }

  uninstall(nav: Navigator = navigator): void {
    if (this.original) Object.defineProperty(nav, 'getGamepads', { configurable: true, value: this.original });
    else delete (nav as any).getGamepads;
  }

  private touch() { this.timestamp = typeof performance !== 'undefined' ? performance.now() : this.timestamp + 1; }

  hold(b: PadButton, value = 1): void {
    const i = PAD_BUTTONS.indexOf(b);
    if (i < 0) throw new Error(`no pad button ${b}`);
    this.buttons[i] = { pressed: value > 0.5 || ((b === 'LT' || b === 'RT') && value > 0), touched: value > 0, value };
    this.touch();
  }
  release(b: PadButton): void { this.hold(b, 0); }

  /** Press and release, holding for `ms` (long enough for a frame poll to see both edges). */
  async tap(b: PadButton, ms = 120): Promise<void> {
    this.hold(b);
    await new Promise((r) => setTimeout(r, ms));
    this.release(b);
    await new Promise((r) => setTimeout(r, ms));
  }

  stick(which: 'left' | 'right', x: number, y: number): void {
    const o = which === 'left' ? 0 : 2;
    this.axes[o] = Math.max(-1, Math.min(1, x)); this.axes[o + 1] = Math.max(-1, Math.min(1, y));
    this.touch();
  }

  reset(): void { for (const b of PAD_BUTTONS) this.release(b); this.stick('left', 0, 0); this.stick('right', 0, 0); }
}
