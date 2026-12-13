/**
 * The input action layer: keyboard, mouse, gamepad and touch all resolve to named actions (./actions.ts) through the
 * player's bindings (./bindings.ts). Modules register handlers for actions instead of reading keys:
 *
 *   const input = new InputManager(bindings, { canvas });
 *   input.register('use', () => useDoor());
 *   input.held('move.run');  input.move();  input.takeLook(dt);  input.poll(dt);   // once a frame
 *
 * Keyboard events are read on window in the capture phase. Typing in an input, select, textarea or contenteditable,
 * or in a panel marked `data-mxo-keys="ui"`, never reaches the game. Keys the HUD (src/ui) listens for itself are
 * stopped here (`claim`) and reach it again only through the actions bound to them, so remapping works without
 * changing the HUD.
 */
import { ACTIONS, ACTION_BY_ID, type ActionDef } from './actions';
import { BindingStore, bareName, isModifierCode, keyName } from './bindings';
import { padDirection, padEdges, padLook, padMove, readPad, type PadSnapshot } from './gamepad';
import type { PadButton } from './bindings';

export type InputSource = 'key' | 'mouse' | 'pad' | 'touch' | 'script';
export interface ActionEvent {
  action: string;
  source: InputSource;
  binding: string;
  /** Client coordinates for mouse bindings. */
  x?: number; y?: number;
  native?: Event;
}
export type ActionHandler = (e: ActionEvent) => void;
interface Handlers { down?: ActionHandler; up?: ActionHandler }

/** A source of analog movement / look (touch sticks); values in −1..1, look in radians this frame. */
export interface AnalogSource {
  move?(): { strafe: number; forward: number; run: boolean } | null;
  look?(dt: number): { yaw: number; pitch: number } | null;
}

/** Something that takes gamepad input while it is active (the HUD focus ring). */
export interface MenuSink {
  readonly active: boolean;
  navigate(dir: 'up' | 'down' | 'left' | 'right'): void;
  activate(): void;
  close(): void;
}

export interface InputManagerOptions {
  /** Where mouse bindings are read (the 3D view). */
  canvas?: HTMLElement;
  target?: Window;
  /** Gamepad snapshot source (navigator.getGamepads by default; a shim in tests). */
  gamepads?: () => ArrayLike<Gamepad | null>;
  /** A mouse click on the canvas captures the pointer for mouse look (not for touch). */
  pointerLock?: boolean;
}

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el || typeof el.matches !== 'function') return false;
  return el.matches('input, select, textarea, [contenteditable=""], [contenteditable="true"]') || !!el.closest?.('[data-mxo-keys="ui"]');
};

export class InputManager {
  readonly store: BindingStore;
  /** Mode for context-bound actions (fly-only keys). */
  mode: 'fly' | null = null;
  /** Menu navigation target for gamepad input (focus ring). */
  menu: MenuSink | null = null;
  readonly analog = new Set<AnalogSource>();
  /** Last gamepad seen (id), for the settings window. */
  padId: string | null = null;
  /** Counts per source, for checks. */
  readonly stats = { key: 0, mouse: 0, pad: 0, touch: 0, script: 0, claimed: 0 };

  private handlers = new Map<string, Set<Handlers>>();
  /** Held bindings per action (e.g. KeyW and ArrowUp both hold move.forward). */
  private holding = new Map<string, Set<string>>();
  /** Which actions a held binding started (so the release goes to the same ones even if the mode changed). */
  private started = new Map<string, string[]>();
  private claimed = new Set<string>();
  private mouseDX = 0; private mouseDY = 0;
  private pad: PadSnapshot | null = null;
  private padHeld = new Set<PadButton>();
  /** While binding: a button went down since the trigger did (so the trigger was a chord modifier). */
  private padChord = false;
  private menuDir: string | null = null; private menuRepeatAt = 0;
  private capture: ((binding: string, e?: Event) => boolean) | null = null;
  private synthetic = new WeakSet<Event>();
  private offs: (() => void)[] = [];
  private win: Window;

