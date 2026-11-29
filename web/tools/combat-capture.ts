/**
 * Live combat capture against the disposable dev server (proxy --observer with test mobs). Logs in through the proxy,
 * enters the world, walks next to a test NPC, targets it, opens close combat, changes tactic, uses an ability
 * (Cheap Shot) and lets the fight run until the NPC dies, then takes the loot. Every proxy event is written as one
 * JSON line, with the time since the start, to the output file (keep it outside the repo: it is server traffic).
 *
 *   MXO_PROXY_SERVER_ENV="MXO_MOBS=test;MXO_MOB_WANDER=0;MXO_AGGRO=0;MXO_DEV_COMMANDS=1" (proxy side, see proxy/DevServer.cs)
 *   NODE_OPTIONS=--experimental-websocket npx vite-node tools/combat-capture.ts <out.jsonl> [ws url] [npc name] [kill|withdraw]
 *
 * Decode the result with tools/decode-combat.ts.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { ProxyClient, ProxyEvent } from '../src/net/client';
import { RPC, hex, parseLoadWorld, parsePosition, selfMoveViewList } from '../src/net/protocol';
import * as C from '../src/net/combat';

const out = process.argv[2];
if (!out) throw new Error('usage: combat-capture.ts <out.jsonl> [ws url] [npc name]');
const url = process.argv[3] ?? `ws://127.0.0.1:${process.env.MXO_PROXY_PORT ?? 5196}/ws`;
const npcName = process.argv[4] ?? 'Blackwoods';
/** 'kill' (default): fight to the death; 'withdraw': withdraw (44 01) after the ability instead. */
const mode = process.argv[5] ?? 'kill';
const t0 = performance.now();
writeFileSync(out, '');
const log = (o: object) => appendFileSync(out, JSON.stringify({ t: Math.round(performance.now() - t0), ...o }) + '\n');
const note = (text: string) => { console.log(`[${((performance.now() - t0) / 1000).toFixed(1)}s] ${text}`); log({ t2: 'note', text }); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The proxy has been seen to send a bare `null` frame; ProxyClient (not Stage 6's) would throw on it. Drop and log those.
const NativeWS = globalThis.WebSocket;
class TolerantWS extends NativeWS {
  addEventListener(type: string, fn: any, opts?: any) {
    if (type !== 'message') return super.addEventListener(type, fn, opts);
    return super.addEventListener('message', (m: MessageEvent) => {
      let v: unknown;
      try { v = JSON.parse(m.data as string); } catch { v = undefined; }
      if (!v || typeof v !== 'object') { log({ dropped: String(m.data).slice(0, 200) }); return; }
      fn(m);
    }, opts);
  }
}
(globalThis as any).WebSocket = TolerantWS;
const c = await ProxyClient.connect(url);
c.on((e: ProxyEvent) => { if (e.t !== 'hello') log({ e }); });
const sendRpc = (b: Uint8Array, what: string) => { log({ sent: 'rpc', what, hex: hex(b) }); c.rpc(b); };
const sendView = (b: Uint8Array, what: string) => { log({ sent: 'view', what, hex: hex(b) }); c.view(b); };

const auth = await c.login('webrunner', 'x');
const me = auth.characters.find((x) => x.handle === 'WebRunner') ?? auth.characters[0];
note(`login ok, selecting ${me.handle} (${me.charId})`);
for (let attempt = 0; ; attempt++) {
  try { await c.select(me.charId); break; } catch (err) {
    if (attempt > 8) throw err;
    note('select failed (' + (err as Error).message + '), retrying in 5 s'); await sleep(5000);
  }
}
const world = await c.waitFor(() => c.rpcs.map((r) => parseLoadWorld(r.bytes)).find((w) => w), 'world load');
note('world ' + world.metr);
sendRpc(new Uint8Array([0x05]), 'spawn ready');
const self = await c.waitFor(() => c.creations.find((x) => x.src === 'self' && x.view === 2), 'self creation', 30000);
const spawn = parsePosition(self.attrs.Position)!;
note(`spawned at ${spawn.map((v) => v.toFixed(0)).join(',')}`);
sendRpc(new Uint8Array([0x0c, 0x01]), 'loading complete');
await sleep(1500);

// Walk to the test NPC cluster (Blackwoods at 24499,495,-1498 in mob_just_some_and_winter.csv): the server accepts the
// positions the client sends, so a straight line at 10 Hz in big steps gets there quickly.
const target = [24350, 495, -1498];
const steps = 30;
for (let i = 1; i <= steps; i++) {
  const f = i / steps;
  const p = spawn.map((v, k) => v + (target[k] - v) * f);
  sendView(selfMoveViewList(p[0], p[1], p[2], 64), 'walk');
  await sleep(100);
}
note('arrived near the NPC cluster; waiting for creations');
const npc = await c.waitFor(() => c.creations.filter((x) => x.src === 'self' && x.name === npcName && x.goid === 599).at(-1), npcName + ' creation', 30000);
const handle = C.handleOf(npc.view, npc.spawn);
note(`${npcName}: view ${npc.view} spawn ${npc.spawn} handle 0x${handle.toString(16)} attrs ${Object.keys(npc.attrs).join(',')}`);

// Lower nearby NPCs' health so the fight ends in a few rounds (dev command).
if (mode === 'kill') c.chat('?weaken 150');
await sleep(800);
sendRpc(C.encodeTarget(npc.view, npc.spawn), 'target');
await sleep(300);
sendRpc(C.encodeCloseCombat(handle, { forcedInterlock: 1, weaponSlot: 0x6b }), 'close combat');
note('close combat requested');
await sleep(6000);
sendRpc(C.encodeTactic(C.Tactic.Power), 'tactic power');
note('tactic -> Power');
await sleep(3000);
sendRpc(C.encodeAbilityUse({ ability: 198, target: handle }), 'Cheap Shot');
note('Cheap Shot used');
if (mode === 'withdraw') { await sleep(5000); sendRpc(C.encodeLeaveCombat(true), 'withdraw'); note('withdraw requested (44 01)'); }

// Wait for the NPC's death (its view gets IsDead / the server ends the fight), or give up after 90 s.
const deadline = performance.now() + 90000;
let died = false;
while (performance.now() < deadline) {
  await sleep(500);
  const ended = c.rpcs.some((r) => r.src === 'self' && r.bytes[0] === 0x46 && r.bytes.length >= 6 && r.bytes[5] === 0x00);
  if (ended) { died = true; break; }
}
note(died ? 'fight ended (46 .. 00)' : 'timed out waiting for the fight to end');
await sleep(4000);
// Take the loot if a loot window came (81 19); CLIENT_LOOT_ALL is 81 17.
if (c.rpcs.some((r) => r.bytes[0] === 0x81 && r.bytes[1] === 0x19)) { sendRpc(new Uint8Array([0x81, 0x17]), 'loot all'); note('loot all'); }
await sleep(12000); // the out-of-combat reset comes ~10 s after the fight
note('done; closing');
c.close();
await sleep(500);
process.exit(0);
