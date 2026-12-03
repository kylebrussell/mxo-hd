/**
 * play.html?e2e=chatcap[&chatcapn=N]: the chat keeps client.dll's ChatScrollBackLines (100 lines a pane, ../chat-cap.ts)
 * and lets older lines go from the model and the DOM, as 0x62068a84 does:
 *  1. N System lines and N Area lines (default 300 each) are added through the HUD state: each pane holds 100 rows,
 *     the newest last; the model keeps 200 (both panes' worth) while its length counts every line.
 *  2. Every row still resolves to its model line (Copy chat and the pane menu read lines by index).
 *  3. With the System pane scrolled up, 40 more lines leave the same line at the top of the view.
 *  4. Scrolled to the bottom, the pane follows the newest line.
 */
import type { Hud } from '../index';
import { CHAT_SCROLLBACK_LINES, CHAT_MODEL_LINES } from '../chat-cap';
import { CHANNEL } from '../../net/game';

export interface ChatCapE2eOptions { hud: Hud; log(s: string): void; n?: number }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
const q = (s: string) => document.querySelector<HTMLElement>(s);
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000): Promise<T> {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v as T; if (performance.now() > end) throw new Error('timed out waiting for ' + what); await sleep(40); }
}
const pane = (name: string) => q(`[data-name="${name}"] .uia-chatlines`);
const rows = (el: HTMLElement | null) => (el ? [...el.children] as HTMLElement[] : []);
/** The chat index of the first row at or below the top of the view. */
const topRow = (el: HTMLElement) => rows(el).find((r) => r.offsetTop + r.offsetHeight > el.scrollTop)?.dataset.chatIndex;

export async function chatCapE2e(o: ChatCapE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const n = Math.max(150, o.n ?? 300);
  const out: Record<string, unknown> = { n };
  try {
    await until(() => pane('Chat_SystemList_Anchor') && pane('Chat_List_Anchor'), 'the chat panes', 25000);
    const sys = pane('Chat_SystemList_Anchor')!, text = pane('Chat_List_Anchor')!;
    const nodes0 = document.getElementsByTagName('*').length;
    const len0 = st.chat.length;
    const tag = `cap${Date.now() % 100000}`;
    const add = (i: number, kind: 'sys' | 'area') => {
      if (kind === 'sys') st.sys(`${tag} system ${i}`);
      else st.chat.push({ at: performance.now(), line: { kind: 'player', type: CHANNEL.area, channel: 'area', charId: 1, from: 'CapTester', text: `${tag} area ${i}` } });
    };
    // 1. past the cap, in batches as lines arrive
    for (let i = 0; i < n; i++) { add(i, 'sys'); add(i, 'area'); if (i % 25 === 24) { st.changed(); await frame(); } }
    st.changed();
    await until(() => rows(sys).at(-1)?.dataset.text?.includes(`${tag} system ${n - 1}`) && rows(text).at(-1)?.dataset.text?.includes(`${tag} area ${n - 1}`), 'the newest lines drawn');
    const model = { length: st.chat.length - len0, retained: (st.chat as unknown as { retained?: number }).retained ?? st.chat.length, held: [...st.chat].length };
    const counts = { system: rows(sys).length, text: rows(text).length };
    const oldestShown = rows(sys)[0]?.dataset.text ?? '';
    const nodes1 = document.getElementsByTagName('*').length;
    out.cap = { model, counts, oldestShown, domNodes: { before: nodes0, after: nodes1, added: nodes1 - nodes0 },
      pass: counts.system === CHAT_SCROLLBACK_LINES && counts.text === CHAT_SCROLLBACK_LINES && model.length === 2 * n && model.held === CHAT_MODEL_LINES
        && oldestShown.includes(`${tag} system ${n - CHAT_SCROLLBACK_LINES}`) };

    // 2. rows resolve to model lines
    const unresolved = [...rows(sys), ...rows(text)].filter((r) => !(st.chat as unknown as { at(i: number): unknown }).at(Number(r.dataset.chatIndex))).length;
    out.resolve = { unresolved, pass: unresolved === 0 };

    // 3. scrolled up: the same line stays at the top while older ones go
    sys.scrollTop = Math.round((sys.scrollHeight - sys.clientHeight) / 2);
    await frame();
    const before = topRow(sys), scrollBefore = sys.scrollTop;
    for (let i = n; i < n + 40; i++) add(i, 'sys');
    st.changed();
    await until(() => rows(sys).at(-1)?.dataset.text?.includes(`${tag} system ${n + 39}`), 'the 40 more lines');
    await frame();
    const after = topRow(sys);
    out.scrolledUp = { before, after, scrollBefore, scrollAfter: sys.scrollTop, rows: rows(sys).length, pass: !!before && before === after && rows(sys).length === CHAT_SCROLLBACK_LINES };

    // 4. at the bottom, the pane follows
    sys.scrollTop = sys.scrollHeight;
    await frame();
    st.sys(`${tag} last`);
    st.changed();
    await until(() => rows(sys).at(-1)?.dataset.text?.includes(`${tag} last`), 'the last line');
    await frame();
    const atBottom = sys.scrollTop + sys.clientHeight >= sys.scrollHeight - 4;
    out.follow = { atBottom, pass: atBottom };

    const parts = [out.cap, out.resolve, out.scrolledUp, out.follow] as { pass: boolean }[];
    out.pass = parts.every((p) => p.pass);
  } catch (e) {
    out.pass = false;
    out.error = e instanceof Error ? e.message : String(e);
  }
  log('E2E chatcap: ' + JSON.stringify(out));
  return out;
}