  constructor(store: BindingStore, private o: InputManagerOptions = {}) {
    this.store = store;
    this.win = o.target ?? window;
    const on = <K extends keyof WindowEventMap>(t: EventTarget, type: K | string, f: (e: any) => void, opts?: AddEventListenerOptions | boolean) => {
      t.addEventListener(type, f, opts); this.offs.push(() => t.removeEventListener(type, f, opts));
    };
    on(this.win, 'keydown', (e: KeyboardEvent) => this.onKey(e, true), true);
    on(this.win, 'keyup', (e: KeyboardEvent) => this.onKey(e, false), true);
    on(this.win, 'blur', () => this.releaseAll());
    const doc = this.win.document;
    if (doc) {
      on(doc, 'visibilitychange', () => { if (doc.hidden) this.releaseAll(); });
      on(doc, 'pointerlockchange', () => {
        if (this.o.canvas && doc.pointerLockElement !== this.o.canvas) this.releaseAll();
      });
    }
    on(this.win, 'mousemove', (e: MouseEvent) => {
      if (o.canvas && document.pointerLockElement === o.canvas) { this.mouseDX += e.movementX; this.mouseDY += e.movementY; }
    });
    if (o.canvas) {
      on(o.canvas, 'mousedown', (e: MouseEvent) => this.onMouse(`Mouse${e.button}`, true, e));
      on(this.win, 'mouseup', (e: MouseEvent) => this.onMouse(`Mouse${e.button}`, false, e));
      on(o.canvas, 'dblclick', (e: MouseEvent) => { this.onMouse(`DblMouse${e.button}`, true, e); this.onMouse(`DblMouse${e.button}`, false, e); });
      if (o.pointerLock) on(o.canvas, 'click', (e: PointerEvent) => {
        if (e.pointerType !== 'touch' && document.pointerLockElement !== o.canvas) (o.canvas as HTMLCanvasElement).requestPointerLock?.();
      });
      on(o.canvas, 'wheel', (e: WheelEvent) => { const b = e.deltaY < 0 ? 'WheelUp' : 'WheelDown'; this.onMouse(b, true, e); this.onMouse(b, false, e); }, { passive: true });
    }
  }

  // ---------------------------------------------------------------- registration
  /** Handle an action; `f` runs on press (or pass {down, up}). Returns a remover. */
  register(action: string, f: ActionHandler | Handlers): () => void {
    if (!ACTION_BY_ID.has(action)) throw new Error(`unknown input action ${action}`);
    const h: Handlers = typeof f === 'function' ? { down: f } : f;
    let s = this.handlers.get(action);
    if (!s) this.handlers.set(action, (s = new Set()));
    s.add(h);
    return () => { s!.delete(h); };
  }

  /**
   * Keys another module reads itself (the HUD's Enter, Tab, digits …): stop them reaching it directly. Pair with an
   * action handler that re-sends the key (`replay`) so the module sees it only when the player's binding says so.
   */
  claim(codes: Iterable<string>): void { for (const c of codes) this.claimed.add(c); }

