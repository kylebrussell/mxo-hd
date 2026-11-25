/**
 * Binding names, display names and the per-browser binding store (localStorage `mxo.input.v1`).
 *
 * A binding is a string:
 *  - keyboard: a KeyboardEvent.code, optionally after modifiers in the order Ctrl+Alt+Shift+Meta (`Shift+Tab`);
 *  - mouse: `Mouse0`..`Mouse4` (button), `DblMouse0` (double click), `WheelUp`, `WheelDown`;
 *  - gamepad (standard mapping): `Pad:A` … `Pad:Home`, or a chord with a held trigger, `Pad:RT+A`.
 * Display names follow the original's ID_KEY_* strings (Mouse1 is the left button, SHIFT, CTRL, PgUp …).
 * Only differences from the chosen preset are saved, so actions added later get their defaults.
 */
import { ACTIONS, ACTION_BY_ID, PAD_DEFAULTS, PRESETS, type ActionDef, type KeyPair, type PresetName } from './actions';

export const INPUT_STORAGE_KEY = 'mxo.input.v1';

/** Standard-mapping button names, by index (https://w3c.github.io/gamepad/#remapping). */
export const PAD_BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'LS', 'RS', 'Up', 'Down', 'Left', 'Right', 'Home'] as const;
export type PadButton = (typeof PAD_BUTTONS)[number];
export const PAD_MODIFIERS: PadButton[] = ['LT', 'RT'];

export interface InputSettings {
  /** Mouse look, radians per pixel of movement (the web client's 0.0025 since Stage 2). */
  mouseSensitivity: number;
  /** The original's "Invert Mouse Y Axis". */
  invertMouseY: boolean;
  /** Radial dead zone of both sticks (0..0.6). */
  stickDeadZone: number;
  /** Gamepad look speed at full tilt, radians per second. */
  padLookSpeed: number;
  /** Look response curve exponent (1 = linear, 2 = fine aim near the centre). */
  padLookCurve: number;
  invertPadY: boolean;
  /** A trigger counts as held past this value (0.05..0.95). */
  triggerThreshold: number;
  /** Left stick past this tilt runs (1.01 = never: use the run button). */
  runTilt: number;
  /** Keyboard turn speed (Turn Left/Right), radians per second. */
  turnSpeed: number;
  /** Touch controls: auto (coarse pointer), on or off. */
  touch: 'auto' | 'on' | 'off';
}

export const DEFAULT_INPUT_SETTINGS: InputSettings = {
  mouseSensitivity: 0.0025, invertMouseY: false, stickDeadZone: 0.15, padLookSpeed: 2.6, padLookCurve: 1.6,
  invertPadY: false, triggerThreshold: 0.35, runTilt: 0.9, turnSpeed: Math.PI, touch: 'auto',
};

const RANGES: Partial<Record<keyof InputSettings, [number, number]>> = {
  mouseSensitivity: [0.0002, 0.02], stickDeadZone: [0, 0.6], padLookSpeed: [0.3, 10], padLookCurve: [1, 3],
  triggerThreshold: [0.05, 0.95], runTilt: [0.3, 1.01], turnSpeed: [0.5, 10],
};

export function sanitizeSettings(o: unknown): InputSettings {
  const s: InputSettings = { ...DEFAULT_INPUT_SETTINGS };
  if (!o || typeof o !== 'object') return s;
  const r = o as Record<string, unknown>;
  for (const k of Object.keys(s) as (keyof InputSettings)[]) {
    const v = r[k], d = DEFAULT_INPUT_SETTINGS[k];
    if (typeof d === 'number' && typeof v === 'number' && Number.isFinite(v)) {
      const [lo, hi] = RANGES[k] ?? [-Infinity, Infinity];
      (s as any)[k] = Math.min(hi, Math.max(lo, v));
    } else if (typeof d === 'boolean' && typeof v === 'boolean') (s as any)[k] = v;
    else if (k === 'touch' && (v === 'auto' || v === 'on' || v === 'off')) s.touch = v;
  }
  return s;
}

// ---------------------------------------------------------------- names
const MODS = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;
const MODIFIER_CODES = new Set(['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']);
export const isModifierCode = (code: string) => MODIFIER_CODES.has(code);

