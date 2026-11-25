/**
 * The key-binding window ("Key Bindings", F9; or embedded in a settings window): the original's Advanced Key Bindings
 * pages (Movement/Actions, Targeting/Hot Bar, Chat/Community, UI Hotkeys, Camera) plus Combat, with Primary and
 * Secondary columns and a Gamepad column; control presets; conflict prompts and per-page reset worded as the
 * original's; mouse, gamepad and touch settings. Everything is saved per browser by the BindingStore.
 *
 *   new InputPanel(input)                                     // floating window, toggled with the ui.keybindings action
 *   new InputPanel(input, { embedded: true, parent: el })     // a plain block inside another settings window
 */
import { ACTIONS, GROUPS, PRESET_LABELS, type ActionGroup, type PresetName } from './actions';
import { displayName, type InputSettings } from './bindings';
import type { InputManager } from './manager';

const CSS = `
.mxo-keys { position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); z-index: 60; width: min(560px, 96vw); max-height: calc(100vh / var(--mxo-ui-scale, 1) - 24px);
  overflow: auto; background: rgba(4,14,8,.94); border: 1px solid #2f6b3c; border-radius: 4px; color: #cfe8d0; zoom: var(--mxo-ui-scale, 1);
  font: 12px/1.4 Tahoma, Verdana, ui-sans-serif, sans-serif; box-shadow: 0 0 14px rgba(0,255,80,.1); }
.mxo-keys[hidden] { display: none; }
.mxo-keys.embedded { position: static; transform: none; width: auto; max-height: none; zoom: 1; box-shadow: none; border: 0; background: transparent; }
.mxo-keys h3 { margin: 0; padding: 4px 8px; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #8fe39b; background: linear-gradient(#123a1c, #0a2411);
  border-bottom: 1px solid #2f6b3c; display: flex; justify-content: space-between; align-items: center; }
.mxo-keys .b { padding: 4px 8px 8px; }
.mxo-keys button { font: inherit; color: #d8f5da; background: #0c2414; border: 1px solid #3a7a48; border-radius: 3px; padding: 1px 6px; cursor: pointer; }
.mxo-keys button.on { background: #1f5a30; border-color: #8fe39b; }
.mxo-keys .row { display: flex; flex-wrap: wrap; gap: 3px; margin: 3px 0; align-items: center; }
.mxo-keys table { width: 100%; border-collapse: collapse; margin-top: 4px; }
.mxo-keys th { text-align: left; font-weight: normal; color: #8fe39b; border-bottom: 1px solid #1e4a28; padding: 1px 3px; font-size: 11px; }
.mxo-keys td { padding: 1px 3px; border-bottom: 1px solid rgba(30,74,40,.4); }
.mxo-keys td.k { width: 22%; }
.mxo-keys td.k button { width: 100%; min-height: 18px; text-align: left; background: #08190e; }
.mxo-keys td.k button.wait { background: #3a3a10; border-color: #e6e080; color: #fff7b0; }
.mxo-keys td.k button.dup { border-color: #ffb060; }
.mxo-keys .prompt { margin: 4px 0; padding: 4px 6px; border: 1px solid #6a6a2a; background: rgba(60,60,10,.4); color: #fff2a8; }
.mxo-keys .prompt[hidden] { display: none; }
.mxo-keys label.s { display: grid; grid-template-columns: 150px 1fr 52px; align-items: center; gap: 4px; margin: 2px 0; }
.mxo-keys label.c { grid-template-columns: 150px 1fr; }
.mxo-keys input[type=range] { width: 100%; accent-color: #4caf50; }
.mxo-keys select { font: inherit; color: #d8f5da; background: #0c2414; border: 1px solid #3a7a48; border-radius: 3px; }
.mxo-keys .v { text-align: right; color: #9fc; font-variant-numeric: tabular-nums; }
.mxo-keys .muted { color: #7a9a80; font-size: 11px; }
.mxo-keys h4 { margin: 8px 0 2px; font-size: 11px; color: #8fe39b; font-weight: normal; border-bottom: 1px solid #1e4a28; }
`;

export interface InputPanelOptions {
  parent?: HTMLElement;
  /** A plain block for another settings window: no floating frame, no close button. */
  embedded?: boolean;
}

type Column = 0 | 1 | 'pad';

