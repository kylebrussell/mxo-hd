/**
 * play.html?e2e=parity: lane OpusWebParity's features against a disposable server (MXO_DEV_COMMANDS=1). Each step acts
 * through the stock windows (their widgets are clicked) and checks the server's answer. `&steps=subway,…` picks steps.
 *
 *   subway — `?subway` opens the nearest station's map (81 3a → 81 3d, 81 3e countdown); Cancel (81 3b) closes it;
 *            again, pick another station of the line and Accept (81 3c): the world reloads (81 07 … 06) and we stand
 *            at that station; then E on the subway car there (80 c7 … 02) opens the map without the dev command.
 */
import type { ProxyClient } from '../../net/client';
import type { Hud } from '../index';
import type { ParityMount } from './mount';
import { isStation } from './subway-model';

type V3 = [number, number, number];
export interface ParityE2eOptions {
  /** The live mount: play.ts remounts it on every world load (startSocial), so a ride replaces it. */
  parity(): ParityMount | undefined;
  hud: Hud;
  client: ProxyClient;
  feet(): V3 | null;
  log(s: string): void;
}
const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}
export const clickWidget = (el: Element | undefined | null, what: string) => { if (!el) throw new Error('no widget ' + what); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); };

export async function parityE2e(o: ParityE2eOptions) {
  const { hud, client, log } = o;
  const out: Record<string, any> = { steps: {} as Record<string, any> };
  const want = (params.get('steps') ?? 'subway').split(',');
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    if (!want.includes(name)) return;
    const t = performance.now();
    try { const r = await f(); out.steps[name] = { ...r, ms: Math.round(performance.now() - t) }; log(`parity e2e ${name}: ${JSON.stringify(r)}`); }
    catch (e) { out.steps[name] = { pass: false, error: (e as Error).message, ms: Math.round(performance.now() - t) }; log(`parity e2e ${name} failed: ${(e as Error).message}`); }
  };
  const chat = (t: string) => hud.core.submitChat(t, 'area');
  const serverRecordAfter = (since: number, op: [number, number]) => client.rpcs.find((r) => r.src === 'self' && r.at >= since && r.bytes[0] === op[0] && r.bytes[1] === op[1]);

  await step('subway', async () => {
    let parity = o.parity()!, m = parity.subway;
    const r: Record<string, unknown> = {};
    const widget = (name: string) => parity.subwayWin.win?.view.node(name)?.el;
    // 1. Open (dev ?subway: the nearest station of the district, wherever we stand) and cancel.
    let t = performance.now();
    chat('?subway');
    await until(() => m.isOpen && parity.subwayWin.win?.isOpen, 'the subway map (81 3a, SubwayMapUI.uia)', 15000);
    r.open = { ms: Math.round(performance.now() - t), here: m.here, sent3d: m.log.some((l) => l.what.startsWith('open at')) };
    await until(() => m.countdown < 60, 'the departure countdown (81 3e)', 6000);
    r.countdown = parity.subwayWin.win!.view.node('TimeToDeparture')?.el.textContent ?? m.countdown;
    clickWidget(widget('Cancel'), 'Cancel');
    await until(() => !m.isOpen && !parity.subwayWin.win?.isOpen, 'the map to close after Cancel', 3000);
    r.cancel = true;
    await sleep(500);

    // 2. Open again, pick another station of our line and ride (Accept).
    t = performance.now();
    chat('?subway');
    await until(() => m.isOpen, 'the subway map again', 15000);
    const v = m.view!, here = m.here!;
    const line = v.lines.find((l) => l.index === here.line)!;
    const to = line.connectors.find((c) => c.index !== here.connector && isStation(line, c, v.world));
    if (!to) throw new Error(`line ${here.line} has no other station`);
    await m.pick(line.index, to.index);
    if (!m.selected) throw new Error('the pick was not selected');
    const before = o.feet();
    t = performance.now();
    clickWidget(widget('GO'), 'GO (Accept)');
    await until(() => serverRecordAfter(t, [0x81, 0x07]), 'the world reset (81 07) after 81 3c', 10000);
    await until(() => { const f = o.feet(); return f && Math.hypot(f[0] - to.pos[0], f[2] - to.pos[2]) < 600 && serverRecordAfter(t, [0x06, 0x0e]) ? f : null; }, 'arrival at the picked station', 60000, 250);
    const f = o.feet()!;
    r.ride = { to: `${v.world}/${line.index}/${to.index}`, ms: Math.round(performance.now() - t), from: before?.map(Math.round), at: f.map(Math.round), off: Math.round(Math.hypot(f[0] - to.pos[0], f[2] - to.pos[2])) };

    // 3. The subway car at the arrival platform: E on it (80 c7 … 02 00) opens the map without the dev command.
    // Wait for the arrival world to finish loading (its parity remount), else the map opens in the mount it replaces.
    const rideMount = parity;
    parity = await until(() => { const p = o.parity(); return p && p !== rideMount ? p : null; }, 'the arrival world to finish loading', 30000, 100);
    m = parity.subway;
    let car = await until(() => parity.subwayCars(o.feet() ?? f)[0], 'a subway car view near the platform', 30000, 250).catch(() => null);
    if (car) {
      // The cars cycle: one that is pulling away gets no 81 3a. Use the nearest car again (a car at the platform, within
      // the 900 reach, first) until the map opens, as a player would press E again.
      t = performance.now();
      const tries: { view: number; d: number }[] = [];
      for (;;) {
        const near = parity.subwayCars(o.feet() ?? f);
        car = near.find((c) => c.d <= 900) ?? near[0] ?? car!;
        tries.push({ view: car.view, d: Math.round(car.d) });
        parity.useSubwayCar(car.view, car.spawn);
        if (await until(() => m.isOpen, 'the map from the car (81 3a)', 2500).then(() => true, () => false)) break;
        if (performance.now() - t > 30000) throw new Error(`no 81 3a after ${tries.length} uses of a car: ${JSON.stringify(tries)}`);
        await sleep(500);
      }
      r.car = { view: car.view, d: Math.round(car.d), ms: Math.round(performance.now() - t), tries, here: m.here };
      clickWidget(widget('Cancel'), 'Cancel');
      await until(() => !m.isOpen, 'the map to close', 3000);
    } else r.car = 'no subway car view within reach';
    return { pass: !!car, ...r };
  });

  out.pass = Object.values(out.steps).every((s: any) => s.pass);
  return out;
}
