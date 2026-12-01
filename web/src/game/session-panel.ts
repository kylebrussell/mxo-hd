/**
 * The session's one small panel (docs/SESSION.md): the jack-out countdown and an elevator's floor list. The hardline
 * booth menu, the destination and Loading Area pickers and the exit prompt are the stock windows
 * (src/ui/parity/hardline-window.ts); this panel draws them only when the install lacks those layouts. Plain DOM; play.ts
 * hands it to the HUD with hud.addPanel (it follows the css -> uia swap) or, without a HUD, pins it to the page.
 */
export interface PickerDistrict { logical: number; name: string; hardlines: { id: number; name: string; pos?: [number, number, number] }[] }

const CSS = `
.mxo-session { font: 12px/1.35 ui-sans-serif, system-ui, sans-serif; color: #cfe; background: rgba(4,12,8,.88); border: 1px solid #2a6;
  border-radius: 4px; padding: 8px 10px; max-height: 420px; overflow: auto; min-width: 240px; pointer-events: auto; }
.mxo-session h3 { margin: 0 0 6px; font-size: 12px; color: #8f8; font-weight: 600; }
.mxo-session button { display: block; width: 100%; text-align: left; margin: 2px 0; background: #0c1f14; color: #cfe; border: 1px solid #275;
  border-radius: 3px; padding: 3px 6px; font: inherit; cursor: pointer; }
.mxo-session button:hover { background: #164a2a; }
.mxo-session .tabs { display: flex; gap: 4px; margin-bottom: 6px; } .mxo-session .tabs button { width: auto; flex: 1; text-align: center; }
.mxo-session .tabs button.on { background: #1d6a3a; }
.mxo-session .count { font-size: 22px; color: #9f9; text-align: center; margin: 6px 0; }
.mxo-session .hint { color: #8a8; margin-top: 4px; }
`;
let styled = false;

export class SessionPanel {
  readonly el = document.createElement('div');
  private timer = 0;
  /** What the panel shows now ('' when hidden), for checks. */
  showing = '';
  onClose: () => void = () => {};

  constructor() {
    if (!styled) { const s = document.createElement('style'); s.textContent = CSS; document.head.append(s); styled = true; }
    this.el.className = 'mxo-session';
    this.el.style.display = 'none';
    // typing / clicking here must not reach the page's movement keys
    this.el.addEventListener('keydown', (e) => e.stopPropagation());
  }

  private open(what: string, title: string): HTMLElement {
    clearInterval(this.timer);
    this.showing = what;
    this.el.innerHTML = '';
    this.el.style.display = '';
    const h = document.createElement('h3');
    h.textContent = title;
    this.el.append(h);
    return this.el;
  }
  private button(text: string, f: () => void, parent: HTMLElement = this.el) {
    const b = document.createElement('button');
    b.textContent = text;
    b.onclick = (e) => { e.stopPropagation(); f(); };
    parent.append(b);
    return b;
  }
  private hint(text: string) { const d = document.createElement('div'); d.className = 'hint'; d.textContent = text; this.el.append(d); }

  hide() { clearInterval(this.timer); this.showing = ''; this.el.style.display = 'none'; this.el.innerHTML = ''; }

  /** A hardline booth: what to do here. */
  booth(name: string, acts: { travel: () => void; jackOut: () => void; loadingArea: () => void; upload: () => void; marketplace?: () => void }) {
    this.open('booth', `Hardline: ${name}`);
    this.button('Travel to another hardline…', acts.travel);
    if (acts.marketplace) this.button('Marketplace', () => { this.hide(); this.onClose(); acts.marketplace!(); });
    this.button('Jack out here', acts.jackOut);
    this.button('Exit to the Loading Area', acts.loadingArea);
    this.button('Upload', acts.upload);
    this.button('Close', () => { this.hide(); this.onClose(); });
  }

  /** District tabs and their hardlines (from the .hdl names and the server's 6d list). */
  picker(title: string, districts: PickerDistrict[], pick: (logical: number, hardline: number) => void, opts: { closable?: boolean; current?: number; extra?: { label: string; f: () => void }[] } = {}) {
    this.open('picker', title);
    for (const x of opts.extra ?? []) this.button(x.label, x.f);
    const tabs = document.createElement('div');
    tabs.className = 'tabs';
    this.el.append(tabs);
    const list = document.createElement('div');
    this.el.append(list);
    const show = (d: PickerDistrict) => {
      for (const b of tabs.children) b.classList.toggle('on', (b as HTMLElement).dataset.logical === String(d.logical));
      list.innerHTML = '';
      if (!d.hardlines.length) list.textContent = 'asking the server…';
      for (const h of d.hardlines) this.button(`${h.name || 'Hardline ' + h.id}  (${h.id})`, () => pick(d.logical, h.id), list);
    };
    for (const d of districts) {
      const b = this.button(d.name, () => show(d), tabs);
      b.dataset.logical = String(d.logical);
    }
    show(districts.find((d) => d.logical === opts.current) ?? districts[0]);
    if (opts.closable !== false) this.button('Close', () => { this.hide(); this.onClose(); });
  }

  prompt(text: string, yes: () => void, no: () => void) {
    this.open('prompt', text);
    this.button('Yes', yes);
    this.button('No', () => { this.hide(); no(); });
  }

  /** The jack-out countdown (seconds left from `left`, null when done). */
  countdown(left: () => number | null) {
    this.open('jackout', 'Jacking out');
    const c = document.createElement('div');
    c.className = 'count';
    this.el.append(c);
    this.hint('The server holds the character for 30 s, as retail did.');
    const tick = () => { const s = left(); c.textContent = s == null ? 'done' : `${Math.ceil(s)} s`; };
    tick();
    this.timer = setInterval(tick, 250) as unknown as number;
  }

  floors(list: { button: number; label: string; here: boolean }[], pick: (button: number) => void, close: () => void) {
    this.open('elevator', 'Elevator');
    for (const f of [...list].reverse()) {
      const b = this.button(`${f.label}${f.here ? '  (here)' : ''}`, () => pick(f.button));
      if (f.here) b.disabled = true;
    }
    this.button('Close', () => { this.hide(); close(); });
  }

  message(title: string, text: string) { this.open('message', title); this.hint(text); }
}
