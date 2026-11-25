/**
 * Gamepad API mapping (standard layout), pure and testable: stick dead zones and response curves, button edges, and
 * chords with a held trigger. The InputManager polls `navigator.getGamepads()` once a frame and feeds this.
 */
import { PAD_BUTTONS, PAD_MODIFIERS, type InputSettings, type PadButton } from './bindings';

export interface Stick { x: number; y: number }

/**
 * Radial dead zone, rescaled so the output starts at 0 just outside it and reaches 1 at full tilt (no jump at the
 * edge), then a response curve on the magnitude. Directions are kept; the magnitude is clamped to 1.
 */
export function shapeStick(x: number, y: number, deadZone: number, curve = 1): Stick {
  const m = Math.hypot(x, y);
  if (!(m > deadZone) || !Number.isFinite(m)) return { x: 0, y: 0 };
  const t = Math.min(1, (m - deadZone) / Math.max(1e-6, 1 - deadZone));
  const out = Math.pow(t, curve);
  return { x: (x / m) * out, y: (y / m) * out };
}

/** A standard-mapping snapshot: which named buttons are held (analog triggers past the threshold) and both sticks. */
export interface PadSnapshot { id: string; held: Set<PadButton>; left: Stick; right: Stick; triggers: { LT: number; RT: number } }

export function readPad(p: Pick<Gamepad, 'id' | 'buttons' | 'axes'>, triggerThreshold: number): PadSnapshot {
  const held = new Set<PadButton>();
  // Triggers by their analog value against our press point (browsers call a trigger "pressed" at their own small
  // threshold); other buttons by pressed, or value for pads that only report values.
  const val = (i: number, analog: boolean) => {
    const b = p.buttons[i];
    if (!b) return 0;
    if (typeof b === 'number') return b;
    return analog && typeof b.value === 'number' ? b.value : Math.max(b.value ?? 0, b.pressed ? 1 : 0);
  };
  PAD_BUTTONS.forEach((name, i) => {
    const isTrigger = name === 'LT' || name === 'RT';
    const v = val(i, isTrigger);
    if (isTrigger ? v >= triggerThreshold : v > 0.5) held.add(name);
  });
  const ax = (i: number) => { const v = p.axes[i]; return typeof v === 'number' && Number.isFinite(v) ? v : 0; };
  return { id: p.id, held, left: { x: ax(0), y: ax(1) }, right: { x: ax(2), y: ax(3) }, triggers: { LT: val(6, true), RT: val(7, true) } };
}

export interface PadEdge { button: PadButton; down: boolean; /** Bindings to try, most specific first (`Pad:RT+A`, `Pad:A`). */ names: string[] }

/** Button edges between two snapshots, with the chord names a press could mean while a trigger is held. */
export function padEdges(prev: Set<PadButton>, now: Set<PadButton>): PadEdge[] {
  const out: PadEdge[] = [];
  for (const b of PAD_BUTTONS) {
    const was = prev.has(b), is = now.has(b);
    if (was === is) continue;
    const names: string[] = [];
    if (is && !PAD_MODIFIERS.includes(b)) for (const m of PAD_MODIFIERS) if (now.has(m)) names.push(`Pad:${m}+${b}`);
    names.push(`Pad:${b}`);
    out.push({ button: b, down: is, names });
  }
  return out;
}

/** Movement from the left stick: strafe (x) and forward (−y), the tilt (0..1) and whether it runs. */
export function padMove(s: PadSnapshot, o: Pick<InputSettings, 'stickDeadZone' | 'runTilt'>) {
  const v = shapeStick(s.left.x, s.left.y, o.stickDeadZone);
  const tilt = Math.min(1, Math.hypot(v.x, v.y));
  // runTilt is in raw stick units: compare with the raw magnitude so 0.9 means 90% of the throw.
  const raw = Math.min(1, Math.hypot(s.left.x, s.left.y));
  return { strafe: v.x, forward: -v.y, tilt, run: tilt > 0 && raw >= o.runTilt };
}

/** Camera from the right stick: radians to turn this frame (yaw right +, pitch up +). */
export function padLook(s: PadSnapshot, dt: number, o: Pick<InputSettings, 'stickDeadZone' | 'padLookSpeed' | 'padLookCurve' | 'invertPadY'>) {
  const v = shapeStick(s.right.x, s.right.y, o.stickDeadZone, o.padLookCurve);
  return { yaw: v.x * o.padLookSpeed * dt, pitch: (o.invertPadY ? v.y : -v.y) * o.padLookSpeed * dt };
}

/** Direction for menu navigation from the d-pad or a stick pushed past half way. */
export function padDirection(s: PadSnapshot): 'up' | 'down' | 'left' | 'right' | null {
  if (s.held.has('Up')) return 'up';
  if (s.held.has('Down')) return 'down';
  if (s.held.has('Left')) return 'left';
  if (s.held.has('Right')) return 'right';
  const { x, y } = s.left;
  if (Math.hypot(x, y) < 0.6) return null;
  return Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : (y > 0 ? 'down' : 'up');
}
