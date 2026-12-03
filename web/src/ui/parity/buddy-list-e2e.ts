/**
 * play.html?e2e=buddylist: the stock Buddy List (./buddy-list.ts) against the disposable server, with WebScout in an
 * iframe for the presence lines.
 *   1. The tree has the stock groups Online, Offline and Ignore, in that order.
 *   2. /friend WebWatcher (the observer: online) -> "Added WebWatcher to Contacts." and "WebWatcher is in The Matrix.",
 *      the row under Online; /friend WebScout (offline) -> "Added WebScout to Contacts.", the row under Offline.
 *   3. WebScout logs in (iframe) -> "WebScout is in The Matrix." and the row moves to Online.
 *   4. Right-click WebScout: PopupMenu.uia with Tell / Ignore / Remove; Tell puts "/t WebScout " in the chat input, which
 *      becomes the "Tell WebScout>" prompt (#22).
 *   5. Ignore (menu) -> "Ignoring WebScout.", the row under Ignore only; Un-Ignore (menu) -> "Un-ignoring WebScout." and
 *      "WebScout is in The Matrix." again, the row back under Online.
 *   6. /ignore <self> -> "You can't ignore yourself!" with no request; Online > Remove -> "Could not remove group Online.".
 *   7. WebScout logs out -> "WebScout is offline.", the row under Offline.
 *   8. Remove both (menu) -> "Removed <name> from contact list." and the rows go, so the check reruns on one database.
 */
import type { Hud } from '../index';
import { buddyText, BUDDY_STR } from './buddy-list';

export interface BuddyListE2eOptions { hud: Hud; log(s: string): void; peerUrl: string }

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

