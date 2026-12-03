/**
 * play.html?e2e=listcolors: the Buddy List's name colours (./list-colors.ts, client.dll 0x6205f970) against the
 * disposable server. Adds the observer WebWatcher (online: 80 d7 listed online) and WebScout (offline unless a peer
 * tab plays it) as buddies, then ignores WebScout. Each row must carry its stock colour: online
 * Player_Status_Online_Matrix, offline Player_Status_Offline, ignored the literal 0xFFFF6060 (its row under Ignore, the
 * only one it has then). Leaves the lists as it found them (un-ignores, removes the buddies it added), so it reruns.
 */
import type { Hud } from '../index';
import { cssColor } from '../install/colormap';
import { BUDDY_IGNORED_ARGB } from './list-colors';

export interface ListColorsE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000, every = 150): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}

export async function listColorsE2e(o: ListColorsE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const out: Record<string, unknown> = {};
  const want = (name: string) => hud.skin?.color(name, '') ?? '';
  const row = (handle: string) => document.querySelector<HTMLElement>(`[data-buddy="${handle}"]`);
  const added: string[] = [];
  const peers = ['WebWatcher', 'WebScout'];
  try {
    // The Buddy List opens from the chat window's Community menu (Chat_Text_Button_Community -> Buddy List).
    if (!document.querySelector('[data-buddy]')) {
      document.querySelector<HTMLElement>('[data-name="Chat_Text_Button_Community"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const buddyItem = await until(() => document.querySelector<HTMLElement>('[data-chat-menu="1"]:not(.uia-hidden) [data-action="buddyList"]'), 'Community popup > Buddy List', 3000);
      buddyItem.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
    for (const p of peers) if (!st.buddies.has(p)) { hud.send.addBuddy(p); added.push(p); }
    await until(() => peers.every((p) => st.buddies.has(p) && row(p)), 'both buddies listed', 10000);
    await sleep(500);
    const checks: Record<string, unknown>[] = [];
    for (const p of peers) {
      const online = st.buddies.get(p)!.online;
      const expect = want(online ? 'Player_Status_Online_Matrix' : 'Player_Status_Offline');
      const got = row(p)?.dataset.color;
      checks.push({ handle: p, online, expect, got, pass: !!expect && got === expect });
    }
    // Ignore WebScout: client.dll moves the row to the Ignore group (0x62060120), drawn 0xFFFF6060.
    const red = cssColor(BUDDY_IGNORED_ARGB);
    const wasIgnored = st.ignored.has('webscout');
    const ignoreRow = () => document.querySelector<HTMLElement>('[data-ignored="WebScout"]');
    if (!wasIgnored) hud.core.submitChat('/ignore WebScout', 'area');
    await until(() => st.ignored.has('webscout') && ignoreRow()?.dataset.color === red, 'WebScout ignored and drawn red', 8000).catch(() => null);
    checks.push({ handle: 'WebScout (ignored)', expect: red, got: ignoreRow()?.dataset.color, buddyRow: !!row('WebScout'),
      pass: ignoreRow()?.dataset.color === red && !row('WebScout') });
    if (!wasIgnored) { hud.send.unignore('WebScout'); await until(() => !st.ignored.has('webscout'), 'the unignore (80 e3)', 6000).catch(() => null); }
    const online = checks.some((c) => c.online === true), offline = checks.some((c) => c.online === false);
    Object.assign(out, { checks, sawOnline: online, sawOffline: offline, pass: online && checks.every((c) => c.pass) });
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  } finally {
    for (const p of added) hud.send.removeBuddy(p);
  }
  log(`listcolors e2e: ${JSON.stringify(out)}`);
  return out;
}
