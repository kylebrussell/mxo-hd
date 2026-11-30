#!/usr/bin/env node
/**
 * docs/PERF.md "Hosted load": what a perf run fetched from tools/cdn-serve.mjs (its request log, saved by
 * tools/perf-run.mjs --cdn): requests and bytes sent, the distinct bytes (the union of the byte ranges per file: what
 * a perfect cache would have fetched once), and the files with the most bytes.
 *
 *   node tools/cdn-report.mjs <run.json> [--until <ms after the stats reset>] [--top 25]
 */
import { readFileSync } from 'node:fs';

const file = process.argv[2];
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? Number(process.argv[i + 1]) : d; };
const r = JSON.parse(readFileSync(file, 'utf8'));
const until = arg('until', Infinity), top = arg('top', 25);
const log = (r.cdn?.log ?? []).filter((x) => x[0] <= until);
const per = new Map();
for (const [, route, f, start, n] of log) {
  const k = route + ':' + f;
  const e = per.get(k) ?? { req: 0, bytes: 0, ranges: [] };
  e.req++; e.bytes += n; e.ranges.push([start, start + n]);
  per.set(k, e);
}
const union = (rs) => {
  rs.sort((a, b) => a[0] - b[0]);
  let total = 0, cs = -1, ce = -1;
  for (const [s, e] of rs) {
    if (s > ce) { if (ce > cs) total += ce - cs; cs = s; ce = e; } else ce = Math.max(ce, e);
  }
  if (ce > cs) total += ce - cs;
  return total;
};
let req = 0, bytes = 0, distinct = 0;
const rows = [];
for (const [k, e] of per) { const u = union(e.ranges); req += e.req; bytes += e.bytes; distinct += u; rows.push([k, e.req, e.bytes, u]); }
const M = (b) => (b / 1048576).toFixed(1);
console.log(`${file}: ${req} requests, ${M(bytes)} MiB sent, ${M(distinct)} MiB distinct, ${per.size} files`);
rows.sort((a, b) => b[2] - a[2]);
for (const [k, n, b, u] of rows.slice(0, top)) console.log(`${M(b).padStart(8)} MiB ${String(n).padStart(5)} req ${M(u).padStart(7)} distinct  ${k}`);