export class InputPanel {
  readonly el: HTMLDivElement;
  private page: ActionGroup | 'settings' = 'move';
  private body: HTMLDivElement;
  private prompt: HTMLDivElement;
  private waiting: { action: string; column: Column; btn: HTMLButtonElement } | null = null;
  private padTimer = 0;
  private offStore: () => void;
  private mouseCapture = (e: MouseEvent) => {
    if (!this.waiting || this.waiting.column === 'pad') return;
    // Another control of this window (a tab, another cell, close): stop waiting and let the click through.
    const t = e.target as HTMLElement;
    // (Their own handlers cancel the wait; re-rendering here would detach the button before its click lands.)
    if (this.el.contains(t) && t.closest('button, input, select') && t.closest('button') !== this.waiting.btn) return;
    // The click on the cell itself started the wait; any later button press (the cell again, or the 3D view) binds it.
    e.preventDefault(); e.stopPropagation();
    this.offer(e.detail >= 2 && e.button === 0 ? 'DblMouse0' : `Mouse${e.button}`);
  };
  private wheelCapture = (e: WheelEvent) => {
    if (!this.waiting || this.waiting.column === 'pad') return;
    e.preventDefault(); e.stopPropagation();
    this.offer(e.deltaY < 0 ? 'WheelUp' : 'WheelDown');
  };

  constructor(private input: InputManager, private o: InputPanelOptions = {}) {
    if (!document.getElementById('mxo-keys-css')) {
      const st = document.createElement('style'); st.id = 'mxo-keys-css'; st.textContent = CSS; document.head.append(st);
    }
    this.el = document.createElement('div');
    this.el.className = 'mxo-keys' + (o.embedded ? ' embedded' : '');
    this.el.dataset.mxoKeys = 'ui';
    this.el.hidden = !o.embedded;
    if (!o.embedded) {
      const h = document.createElement('h3');
      const t = document.createElement('span'); t.textContent = 'Key Bindings';
      const x = document.createElement('button'); x.textContent = '×'; x.title = 'Close'; x.onclick = () => this.toggle(false);
      h.append(t, x);
      this.el.append(h);
    }
    const b = document.createElement('div'); b.className = 'b';
    this.prompt = document.createElement('div'); this.prompt.className = 'prompt'; this.prompt.hidden = true;
    this.body = document.createElement('div');
    b.append(this.prompt, this.body);
    this.el.append(b);
    (o.parent ?? document.body).append(this.el);
    for (const ev of ['pointerdown', 'click', 'wheel', 'keyup'] as const) this.el.addEventListener(ev, (e) => e.stopPropagation());
    this.el.addEventListener('contextmenu', (e) => e.preventDefault());
    this.offStore = input.store.subscribe(() => { if (!this.waiting) this.render(); });
    // Escape closes the floating window (while not waiting for a control: there it cancels the wait).
    addEventListener('keydown', (e) => { if (e.code === 'Escape' && !o.embedded && this.visible && !this.waiting) this.toggle(false); });
    this.render();
  }

  get visible(): boolean { return !this.el.hidden; }

  toggle(show = this.el.hidden): void {
    if (this.o.embedded) return;
    this.el.hidden = !show;
    if (!show) this.cancel();
    if (show) { document.exitPointerLock?.(); this.render(); }
  }

  dispose(): void { this.cancel(); this.offStore(); this.el.remove(); }

  // ---------------------------------------------------------------- rendering
  private render(): void {
    const s = this.input.store;
    const el = (tag: string, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) => {
      const e = document.createElement(tag) as HTMLElement;
      for (const [k, v] of Object.entries(props)) (e as any)[k] = v;
      e.append(...kids);
      return e;
    };
    const presets = el('div', { className: 'row' }, el('span', { className: 'muted', textContent: 'Control preset ' }));
    for (const p of Object.keys(PRESET_LABELS) as PresetName[]) {
      presets.append(el('button', { className: s.preset === p ? 'on' : '', textContent: PRESET_LABELS[p],
        title: p === 'classic' ? 'The original client\'s Default movement: A/D turn, Q/E strafe, double-click to use' : 'Mouse look with WASD strafing (the web client\'s layout)',
        onclick: () => this.confirm(`Switch to the ${PRESET_LABELS[p]} preset? Your changes to the keyboard bindings are replaced.`, () => s.usePreset(p)) }));
    }
    const tabs = el('div', { className: 'row' });
    for (const g of [...GROUPS, { id: 'settings' as const, label: 'Mouse/Gamepad/Touch' }]) {
      tabs.append(el('button', { className: this.page === g.id ? 'on' : '', textContent: g.label, onclick: () => { this.page = g.id; this.cancel(); this.render(); } }));
    }
    const content = this.page === 'settings' ? this.settingsPage(el) : this.keysPage(this.page, el);
    this.body.replaceChildren(presets, tabs, content);
  }

