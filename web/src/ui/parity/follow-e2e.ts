/**
 * play.html?e2e=follow: PARITY-GAPS #36, Follow (./follow.ts) against the dev server's observer WebWatcher, who stands
 * still at the spawn:
 *   refusals  no target: "/follow" -> "You must select a target to follow."; "/follow <nobody>" -> "Target <nobody> could
 *             not be found."; our own name -> "You cannot follow yourself."
 *   menu      walk ~12 m away; WebWatcher's right-click PopupMenu.uia has "Follow" (CFlw); picking it walks us to within
 *             FollowTargetStopDistance (150) and we stand there, still following
 *   cancel    a movement key ends it
 *   command   walk away again; "/follow WebWatcher" brings us back
 */
import type { Hud } from '../index';
import type { WorldMenuController } from './world-menu-controller';
import type { FollowController } from './follow';

export interface FollowE2eOptions { hud: Hud; log(s: string): void; menu(): WorldMenuController | undefined }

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

export async function followE2e(o: FollowE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const play = (window as any).mxoPlay;
  const follow = () => play.follow as FollowController;
  const steps: Record<string, any> = {};
  const out: Record<string, unknown> = { steps };
  const lines = (from: number) => st.chat.slice(from).map((c) => c.line.text);
  const chat = (t: string) => hud.core.submitChat(t, 'area');
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    try { steps[name] = await f(); } catch (e) { steps[name] = { pass: false, error: (e as Error).message }; }
    log(`follow ${name}: ${JSON.stringify(steps[name])}`);
  };
  const feet = () => play.state.net.feet as number[];
  try {
    const w = await until(() => [...st.entities.values()].find((e) => e.kind === 'player' && e.name === 'WebWatcher' && e.pos), 'WebWatcher in view', 30000);
    const dist = () => Math.round(Math.hypot(w.pos![0] - feet()[0], w.pos![2] - feet()[2]));
    const away = async () => { await play.walkTo(w.pos![0] + 1200, w.pos![2] + 300); return dist(); };

    await step('refusals', async () => {
      hud.send.target(null);
      await until(() => st.target == null, 'no target', 3000);
      const at = st.chat.length;
      chat('/follow');
      chat('/follow NoSuchHandleX');
      chat(`/follow ${st.self.name}`);
      await sleep(300);
      const got = lines(at);
      const want = ['You must select a target to follow.', 'Target NoSuchHandleX could not be found.', 'You cannot follow yourself.'];
      return { pass: want.every((x) => got.includes(x)) && !follow().active, got };
    });
    await step('menu', async () => {
      const before = await away();
      const menu = o.menu();
      if (!menu) throw new Error('no world menu controller');
      await menu.openForTarget({ kind: 'player', view: w.view, spawn: w.spawn, name: w.name, isDead: false, pvp: false } as never, 320, 240);
      await until(() => menu.open, 'the player menu', 3000);
      const items = menu.items().map((i) => ({ action: i.action, fourcc: i.fourcc, text: i.text }));
      menu.clickAction('follow');
      const started = follow().active;
      await until(() => dist() < 260, 'to reach WebWatcher', 20000);
      await sleep(800);
      const stood = dist();
      const stillFollowing = follow().active;
      const item = items.find((i) => i.fourcc === 'CFlw');
      return { pass: item?.text === 'Follow' && started && stood <= 260 && stillFollowing, before, stood, stillFollowing, items };
    });
    await step('cancel', async () => {
      const ev = (type: string) => window.dispatchEvent(new KeyboardEvent(type, { code: 'KeyW', key: 'w', bubbles: true }));
      ev('keydown'); await sleep(150); ev('keyup'); await sleep(100);
      return { pass: !follow().active && follow().ended === 'moved', active: follow().active, ended: follow().ended };
    });
    await step('command', async () => {
      const before = await away();
      chat('/follow WebWatcher');
      const started = follow().active;
      await until(() => dist() < 260, 'to reach WebWatcher again', 20000);
      const stood = dist();
      follow().stop();
      return { pass: started && stood <= 260, before, stood };
    });
  } catch (e) {
    out.error = (e as Error).message;
  }
  out.pass = !out.error && Object.keys(steps).length === 4 && Object.values(steps).every((s) => s.pass);
  log(`follow e2e: ${JSON.stringify(out)}`);
  return out;
}
