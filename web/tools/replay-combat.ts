/**
 * Replays a capture from tools/combat-capture.ts through the combat controller with the install's interlock data, on
 * a simulated clock that follows the capture's timestamps, and checks the result against real character models:
 *   - every round entry's move references resolve in the combat master ILDB;
 *   - every clip the controller plays exists on the fighter's model (Stage 3 CharacterLibrary: model.clips) and binds;
 *   - coverage of all ILDB clip names on a set of models (a player body and the capture's NPCs).
 * Prints statistics and the planned choreography of the fight; writes nothing.
 *   npx vite-node tools/replay-combat.ts <capture.jsonl> [MxO folder]
 */
import { readFileSync } from 'node:fs';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { CharacterLibrary, CharacterModel } from '../src/character/library';
import { moveAnimations } from '../src/formats/ilb';
import { unhex } from '../src/net/protocol';
import { hintFrom, parseViewList, CreationHint } from '../src/net/views';
import * as N from '../src/net/combat';
import { CombatController, Clock, HudEvent, loadInterlock } from '../src/combat';

const file = process.argv[2];
const root = process.argv[3] ?? process.env.MXO_INSTALL ?? '';
const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const store = await AssetStore.open(new NodeFS(root));
const t0 = performance.now();
const moves = await loadInterlock(store);
console.log(`interlock master + animations.tbl loaded in ${(performance.now() - t0).toFixed(0)} ms`);

// ------------------------------------------------------------ simulated clock
let now = 0;
const timers: { at: number; fn: () => void; id: number }[] = [];
let nextId = 1;
const clock: Clock = {
  now: () => now,
  setTimeout: (fn, ms) => { const id = nextId++; timers.push({ at: now + ms, fn, id }); return id; },
  clearTimeout: (h) => { const i = timers.findIndex((t) => t.id === h); if (i >= 0) timers.splice(i, 1); },
};
const advance = (to: number) => {
  for (;;) {
    timers.sort((a, b) => a.at - b.at);
    const t = timers[0];
    if (!t || t.at > to) break;
    timers.shift(); now = t.at; t.fn();
  }
  now = to;
};

// ------------------------------------------------------------ models for the fighters
const lib = new CharacterLibrary(store);
const creations = new Map<number, { goid: number; name: string | null; attrs: Record<string, string> }>();
for (const l of lines) if (l.e?.t === 'creation' && l.e.src === 'self') creations.set(l.e.view, l.e);
const models = new Map<number, CharacterModel>();
async function modelFor(view: number): Promise<CharacterModel | undefined> {
  if (models.has(view)) return models.get(view);
  const c = creations.get(view);
  const rsi = c?.attrs.RSIDescription ? unhex(c.attrs.RSIDescription) : undefined;
  if (!rsi) return undefined;
  let m: CharacterModel | undefined;
  try {
    const rid = new DataView(rsi.buffer).getUint32(0, true);
    // NPCs: the .moa rid in the first 4 bytes and zeros after (Stage 3); players: packed RSI bits.
    m = c!.goid === 599 && rsi.subarray(4).every((b) => b === 0) && store.has(rid) ? await lib.loadMoa(rid) : await lib.loadRsi(rsi);
  } catch (e) { console.log(`model for view ${view} (${c?.name}) failed: ${(e as Error).message}`); }
  if (m) models.set(view, m);
  return m;
}

// ------------------------------------------------------------ controller with recording fakes
const played: { at: number; entity: number; clip: string; offsetMs?: number }[] = [];
const placed: { at: number; entity: number; pos: number[]; yaw: number; overMs?: number }[] = [];
const hud: { at: number; e: HudEvent }[] = [];
let cameras = 0, dilations = 0;
const controller = new CombatController({
  moves, clock,
  entities: { entityOfView: (v) => v, entityOfHandle: (h) => h & 0xffff },
  sinks: {
    anim: { play: (entity, clip, o) => { played.push({ at: now, entity, clip, offsetMs: o?.offsetMs }); } },
    place: { place: (entity, pos, yaw, o) => { placed.push({ at: now, entity, pos, yaw, overMs: o?.overMs }); } },
    camera: { camera: () => { cameras++; }, dilateTime: () => { dilations++; } },
    hud: { emit: (e) => { hud.push({ at: now, e }); } },
  },
});

