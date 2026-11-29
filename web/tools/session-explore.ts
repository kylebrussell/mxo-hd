/**
 * Live exploration of the session lifecycle against the disposable dev server (proxy --observer, MXO_DEV_COMMANDS=1):
 * enter the world, travel by hardline (81 8e) to another district and back, die and respawn through the Loading Area,
 * jack out (80 fc 02, 30 s), and time how long the server takes to release the character afterwards. Prints every
 * RPC opcode the server sends (with sizes), and writes all proxy events as JSON lines to the output file (keep it
 * outside the repo: it is server traffic).
 *
 *   NODE_OPTIONS=--experimental-websocket npx vite-node tools/session-explore.ts <out.jsonl> [ws url] [steps]
 *   steps: comma list of travel, respawn, jackout, close (default travel,respawn,jackout)
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { ProxyClient, ProxyEvent } from '../src/net/client';
import { RPC, hex, parseChat, parseLoadWorld, parsePosition } from '../src/net/protocol';
import { opcodeOf } from '../src/net/game';
import * as S from '../src/net/session';

const out = process.argv[2];
if (!out) throw new Error('usage: session-explore.ts <out.jsonl> [ws url] [steps]');
const url = process.argv[3] ?? `ws://127.0.0.1:${process.env.MXO_PROXY_PORT ?? 5191}/ws`;
const steps = (process.argv[4] ?? 'travel,respawn,jackout').split(',');
const t0 = performance.now();
writeFileSync(out, '');
const T = () => ((performance.now() - t0) / 1000).toFixed(2);
const log = (o: object) => appendFileSync(out, JSON.stringify({ t: Math.round(performance.now() - t0), ...o }) + '\n');
const note = (text: string) => { console.log(`[${T()}s] ${text}`); log({ t2: 'note', text }); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const c = await ProxyClient.connect(url);
c.on((e: ProxyEvent) => {
  if (e.t === 'hello') return;
  log({ e });
  if (e.t === 'rpc' && e.src === 'self') {
    const r = c.rpcs[c.rpcs.length - 1].bytes;
    const op = opcodeOf(r);
    const chat = parseChat(r);
    if (op !== 0x2e || chat) console.log(`[${T()}s]   <- ${op.toString(16).padStart(2, '0')} (${r.length} B)${chat ? ': ' + chat.text.slice(0, 140) : ' ' + hex(r.subarray(0, 24))}`);
  }
  if (e.t === 'creation' && e.src === 'self' && e.view === 2) console.log(`[${T()}s]   <- self creation at ${parsePosition(e.attrs.Position)?.map((v) => v.toFixed(0))}`);
  if (e.t === 'error') console.log(`[${T()}s]   proxy error: ${e.text}`);
});
const send = (b: Uint8Array, what: string) => { log({ sent: 'rpc', what, hex: hex(b) }); console.log(`[${T()}s]   -> ${hex(b)} (${what})`); c.rpc(b); };
const rpcAfter = (i: number, pred: (b: Uint8Array) => boolean, what: string, ms = 40000) =>
  c.waitFor(() => c.rpcs.slice(i).find((r) => r.src === 'self' && pred(r.bytes)), what, ms);
const selfAfter = (i: number, ms = 30000) => c.waitFor(() => c.creations.slice(i).find((x) => x.src === 'self' && x.view === 2), 'self creation', ms);

const auth = await c.login('webrunner', 'x');
const me = auth.characters.find((x) => x.handle === 'WebRunner') ?? auth.characters[0];
note(`login ok, selecting ${me.handle} (${me.charId})`);
async function select() {
  const t = performance.now();
  for (let attempt = 0; ; attempt++) {
    try { await c.select(me.charId); return performance.now() - t; } catch (err) {
      if (attempt > 60) throw err;
      await sleep(1000);
    }
  }
}
await select();
const w = await c.waitFor(() => c.rpcs.map((r) => parseLoadWorld(r.bytes)).find((x) => x), 'world load');
note('world ' + w.metr);
send(S.hardlineStatusRecord(1), '6c Slums (before 05, as retail does at the LA)');
send(new Uint8Array([0x05]), 'spawn ready');
let self = await selfAfter(0);
send(new Uint8Array([0x0c, 0x01]), 'loading complete');
note('spawned at ' + parsePosition(self.attrs.Position));

/** 81 07 -> 81 08 -> [81 09] 06 -> 05 -> self creation (unless the Loading Area). */
async function followWorldChange(i: number, what: string) {
  const t = performance.now();
  await rpcAfter(i, S.isWorldReset, '81 07');
  const tReset = performance.now() - t;
  const j = c.rpcs.length, k = c.creations.length;
  send(S.readyWorldChangeRecord(), '81 08 ready for the world change');
  const load = await rpcAfter(j, (b) => !!parseLoadWorld(b), '06 after the reset');
  const lw = parseLoadWorld(load.bytes)!;
  const district = S.loadWorldDistrict(load.bytes);
  note(`${what}: 81 07 after ${tReset.toFixed(0)} ms; 06 ${lw.metr} (district ${district}) after ${(performance.now() - t).toFixed(0)} ms`);
  if (district === S.LOADING_AREA) {
    send(S.hardlineStatusRecord(1), '6c Slums');
    send(new Uint8Array([0x05]), 'spawn ready (LA)');
    return { metr: lw.metr, district, self: null };
  }
  send(new Uint8Array([0x05]), 'spawn ready');
  const s = await selfAfter(k);
  send(new Uint8Array([0x0c, 0x01]), 'loading complete');
  note(`${what}: self spawn at ${parsePosition(s.attrs.Position)?.map((v) => v.toFixed(0))} after ${(performance.now() - t).toFixed(0)} ms`);
  return { metr: lw.metr, district, self: s };
}
async function sector() {
  const i = c.rpcs.length;
  c.chat('?sector');
  const r = await rpcAfter(i, (b) => /^(Sector |No sector)/.test(parseChat(b)?.text ?? ''), '?sector', 8000).catch(() => null);
  return r ? parseChat(r.bytes)!.text : null;
}

