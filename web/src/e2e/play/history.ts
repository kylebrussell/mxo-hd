/**
 * ?e2e=history (docs/PERF.md frame round 25): the proxy client keeps a bounded history in play, and what reads it still
 * works once the oldest records are gone. Run with small caps so they are reached within the check:
 *
 *   play.html?e2e=history&clientcaps=views:100,rpcs:200,creations:60
 *
 * 1. Stands until more view lists than the views cap have arrived; asks the server `?sector` until the RPCs pass theirs.
 * 2. Each stream holds exactly its cap of the newest records, `length` still counts them all, and `at(-1)` is the last.
 * 3. After the wrap: a request and its answer through `mark = rpcs.length … slice(mark)` (play.ts enterLoaded and the
 *    e2e waits); the HUD state built at select still has the character and its inventory; the HUD's chat log got the
 *    replies (listeners read `at(-1)`).
 */
import type { PlayE2e } from '../registry';
import { parseChat } from '../../net/protocol';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isSector = (text: string | undefined) => !!text && /^(Sector |No sector)/.test(text);

const run: PlayE2e = async (c) => {
  const client = c.play.client(), st = c.hud.state;
  const t0 = performance.now();
  const before = { name: st.self.name, level: st.self.level, inventory: st.inventory.size };
  const until = async (f: () => boolean, ms: number) => { const end = performance.now() + ms; while (!f() && performance.now() < end) await sleep(250); return f(); };

  // 1. past every cap
  const viewsWrapped = await until(() => client.views.length > client.views.capacity + 20, 180000);
  let asks = 0;
  while (client.rpcs.length <= client.rpcs.capacity + 20 && asks < 600) { client.chat('?sector'); asks++; await sleep(120); }
  await sleep(1500); // the last answers
  const rpcsWrapped = client.rpcs.length > client.rpcs.capacity;

  // 2. bounded, newest kept
  const stream = (h: typeof client.rpcs | typeof client.views | typeof client.creations | typeof client.problems) => ({
    length: h.length, retained: h.retained, capacity: h.capacity, dropped: h.dropped,
    bounded: h.retained === Math.min(h.length, h.capacity) && [...h].length === h.retained,
  });
  const streams = { rpcs: stream(client.rpcs), views: stream(client.views), creations: stream(client.creations), problems: stream(client.problems) };
  const newest = client.rpcs.at(-1) === client.rpcs.slice(-1)[0] && client.rpcs.at(client.rpcs.first - 1) === undefined;

  // 3. after the wrap
  const sectorLines = () => st.chat.filter((e) => isSector(e.line.text)).length;
  const linesBefore = sectorLines();
  const mark = client.rpcs.length;
  client.chat('?sector');
  const reply = await client.waitFor(() => client.rpcs.slice(mark).find((r) => r.src === 'self' && isSector(parseChat(r.bytes)?.text)), 'the ?sector reply', 10000).catch(() => null);
  await sleep(300);
  const after = { name: st.self.name, level: st.self.level, inventory: st.inventory.size };
  const hudKept = after.name === before.name && !!after.name && after.level === before.level && after.inventory === before.inventory;
  const chatLogged = sectorLines() > linesBefore;

  const checks = {
    viewsWrapped, rpcsWrapped, bounded: Object.values(streams).every((s) => s.bounded), newest,
    markSliceAfterWrap: !!reply, hudKept, chatLogged,
  };
  c.log(`history e2e: ${JSON.stringify(checks)} ${asks} asks, streams ${JSON.stringify(streams)}`);
  return {
    pass: Object.values(checks).every(Boolean), checks, streams, asks, before, after,
    reply: reply ? parseChat(reply.bytes)?.text : null, ms: Math.round(performance.now() - t0),
  };
};
export default run;
