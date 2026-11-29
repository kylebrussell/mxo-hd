#!/usr/bin/env node
/**
 * docs/PERF.md: Markdown tables from tools/perf-run.mjs results.
 *   node tools/perf-table.mjs <dir> <label> [<label> ...]
 * Each label is a run's JSON (<dir>/<label>.json). Runs that share a prefix before the last digit group are also
 * shown as a median row (e.g. b-cold1, b-cold2 -> b-cold).
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const [dir, ...labels] = process.argv.slice(2);
const runs = labels.filter((l) => existsSync(join(dir, l + '.json'))).map((l) => ({ l, ...JSON.parse(readFileSync(join(dir, l + '.json'), 'utf8')) }));
const med = (a) => { const b = a.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!b.length) return null; const h = b.length >> 1; return b.length % 2 ? b[h] : (b[h - 1] + b[h]) / 2; };
const r0 = (x) => (x == null ? '' : Math.round(x).toLocaleString('en-US'));
const r1 = (x) => (x == null ? '' : (+x).toFixed(1));

function row(r) {
  const p = r.result?.perf ?? {};
  const L = p.load ?? {}, m = L.marks ?? {};
  const d = (a, b) => (m[a] != null && m[b] != null ? m[b] - m[a] : null);
  return {
    label: r.l,
    controllable: L.toControllableMs, settled: L.toSettledMs, selectToControllable: d('select', 'firstFrame'),
    // the dev harness's character-select looks lookup (/dev/rsi): waited between the select screen and its looks
    // (older builds: everything between auth and the select mark)
    devLooks: m.selectLooks != null ? d('selectScreen', 'selectLooks') : d('auth', 'select'),
    controllableNoHarness: L.toControllableMs != null ? L.toControllableMs - (m.selectLooks != null ? d('selectScreen', 'selectLooks') : d('auth', 'select')) : null,
    pool: d('spawn', 'worldCreated'), ready: d('worldCreated', 'worldReady'), nav: d('cooked', 'nav'),
    tail: d('worldReady', 'firstFrame'),
    loadLongMs: L.longFrames?.totalMs, loadBlockingMs: L.longFrames?.blockingMs, loadLongest: L.longFrames?.longest,
    standFps50: p.stand?.fpsP50, standFps1: p.stand?.fpsP1, runFps50: p.run?.fpsP50, runFps1: p.run?.fpsP1,
    standCpu50: p.stand?.cpuMs?.p50, standCpu95: p.stand?.cpuMs?.p95, standCpu99: p.stand?.cpuMs?.p99, standGpu95: p.stand?.gpuMs?.p95,
    standFrame99: p.stand?.frameMs?.p99, standHitch: p.stand?.hitchesPerMin, standLongest: p.stand?.longestFrameMs,
    runCpu50: p.run?.cpuMs?.p50, runCpu95: p.run?.cpuMs?.p95, runCpu99: p.run?.cpuMs?.p99, runGpu95: p.run?.gpuMs?.p95,
    runFrame99: p.run?.frameMs?.p99, runHitch: p.run?.hitchesPerMin, runLongest: p.run?.longestFrameMs,
    heapLoaded: p.load?.memory?.jsHeapMiB, heapRun: p.run?.memory?.jsHeapMiB, gpuLoaded: p.load?.memory?.gpu?.totalMiB, gpuRun: p.run?.memory?.gpu?.totalMiB,
    atMara: L.spawnAtMara,
    // docs/PERF.md "Hosted load": from the page's navigation, and what the local CDN sent (tools/cdn-serve.mjs)
    fromNav: L.fromNavigationMs, selectScreenFromNav: L.fromNavigationMs != null && m.selectScreen != null && m.firstFrame != null ? L.fromNavigationMs - (m.firstFrame - m.selectScreen) : null,
    cdnReqControl: cdnSum(L.cdn?.atControl, 'requests'), cdnMiBControl: cdnSum(L.cdn?.atControl, 'bytes') / 1048576 || null,
    cdnRawMiBControl: ((L.cdn?.atControl?.byRoute?.install?.bytes ?? 0) + (L.cdn?.atControl?.byRoute?.hosted?.bytes ?? 0)) / 1048576 || null, cdnDerivedMiBControl: (L.cdn?.atControl?.byRoute?.derived?.bytes ?? 0) / 1048576 || null,
    cdnReqTotal: cdnSum(r.cdn, 'requests'), cdnMiBTotal: cdnSum(r.cdn, 'bytes') / 1048576 || null, machineCpu: r.machineCpu?.mean,
  };
}
function cdnSum(s, k) { return s?.byRoute ? Object.values(s.byRoute).reduce((a, v) => a + v[k], 0) : null; }
const rows = runs.map(row);
const groups = new Map();
for (const r of rows) { const g = r.label.replace(/\d+$/, ''); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); }
const medians = [...groups].filter(([, v]) => v.length > 1).map(([g, v]) => {
  const o = { label: `**${g} (median of ${v.length})**` };
  for (const k of Object.keys(v[0])) if (k !== 'label') o[k] = typeof v[0][k] === 'boolean' ? v.every((x) => x[k]) : med(v.map((x) => x[k]));
  return o;
});
const all = [...rows, ...medians];

const table = (title, cols) => {
  console.log(`\n${title}\n`);
  console.log('| run | ' + cols.map((c) => c[0]).join(' | ') + ' |');
  console.log('|---|' + cols.map(() => '---:').join('|') + '|');
  for (const r of all) console.log(`| ${r.label} | ` + cols.map(([, k, f]) => (f ?? r0)(r[k])).join(' | ') + ' |');
};
table('Load (ms after the login click; phases in ms)', [
  ['controllable', 'controllable'], ['without dev looks', 'controllableNoHarness'], ['dev looks wait', 'devLooks'], ['settled', 'settled'], ['select→controllable', 'selectToControllable'],
  ['spawn→world created', 'pool'], ['world ready', 'ready'], ['nav (from cooked)', 'nav'], ['ready→first frame', 'tail'],
  ['long frames total', 'loadLongMs'], ['blocking', 'loadBlockingMs'], ['longest frame', 'loadLongest'],
]);
if (rows.some((r) => r.cdnReqTotal != null)) table('Hosted load (ms from the page\'s navigation; what the CDN sent, MiB)', [
  ['select screen', 'selectScreenFromNav'], ['controllable', 'fromNav'], ['select→controllable', 'selectToControllable'], ['settled (from login)', 'settled'],
  ['requests to control', 'cdnReqControl'], ['MiB to control', 'cdnMiBControl', r1], ['install MiB (raw + hosted layout)', 'cdnRawMiBControl', r1], ['prebuilt MiB', 'cdnDerivedMiBControl', r1],
  ['requests total', 'cdnReqTotal'], ['MiB total', 'cdnMiBTotal', r1], ['machine CPU %', 'machineCpu', r1],
]);
table('Standing at Mara (ms per frame; fps uncapped when the run was)', [
  ['fps p50', 'standFps50', r1], ['fps 1% low', 'standFps1', r1],
  ['CPU p50', 'standCpu50', r1], ['CPU p95', 'standCpu95', r1], ['CPU p99', 'standCpu99', r1], ['GPU p95', 'standGpu95', r1],
  ['frame p99', 'standFrame99', r1], ['hitches >50 ms / min', 'standHitch', r1], ['longest frame', 'standLongest', r1],
]);
table('Running the route (ms per frame; fps uncapped when the run was)', [
  ['fps p50', 'runFps50', r1], ['fps 1% low', 'runFps1', r1],
  ['CPU p50', 'runCpu50', r1], ['CPU p95', 'runCpu95', r1], ['CPU p99', 'runCpu99', r1], ['GPU p95', 'runGpu95', r1],
  ['frame p99', 'runFrame99', r1], ['hitches >50 ms / min', 'runHitch', r1], ['longest frame', 'runLongest', r1],
]);
table('Memory (MiB)', [['JS heap loaded', 'heapLoaded'], ['JS heap after run', 'heapRun'], ['GPU loaded', 'gpuLoaded'], ['GPU after run', 'gpuRun']]);