const goids = new Map<number, number>([[2, 12]]);
const hints: CreationHint[] = [];
for (const l of lines) {
  advance(l.t);
  const e = l.e;
  if (!e || e.src !== 'self') continue;
  if (e.t === 'creation') hints.push(hintFrom(e));
  else if (e.t === 'rpc') controller.rpcRecord(unhex(e.hex));
  else if (e.t === 'view') {
    const list = unhex(e.hex);
    const p = parseViewList(list, { goidOf: (v) => goids.get(v), hints, parts: { [N.GOID_IL_COMBAT_HANDLER]: N.combatParts } });
    for (const ev of p.events) {
      if (ev.type === 'create') goids.set(ev.view, ev.goid);
      controller.view(N.combatEventsFromView(ev, list));
    }
  }
}
advance(now + 30000);

console.log('\ncontroller stats', controller.stats, { cameras, dilations, placements: placed.length, clips: played.length, hudEvents: hud.length });
const byType = new Map<string, number>();
for (const h of hud) byType.set(h.e.type, (byType.get(h.e.type) ?? 0) + 1);
console.log('HUD events', Object.fromEntries(byType));

// Clips played vs the fighters' models.
let onModel = 0, bound = 0, missing: string[] = [];
for (const p of played) {
  const m = await modelFor(p.entity);
  if (!m) { missing.push(`${p.entity}:${p.clip} (no model)`); continue; }
  if (m.clips.includes(p.clip)) onModel++; else { missing.push(`${p.entity}:${p.clip}`); continue; }
  if (await m.loadClip(p.clip)) bound++;
}
console.log(`\nclips played in the fight: ${played.length}; on the fighter's model: ${onModel}; bound: ${bound}; missing: ${missing.length}`, missing.slice(0, 10));

console.log('\nchoreography (ms since the capture start):');
for (const f of [...controller['fights'].values()]) void f;
for (const p of played.slice(0, 40)) console.log(`  ${String(p.at).padStart(6)}  view ${p.entity}  ${p.clip}${p.offsetMs ? ` (offset ${p.offsetMs})` : ''}`);
for (const p of placed.slice(0, 6)) console.log(`  ${String(p.at).padStart(6)}  place view ${p.entity} at ${p.pos.map((v) => v.toFixed(0)).join(',')} yaw ${(p.yaw * 180 / Math.PI).toFixed(0)}° over ${p.overMs} ms`);
for (const h of hud.filter((x) => x.e.type === 'damage' || x.e.type === 'round' || x.e.type === 'death' || x.e.type === 'combatEnd').slice(0, 30)) {
  const e = h.e as any;
  console.log(`  ${String(h.at).padStart(6)}  HUD ${e.type} ${e.type === 'round' ? `#${e.round} ${e.won ? 'won' : 'lost'} ${e.resultNames.join('+')} to-target ${e.damageToTarget} to-player ${e.damageToPlayer}` : e.type === 'damage' ? `view ${e.entity} -${e.amount}` : JSON.stringify(e)}`);
}

// Coverage of every clip the combat master references, on the models we have.
const db = moves.library.dbs.get(N.COMBAT_MASTER_RID)!;
const ids = new Set<number>();
for (const m of db.moves) { const a = moveAnimations(m); for (const i of [...a.aggressor, ...a.defender]) if (i) ids.add(i); }
const names = [...ids].map((i) => moves.clipName(i)).filter((n): n is string => !!n);
console.log(`\nILDB clip coverage: ${ids.size} distinct animation ids, ${names.length} named`);
const sample = new Map<string, CharacterModel>();
for (const v of creations.keys()) { const m = await modelFor(v); if (m && !sample.has(m.name)) sample.set(`${creations.get(v)!.name} (${m.name})`, m); }
// Plus a female player body (sex bit set), since bodies have their own animation groups.
for (const [label, m] of sample) {
  const set = new Set(m.clips);
  const hit = names.filter((n) => set.has(n)).length;
  console.log(`  ${label}: ${hit} / ${names.length} ILDB clips resolve (${(100 * hit / names.length).toFixed(1)}%); model has ${m.clips.length} clips, groups ${m.animGroups.length}`);
}

// Bind every ILDB clip on the player's model (the .ana parses and retargets onto that rig).
const player = await modelFor(2);
if (player) {
  const tb = performance.now();
  let ok = 0; const fails: string[] = [];
  for (const n of names) { try { if (await player.loadClip(n)) ok++; else fails.push(n); } catch (e) { fails.push(n + ': ' + (e as Error).message); } }
  console.log(`  bound on ${player.name}: ${ok} / ${names.length} in ${((performance.now() - tb) / 1000).toFixed(1)} s`, fails.slice(0, 5));
}
