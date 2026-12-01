/**
 * play.html?e2e=bartext: the player window's bar numbers follow the client's PlayerProgressBarText option
 * (./player-vitals.ts). In the world: with the option off (its default) both labels are hidden and no style shows
 * them on hover; the bars' backgrounds carry the client tooltips ("Health\nHP h / max", "Inner Strength\nIS i / max")
 * and take the pointer; with the option on (Readability) the labels show "HP h / max" and "IS i / max"; off again
 * hides them. The option is put back as it was.
 */
import type { Hud } from '../index';
import { readabilityPrefs } from '../readability-prefs';

export interface BarTextE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, every = 200): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}

const el = (name: string) => document.querySelector<HTMLElement>(`[data-name="${name}"]`);
function label(name: string) {
  const e = el(name);
  const text = e?.querySelector<HTMLElement>('.uia-text');
  const shown = !!e && getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0 && (!text || getComputedStyle(text).opacity !== '0');
  return { shown, text: text?.dataset.src ?? text?.textContent ?? null };
}
/** Any style rule that would show a bar label on hover (the web's old rule did). */
function hoverRules(): string[] {
  const out: string[] = [];
  for (const sheet of [...document.styleSheets]) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const r of [...rules]) if (r instanceof CSSStyleRule && /:hover/.test(r.selectorText) && /Player_Label_(Health|InnerStrength)/.test(r.selectorText)) out.push(r.selectorText);
  }
  return out;
}

export async function barTextE2e(o: BarTextE2eOptions) {
  const out: Record<string, unknown> = {};
  const store = readabilityPrefs();
  const was = store.prefs.playerBarText;
  try {
    const self = () => o.hud.core.state.self;
    await until(() => self().maxHealth > 0 && self().isMax > 0 && el('Player_Label_Health'), 'the player window with health and Inner Strength', 30000);
    const want = () => ({ hp: `HP ${self().health} / ${self().maxHealth}`, is: `IS ${self().is} / ${self().isMax}` });
    store.set({ playerBarText: false });
    await sleep(300);
    const tipOf = (n: string) => { const e = el(n); return e ? { title: e.title, pointer: getComputedStyle(e).pointerEvents } : null; };
    out.off = { health: label('Player_Label_Health'), is: label('Player_Label_InnerStrength'), hoverRules: hoverRules(),
      healthTip: tipOf('Player_Image_Health_BG'), isTip: tipOf('Player_Image_InnerStrength_BG'), want: want() };
    store.set({ playerBarText: true });
    const on = await until(() => { const h = label('Player_Label_Health'), i = label('Player_Label_InnerStrength'); return h.shown && i.shown ? { health: h, is: i } : null; }, 'the labels with the option on', 5000).catch(() => null);
    out.on = on ? { ...on, want: want() } : null;
    store.set({ playerBarText: false });
    await sleep(300);
    out.offAgain = { health: label('Player_Label_Health').shown, is: label('Player_Label_InnerStrength').shown };
    const off = out.off as { health: { shown: boolean }; is: { shown: boolean }; hoverRules: string[]; healthTip: { title: string; pointer: string } | null; isTip: { title: string; pointer: string } | null; want: { hp: string; is: string } };
    const w = off.want;
    out.pass = !off.health.shown && !off.is.shown && off.hoverRules.length === 0
      && off.healthTip?.title === 'Health\n' + w.hp && off.healthTip.pointer === 'auto'
      && off.isTip?.title === 'Inner Strength\n' + w.is && off.isTip.pointer === 'auto'
      && !!on && on.health.text === want().hp && on.is.text === want().is
      && !(out.offAgain as { health: boolean }).health && !(out.offAgain as { is: boolean }).is;
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  } finally {
    store.set({ playerBarText: was });
  }
  o.log(`bartext e2e: ${JSON.stringify(out)}`);
  return out;
}
