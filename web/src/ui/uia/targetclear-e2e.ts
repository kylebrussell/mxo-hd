/**
 * play.html?e2e=targetclear: the target window follows client.dll's TargetDontShowWhenClear (./target-clear.ts).
 * In the world: with nothing targeted the stock window (its art, name, level and health bar) is not drawn and the web's
 * nearby list under it still is; targeting the nearest character draws the window with its name; clearing the
 * target hides it again.
 */
import type { Hud } from '../index';

export interface TargetClearE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const el = (name: string) => document.querySelector<HTMLElement>(`[data-name="${name}"]`);
const drawn = (e: Element | null | undefined) => !!e && (e as HTMLElement).getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
function look() {
  const w = el('Target_Window');
  const name = el('Target_Label_Name'), bar = el('Target_Progress_Health');
  const text = name?.querySelector<HTMLElement>('.uia-text');
  return {
    windowArt: !!w && getComputedStyle(w).backgroundImage !== 'none',
    name: drawn(name), nameText: text?.dataset.src ?? text?.textContent ?? null, bar: drawn(bar),
    nearby: drawn(document.querySelector('.uia-nearby')), nearbyRows: document.querySelectorAll('.uia-nearby .uia-row').length,
  };
}

export async function targetClearE2e(o: TargetClearE2eOptions) {
  const out: Record<string, unknown> = {};
  const { core } = o.hud;
  try {
    const t0 = performance.now();
    while (!(el('Target_Window') && core.nearby().length > 0)) {
      if (performance.now() - t0 > 30000) throw new Error('timed out waiting for the target window and someone nearby');
      await sleep(200);
    }
    core.send.target(null);
    await sleep(800);
    out.clear = look();
    const who = core.nearby()[0];
    core.send.target(who.view);
    const t1 = performance.now();
    while (core.state.target !== who.view && performance.now() - t1 < 5000) await sleep(100);
    await sleep(800);
    out.targeted = { view: who.view, want: who.name, ...look() };
    core.send.target(null);
    await sleep(800);
    out.clearAgain = look();
    const c = out.clear as ReturnType<typeof look>, t = out.targeted as ReturnType<typeof look> & { want: string }, c2 = out.clearAgain as ReturnType<typeof look>;
    out.pass = !c.name && !c.bar && c.nearby && c.nearbyRows > 0 && t.name && t.bar && t.nameText === t.want && !c2.name && !c2.bar && c2.nearby;
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  }
  o.log(`targetclear e2e: ${JSON.stringify(out)}`);
  return out;
}
