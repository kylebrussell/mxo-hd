/**
 * play.html?e2e=exppips: the player window's experience pips, thin bar and tooltip follow client.dll's rule
 * (./player-experience.ts). In the world: the lit Exp_1..Exp_10, the bar's fill and the tooltips on the level label,
 * the bar and the pips must match expDisplay() of the character's total, with at least one pip lit (the first pip is
 * lit from a level's first point). With dev commands (MXO_DEV_COMMANDS=1) it then adds 4.37 tenths of the current
 * level with `?addexp` and checks again; the expected pips come from the server's new total, so the run repeats on
 * one database.
 */
import type { Hud } from '../index';
import { expDisplay, expTooltip, expTotal, levelForExp } from './player-experience';
import { fillParams } from './render';

export interface ExpPipsE2eOptions { hud: Hud; log(s: string): void }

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
function shown() {
  let n = 0;
  const lit: number[] = [];
  for (let i = 1; i <= 10; i++) { const e = el('Exp_' + i); if (e && getComputedStyle(e).display !== 'none') { n++; lit.push(i); } }
  return { n, lit };
}
function barFill() {
  const fill = el('Player_Progress_Experience')?.querySelector<HTMLElement>('.uia-fill');
  return fill?.style.width ?? null;
}

export async function expPipsE2e(o: ExpPipsE2eOptions) {
  const out: Record<string, unknown> = {};
  const st = o.hud.core.state;
  const str = (id: number, ...args: (string | number)[]) => { const t = o.hud.core.data.str(id); return t === undefined ? undefined : args.length ? fillParams(t, ...args) : t; };
  const read = () => {
    const exp = st.exp, want = expDisplay(exp), tip = expTooltip(str, exp, want);
    const s = shown();
    const tips = ['Player_Label_Level', 'Player_Progress_Experience', 'Exp_1', 'Exp_10'].map((n) => el(n)?.title ?? null);
    return { exp, level: st.self.level, want, shownPips: s.n, lit: s.lit, bar: barFill(), wantBar: `${want.bar}%`, tip, tipsMatch: tips.every((t) => t === tip),
      ok: s.n === want.pips && s.lit.every((i, k) => i === k + 1) && tips.every((t) => t === tip) && Math.abs(parseFloat(barFill() ?? 'NaN') - want.bar) < 0.01 };
  };
  try {
    await until(() => st.self.level > 0 && el('Exp_1'), 'the player window with a level', 30000);
    await sleep(500);
    const first = read();
    out.first = first;
    // dev commands: 4.37 tenths more of the current level (four more pips and a part-filled bar), through the server's normal experience path
    const level = levelForExp(first.exp), step = (expTotal(level + 1) - expTotal(level)) / 10;
    const add = Math.ceil(step * 4.37);
    const chat0 = st.chat.length;
    o.hud.core.send.chat(`?addexp ${add}`);
    const moved = await until(() => st.exp !== first.exp, 'the new experience total', 6000).then(() => true).catch(() => false);
    if (moved) {
      await sleep(500);
      out.after = { added: add, ...read() };
    } else {
      out.after = { skipped: 'no experience change (dev commands off?)', chat: st.chat.slice(chat0).map((c) => c.line.text).filter(Boolean).slice(-3) };
    }
    const a = out.after as { ok?: boolean; shownPips?: number };
    out.pass = first.ok && first.shownPips >= 1 && (!moved || !!a.ok);
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  }
  o.log(`exppips e2e: ${JSON.stringify(out)}`);
  return out;
}
