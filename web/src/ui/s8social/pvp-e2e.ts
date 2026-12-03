/**
 * play.html?e2e=pvp: /pvp, the own PvP flag and /stuck against the disposable server (MXO_DEV_COMMANDS=1, a default
 * server: not a PvP server). Each step types into the chat input's command path and checks the server's answer:
 *   1. /pvp (81 9e)        — "Cannot change flag.  Not a PvP server." (2e 67, string 0x7a000294)
 *   2. ?pvpflag on / off   — the own view's ConditionStateFlags bit 0x01000000: "You are now / no longer susceptible
 *                            to PvP." and Player.uia's Player_PVP_Flag shown / hidden
 *   3. /stuck (81 55)      — the server's exit to the Loading Area (80 fd, confirmed 80 fe 01), so it comes last
 */
import type { Hud } from '../index';
import type { ChatEntry } from '../state';
import { PVP_ON_STRING, PVP_OFF_STRING } from './mount';
import { stuckRecord } from '../../net/game';

export interface PvpE2eOptions {
  hud: Hud;
  phase(): string;
  log(s: string): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}
const WRONG_SERVER_STRING = 0x7a000294;

export async function pvpE2e(o: PvpE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const out: Record<string, any> = { steps: {} as Record<string, any> };
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    const t = performance.now();
    try { const r = await f(); out.steps[name] = { ...r, ms: Math.round(performance.now() - t) }; log(`pvp e2e ${name}: ${JSON.stringify(r)}`); }
    catch (e) { out.steps[name] = { pass: false, error: (e as Error).message, ms: Math.round(performance.now() - t) }; log(`pvp e2e ${name} failed: ${(e as Error).message}`); }
  };
  const chat = (t: string) => hud.core.submitChat(t, 'area');
  const text = (l: ChatEntry['line']) => (l.stringId ? hud.core.clientString(l.stringId, l.text) : l.text);
  const lineAfter = (t: number, test: (l: ChatEntry['line']) => boolean, what: string, ms?: number) =>
    until(() => st.chat.find((c) => c.at >= t && test(c.line)), what, ms).then((c) => text(c.line));
  const flagEl = () => document.querySelector<HTMLElement>('[data-name="Player_PVP_Flag"]');
  const flagShown = () => { const el = flagEl(); return !!el && !el.classList.contains('uia-hidden'); };
  const onLine = hud.data.str(PVP_ON_STRING) ?? 'You are now susceptible to PvP.';
  const offLine = hud.data.str(PVP_OFF_STRING) ?? 'You are no longer susceptible to PvP.';

  await step('pvp', async () => {
    let t = performance.now();
    chat('/pvp');
    const refused = await lineAfter(t, (l) => l.stringId === WRONG_SERVER_STRING, 'the server\'s "Not a PvP server" line (2e 67)');
    if (st.self.pvp || flagShown()) throw new Error('/pvp on a default server changed the flag');
    await sleep(300);

    t = performance.now();
    chat('?pvpflag on');
    await until(() => st.self.pvp, 'the own flag on (ConditionStateFlags 0x01000000)');
    const on = await lineAfter(t, (l) => l.text === onLine, `"${onLine}"`, 3000);
    await until(() => flagShown(), 'Player_PVP_Flag shown', 3000);
    const conditions = st.self.conditions;
    await sleep(300);

    t = performance.now();
    chat('?pvpflag off');
    await until(() => !st.self.pvp, 'the own flag off');
    const off = await lineAfter(t, (l) => l.text === offLine, `"${offLine}"`, 3000);
    await until(() => !flagShown(), 'Player_PVP_Flag hidden', 3000);
    const lines = st.chat.filter((c) => c.line.text === onLine || c.line.text === offLine).length;
    return { pass: lines === 2, refused, on, off, conditions: conditions?.toString(16), flagWidget: !!flagEl(), announcedLines: lines };
  });

  await step('stuck', async () => {
    const t = performance.now();
    const before = o.phase();
    chat('/stuck');
    const notice = await lineAfter(t, (l) => /\/stuck/i.test(l.text), "the server's /stuck notice");
    const phase = await until(() => { const p = o.phase(); return p === 'loadingArea' ? p : null; }, 'the Loading Area (80 fd, 80 fe 01)', 30000, 250);
    return { pass: before === 'world' && phase === 'loadingArea', record: [...stuckRecord()].map((b) => b.toString(16)).join(' '), before, notice, phase };
  });

  out.pass = Object.values(out.steps).every((s: any) => s.pass);
  return out;
}
