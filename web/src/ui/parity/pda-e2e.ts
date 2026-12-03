/**
 * play.html?e2e=pda: the level-up advice in the stock PDA message box (./pda-box.ts) against the disposable server
 * (MXO_DEV_COMMANDS=1). `?addexp` raises the character past level 15, whose advice the server sends as 81 8c
 * (PDA 1, Transient 0: hds PlayerProgression.LevelUpAdvice 0x0400057d). The box must show the caption
 * "SYSTEM MESSAGES" (0x01000225) with the advice string, no toast may carry it, and Close must close the box.
 * PARITY-GAPS #35: the level-up has no toast of the web's own at all (no .mxo-items-toast); the stock feedback line
 * (2e 17 ... 0x60000089) and EventMessage.uia carry it.
 */
import type { Hud } from '../index';
import type { ParityMount } from './mount';
import { experienceForLevel } from '../../net/items';
import { PDA_CAPTION } from './pda-box';

export interface PdaE2eOptions { hud: Hud; parity(): ParityMount | undefined; log(s: string): void }

const ADVICE_15 = 0x0400057d;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, every = 150): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}

export async function pdaE2e(o: PdaE2eOptions) {
  const { hud, log } = o, data = hud.core.data;
  const box = () => o.parity()?.pdaBox;
  const out: Record<string, unknown> = {};
  try {
    const level0 = hud.state.self.level ?? 0;
    // A freshly created character starts at level 1, so jumping straight to 15 queues 5 advice messages (3, 8, 9, 10, 15).
    // Raise past level 10 first and dismiss the earlier advice so level 15's advice (0x0400057d) is tested on its own.
    if (level0 < 10) {
      hud.core.submitChat(`?addexp ${experienceForLevel(10)}`, 'area');
      await until(() => (hud.state.self.level ?? 0) >= 10, 'level 10 or more', 15000);
      await until(() => box()?.shown(), 'earlier level-up advice', 10000);
      for (let i = 0; i < 8 && box()?.shown(); i++) {
        box()!.win!.view.node('MB_Button_Close')?.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await sleep(150);
      }
      await until(() => !box()?.shown(), 'earlier advice boxes closed', 5000);
    }
    hud.core.submitChat(`?addexp ${experienceForLevel(15)}`, 'area');
    await until(() => (hud.state.self.level ?? 0) >= 15, 'level 15 or more', 15000);
    const shown = await until(() => box()?.shown(), 'the PDA message box', 10000);
    const want = { title: data.str(PDA_CAPTION) ?? 'SYSTEM MESSAGES', text: data.str(ADVICE_15) ?? '' };
    const toast = [...document.querySelectorAll<HTMLElement>('.mxo-items-toast')].map((e) => e.textContent ?? '').join(' ');
    const inToast = !!want.text && toast.includes(want.text.slice(0, 40));
    const el = box()!.win!.view.node('MB_Button_Close')?.el;
    el?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await until(() => !box()?.shown(), 'the box closed after Close', 5000);
    const toasts = document.querySelectorAll('.mxo-items-toast').length;
    const feedback = hud.state.chat.filter((c) => c.line.stringId === 0x60000089).length;
    Object.assign(out, { level: [level0, hud.state.self.level], shown, want, inToast, toasts, feedback,
      pass: shown.title === want.title && !!want.text && shown.text === want.text && !inToast && toasts === 0 });
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message, shown: box()?.shown() ?? null });
  }
  log(`pda e2e: ${JSON.stringify(out)}`);
  return out;
}