  private keysPage(group: ActionGroup, el: (t: string, p?: Record<string, unknown>, ...k: (Node | string)[]) => HTMLElement): HTMLElement {
    const s = this.input.store;
    const wrap = el('div');
    const table = el('table');
    table.append(el('tr', {}, el('th', { textContent: 'Action' }), el('th', { textContent: 'Primary' }), el('th', { textContent: 'Secondary' }), el('th', { textContent: 'Gamepad' })));
    for (const a of ACTIONS.filter((x) => x.group === group)) {
      const k = s.keysOf(a.id), pad = s.padOf(a.id);
      const cell = (column: Column, b: string | null) => {
        const btn = el('button', { textContent: displayName(b) || '—', title: (a.tip ? a.tip + '. ' : '') + 'Click, then press the control to bind. Right-click clears.' }) as HTMLButtonElement;
        if (b && s.conflicts(a.id, b).length) btn.classList.add('dup');
        btn.onclick = () => this.wait(a.id, column, btn);
        btn.oncontextmenu = (e) => { e.preventDefault(); s.bind(a.id, column, null); };
        btn.dataset.action = a.id; btn.dataset.column = String(column);
        return el('td', { className: 'k' }, btn);
      };
      table.append(el('tr', {}, el('td', { textContent: a.label + (a.context === 'fly' ? ' (fly)' : ''), title: a.tip ?? '' }), cell(0, k[0]), cell(1, k[1]), cell('pad', pad)));
    }
    const label = GROUPS.find((g) => g.id === group)!.label;
    wrap.append(table, el('div', { className: 'row' },
      el('button', { textContent: 'Default', title: 'Reset this page', onclick: () => this.confirm(`Are you sure you want to set the ${label} key bindings back to the default bindings?`, () => s.reset(group)) }),
      el('button', { textContent: 'Reset all', onclick: () => this.confirm('Are you sure you want to set all key bindings and input settings back to the defaults?', () => s.reset()) })));
    if (group === 'target') wrap.append(el('div', { className: 'muted', textContent: 'Gamepad: hold RT for slots 1-4 on A/B/X/Y and 9-10 on LB/RB, LT for slots 5-8.' }));
    if (group === 'ui') wrap.append(el('div', { className: 'muted', textContent: 'Gamepad Back opens menu navigation: the d-pad moves a ring over the ability bar, target list and chat; A uses, B closes.' }));
    return wrap;
  }