  /** Re-sends a key to listeners that read keys themselves, marked so this manager ignores it. */
  replay(code: string, target: EventTarget = this.win): void {
    const e = new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true });
    this.synthetic.add(e);
    target.dispatchEvent(e);
  }

  /** Is any binding of this action held? */
  held(action: string): boolean { return (this.holding.get(action)?.size ?? 0) > 0; }

  /** Fire an action as if bound input happened (touch buttons, scripts). */
  trigger(action: string, source: InputSource = 'script', down = true): void {
    const b = `${source}:${action}`;
    if (down) { this.press(b, [action], source); if (ACTION_BY_ID.get(action)?.kind === 'press') this.release(b, source); }
    else this.release(b, source);
  }

  /** The next binding the player presses goes to `f` instead of the game (the key-binding window). */
  captureNext(f: ((binding: string, e?: Event) => boolean) | null): void { this.capture = f; }

  // ---------------------------------------------------------------- per-frame reads
  /** Movement intent: strafe/forward in −1..1 (keys give ±1), vertical for fly, run, and the analog tilt (1 for keys). */
  move(): { strafe: number; forward: number; up: number; run: boolean; tilt: number } {
    if (this.editingHud()) return { strafe: 0, forward: 0, up: 0, run: false, tilt: 0 };
    const h = (a: string) => (this.held(a) ? 1 : 0);
    let strafe = h('move.right') - h('move.left'), forward = h('move.forward') - h('move.back');
    let run = this.held('move.run'), tilt = 1;
    const keyed = strafe !== 0 || forward !== 0;
    if (!keyed) {
      const srcs: { strafe: number; forward: number; run: boolean; tilt?: number }[] = [];
      if (this.pad) { const m = padMove(this.pad, this.store.settings); if (m.tilt > 0) srcs.push(m); }
      for (const a of this.analog) { const m = a.move?.(); if (m && (m.strafe || m.forward)) srcs.push(m); }
      if (srcs.length) {
        const m = srcs[0];
        strafe = m.strafe; forward = m.forward; run = run || m.run;
        tilt = Math.min(1, Math.hypot(strafe, forward));
      }
    }
    return { strafe, forward, up: h('fly.up') - h('fly.down'), run, tilt };
  }

  /** Camera turn since the last call: mouse look (pointer locked), keyboard turn keys, right stick, touch drag. */
  takeLook(dt: number): { yaw: number; pitch: number } {
    if (this.editingHud()) { this.mouseDX = this.mouseDY = 0; return { yaw: 0, pitch: 0 }; }
    const s = this.store.settings;
    let yaw = this.mouseDX * s.mouseSensitivity;
    let pitch = -this.mouseDY * s.mouseSensitivity * (s.invertMouseY ? -1 : 1);
    this.mouseDX = 0; this.mouseDY = 0;
    yaw += ((this.held('turn.right') ? 1 : 0) - (this.held('turn.left') ? 1 : 0)) * s.turnSpeed * dt;
    if (this.pad && !this.menu?.active) { const l = padLook(this.pad, dt, s); yaw += l.yaw; pitch += l.pitch; }
    for (const a of this.analog) { const l = a.look?.(dt); if (l) { yaw += l.yaw; pitch += l.pitch; } }
    return { yaw, pitch };
  }

  /** Reads the gamepad (call once a frame). */
  poll(now = performance.now()): void {
    let gp: Gamepad | null = null;
    try {
      const list = this.o.gamepads?.() ?? (typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : []);
      for (let i = 0; i < list.length; i++) { const g = list[i]; if (g && g.connected !== false) { gp = g; break; } }
    } catch { gp = null; }
    if (!gp) {
      if (this.pad) { for (const b of this.padHeld) this.release(`Pad:${b}`, 'pad'); this.pad = null; this.padHeld = new Set(); }
      return;
    }
    const snap = readPad(gp, this.store.settings.triggerThreshold);
    this.padId = snap.id;
    const edges = padEdges(this.padHeld, snap.held);
    this.pad = snap; this.padHeld = snap.held;
    if (this.capture) {
      // Binding a pad button: a trigger alone binds on release (it may be the start of a chord).
      for (const e of edges) {
        const trig = e.button === 'LT' || e.button === 'RT';
        if (e.down && !trig) { this.padChord = true; if (this.capture(e.names[0])) return; }
        else if (e.down && trig) this.padChord = false;
        else if (!e.down && trig && !this.padChord) { if (this.capture(`Pad:${e.button}`)) return; }
      }
      return;
    }
    if (this.menu?.active) {
      for (const e of edges) {
        if (!e.down) { this.release(`Pad:${e.button}`, 'pad'); continue; }
        if (e.button === 'A') this.menu.activate();
        else if (e.button === 'B' || this.store.actionsFor(`Pad:${e.button}`).some((a) => a.id === 'ui.menu')) this.menu.close();
      }
      // Navigation repeats while held: first step at once, then every 180 ms after a 350 ms pause.
      const dir = padDirection(snap);
      if (dir !== this.menuDir) { this.menuDir = dir; if (dir) { this.menu.navigate(dir); this.menuRepeatAt = now + 350; } }
      else if (dir && now >= this.menuRepeatAt) { this.menu.navigate(dir); this.menuRepeatAt = now + 180; }
      return;
    }
    this.menuDir = null;
    for (const e of edges) {
      if (e.down) {
        const name = e.names.find((n) => this.resolve(n).length) ?? e.names[e.names.length - 1];
        // The physical button carries the hold, whichever chord it resolved to.
        this.started.set(`Pad:${e.button}`, this.resolve(name).map((a) => a.id));
        this.press(`Pad:${e.button}`, this.started.get(`Pad:${e.button}`)!, 'pad', { binding: name });
      } else this.release(`Pad:${e.button}`, 'pad');
    }
  }

  /** Gamepad state for the settings window and checks. */
  get padState(): PadSnapshot | null { return this.pad; }

  releaseAll(): void {
    this.mouseDX = 0; this.mouseDY = 0;
    for (const b of [...this.started.keys()]) this.release(b, 'script');
  }

  dispose(): void { this.releaseAll(); for (const f of this.offs) f(); this.offs = []; this.handlers.clear(); }

  // ---------------------------------------------------------------- resolution
  /** The actions a binding means now: context-bound ones (fly) win in their mode; others otherwise. */
  resolve(binding: string): ActionDef[] {
    const all = this.store.actionsFor(binding);
    if (this.editingHud()) return all.filter((a) => a.id === 'ui.hudEdit' || a.id === 'ui.menu');
    const inMode = all.filter((a) => a.context && a.context === this.mode);
    return inMode.length ? inMode : all.filter((a) => !a.context);
  }
  private editingHud() { return this.win.document?.body?.classList.contains('hud-layout-open') ?? false; }

  private onKey(e: KeyboardEvent, down: boolean) {
    if (this.synthetic.has(e)) return;
    if (down && this.capture && !e.repeat) {
      if (isModifierCode(e.code)) return; // wait for the key it modifies; a bare SHIFT binds on keyup below
      if (this.capture(keyName(e), e)) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    if (!down && this.capture && isModifierCode(e.code)) {
      if (this.capture(e.code, e)) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    const typing = isTyping(e.target);
    if (typing) { if (!down) this.releaseCode(e.code); return; }
    if (this.editingHud() && e.code !== 'F7' && this.resolve(keyName(e)).length === 0) {
      if (!down) this.releaseCode(e.code);
      return;
    }
    if (this.claimed.has(e.code)) { e.stopImmediatePropagation(); this.stats.claimed++; }
    if (!down) { this.releaseCode(e.code); return; }
    const full = keyName(e);
    // Most specific first: Shift+Tab, then Tab (modifiers that aren't part of any binding are ignored).
    let name = full, acts = this.resolve(full);
    if (!acts.length && full !== e.code) { name = e.code; acts = this.resolve(e.code); }
    if (!acts.length) return;
    if (e.code === 'Tab' || e.code === 'Enter' || e.code === 'F7' || e.code === 'F9' || e.code === 'F10' || e.code === 'Space') e.preventDefault();
    if (e.repeat) {
      for (const a of acts) if (a.kind === 'press' && a.repeat) this.fire(a.id, 'down', { action: a.id, source: 'key', binding: name, native: e });
      return;
    }
    this.started.set(e.code, acts.map((a) => a.id));
    this.press(e.code, acts.map((a) => a.id), 'key', { binding: name, native: e });
  }

  private releaseCode(code: string) { if (this.started.has(code)) this.release(code, 'key'); }

  private onMouse(binding: string, down: boolean, e: MouseEvent) {
    if (down && this.capture) {
      if (this.capture(binding, e)) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    if (!down) { if (this.started.has(binding)) this.release(binding, 'mouse', e); return; }
    const acts = this.resolve(binding);
    if (!acts.length) return;
    this.started.set(binding, acts.map((a) => a.id));
    this.press(binding, acts.map((a) => a.id), 'mouse', { binding, x: e.clientX, y: e.clientY, native: e });
  }

  private press(held: string, actions: string[], source: InputSource, extra: Partial<ActionEvent> = {}) {
    this.stats[source]++;
    if (!this.started.has(held)) this.started.set(held, actions);
    for (const id of actions) {
      let s = this.holding.get(id);
      if (!s) this.holding.set(id, (s = new Set()));
      s.add(held);
      this.fire(id, 'down', { action: id, source, binding: extra.binding ?? bareName(held), ...extra });
    }
  }

  private release(held: string, source: InputSource, native?: Event) {
    const acts = this.started.get(held);
    this.started.delete(held);
    if (!acts) return;
    for (const id of acts) {
      const s = this.holding.get(id);
      if (s?.delete(held) && s.size === 0) this.fire(id, 'up', { action: id, source, binding: held, native });
    }
  }

  private fire(id: string, phase: 'down' | 'up', e: ActionEvent) {
    const hs = this.handlers.get(id);
    if (!hs) return;
    for (const h of [...hs]) {
      try { h[phase]?.(e); } catch (err) { console.error(`[input] ${id} ${phase}:`, err); }
    }
  }
}

/** Every action with at least one binding, for the help line. */
export function boundSummary(store: BindingStore, ids: string[]): string {
  return ids.map((id) => {
    const a = ACTION_BY_ID.get(id);
    const k = store.keysOf(id)[0];
    return a && k ? `${k.replace(/^Key|^Digit/, '')} ${a.label.toLowerCase()}` : '';
  }).filter(Boolean).join(', ');
}

export { ACTIONS };
