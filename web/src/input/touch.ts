/**
 * Touch controls for phones and tablets: a floating move stick on the left half of the screen (it appears where the
 * thumb lands; full tilt runs), drag-to-look on the right half, and a column of action buttons. Buttons fire the
 * same named actions as keys and pad buttons (InputManager.trigger), so whatever a module registered works by touch.
 * The HUD's own buttons (ability bar, target list, chat) stay tappable: the stick and look zones lie under the HUD,
 * whose layer only takes pointer events on its widgets, so a touch reaches a zone only on the bare 3D view.
 */
import type { AnalogSource, InputManager } from './manager';

export interface TouchButton { action: string; label: string }

export const TOUCH_BUTTONS: TouchButton[] = [
  { action: 'use', label: 'Use' },
  { action: 'target.next', label: 'Target' },
  { action: 'combat.engage', label: 'Engage' },
  { action: 'combat.fire', label: 'Fire' },
  { action: 'combat.tactic', label: 'Tactic' },
  { action: 'combat.withdraw', label: 'Withdraw' },
  { action: 'camera.mode', label: 'View' },
  { action: 'chat.open', label: 'Chat' },
  { action: 'ui.options', label: 'Options' },
  { action: 'move.jump', label: 'Jump' },
  { action: 'move.hyperJump', label: 'Hyper Jump' },
  { action: 'ui.character', label: 'Status' },
  { action: 'ui.missions', label: 'Missions' },
];

const CSS = `
.mxo-touch, .mxo-touch-btns { position: fixed; inset: 0; pointer-events: none; touch-action: none; user-select: none; -webkit-user-select: none; }
/* The zones sit under the HUD (z 10, pointer-events only on its widgets) and the page's panels, so taps on those reach them. */
.mxo-touch { z-index: 0; } .mxo-touch-btns { z-index: 40; }
.mxo-touch[hidden], .mxo-touch-btns[hidden] { display: none; }
body.mxo-touch-ui #hud { display: none; }
body.mxo-touch-ui #panel { width: auto; max-width: 60vw; max-height: 34vh; overflow: auto; font-size: 10px; opacity: .85; }
body.mxo-touch-ui #panel .hint, body.mxo-touch-ui #log { display: none; }
.mxo-touch .zone { position: absolute; top: 0; bottom: 0; pointer-events: auto; touch-action: none; }
.mxo-touch .zone.l { left: 0; width: 45%; } .mxo-touch .zone.r { right: 0; width: 55%; }
.mxo-touch .base { position: absolute; width: 120px; height: 120px; margin: -60px 0 0 -60px; border-radius: 50%; border: 2px solid rgba(143,227,155,.55);
  background: radial-gradient(rgba(10,40,18,.35), rgba(10,40,18,.15)); pointer-events: none; }
.mxo-touch .knob { position: absolute; width: 54px; height: 54px; margin: -27px 0 0 -27px; border-radius: 50%; background: rgba(143,227,155,.5);
  border: 1px solid #8fe39b; pointer-events: none; }
.mxo-touch .base[hidden], .mxo-touch .knob[hidden] { display: none; }
.mxo-touch-btns .btns { position: absolute; right: max(8px, env(safe-area-inset-right)); bottom: max(10px, env(safe-area-inset-bottom), calc(60px * var(--mxo-ui-scale, 1))); display: grid;
  grid-template-columns: repeat(3, 58px); gap: 8px; pointer-events: auto; }
.mxo-touch-btns .btns button { width: 58px; height: 58px; border-radius: 50%; border: 1px solid #3a7a48; background: rgba(4,20,10,.62); color: #cfe8d0;
  font: 11px/1.1 Tahoma, Verdana, sans-serif; touch-action: none; padding: 0; }
.mxo-touch-btns .btns button.down { background: rgba(40,110,60,.8); border-color: #8fe39b; }
.mxo-touch-btns .btns button[data-action="ui.missions"] {
  position: fixed; right: max(10px, env(safe-area-inset-right)); top: max(110px, calc(106px * var(--mxo-ui-scale, 1)));
  width: 72px; height: 38px; border-radius: 8px; font-size: 13px; background: #06130fee;
}
body:has([data-mission-window]:not(.uia-hidden), .mxo-session:not(:empty)) .mxo-touch-btns { visibility: hidden; }
body[data-screen="training"] .mxo-touch-btns button:not([data-action="move.jump"], [data-action="camera.mode"]) { display: none; }
body[data-screen="training"] .mxo-touch-btns .btns { grid-template-columns: repeat(2, 58px); bottom: 16px; }
@media (max-height: 480px) {
  .mxo-touch-btns .btns { grid-template-columns: repeat(4, 48px); gap: 4px; }
  .mxo-touch-btns .btns button { width: 48px; height: 48px; }
}
.mxo-touch .hint { position: absolute; left: 12px; bottom: 12px; color: rgba(207,232,208,.6); font: 11px Tahoma, sans-serif; pointer-events: none; }
`;

export function isTouchDevice(): boolean {
  try { return matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints ?? 0) > 1; } catch { return false; }
}

export class TouchControls implements AnalogSource {
  readonly el: HTMLDivElement;
  readonly buttons: HTMLDivElement;
  private base: HTMLDivElement; private knob: HTMLDivElement;
  private stick: { id: number; x0: number; y0: number; x: number; y: number } | null = null;
  private lookId: number | null = null; private lookX = 0; private lookY = 0; private lookDX = 0; private lookDY = 0;
  /** Radius of full tilt, CSS px. */
  radius = 52;
  /** Look speed, radians per CSS px dragged. */
  lookSpeed = 0.006;
  readonly stats = { moves: 0, looks: 0, buttons: 0 };

