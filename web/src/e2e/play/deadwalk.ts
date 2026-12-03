/**
 * ?e2e=deadwalk: PARITY-GAPS #37, a dead character takes no movement input (src/game/dead-gate.ts; client.dll's
 * controller frame 0x62224650 skips its movers while IsDead, 0x62224ab7):
 *   alive        W walks: position updates go out (the control)
 *   dead         ?die, then W held for 2 s and Space: no position update, no jump, the feet stay put and hds sets
 *                nothing back (the web used to walk the corpse and hds put each step back, about ten a second)
 *   reconstruct  Reconstruct (81 4c) to the Loading Area, out through Richland.Mara (Central), and W walks again
 */
import type { PlayE2e } from '../registry';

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

const run: PlayE2e = async (c) => {
  const { hud, log } = c, st = hud.state;
  const play = (window as any).mxoPlay;
  const net = play.state.net as { feet: number[] | null; movesSent: number; ownPositions: unknown[] };
  const steps: Record<string, any> = {};
  const out: Record<string, unknown> = { steps };
  const key = (code: string, type: string) => window.dispatchEvent(new KeyboardEvent(type, { code, key: code === 'Space' ? ' ' : code.slice(3).toLowerCase(), bubbles: true }));
  const hold = async (code: string, ms: number) => { key(code, 'keydown'); await sleep(ms); key(code, 'keyup'); };
  const walk = async (ms: number) => {
    const m0 = net.movesSent, f0 = [...net.feet!], o0 = net.ownPositions.length;
    await hold('KeyW', ms);
    await sleep(800);
    const f1 = net.feet!;
    return { sent: net.movesSent - m0, moved: Math.round(Math.hypot(f1[0] - f0[0], f1[2] - f0[2])), setBack: net.ownPositions.length - o0 };
  };
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    try { steps[name] = await f(); } catch (e) { steps[name] = { pass: false, error: (e as Error).message }; }
    log(`deadwalk ${name}: ${JSON.stringify(steps[name])}`);
  };
  try {
    await until(() => net.feet && !st.self.isDead, 'a living character in the world', 20000);
    await step('alive', async () => {
      const w = await walk(700);
      return { pass: w.sent > 0 && w.moved > 100, ...w };
    });
    await step('dead', async () => {
      play.client.chat('?die');
      await until(() => st.self.isDead, 'IsDead after ?die', 10000);
      await sleep(2000); // the death's own placement settles
      const busy0 = play.moves.controller.busy;
      const w = await walk(2000);
      const j0 = net.movesSent;
      await hold('Space', 120);
      await sleep(600);
      const jumped = play.moves.controller.busy || net.movesSent !== j0;
      return { pass: st.self.isDead && w.sent === 0 && w.moved === 0 && w.setBack === 0 && !jumped && !busy0, ...w, jumped };
    });
    await step('reconstruct', async () => {
      const p = c.play.parity();
      if (!p.phase || !p.leaveLoadingArea || !p.district) throw new Error('no Loading Area hooks');
      const phase = p.phase, district = p.district;
      hud.send.respawn();
      await until(() => phase() === 'loadingArea', 'the Loading Area', 40000, 250);
      await sleep(1500);
      if (!p.leaveLoadingArea({ logical: 1, hardline: 152 })) throw new Error('leaving the Loading Area refused');
      await until(() => phase() === 'world' && district() === 1, 'back in Richland', 60000, 250);
      await until(() => !st.self.isDead && net.feet, 'alive again', 10000);
      await sleep(2500);
      // The hardline may face a wall: try the four headings until one walks.
      const tries: Record<string, number>[] = [];
      for (let i = 0; i < 4; i++) {
        const w = await walk(900);
        tries.push(w);
        if (w.sent > 0 && w.moved > 100) break;
        play.cam.yaw += Math.PI / 2;
      }
      const w = tries[tries.length - 1];
      return { pass: w.sent > 0 && w.moved > 100, ...w, tries: tries.length };
    });
  } catch (e) {
    out.error = (e as Error).message;
  }
  out.pass = !out.error && Object.keys(steps).length === 3 && Object.values(steps).every((s) => s.pass);
  log(`deadwalk e2e: ${JSON.stringify(out)}`);
  return out;
};
export default run;