export async function buddyListE2e(o: BuddyListE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const out: Record<string, unknown> = {};
  const steps: Record<string, unknown> = {};
  out.steps = steps;
  const str = (id: number) => hud.data.str(id);
  const self = st.self.name;
  const rowOf = (handle: string) => document.querySelector<HTMLElement>(`[data-buddy="${handle}"]`);
  const ignoredRow = (handle: string) => document.querySelector<HTMLElement>(`[data-ignored="${handle}"]`);
  /** The group header a buddy row sits under. */
  const groupOf = (el: HTMLElement | null) => {
    for (let p = el?.previousElementSibling as HTMLElement | null; p; p = p.previousElementSibling as HTMLElement | null) if (p.dataset.group) return p.dataset.group;
    return null;
  };
  const line = (text: string, from: number, ms = 10000) => until(() => st.chat.slice(from).find((c) => c.line.text === text), `"${text}"`, ms);
  const mark = () => st.chat.length;
  const menuOpen = () => !!document.querySelector('[data-layout="buddyMenu"]:not(.uia-hidden)');
  const menuRows = () => (menuOpen() ? [...document.querySelectorAll<HTMLElement>('[data-layout="buddyMenu"] [data-action]')] : []);
  const openMenu = async (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 4, button: 2 }));
    await until(() => menuRows().length, 'the buddy menu', 3000);
    return menuRows().map((m) => ({ action: m.dataset.action!, label: m.dataset.label! }));
  };
  const pick = (action: string) => {
    const m = menuRows().find((x) => x.dataset.action === action);
    if (!m) throw new Error('no menu item ' + action);
    m.click();
  };
  const friend = (handle: string) => hud.core.submitChat(`/friend ${handle}`, 'area');
  let frame: HTMLIFrameElement | null = null;
  let peerWin: any = null;
  const added: string[] = [];
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    try { steps[name] = await f(); } catch (e) { steps[name] = { pass: false, error: (e as Error).message }; }
    log(`buddylist ${name}: ${JSON.stringify(steps[name])}`);
  };
  try {
    // A clean start: neither peer listed (a rerun on one database), WebScout not ignored.
    for (const p of ['WebWatcher', 'WebScout']) {
      if (st.ignored.has(p.toLowerCase())) { hud.send.unignore(p); await until(() => !st.ignored.has(p.toLowerCase()), `${p} un-ignored`, 6000).catch(() => null); }
      if (st.buddies.has(p)) { hud.send.removeBuddy(p); await until(() => !st.buddies.has(p), `${p} removed first`, 6000).catch(() => null); }
    }
    if (!document.querySelector('[data-group]')) {
      document.querySelector<HTMLElement>('[data-name="Chat_Text_Button_Community"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const buddyItem = await until(() => document.querySelector<HTMLElement>('[data-chat-menu="1"]:not(.uia-hidden) [data-action="buddyList"]'), 'Community popup > Buddy List', 3000);
      buddyItem.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
    await until(() => document.querySelector('[data-group]'), 'the Buddy List open');

    await step('groups', async () => {
      const groups = [...document.querySelectorAll<HTMLElement>('[data-group]')].map((g) => g.dataset.group);
      const want = ['Online', buddyText(BUDDY_STR.offlineGroup, str), buddyText(BUDDY_STR.ignoreGroup, str)];
      return { pass: JSON.stringify(groups) === JSON.stringify(want), groups, want };
    });

    await step('add', async () => {
      let m = mark();
      friend('WebWatcher'); added.push('WebWatcher');
      const a = (await line(`Added WebWatcher to Contacts.`, m)).line.text;
      const on = (await line(`WebWatcher is in The Matrix.`, m)).line.text;
      await until(() => groupOf(rowOf('WebWatcher')) === 'Online', 'WebWatcher under Online');
      m = mark();
      friend('WebScout'); added.push('WebScout');
      const b = (await line(`Added WebScout to Contacts.`, m)).line.text;
      const off = buddyText(BUDDY_STR.offlineGroup, str);
      await until(() => groupOf(rowOf('WebScout')) === off, 'WebScout under Offline');
      return { pass: true, lines: [a, on, b], watcher: groupOf(rowOf('WebWatcher')), scout: groupOf(rowOf('WebScout')) };
    });

    await step('online', async () => {
      const m = mark();
      frame = document.createElement('iframe');
      Object.assign(frame.style, { position: 'fixed', right: '8px', bottom: '8px', width: '480px', height: '300px', zIndex: '50', border: '1px solid #3f3', background: '#000' });
      frame.src = o.peerUrl;
      document.body.append(frame);
      peerWin = await until(() => (frame!.contentWindow as any)?.mxoHud?.state.self.name === 'WebScout' && (frame!.contentWindow as any), 'WebScout in world', 120000, 500);
      const l = (await line('WebScout is in The Matrix.', m, 20000)).line.text;
      await until(() => groupOf(rowOf('WebScout')) === 'Online', 'WebScout under Online');
      return { pass: true, line: l, group: groupOf(rowOf('WebScout')) };
    });

    await step('menu', async () => {
      const items = await openMenu(rowOf('WebScout')!);
      const want = [buddyText(BUDDY_STR.tell, str), buddyText(BUDDY_STR.ignore, str), buddyText(BUDDY_STR.remove, str)];
      const input = document.querySelector<HTMLInputElement>('[data-name="Chat_Text_Input"] input');
      pick('tell');
      await sleep(100);
      // [parity] #22 "/t WebScout " goes through the chat input's parse: the "Tell WebScout>" prompt, an empty input
      const typed = input?.value ?? null;
      const prompt = document.querySelector<HTMLElement>('[data-name="Chat_Text_Input"] .uia-prompt')?.dataset.prompt ?? null;
      if (input) { input.value = ''; input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); input.blur(); }
      const off = buddyText(BUDDY_STR.offlineGroup, str);
      const offItems = await openMenu(document.querySelector<HTMLElement>(`[data-group="${off}"]`)!).catch(() => [] as { action: string; label: string }[]);
      return { pass: JSON.stringify(items.map((i) => i.label)) === JSON.stringify(want) && typed === '' && prompt === 'Tell WebScout>' && offItems.length === 0, items, typed, prompt, offlineHeaderMenu: offItems };
    });

    await step('ignore', async () => {
      let m = mark();
      await openMenu(rowOf('WebScout')!);
      pick('ignore');
      const a = (await line('Ignoring WebScout.', m)).line.text;
      const ign = buddyText(BUDDY_STR.ignoreGroup, str);
      await until(() => !rowOf('WebScout') && groupOf(ignoredRow('WebScout')) === ign, 'WebScout only under Ignore');
      const items = await openMenu(ignoredRow('WebScout')!);
      m = mark();
      pick('unignore');
      const b = (await line('Un-ignoring WebScout.', m)).line.text;
      const c = (await line('WebScout is in The Matrix.', m)).line.text;
      await until(() => !ignoredRow('WebScout') && groupOf(rowOf('WebScout')) === 'Online', 'WebScout back under Online');
      return { pass: items.map((i) => i.action).join() === 'unignore', lines: [a, b, c], ignoreMenu: items };
    });

    await step('refusals', async () => {
      let m = mark();
      const sent = hud.core.client.sent.rpcs;
      hud.core.submitChat(`/ignore ${self}`, 'area');
      const a = (await line("You can't ignore yourself!", m)).line.text;
      const noRequest = hud.core.client.sent.rpcs === sent; // no 80 e0 went out
      m = mark();
      await openMenu(document.querySelector<HTMLElement>('[data-group="Online"]')!);
      pick('removeGroup');
      const b = (await line('Could not remove group Online.', m)).line.text;
      return { pass: noRequest, lines: [a, b], noRequest };
    });

    await step('offline', async () => {
      const m = mark();
      await Promise.race([peerWin?.mxoPlay?.actions?.logout?.(), sleep(60000)]).catch(() => null);
      frame?.remove(); frame = null;
      const l = (await line('WebScout is offline.', m, 30000)).line.text;
      const off = buddyText(BUDDY_STR.offlineGroup, str);
      await until(() => groupOf(rowOf('WebScout')) === off, 'WebScout under Offline');
      return { pass: true, line: l };
    });

    await step('remove', async () => {
      const lines: string[] = [];
      for (const p of ['WebScout', 'WebWatcher']) {
        const m = mark();
        await openMenu(rowOf(p)!);
        pick('remove');
        lines.push((await line(`Removed ${p} from contact list.`, m)).line.text);
        await until(() => !rowOf(p) && !st.buddies.has(p), `${p}'s row gone`);
        added.splice(added.indexOf(p), 1);
      }
      return { pass: true, lines };
    });
  } catch (e) {
    out.error = (e as Error).message;
  } finally {
    (frame as HTMLIFrameElement | null)?.remove();
    for (const p of added) hud.send.removeBuddy(p);
  }
  out.pass = !out.error && Object.values(steps).length === 8 && Object.values(steps).every((s: any) => s.pass);
  log(`buddylist e2e: ${JSON.stringify(out)}`);
  return out;
}
