/**
 * Which `.ana` events the interlock clips carry, and where the hit lands. Reads the combat master ILDB and the
 * animation table from the install, resolves every main-exchange move's aggressor and defender clips through the
 * "shared" animation set, and counts event strings by phase (aggressor / defender, main / transition). For hit
 * exchanges it measures the time of candidate hit markers (in the move's timeline: ANIM time + event time) against
 * the defender's reaction clip start. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-combat-events.ts [MxO folder] [maxMoves]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseAna } from '../src/formats/ana';
import { parseAnimTable, resolveClip } from '../src/formats/animtbl';
import { loadInterlock, ANIMATIONS_TBL_RID } from '../src/combat';
import type { IlMove } from '../src/formats/ilb';

const root = process.argv[2] ?? process.env.MXO_INSTALL ?? '';
const maxMoves = Number(process.argv[3] ?? 1e9);
const store = await AssetStore.open(new NodeFS(root));
const moves = await loadInterlock(store);
const table = parseAnimTable(await store.read(ANIMATIONS_TBL_RID));
const anaCache = new Map<string, Promise<{ events: { time: number; text: string }[]; duration: number } | null>>();
const ana = (name: string) => {
  let p = anaCache.get(name);
  if (!p) {
    p = (async () => {
      const rid = resolveClip(table, name, []);
      if (rid === undefined || !store.has(rid)) return null;
      const a = parseAna(await store.read(rid));
      return { events: a.events, duration: a.duration };
    })();
    anaCache.set(name, p);
  }
  return p;
};

const verb = (t: string) => t.trim().split(/\s+/).slice(0, 2).join(' ').toLowerCase();
const counts = new Map<string, number>();
const bump = (k: string, n = 1) => counts.set(k, (counts.get(k) ?? 0) + n);
const hitDelta: number[] = [];
const hitFound = { hits: 0, withMarker: 0, markerKinds: new Map<string, number>() };
const defHits = { n: 0, delta: [] as number[], frac: [] as number[] };
let n = 0, clipsSeen = 0, clipsMissing = 0;

const all: IlMove[] = [];
for (const g of moves.library.dbs.values()) for (const gr of g.groups) for (const m of gr.moves) all.push(m);
for (const m of all) {
  if (n >= maxMoves) break;
  const trans = m.flagInfo.names.includes('TRANSITION');
  const phase = trans ? 'trans' : 'main';
  n++;
  for (const [side, track] of [['A', m.aggressor], ['D', m.defender]] as const) {
    for (const e of track) {
      if ((e.kind !== 'anim' && e.kind !== 'refAnim') || !e.animId) continue;
      const name = moves.clipName(e.animId);
      if (!name) continue;
      const a = await ana(name);
      clipsSeen++;
      if (!a) { clipsMissing++; continue; }
      for (const ev of a.events) for (const part of ev.text.split(';')) if (part.trim()) bump(`${phase} ${side} ${verb(part)}`);
    }
  }
  // Hit exchanges: compare candidate markers in the aggressor's clips with the defender's second clip (reaction).
  if (!trans && (m.flagInfo.outcome === 'AHITS_DMISSES' || m.flagInfo.outcome === 'AHITS_DHITS')) {
    hitFound.hits++;
    const reacts = m.defender.filter((e) => (e.kind === 'anim' || e.kind === 'refAnim') && e.animId);
    const react = reacts[1]?.timeMs;
    let best: { t: number; text: string } | undefined;
    for (const e of m.aggressor) {
      if ((e.kind !== 'anim' && e.kind !== 'refAnim') || !e.animId) continue;
      const name = moves.clipName(e.animId);
      const a = name ? await ana(name) : null;
      for (const ev of a?.events ?? []) {
        if (/ability_invoke|\bhit\b|impact|^mc hit|contact/i.test(ev.text)) {
          const t = e.timeMs + ev.time * 1000;
          if (!best) best = { t, text: ev.text };
        }
      }
    }
    // Defender side: the reaction clip's own `mc hit_*` sound.
    let defMarker: number | undefined;
    for (const e of m.defender) {
      if ((e.kind !== 'anim' && e.kind !== 'refAnim') || !e.animId) continue;
      const name = moves.clipName(e.animId);
      const a = name ? await ana(name) : null;
      for (const ev of a?.events ?? []) if (/mc hit_|wc shot_|mc block/i.test(ev.text)) {
        bump(`defHit ${verb(ev.text)}`);
        const t = e.timeMs + ev.time * 1000;
        if (defMarker === undefined || t < defMarker) defMarker = t;
      }
    }
    if (defMarker !== undefined) { defHits.n++; if (react !== undefined) defHits.delta.push(defMarker - react); defHits.frac.push(defMarker / m.durationMs); }
    if (best) {
      hitFound.withMarker++;
      hitFound.markerKinds.set(verb(best.text), (hitFound.markerKinds.get(verb(best.text)) ?? 0) + 1);
      if (react !== undefined) hitDelta.push(best.t - react);
    }
  }
}

console.log(`moves ${n}, clip references ${clipsSeen} (${clipsMissing} without .ana), distinct clips ${anaCache.size}`);
console.log('\nevent verbs by phase/side (top 60):');
for (const [k, v] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 60)) console.log(`  ${String(v).padStart(7)}  ${k}`);
console.log(`\nhit exchanges ${hitFound.hits}; with an aggressor hit marker ${hitFound.withMarker}`);
for (const [k, v] of [...hitFound.markerKinds].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${String(v).padStart(7)}  ${k}`);
if (hitDelta.length) {
  hitDelta.sort((a, b) => a - b);
  const q = (f: number) => hitDelta[Math.min(hitDelta.length - 1, Math.floor(f * hitDelta.length))].toFixed(0);
  console.log(`marker − reaction start (ms): p05 ${q(0.05)} p25 ${q(0.25)} p50 ${q(0.5)} p75 ${q(0.75)} p95 ${q(0.95)} (n ${hitDelta.length})`);
}

const qs = (a: number[], f: number) => { const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(f * b.length))]; };
console.log(`
hit exchanges with a defender hit/shot marker: ${defHits.n} of ${hitFound.hits}`);
if (defHits.delta.length) console.log(`  marker − defender reaction clip start (ms): p05 ${qs(defHits.delta, .05).toFixed(0)} p50 ${qs(defHits.delta, .5).toFixed(0)} p95 ${qs(defHits.delta, .95).toFixed(0)}`);
if (defHits.frac.length) console.log(`  marker / move duration: p05 ${qs(defHits.frac, .05).toFixed(2)} p50 ${qs(defHits.frac, .5).toFixed(2)} p95 ${qs(defHits.frac, .95).toFixed(2)}`);
let invoke = 0;
for (const [, p] of anaCache) { const a = await p; for (const ev of a?.events ?? []) if (/ability_invoke/i.test(ev.text)) invoke++; }
console.log(`ability_invoke events in the ${anaCache.size} interlock clips: ${invoke}`);
