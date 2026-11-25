/**
 * Checks ability loading on the disposable dev server: logs in, unloads Head Butt (197), loads it back, and loads
 * Cheap Shot (198) after unloading it, reporting the server's answers (80 b3 unload, 80 b2 load, or the MODAL refusal).
 *   NODE_OPTIONS=--experimental-websocket npx vite-node tools/verify-ability-load.ts [ws url]
 */
import { ProxyClient } from '../src/net/client';
import { parseLoadWorld } from '../src/net/protocol';
import { abilityLoadRecord, parseAbilityLoad, parseAbilityUnload, parseChatLine } from '../src/net/game';

const url = process.argv[2] ?? `ws://127.0.0.1:${process.env.MXO_PROXY_PORT ?? 5196}/ws`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const c = await ProxyClient.connect(url);
const auth = await c.login('webrunner', 'x');
const me = auth.characters.find((x) => x.handle === 'WebRunner') ?? auth.characters[0];
await c.select(me.charId);
await c.waitFor(() => c.rpcs.map((r) => parseLoadWorld(r.bytes)).find((w) => w), 'world load');
c.rpc(new Uint8Array([0x05]));
await c.waitFor(() => c.creations.find((x) => x.src === 'self' && x.view === 2), 'self creation', 30000);
c.rpc(new Uint8Array([0x0c, 0x01]));
await sleep(1500);

const level = c.creations.find((x) => x.view === 2)?.attrs.Level;
console.log(`in world as ${me.handle}, Level attr ${level}`);
async function step(what: string, rec: Uint8Array) {
  const from = c.rpcs.length;
  c.rpc(rec);
  await sleep(1500);
  const got = c.rpcs.slice(from).filter((r) => r.src === 'self');
  console.log(`${what}:`);
  for (const r of got) {
    const load = parseAbilityLoad(r.bytes), unload = parseAbilityUnload(r.bytes), chat = parseChatLine(r.bytes);
    if (load) console.log('  80 b2 load', JSON.stringify(load));
    else if (unload) console.log('  80 b3 unload', JSON.stringify(unload));
    else if (chat) console.log(`  chat (${chat.channel}): ${chat.text}`);
  }
  if (!got.length) console.log('  (no answer)');
}
await step('unload Head Butt 197', abilityLoadRecord([{ slot: 4, id: 197, level: 1 }], true));
await step('load Head Butt 197', abilityLoadRecord([{ slot: 4, id: 197, level: 1 }]));
await step('unload Cheap Shot 198', abilityLoadRecord([{ slot: 5, id: 198, level: 1 }], true));
await step('load Cheap Shot 198', abilityLoadRecord([{ slot: 5, id: 198, level: 1 }]));
c.close();
await sleep(300);
process.exit(0);