  private settingsPage(el: (t: string, p?: Record<string, unknown>, ...k: (Node | string)[]) => HTMLElement): HTMLElement {
    const s = this.input.store;
    const wrap = el('div');
    const range = (k: keyof InputSettings, label: string, min: number, max: number, step: number, fmt: (v: number) => string) => {
      const v = el('span', { className: 'v', textContent: fmt(s.settings[k] as number) });
      const i = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(s.settings[k]) }) as HTMLInputElement;
      i.oninput = () => { v.textContent = fmt(Number(i.value)); s.setSettings({ [k]: Number(i.value) } as Partial<InputSettings>); };
      i.dataset.setting = k;
      return el('label', { className: 's' }, el('span', { textContent: label }), i, v);
    };
    const check = (k: keyof InputSettings, label: string) => {
      const i = el('input', { type: 'checkbox', checked: !!s.settings[k] }) as HTMLInputElement;
      i.onchange = () => s.setSettings({ [k]: i.checked } as Partial<InputSettings>);
      i.dataset.setting = k;
      return el('label', { className: 's c' }, el('span', { textContent: label }), i);
    };
    const pct = (v: number) => Math.round(v * 100) + '%';
    const touch = el('select') as HTMLSelectElement;
    for (const [v, l] of [['auto', 'Automatic (touch screens)'], ['on', 'On'], ['off', 'Off']]) touch.add(new Option(l, v));
    touch.value = s.settings.touch;
    touch.onchange = () => s.setSettings({ touch: touch.value as InputSettings['touch'] });
    const padInfo = el('div', { className: 'muted' });
    const showPad = () => {
      const p = this.input.padState;
      padInfo.textContent = p ? `${p.id}: L ${p.left.x.toFixed(2)}, ${p.left.y.toFixed(2)}  R ${p.right.x.toFixed(2)}, ${p.right.y.toFixed(2)}  LT ${p.triggers.LT.toFixed(2)} RT ${p.triggers.RT.toFixed(2)}  ${[...p.held].join(' ')}`
        : 'No gamepad: press a button on it to wake it up.';
    };
    showPad();
    clearInterval(this.padTimer);
    this.padTimer = window.setInterval(() => { if (padInfo.isConnected) showPad(); else clearInterval(this.padTimer); }, 200);
    wrap.append(
      el('h4', { textContent: 'Mouse' }),
      range('mouseSensitivity', 'Mouse Speed', 0.0005, 0.008, 0.0001, (v) => (v / 0.0025).toFixed(2) + 'x'),
      check('invertMouseY', 'Invert Mouse Y Axis'),
      range('turnSpeed', 'Keyboard turn speed', 0.5, 8, 0.1, (v) => Math.round((v * 180) / Math.PI) + '°/s'),
      el('h4', { textContent: 'Gamepad' }),
      padInfo,
      range('stickDeadZone', 'Stick dead zone', 0, 0.6, 0.01, pct),
      range('padLookSpeed', 'Look sensitivity', 0.3, 8, 0.1, (v) => Math.round((v * 180) / Math.PI) + '°/s'),
      range('padLookCurve', 'Look response curve', 1, 3, 0.1, (v) => (v === 1 ? 'linear' : v.toFixed(1))),
      check('invertPadY', 'Invert look Y axis'),
      range('triggerThreshold', 'Trigger press point', 0.05, 0.95, 0.05, pct),
      range('runTilt', 'Run past stick tilt', 0.3, 1.01, 0.01, (v) => (v > 1 ? 'never' : pct(v))),
      el('h4', { textContent: 'Touch' }),
      el('label', { className: 's c' }, el('span', { textContent: 'Touch controls' }), touch),
      el('div', { className: 'row' }, el('button', { textContent: 'Reset all', onclick: () => this.confirm('Are you sure you want to set all key bindings and input settings back to the defaults?', () => s.reset()) })),
    );
    return wrap;
  }

  // ---------------------------------------------------------------- binding capture
  private wait(action: string, column: Column, btn: HTMLButtonElement): void {
    this.cancel();
    this.waiting = { action, column, btn };
    btn.classList.add('wait');
    btn.textContent = '…';
    this.say(column === 'pad' ? 'Press the gamepad button to bind this action (hold a trigger first for a chord). Escape to cancel.'
      : 'Press the desired control to bind this action.  (Escape to cancel)');
    this.input.captureNext((binding) => {
      if (!this.waiting) return false;
      if (binding === 'Escape') { this.cancel(); return true; }
      const isPad = binding.startsWith('Pad:');
      if ((column === 'pad') !== isPad) return true; // wrong kind of control for this column: swallow, keep waiting
      this.offer(binding);
      return true;
    });
    if (column !== 'pad') {
      // Later presses only: the click that opened the wait is still dispatching.
      setTimeout(() => {
        if (this.waiting?.btn !== btn) return;
        document.addEventListener('mousedown', this.mouseCapture, true);
        document.addEventListener('wheel', this.wheelCapture, { capture: true, passive: false });
      }, 0);
    }
  }

  private offer(binding: string): void {
    const w = this.waiting;
    if (!w) return;
    this.stopCapture();
    const s = this.input.store;
    const conflicts = s.conflicts(w.action, binding);
    if (!conflicts.length) { this.waiting = null; s.bind(w.action, w.column, binding); this.say(''); return; }
    const names = [...new Set(conflicts.map((c) => c.action.label))].join(', ');
    this.confirm(`The control "${displayName(binding)}" is already bound to ${names}, would you like to release this binding?`,
      () => { this.waiting = null; s.bind(w.action, w.column, binding, true); },
      () => { this.waiting = null; this.render(); });
  }

  private cancel(): void {
    this.stopCapture();
    if (this.waiting) { this.waiting = null; this.render(); }
    this.say('');
  }

  private stopCapture(): void {
    this.input.captureNext(null);
    document.removeEventListener('mousedown', this.mouseCapture, true);
    document.removeEventListener('wheel', this.wheelCapture, true);
  }

  private say(text: string): void { this.prompt.hidden = !text; this.prompt.textContent = text; }

  private confirm(text: string, yes: () => void, no: () => void = () => this.say('')): void {
    this.prompt.hidden = false;
    this.prompt.replaceChildren(document.createTextNode(text + ' '));
    const b = (t: string, f: () => void) => { const x = document.createElement('button'); x.textContent = t; x.onclick = (e) => { e.stopPropagation(); this.say(''); f(); }; return x; };
    this.prompt.append(b('Yes', yes), document.createTextNode(' '), b('No', no));
  }
}