  constructor(private input: InputManager, parent: HTMLElement = document.body) {
    if (!document.getElementById('mxo-touch-css')) {
      const st = document.createElement('style'); st.id = 'mxo-touch-css'; st.textContent = CSS; document.head.append(st);
    }
    this.el = document.createElement('div');
    this.el.className = 'mxo-touch';
    this.el.dataset.mxoKeys = 'ui';
    const l = document.createElement('div'); l.className = 'zone l';
    const r = document.createElement('div'); r.className = 'zone r';
    this.base = document.createElement('div'); this.base.className = 'base'; this.base.hidden = true;
    this.knob = document.createElement('div'); this.knob.className = 'knob'; this.knob.hidden = true;
    this.buttons = document.createElement('div'); this.buttons.className = 'mxo-touch-btns'; this.buttons.dataset.mxoKeys = 'ui';
    const btns = document.createElement('div'); btns.className = 'btns';
    for (const b of TOUCH_BUTTONS) {
      const e = document.createElement('button');
      e.textContent = b.label; e.dataset.action = b.action;
      e.addEventListener('pointerdown', (ev) => { ev.preventDefault(); ev.stopPropagation(); e.classList.add('down'); this.stats.buttons++; input.trigger(b.action, 'touch'); });
      const up = () => e.classList.remove('down');
      e.addEventListener('pointerup', up); e.addEventListener('pointercancel', up); e.addEventListener('pointerleave', up);
      btns.append(e);
    }
    const hint = document.createElement('div'); hint.className = 'hint'; hint.textContent = 'left: move · right: look';
    this.el.append(l, r, this.base, this.knob, hint);
    this.buttons.append(btns);
    // Zones first in the page (painted under the page's own fixed panels), buttons last (over the HUD).
    parent.insertBefore(this.el, parent.firstChild);
    parent.append(this.buttons);
    document.body.classList.add('mxo-touch-ui');

    l.addEventListener('pointerdown', (e) => {
      if (this.stick) return;
      e.preventDefault(); try { l.setPointerCapture?.(e.pointerId); } catch { /* synthetic or gone */ }
      this.stick = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY };
      this.showStick();
    });
    r.addEventListener('pointerdown', (e) => {
      if (this.lookId !== null) return;
      e.preventDefault(); try { r.setPointerCapture?.(e.pointerId); } catch { /* synthetic or gone */ }
      this.lookId = e.pointerId; this.lookX = e.clientX; this.lookY = e.clientY;
    });
    const move = (e: PointerEvent) => {
      if (this.stick && e.pointerId === this.stick.id) { this.stick.x = e.clientX; this.stick.y = e.clientY; this.showStick(); this.stats.moves++; }
      if (e.pointerId === this.lookId) { this.lookDX += e.clientX - this.lookX; this.lookDY += e.clientY - this.lookY; this.lookX = e.clientX; this.lookY = e.clientY; this.stats.looks++; }
    };
    const end = (e: PointerEvent) => {
      if (this.stick && e.pointerId === this.stick.id) { this.stick = null; this.showStick(); }
      if (e.pointerId === this.lookId) this.lookId = null;
    };
    for (const z of [l, r]) { z.addEventListener('pointermove', move); z.addEventListener('pointerup', end); z.addEventListener('pointercancel', end); }
    input.analog.add(this);
  }

  set visible(v: boolean) {
    this.el.hidden = this.buttons.hidden = !v;
    document.body.classList.toggle('mxo-touch-ui', v);
    if (!v) {
      this.stick = null; this.lookId = null;
      this.lookDX = this.lookDY = 0;
      this.buttons.querySelectorAll('.down').forEach((button) => button.classList.remove('down'));
      this.showStick();
    }
  }
  get visible(): boolean { return !this.el.hidden; }

  private showStick() {
    const s = this.stick;
    this.base.hidden = this.knob.hidden = !s;
    if (!s) return;
    const v = this.vec();
    Object.assign(this.base.style, { left: s.x0 + 'px', top: s.y0 + 'px' });
    Object.assign(this.knob.style, { left: s.x0 + v.x * this.radius + 'px', top: s.y0 + v.y * this.radius + 'px' });
  }

  private vec() {
    const s = this.stick!;
    const dx = s.x - s.x0, dy = s.y - s.y0, m = Math.hypot(dx, dy);
    const t = Math.min(1, m / this.radius);
    return m > 0 ? { x: (dx / m) * t, y: (dy / m) * t, t } : { x: 0, y: 0, t: 0 };
  }

  move() {
    if (!this.stick || this.el.hidden) return null;
    const v = this.vec();
    if (v.t < 0.12) return null;
    return { strafe: v.x, forward: -v.y, run: v.t >= 0.92 };
  }

  look() {
    if (!this.lookDX && !this.lookDY) return null;
    const r = { yaw: this.lookDX * this.lookSpeed, pitch: -this.lookDY * this.lookSpeed };
    this.lookDX = 0; this.lookDY = 0;
    return r;
  }

  dispose(): void { this.input.analog.delete(this); this.el.remove(); this.buttons.remove(); document.body.classList.remove('mxo-touch-ui'); }
}