/** The binding name of a key event: modifiers held (other than the key itself), then the code. */
export function keyName(e: { code: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean }): string {
  if (isModifierCode(e.code)) return e.code;
  const held = { Ctrl: e.ctrlKey, Alt: e.altKey, Shift: e.shiftKey, Meta: e.metaKey };
  return [...MODS.filter((m) => held[m]), e.code].join('+');
}

/** The binding without its modifiers (`Shift+Tab` → `Tab`). */
export const bareName = (b: string) => (b.startsWith('Pad:') ? b : b.split('+').pop()!);

const KEY_LABELS: Record<string, string> = {
  ShiftLeft: 'SHIFT', ShiftRight: 'Right SHIFT', ControlLeft: 'CTRL', ControlRight: 'Right CTRL', AltLeft: 'ALT', AltRight: 'Right ALT',
  MetaLeft: "Left Window's", MetaRight: "Right Window's", ContextMenu: 'App', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left',
  ArrowRight: 'Right', PageUp: 'PgUp', PageDown: 'PgDn', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End',
  NumLock: 'NumLock', Pause: 'Pause', Space: 'Space', Enter: 'Enter', NumpadEnter: 'Num Enter', Escape: 'Esc', Tab: 'Tab',
  Backspace: 'Backspace', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', CapsLock: 'CapsLock',
  Mouse0: 'Mouse1', Mouse1: 'Mouse3', Mouse2: 'Mouse2', Mouse3: 'Mouse4', Mouse4: 'Mouse5', DblMouse0: 'Double Mouse1',
  DblMouse2: 'Double Mouse2', WheelUp: 'Wheel Up', WheelDown: 'Wheel Down',
};
const MOD_LABELS: Record<string, string> = { Ctrl: 'CTRL', Alt: 'ALT', Shift: 'SHIFT', Meta: 'WIN' };

/** What the key-binding window shows for a binding. */
export function displayName(b: string | null | undefined): string {
  if (!b) return '';
  if (b.startsWith('Pad:')) return b.slice(4).replace('+', ' + ');
  const parts = b.split('+');
  const code = parts.pop()!;
  let k = KEY_LABELS[code];
  if (!k) {
    const m = /^(?:Key|Digit)(.)$/.exec(code) ?? /^Numpad(\d)$/.exec(code);
    k = m ? (code.startsWith('Numpad') ? 'Num ' + m[1] : m[1]) : code.replace(/^Numpad/, 'Num ');
  }
  return [...parts.map((p) => MOD_LABELS[p] ?? p), k].join(' + ');
}

// ---------------------------------------------------------------- store
export interface ActionBinding { keys: KeyPair; pad: string | null }
interface Saved { v: 1; preset: PresetName; keys?: Record<string, KeyPair>; pad?: Record<string, string | null>; settings?: Partial<InputSettings> }

export interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem?(k: string): void }
function storage(): StorageLike | undefined {
  try { return typeof localStorage !== 'undefined' ? localStorage : undefined; } catch { return undefined; }
}

export interface Conflict { action: ActionDef; column: 0 | 1 | 'pad' }

const validBinding = (b: unknown): b is string | null => b === null || (typeof b === 'string' && b.length > 0 && b.length < 40);

export class BindingStore {
  preset: PresetName = 'fps';
  settings: InputSettings = { ...DEFAULT_INPUT_SETTINGS };
  private keys = new Map<string, KeyPair>();
  private pad = new Map<string, string | null>();
  private listeners = new Set<() => void>();

  constructor(private store: StorageLike | undefined = storage()) {
    let saved: Saved | null = null;
    try { saved = JSON.parse(this.store?.getItem(INPUT_STORAGE_KEY) ?? 'null'); } catch { saved = null; }
    if (saved && saved.v === 1) {
      if (saved.preset in PRESETS) this.preset = saved.preset;
      for (const [id, pair] of Object.entries(saved.keys ?? {})) {
        if (ACTION_BY_ID.has(id) && Array.isArray(pair) && pair.length === 2 && validBinding(pair[0]) && validBinding(pair[1])) this.keys.set(id, [pair[0], pair[1]]);
      }
      for (const [id, b] of Object.entries(saved.pad ?? {})) if (ACTION_BY_ID.has(id) && validBinding(b)) this.pad.set(id, b);
      this.settings = sanitizeSettings(saved.settings);
    }
  }