note('?sector: ' + (await sector()));
if (steps.includes('travel')) {
  // Slums 48 "Richland.Mara (West)" -> Downtown 7 "South Vauxton (Central)", then back to Slums 49.
  let i = c.rpcs.length;
  send(S.hardlineTeleportRecord(48, 1, 7, 2), '81 8e Slums 48 -> Downtown 7');
  await followWorldChange(i, 'to Downtown');
  await sleep(1500);
  note('?sector: ' + (await sector()));
  i = c.rpcs.length;
  send(S.hardlineTeleportRecord(7, 2, 49, 1), '81 8e Downtown 7 -> Slums 49');
  await followWorldChange(i, 'back to the Slums');
  await sleep(1500);
  note('?sector: ' + (await sector()));
}
if (steps.includes('respawn')) {
  let i = c.rpcs.length;
  c.chat('?die');
  await sleep(1500);
  send(new Uint8Array([0x81, 0x4c]), '81 4c respawn');
  const fin = await rpcAfter(i, (b) => !!S.parseExitFinish(b), '80 fd');
  note('respawn: ' + S.parseExitFinish(fin.bytes));
  i = c.rpcs.length;
  send(S.gameFinishRecord(1), '80 fe 01');
  const la = await followWorldChange(i, 'to the Loading Area');
  const st = await rpcAfter(0, (b) => !!S.parseHardlineStatus(b), '6d').catch(() => null);
  note('6d: ' + (st ? JSON.stringify(S.parseHardlineStatus(st.bytes)).slice(0, 200) : 'none'));
  await sleep(1000);
  i = c.rpcs.length;
  send(S.laSelectRecord(1, 48), '80 ff Slums 48');
  await followWorldChange(i, 'out of the Loading Area');
  await sleep(1500);
  note('?sector: ' + (await sector()));
  void la;
}
if (steps.includes('jackout')) {
  const i = c.rpcs.length;
  const t = performance.now();
  send(S.exitConfirmRecord(2), '80 fc 02 jack out');
  const fin = await rpcAfter(i, (b) => !!S.parseExitFinish(b), '80 fd', 45000);
  note(`jack-out: 80 fd (${S.parseExitFinish(fin.bytes)}) after ${(performance.now() - t).toFixed(0)} ms`);
  send(S.gameFinishRecord(0), '80 fe 00 quit');
  await sleep(300);
  const tq = performance.now();
  c.close();
  note('closed the sessions; timing the release…');
  const c2 = await ProxyClient.connect(url);
  await c2.login('webrunner', 'x');
  for (let attempt = 0; ; attempt++) {
    try { await c2.select(me.charId); break; } catch (err) {
      if (attempt > 90) throw err;
      await sleep(1000);
    }
  }
  note(`after a proper jack-out (80 fe 00) the character was released after ${(performance.now() - tq).toFixed(0)} ms`);
  c2.close();
}
if (steps.includes('close')) {
  const tq = performance.now();
  c.close();
  const c2 = await ProxyClient.connect(url);
  await c2.login('webrunner', 'x');
  for (let attempt = 0; ; attempt++) {
    try { await c2.select(me.charId); break; } catch (err) {
      if (attempt > 90) throw err;
      await sleep(1000);
    }
  }
  note(`after closing the socket the character was released after ${(performance.now() - tq).toFixed(0)} ms`);
  c2.close();
}
note('done');
process.exit(0);
