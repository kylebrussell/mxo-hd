/**
 * Gamepad menu navigation over the HUD: a focus ring that moves between on-screen targets (ability bar slots, the
 * target window and its nearby list, the chat input) with the d-pad or left stick; A activates (clicks, or focuses the
 * chat input and sends what is typed), B closes. The targets come from CSS selectors over the page, so this works on
 * either HUD view (.uia or CSS) without code in src/ui.
 */
import type { MenuSink } from './manager';

export interface FocusTarget { el: HTMLElement; group: string }

/** Where the HUD's navigable elements are, per view: .uia data-name widgets and the CSS fallback's classes. */
export const HUD_FOCUS_SELECTORS: { group: string; selector: string }[] = [
  { group: 'abilities', selector: '[data-name^="Button_Item"]:not([data-name$="_alt"]), .abar .slot, [data-local-hotbar-slot]:not(:disabled)' },
  { group: 'abilities2', selector: '[data-name^="Button_Item"][data-name$="_alt"]' },
  { group: 'target', selector: '.uia-nearby .uia-row, .nearby > *' },
  { group: 'chat', selector: '[data-name="Chat_Text_Input"] input, form input[maxlength="250"]' },
  { group: 'layout', selector: '[data-hud-layout-control]:not(:disabled)' },
];

const visible = (el: HTMLElement) => {
  if (!el.isConnected || el.closest('.uia-hidden, [hidden]')) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== 'hidden' && cs.display !== 'none';
};

export function collectTargets(root: ParentNode = document, selectors = HUD_FOCUS_SELECTORS): FocusTarget[] {
  const out: FocusTarget[] = [];
  const seen = new Set<Element>();
  for (const s of selectors) {
    if (root.querySelector('.hud-layout-editor:not([hidden])') && s.group !== 'layout') continue;
    for (const el of root.querySelectorAll<HTMLElement>(s.selector)) {
      if (seen.has(el) || !visible(el)) continue;
      seen.add(el); out.push({ el, group: s.group });
    }
  }
  return out;
}

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Spatial navigation: the nearest candidate whose centre lies in the direction (a 45° cone either side, weighted to
 * prefer staying in line), or null.
 */
export function pickNext(from: Rect, cands: Rect[], dir: 'up' | 'down' | 'left' | 'right'): number {
  const cx = from.x + from.w / 2, cy = from.y + from.h / 2;
  let best = -1, bestScore = Infinity;
  cands.forEach((r, i) => {
    const dx = r.x + r.w / 2 - cx, dy = r.y + r.h / 2 - cy;
    const along = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
    const across = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    if (along <= 1 || across > along * 1.0 + 8) return;
    const score = along + across * 2.5;
    if (score < bestScore) { bestScore = score; best = i; }
  });
  return best;
}

export class FocusRing implements MenuSink {
  active = false;
  current: HTMLElement | null = null;
  private ring: HTMLDivElement;
  private raf = 0;
  /** Actions performed (for checks): what was activated and how. */
  readonly log: { group: string; name: string; how: 'click' | 'focus' | 'send' }[] = [];

  constructor(private targets: () => FocusTarget[] = () => collectTargets(), private onChange?: (active: boolean) => void) {
    this.ring = document.createElement('div');
    this.ring.className = 'mxo-focus-ring';
    this.ring.hidden = true;
    if (!document.getElementById('mxo-focus-css')) {
      const st = document.createElement('style'); st.id = 'mxo-focus-css';
      st.textContent = `.mxo-focus-ring { position: fixed; z-index: 70; pointer-events: none; border: 2px solid #8fe39b; border-radius: 4px;
  box-shadow: 0 0 0 2px rgba(0,0,0,.6), 0 0 12px rgba(80,255,120,.55); transition: left .08s, top .08s, width .08s, height .08s; }
.mxo-focus-ring[hidden] { display: none; }
.mxo-focus-hint { position: fixed; z-index: 70; left: 50%; bottom: 12px; transform: translateX(-50%); pointer-events: none; font: 12px/1.3 Tahoma, Verdana, sans-serif;
  color: #cfe8d0; background: rgba(4,14,8,.85); border: 1px solid #2f6b3c; border-radius: 3px; padding: 3px 8px; }`;
      document.head.append(st);
    }
    document.body.append(this.ring);
  }

  open(): void {
    const t = this.targets();
    if (!t.length) return;
    this.active = true;
    document.exitPointerLock?.();
    if (!this.current || !t.some((x) => x.el === this.current)) this.current = t[0].el;
    this.ring.hidden = false;
    this.follow();
    this.onChange?.(true);
  }

  close(): void {
    this.active = false;
    this.ring.hidden = true;
    cancelAnimationFrame(this.raf);
    this.onChange?.(false);
  }

  toggle(): void { if (this.active) this.close(); else this.open(); }

  navigate(dir: 'up' | 'down' | 'left' | 'right'): void {
    const t = this.targets();
    if (!t.length) { this.close(); return; }
    if (!this.current || !t.some((x) => x.el === this.current)) { this.current = t[0].el; this.place(); return; }
    const from = this.current.getBoundingClientRect();
    const others = t.filter((x) => x.el !== this.current);
    const i = pickNext(rect(from), others.map((x) => rect(x.el.getBoundingClientRect())), dir);
    if (i >= 0) {
      this.current = others[i].el;
      if (others[i].group === 'layout') this.current.scrollIntoView({ block: 'nearest' });
      this.place();
    }
  }

  activate(): void {
    const el = this.current;
    if (!el) return;
    const group = this.targets().find((x) => x.el === el)?.group ?? '?';
    const name = el.dataset.name ?? el.className;
    if (group === 'layout' && (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ||
        el instanceof HTMLInputElement && el.type !== 'checkbox')) {
      el.focus(); this.log.push({ group, name, how: 'focus' }); return;
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (el.value.trim()) {
        // The chat input sends on Enter (its own keydown listener).
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        this.log.push({ group, name, how: 'send' });
      } else { el.focus(); this.log.push({ group, name, how: 'focus' }); this.close(); }
      return;
    }
    el.click();
    this.log.push({ group, name, how: 'click' });
  }

  dispose(): void { this.close(); this.ring.remove(); }

  private follow = () => {
    if (!this.active) return;
    if (this.current && !this.current.isConnected) this.current = this.targets()[0]?.el ?? null;
    this.place();
    this.raf = requestAnimationFrame(this.follow);
  };

  private place() {
    if (!this.current) { this.ring.hidden = true; return; }
    const r = this.current.getBoundingClientRect();
    Object.assign(this.ring.style, { left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 2}px`, height: `${r.height + 2}px` });
  }
}

const rect = (r: DOMRect): Rect => ({ x: r.left, y: r.top, w: r.width, h: r.height });