  /** Current keyboard/mouse pair of an action. */
  keysOf(id: string): KeyPair {
    return this.keys.get(id) ?? PRESETS[this.preset][id] ?? [null, null];
  }
  padOf(id: string): string | null {
    return this.pad.has(id) ? this.pad.get(id)! : PAD_DEFAULTS[id] ?? null;
  }
  get(id: string): ActionBinding { return { keys: this.keysOf(id), pad: this.padOf(id) }; }

  /** Every action bound to this binding (any column). */
  actionsFor(binding: string): ActionDef[] {
    const out: ActionDef[] = [];
    for (const a of ACTIONS) {
      const k = this.keysOf(a.id);
      if (k[0] === binding || k[1] === binding || this.padOf(a.id) === binding) out.push(a);
    }
    return out;
  }

  /**
   * Who else holds `binding` if `action` takes it: the same binding on another action in an overlapping context
   * (fly-only actions don't conflict with walking ones).
   */
  conflicts(action: string, binding: string): Conflict[] {
    const me = ACTION_BY_ID.get(action);
    const out: Conflict[] = [];
    for (const a of ACTIONS) {
      if (a.id === action) continue;
      if (me && me.context !== a.context && (me.context || a.context)) continue;
      const k = this.keysOf(a.id);
      if (k[0] === binding) out.push({ action: a, column: 0 });
      if (k[1] === binding) out.push({ action: a, column: 1 });
      if (this.padOf(a.id) === binding) out.push({ action: a, column: 'pad' });
    }
    return out;
  }

  /** Binds `binding` (null clears) in a column; with `release`, conflicting bindings are cleared first. */
  bind(action: string, column: 0 | 1 | 'pad', binding: string | null, release = true): Conflict[] {
    const conflicts = binding ? this.conflicts(action, binding) : [];
    if (release) for (const c of conflicts) this.setColumn(c.action.id, c.column, null);
    this.setColumn(action, column, binding);
    this.changed();
    return conflicts;
  }

  private setColumn(action: string, column: 0 | 1 | 'pad', binding: string | null) {
    if (column === 'pad') { this.pad.set(action, binding); return; }
    const k: KeyPair = [...this.keysOf(action)];
    k[column] = binding;
    this.keys.set(action, k);
  }

  usePreset(p: PresetName): void { this.preset = p; this.keys.clear(); this.changed(); }

  /** Back to the preset's defaults: one group (the original resets a page at a time) or everything. */
  reset(group?: string): void {
    for (const a of ACTIONS) if (!group || a.group === group) { this.keys.delete(a.id); this.pad.delete(a.id); }
    if (!group) this.settings = { ...DEFAULT_INPUT_SETTINGS };
    this.changed();
  }

  setSettings(patch: Partial<InputSettings>): void { this.settings = sanitizeSettings({ ...this.settings, ...patch }); this.changed(); }

  subscribe(f: () => void): () => void { this.listeners.add(f); return () => this.listeners.delete(f); }

  /** The saved form: only differences from the preset. */
  serialize(): Saved {
    const keys: Record<string, KeyPair> = {}, pad: Record<string, string | null> = {};
    for (const [id, k] of this.keys) { const d = PRESETS[this.preset][id] ?? [null, null]; if (k[0] !== d[0] || k[1] !== d[1]) keys[id] = k; }
    for (const [id, b] of this.pad) if (b !== (PAD_DEFAULTS[id] ?? null)) pad[id] = b;
    const settings: Partial<InputSettings> = {};
    for (const k of Object.keys(this.settings) as (keyof InputSettings)[]) if (this.settings[k] !== DEFAULT_INPUT_SETTINGS[k]) (settings as any)[k] = this.settings[k];
    return { v: 1, preset: this.preset, keys, pad, settings };
  }

  private changed() {
    try { this.store?.setItem(INPUT_STORAGE_KEY, JSON.stringify(this.serialize())); } catch { /* private mode / quota */ }
    for (const f of this.listeners) f();
  }
}
