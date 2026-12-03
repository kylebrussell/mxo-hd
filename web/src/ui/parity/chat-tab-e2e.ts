/**
 * play.html?e2e=chattab: PARITY-GAPS #29, Tab in the chat input completes a command word (client.dll 0x62067b00,
 * ./chat-complete.ts):
 *   one      "/as" Tab gives "/assist"; Tab again keeps it (one match); focus stays in the input
 *   cycle    "/d" Tab "/dance", Tab "/dance1", Shift+Tab "/dance", Shift+Tab wraps to the last /d word "/duel"
 *   restart  typing after a completion starts a new list: "/duel" + "s"... none, so the text stays "/duels"
 *   plain    "hello" Tab leaves "hello" (no command starts with it)
 */
import type { Hud } from '../index';

export interface ChatTabE2eOptions { hud: Hud; log(s: string): void }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000, every = 150): Promise<T> {
  const t0 = performance.now();
  for (;;) { const v = f(); if (v) return v as T; if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await sleep(every); }
}

export async function chatTabE2e(o: ChatTabE2eOptions) {
  const { log } = o;
  const steps: Record<string, any> = {};
  const out: Record<string, unknown> = { steps };
  const input = () => document.querySelector<HTMLInputElement>('[data-name="Chat_Text_Input"] input');
  const type = (text: string) => { const el = input()!; el.focus(); for (const ch of text) { el.value += ch; el.dispatchEvent(new Event('input')); } };
  const clear = () => { const el = input()!; el.value = ''; el.dispatchEvent(new Event('input')); };
  const tab = (shift = false) => { const el = input()!; const e = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', shiftKey: shift, bubbles: true, cancelable: true }); el.dispatchEvent(e); return { value: el.value, prevented: e.defaultPrevented }; };
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    try { steps[name] = await f(); } catch (e) { steps[name] = { pass: false, error: (e as Error).message }; }
    log(`chattab ${name}: ${JSON.stringify(steps[name])}`);
  };
  try {
    await until(() => input(), 'the chat input (Chat_Text_Input)', 20000);
    await step('one', async () => {
      clear(); type('/as');
      const a = tab(), b = tab();
      const focused = document.activeElement === input();
      return { pass: a.value === '/assist' && b.value === '/assist' && a.prevented && focused, a, b, focused };
    });
    await step('cycle', async () => {
      clear(); type('/d');
      const got = [tab().value, tab().value, tab(true).value, tab(true).value];
      return { pass: got.join() === '/dance,/dance1,/dance,/duel', got };
    });
    await step('restart', async () => {
      type('s');
      const r = tab();
      return { pass: r.value === '/duels', r };
    });
    await step('plain', async () => {
      clear(); type('hello');
      const r = tab();
      return { pass: r.value === 'hello' && r.prevented, r };
    });
  } catch (e) {
    out.error = (e as Error).message;
  } finally {
    const el = input(); if (el) { el.value = ''; el.dispatchEvent(new Event('input')); el.blur(); }
  }
  out.pass = !out.error && Object.keys(steps).length === 4 && Object.values(steps).every((s) => s.pass);
  log(`chattab e2e: ${JSON.stringify(out)}`);
  return out;
}
