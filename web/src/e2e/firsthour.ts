/**
 * `play.html?e2e=firsthour` (docs/HOSTING.md "Front door"): a new player's first hour, from the front door, on a dev
 * pair whose hds runs the account API (MXO_SIGNUP_HTTP=1, as ?e2e=frontdoor). It chains the checks that already exist
 * and asserts the client saw no protocol problems (`problems: []`) after each step:
 *   1. frontdoor — sign up, change the password, log in through the card, create a character, reach the world
 *                  (src/frontdoor/e2e.ts);
 *   2. chat      — an area line (the server echoes it to us) and a tell to the dev observer (WebWatcher receives it);
 *   3. mission   — Tyndall's Courier to its reward (src/game/mission-e2e.ts), then a second mission accepted and left
 *                  open for the relog;
 *   4. vendor    — the nearest vendor NPC opened as a player does (src/ui/s8social/e2e.ts openNearestVendor), the
 *                  cheapest item we can afford and wear bought, then worn (the Inventory's double-click path);
 *   5. travel    — a hardline trip to another district (play.ts hardlineTrip, as ?e2e=travel);
 *   6. relog     — log out (the 30 s jack-out, back to the login card), log in again, enter the world: the position,
 *                  district, bag and worn items, money and experience are what they were; the open mission shows again
 *                  once back in its district (hds announces it only there: MissionRuntime.Reannounce).
 * Sends no `?` dev commands.
 */
import type { Hud } from '../ui/index';
import type { ProxyClient } from '../net/client';
import type { MissionMount } from '../game/mission-mount';
import type { NavWorld, NavHit } from '../world/nav';
import type { SocialMount } from '../ui/s8social/mount';
import { openNearestVendor } from '../ui/s8social/e2e';
import { currentItems } from '../ui/items';
import { isWorn } from '../net/items';
import { parseChatLine } from '../net/game';
import { affordable, otherDistrict, persistedDiff, problemsSince, type Persisted, type ProblemMark } from './firsthour-lib';

type V3 = [number, number, number];
type Result = Record<string, unknown> & { pass: boolean };

export interface FirstHourHooks {
  log(s: string): void;
  /** ?e2e=frontdoor's run; `account` hears the account's name and its (changed) password, for the relog. */
  frontdoor(account: (username: string, password: string) => void): Promise<Record<string, unknown>>;
  client(): ProxyClient | undefined;
  hud(): Hud | undefined;
  social(): SocialMount | undefined;
  missions(): MissionMount | undefined;
  feet(): V3 | null;
  walkTo(x: number, z: number): Promise<unknown>;
  /** The nav mesh, to route a walk around what stands in the way (a straight walk stops at the first wall). */
  nav(): NavWorld;
  props?(): { drawnNear(pos: readonly number[], radius?: number): any[] } | undefined;
  /** The current district's logical id (1 Richland, 2 Downtown, 3 International), null outside the three. */
  district(): number | null;
  /** play.ts hardlineTrip: the nearest booth, its menu, travel; where the server put us. */
  travel(to: { logical: number; hardline: number }): Promise<Record<string, any>>;
  /** The logout action (jack-out, then back to the login card). */
  logout(): Promise<void>;
  /** The card's Log in (reads #user and #pass). */
  login(): Promise<{ characters: { handle: string; charId: number }[] }>;
  enter(charId: number, handle: string): Promise<void>;
  /** The observer's handle (null when the pair runs without one). */
  observer(): string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(100);
  }
}
const click = (el: HTMLElement | undefined, what: string) => { if (!el) throw new Error('no widget ' + what); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); };

/** Walks to (x, z) as a player steers: along a nav route when one is found (as the mission e2e's legs), then straight. */
async function routedWalk(h: FirstHourHooks, x: number, z: number) {
  const from = h.feet();
  if (!from) return;
  const centre = (n: NavHit): [number, number] => {
    const e = n.poly.edges; let cx = 0, cz = 0;
    for (const p of e) { cx += p.x; cz += p.z; }
    return [cx / e.length + n.sector.originX, cz / e.length + n.sector.originZ];
  };
  const r = h.nav().route(from, (n) => {
    if (Math.abs(n.floorY + 95 - from[1]) > 250) return null;
    const [cx, cz] = centre(n), d = Math.hypot(cx - x, cz - z);
    return d < 100 ? Infinity : -d;
  }, 20000);
  for (const [wx, wz] of r?.waypoints ?? []) {
    await h.walkTo(wx, wz);
    const f = h.feet()!;
    if (Math.hypot(f[0] - wx, f[2] - wz) > 40) break;
  }
  await h.walkTo(x, z);
}

