/**
 * Decodes a capture from tools/combat-capture.ts with src/net/combat.ts and src/net/views.ts, and reports whether
 * every byte was accounted for: RPC records by opcode (decoded exactly / not a combat opcode / failed), view lists
 * (events, parse errors, skipped bytes), and a timeline of the fight's combat events.
 *   npx vite-node tools/decode-combat.ts <capture.jsonl> [--timeline]
 */
import { readFileSync } from 'node:fs';
import { unhex } from '../src/net/protocol';
import { CreationHint, hintFrom, parseViewList } from '../src/net/views';
import * as C from '../src/net/combat';
import { opcodeOf } from '../src/net/game';

const file = process.argv[2];
const showTimeline = process.argv.includes('--timeline');
const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

const goids = new Map<number, number>([[2, 12]]);
const hints: CreationHint[] = [];
const rpcStats = new Map<string, { n: number; decoded: number; failed: number; other: number }>();
const viewStats = { lists: 0, bytes: 0, events: 0, errors: 0, skipped: 0, byType: new Map<string, number>() };
const errors: string[] = [];
const timeline: string[] = [];
const sent = new Map<string, number>();
const t = (ms: number) => (ms / 1000).toFixed(2).padStart(6) + 's';
const opName = (rec: Uint8Array) => { const o = opcodeOf(rec); return o > 0xff ? o.toString(16).replace(/^(..)/, '$1 ') : o.toString(16).padStart(2, '0'); };
const fmtMove = (m: C.Move) => `${C.Tactic[m.tactic]} seq${m.seq} atk${m.attackRoll} def${m.defenseRoll}${m.ability != null ? ' ability ' + m.ability : ''} flag${m.flag}`;

for (const l of lines) {
  if (l.sent) {
    sent.set(l.what, (sent.get(l.what) ?? 0) + 1);
    if (l.what !== 'walk') timeline.push(`${t(l.t)}  C>S ${l.what}: ${l.hex}`);
    if (l.sent === 'rpc' && l.what !== 'walk') {
      const rec = unhex(l.hex);
      const ab = C.decodeAbilityUse(rec);
      if (ab) timeline.push(`${t(l.t)}       ability ${ab.ability} target 0x${ab.target.toString(16)}`);
    }
    continue;
  }
  const e = l.e;
  if (!e) continue;
  if (e.t === 'creation' && e.src === 'self') { hints.push(hintFrom(e)); continue; }
  if (e.t === 'rpc' && e.src === 'self') {
    const rec = unhex(e.hex);
    const key = opName(rec);
    const s = rpcStats.get(key) ?? { n: 0, decoded: 0, failed: 0, other: 0 };
    s.n++;
    try {
      const d = C.decodeCombatRpc(rec);
      if (!d) s.other++;
      else {
        s.decoded++;
        if (d.op === 'roundResult') timeline.push(`${t(l.t)}  45 round ${d.round} won ${d.won} result 0x${d.result.toString(16)} dmg→player ${d.damageToPlayer} (abs ${d.playerAbsorbed}) dmg→target ${d.damageToTarget} (abs ${d.targetAbsorbed}); player ${fmtMove(d.player)}; npc ${fmtMove(d.opponent)}; tail ${d.tail.length} bytes`);
        else if (d.op === 'roundState') timeline.push(`${t(l.t)}  47 kind ${d.kind} move ${fmtMove(d.move)}${d.next ? ' next ' + fmtMove(d.next) : ''}`);
        else if (d.op === 'modifier') timeline.push(`${t(l.t)}  80 bc kind 0x${d.kind.toString(16)} rec ${d.record} ability ${d.ability} stat ${d.stat} value ${d.value} ${d.off ? 'off' : 'on'} ${d.seconds}s`);
        else timeline.push(`${t(l.t)}  ${key} ${JSON.stringify(d, (k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : k === 'raw' ? undefined : v))}`);
      }
    } catch (err) { s.failed++; errors.push(`rpc ${key} ${e.hex}: ${(err as Error).message}`); }
    rpcStats.set(key, s);
    continue;
  }
  if (e.t === 'view' && e.src === 'self') {
    const list = unhex(e.hex);
    viewStats.lists++; viewStats.bytes += list.length;
    const p = parseViewList(list, { goidOf: (v) => goids.get(v), hints, parts: { [C.GOID_IL_COMBAT_HANDLER]: C.combatParts } });
    viewStats.events += p.events.length; viewStats.errors += p.errors.length; viewStats.skipped += p.skipped;
    for (const er of p.errors) errors.push(`view list @${l.t}ms offset ${er.offset}: ${er.reason} | ${e.hex.slice(er.offset * 2, er.offset * 2 + 80)}`);
    for (const ev of p.events) {
      const k = ev.type === 'update' ? `update goid ${ev.goid}${ev.view === 2 ? ' (own)' : ''}` : ev.type === 'create' ? `create goid ${ev.goid}` : ev.type;
      viewStats.byType.set(k, (viewStats.byType.get(k) ?? 0) + 1);
      if (ev.type === 'create') goids.set(ev.view, ev.goid);
      if (ev.type === 'delete') for (const v of ev.views) goids.delete(v);
      if (ev.type === 'create' && ev.goid === C.GOID_IL_COMBAT_HANDLER) timeline.push(`${t(l.t)}  03 create combat view ${ev.view} (${ev.source}) attrs ${Object.keys(ev.attrs).join(',')}`);
      for (const ce of C.combatEventsFromView(ev, list)) {
        if (ce.type === 'position' && ce.view === 2) continue;
        timeline.push(`${t(l.t)}  03 ${JSON.stringify(ce, (k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 100) / 100 : v))}`);
      }
    }
  }
}

console.log(`capture ${file}: ${lines.length} lines; sent ${JSON.stringify(Object.fromEntries(sent))}`);
console.log('\nserver RPCs by opcode (decoded = exact layout, other = not a combat opcode):');
for (const [k, s] of [...rpcStats].sort()) console.log(`  ${k.padEnd(6)} n=${String(s.n).padStart(3)} decoded=${s.decoded} other=${s.other} failed=${s.failed}`);
console.log(`\nview lists: ${viewStats.lists} (${viewStats.bytes} bytes), ${viewStats.events} events, ${viewStats.errors} errors, ${viewStats.skipped} bytes skipped`);
for (const [k, n] of [...viewStats.byType].sort()) console.log(`  ${k}: ${n}`);
console.log(`\nerrors (${errors.length}):`);
for (const x of errors.slice(0, 40)) console.log('  ' + x.slice(0, 260));
if (showTimeline) { console.log('\ntimeline:'); for (const x of timeline) console.log('  ' + x.slice(0, 400)); }