// ---------------------------------------------------------------- the run
export async function firstHourE2e(h: FirstHourHooks): Promise<Result> {
  const out: Result = { pass: false, steps: {} as Record<string, Result> };
  const steps = out.steps as Record<string, Result>;
  let mark: ProblemMark | null = null;
  let account: { username: string; password: string } | null = null;
  let character: { charId: number; handle: string } | null = null;

  const step = async (name: string, f: () => Promise<Record<string, unknown> & { pass: boolean }>) => {
    const t = performance.now();
    let r: Result;
    try { r = await f(); } catch (e) { r = { pass: false, error: (e as Error).message }; }
    const c = h.client();
    const p = problemsSince(mark, c, c ? [...c.problems] : []);
    mark = p.mark;
    r = { ...r, problems: p.problems, ms: Math.round(performance.now() - t) };
    r.pass = r.pass && p.problems.length === 0;
    steps[name] = r;
    h.log(`firsthour ${name}: ${r.pass ? 'pass' : 'FAIL'} ${JSON.stringify(r).slice(0, 600)}`);
    return r.pass;
  };
  const hud = () => { const x = h.hud(); if (!x) throw new Error('no HUD'); return x; };
  const snapshot = (): Persisted => {
    const st = hud().state;
    return {
      district: h.district(), pos: h.feet() ? ([...h.feet()!] as V3) : null,
      items: [...st.inventory.values()].map((i) => `${i.slot}:${i.goid}:${i.count}`).sort(),
      info: st.info, exp: st.exp, level: st.self.level, mission: h.missions()?.state.active?.title ?? null,
    };
  };

  // 1. The front door: sign up, log in, create, enter.
  const ok1 = await step('frontdoor', async () => {
    const fd = await h.frontdoor((username, password) => { account = { username, password }; });
    const w = fd.world as { handle?: string; charId?: number } | undefined;
    if (w?.handle && w.charId) character = { charId: w.charId, handle: w.handle };
    return { ...fd, pass: !!fd.pass && !!account && !!character };
  });
  if (!ok1 || !character || !account) { out.error = 'the front door failed'; return out; }
  const me = character as { charId: number; handle: string };
  await sleep(2000); // the HUD and the views around the spawn

  // 2. Chat: an area line (the server echoes it back) and a tell to the observer.
  await step('chat', async () => {
    const c = h.client()!, st = hud().state, tag = Date.now().toString(36);
    const at = st.chat.length, rpcAt = c.rpcs.length;
    hud().core.submitChat(`hello from ${tag}`, 'area');
    const area = await until(() => st.chat.slice(at).find((e) => e.line.channel === 'area' && e.line.text === `hello from ${tag}`), 'our area line back from the server', 8000).catch(() => null);
    const obs = h.observer();
    let tell: unknown = 'no observer';
    if (obs) {
      hud().core.submitChat(`/tell ${obs} first hour ${tag}`, 'area');
      tell = await until(() => c.rpcs.slice(rpcAt).some((r) => {
        if (r.src !== 'observer') return false;
        const l = parseChatLine(r.bytes);
        return !!l && l.channel === 'tell' && l.from === me.handle && l.text === `first hour ${tag}`;
      }), `${obs} to receive the tell`, 8000).catch(() => false);
    }
    return { area: !!area, areaFrom: (area as any)?.line.from ?? null, tell, pass: !!area && tell !== false };
  });

  // 3. A first mission from a contact, to its reward; then a second one accepted and left open for the relog.
  await step('mission', async () => {
    const m = h.missions();
    if (!m) throw new Error('missions did not mount');
    const st = hud().state;
    const before = { info: st.info, exp: st.exp, level: st.self.level };
    const r = await m.e2e();
    const after = { info: st.info, exp: st.exp, level: st.self.level };
    // The reward shows: the summary box, and the experience and information totals moved.
    const end = r.end;
    const rewarded = after.exp > before.exp && after.info >= before.info;
    // Another of Tyndall's, accepted from the same contact, left open (it must still be open after the relog).
    const ms = m.state;
    const since = performance.now();
    ms.call(1);
    const list = await until(() => ms.lastList && ms.lastList.at >= since && ms.lastList.done && ms.lastList, 'the offers (80 95/96/97)');
    const entry = list.entries.find((e) => !e.plot && e.title !== r.mission) ?? list.entries[0];
    let open: string | null = null;
    if (entry) {
      ms.details(list.txn, entry.index);
      await until(() => ms.info && ms.info.at >= since && ms.info, 'the mission details (80 99)');
      ms.accept();
      open = (await until(() => ms.active, 'the second mission accepted (80 9c)')).title;
    }
    return { courier: { pass: r.pass, error: r.error ?? null, end, ms: r.ms, legs: r.legs.length, placed: r.legs.filter((l) => l.placed).length, problems: r.problems },
      before, after, rewarded, offers: list.entries.map((e) => e.title), open, pass: r.pass && rewarded && !!open };
  });

  // 4. A vendor: buy the cheapest thing we can afford and wear, and wear it.
  await step('vendor', async () => {
    const social = h.social(), c = h.client();
    if (!social || !c) throw new Error('social layer did not mount');
    const H = hud(), st = H.state, model = social.model;
    const opened = await openNearestVendor({ social, hud: H, client: c, feet: () => h.feet()!, walkTo: (x, z) => routedWalk(h, x, z), props: h.props });
    const stock = await Promise.all(opened.v.items.map(async (goid) => ({ goid, price: (await H.data.item(goid)).price ?? 0 })));
    const money0 = st.info;
    const tried: unknown[] = [];
    let worn: { goid: number; price: number; slot: number } | null = null;
    for (const pick of affordable(stock, money0).slice(0, 4)) {
      const t = performance.now(), info0 = st.info;
      const bag0 = new Set([...st.inventory.values()].filter((i) => i.goid === pick.goid).map((i) => i.slot));
      social.vendor.sel = { kind: 'stock', id: pick.goid }; social.vendor.render();
      click(social.vendor.win!.view.node('Vendor_Buy')?.el, 'Vendor_Buy');
      const bought = await until(() => model.vendorLog.find((x) => x.at > t && (x.kind === 'buy' || x.kind === 'refused')), 'the purchase (81 0f)', 8000);
      if (bought.kind !== 'buy') { tried.push({ ...pick, refused: true }); continue; }
      const item = await until(() => [...st.inventory.values()].find((i) => i.goid === pick.goid && !bag0.has(i.slot) && !isWorn(i.slot)), 'the bought item in the bag (5e)', 8000);
      await until(() => st.info === info0 - bought.price, 'the money to go down by the price', 8000).catch(() => null);
      const paid = info0 - st.info;
      // Wear it: the Inventory's double-click (63 <slot> 6b, any matching slot).
      H.toggle('inventory', true);
      const inv = await until(() => currentItems?.inventory, 'the Inventory window');
      inv.activate(item.slot);
      const on = await until(() => [...st.inventory.values()].find((i) => i.goid === pick.goid && isWorn(i.slot)), `item ${pick.goid} worn`, 6000).catch(() => null);
      tried.push({ ...pick, paid, from: item.slot, wornIn: on ? '0x' + on.slot.toString(16) : null });
      if (on) { worn = { ...pick, slot: on.slot }; break; }
    }
    social.vendor.close();
    H.toggle('inventory', false);
    return { npc: opened.npcInfo, stock: stock.length, money: money0, tried, worn, pass: !!worn && opened.usedRecord };
  });

  // 5. A hardline to another district.
  await step('travel', async () => {
    const from = h.district();
    const to = otherDistrict(from);
    const r = await h.travel(to);
    return { from, to, ms: r.ms, sector: r.sector, spotDelta: r.spotDelta, arrived: h.district(), pass: !!r.pass && h.district() === to.logical };
  });

  // 6. Log out and back in: all of it persisted.
  await step('relog', async () => {
    await sleep(1500);
    const before = snapshot();
    const t0 = performance.now();
    await h.logout();
    const loggedOutMs = Math.round(performance.now() - t0);
    const user = document.getElementById('user') as HTMLInputElement, pass = document.getElementById('pass') as HTMLInputElement;
    user.value = account!.username; pass.value = account!.password;
    const auth = await h.login();
    const listed = auth.characters.find((c) => c.handle === me.handle);
    if (!listed) throw new Error(`${me.handle} not on the character list (${auth.characters.map((c) => c.handle)})`);
    await h.enter(listed.charId, listed.handle);
    // The bag and the money come in after the world: wait for them, with a ceiling.
    const same = (x: Persisted) => persistedDiff({ ...before, mission: null }, { ...x, mission: null });
    await until(() => same(snapshot()).length === 0, 'the character as it was', 15000).catch(() => null);
    const after = snapshot();
    const diff = same(after);
    // The open mission: hds announces it only in the mission's own district (MissionRuntime.Reannounce), so a player who
    // logs in elsewhere sees no mission until they go back there. Go back by hardline, as they would, and see it again.
    const ms = h.missions()?.state;
    let mission: Record<string, unknown> = { before: before.mission, atLogin: ms?.active?.title ?? null };
    if (before.mission && !ms?.active) {
      await sleep(3000);
      mission.atLogin = ms?.active?.title ?? null;
      if (!ms?.active) {
        const back = await h.travel(otherDistrict(h.district()));
        const seen = await until(() => h.missions()?.state.active?.title, 'the mission announced back in its district', 15000).catch(() => null);
        mission = { ...mission, wentBackTo: back.to, afterReturn: seen ?? null };
      }
    }
    const missionOk = (mission.afterReturn ?? mission.atLogin) === before.mission;
    return { loggedOutMs, before, after, diff, mission, pass: diff.length === 0 && missionOk };
  });

  out.pass = Object.values(steps).every((s) => s.pass);
  h.log('firsthour e2e: ' + (out.pass ? 'pass' : 'FAIL'));
  return out;
}
