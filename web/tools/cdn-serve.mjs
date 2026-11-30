#!/usr/bin/env node
/**
 * docs/PERF.md "Hosted load": a local static server that behaves like the CDN the hosted client will load from.
 *
 *   node tools/cdn-serve.mjs [--port 5390] [--install <MxO dir>] [--derived <prebuilt dir>] [--h1] [--cache no-store]
 *                            [--latency <ms>] [--mbit <n>]
 *
 * - HTTPS with HTTP/2 (ALPN h2, HTTP/1.1 fallback; --h1 serves HTTP/1.1 only), a self-signed certificate for
 *   127.0.0.1 made with openssl on first use under %TEMP%/mxo-web-perf/cert. Chrome trusts it with
 *   `--ignore-certificate-errors-spki-list=<hash>` (printed at start; tools/perf-run.mjs --cdn passes it), which keeps
 *   the HTTP cache working (Chrome doesn't cache responses from a certificate it rejected).
 * - `/install/<path>`: the raw install, looked up case-insensitively (a hosted copy should be stored lower-case).
 *   Single byte ranges (206), HEAD, strong ETag, `Cache-Control: public, max-age=31536000, immutable` (the files are
 *   versioned by path on a real deploy), CORS and Timing-Allow-Origin for a page on another origin.
 * - `/hosted/<path>`: the install's browser layout (tools/host-install.ts, `--hosted <dir>`): a file stored only as
 *   `<file>.br` is sent with `Content-Encoding: br`.
 * - `/derived/<path>`: the prebuilt directory (tools/prebuild.ts). A `<file>.br` next to a file is sent instead with
 *   `Content-Encoding: br` when the request accepts it and has no Range.
 * - `--latency` / `--mbit`: optional shaping in the server itself (first byte held back by the RTT, every body paced
 *   through one shared token bucket). The perf harness normally throttles in Chrome instead (perf-run.mjs --rtt).
 * - `GET /__stats` returns requests and body bytes by route since the last `POST /__stats/reset`.
 *
 * Read-only, bound to 127.0.0.1. It serves the install from disk at runtime; nothing is copied anywhere.
 */
import http2 from 'node:http2';
import https from 'node:https';
import { createHash, createPublicKey } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { open as openAsync } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => {
  if (v.startsWith('--')) a.push([v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return a;
}, []));
const here = dirname(fileURLToPath(import.meta.url));
const envInstall = (() => {
  try { return /^MXO_INSTALL=(.*)$/m.exec(readFileSync(resolve(here, '..', '.env.local'), 'utf8'))?.[1]?.trim(); } catch { return undefined; }
})();
const port = Number(args.port ?? 5390);
const installRoot = args.install ?? process.env.MXO_INSTALL ?? envInstall;
const derivedRoot = typeof args.derived === 'string' ? resolve(args.derived) : null;
const cacheControl = args.cache === 'no-store' ? 'no-store' : 'public, max-age=31536000, immutable';
const latency = Number(args.latency ?? 0);
const mbit = Number(args.mbit ?? 0);
if (!installRoot && !derivedRoot) { console.error('cdn-serve: no --install (or MXO_INSTALL in .env.local) and no --derived'); process.exit(1); }

// ---- certificate (self-signed, 127.0.0.1 + localhost)
const certDir = resolve(typeof args['cert-dir'] === 'string' ? args['cert-dir'] : join(tmpdir(), 'mxo-web-perf', 'cert'));
const keyPath = join(certDir, 'key.pem'), certPath = join(certDir, 'cert.pem');
if (!existsSync(keyPath) || !existsSync(certPath)) {
  mkdirSync(certDir, { recursive: true });
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '825',
    '-keyout', keyPath, '-out', certPath, '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { stdio: 'ignore' });
}
const key = readFileSync(keyPath), cert = readFileSync(certPath);
const spki = createHash('sha256').update(createPublicKey(cert).export({ type: 'spki', format: 'der' })).digest('base64');
writeFileSync(join(certDir, 'spki.txt'), spki); // tools/perf-run.mjs --cdn reads it

// ---- case-insensitive index of a tree (lower-case relative path -> real path)
function indexTree(root) {
  const m = new Map();
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), r);
      else if (e.isFile()) m.set(r.toLowerCase(), join(dir, e.name));
    }
  };
  walk(root, '');
  return m;
}
const routes = [];
if (installRoot) routes.push({ prefix: '/install/', root: resolve(installRoot), index: indexTree(resolve(installRoot)) });
if (derivedRoot && existsSync(derivedRoot)) routes.push({ prefix: '/derived/', root: derivedRoot, index: null });
const hostedRoot = typeof args.hosted === 'string' ? resolve(args.hosted) : null;
if (hostedRoot && existsSync(hostedRoot)) routes.push({ prefix: '/hosted/', root: hostedRoot, index: null });

// ---- shaping: one token bucket for every response body
let tokens = 0, last = Date.now();
const rate = mbit > 0 ? (mbit * 1e6) / 8 / 1000 : 0; // bytes per ms
async function take(n) {
  if (!rate) return;
  for (;;) {
    const now = Date.now();
    tokens = Math.min(tokens + (now - last) * rate, 64 * 1024 + n);
    last = now;
    if (tokens >= n) { tokens -= n; return; }
    await new Promise((r) => setTimeout(r, Math.max(1, Math.ceil((n - tokens) / rate))));
  }
}

// ---- stats
let stats = { since: Date.now(), byRoute: {}, byFile: {} };
const note = (route, bytes, status, file) => {
  const s = stats.byRoute[route] ??= { requests: 0, bytes: 0, status: {} };
  s.requests++; s.bytes += bytes; s.status[status] = (s.status[status] ?? 0) + 1;
  if (file) { const f = stats.byFile[route + ':' + file] ??= [0, 0]; f[0]++; f[1] += bytes; }
};
// every request since the reset: [ms since reset, route, file, first byte, bytes] (GET /__stats?log=1)
let log = [];
const logReq = (route, file, start, bytes) => { if (log.length < 50000) log.push([Date.now() - stats.since, route, file, start, bytes]); };

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'content-length, content-range, accept-ranges, etag, content-encoding',
  'timing-allow-origin': '*',
};

function lookup(route, rel) {
  if (route.index) return route.index.get(rel.toLowerCase()) ?? null;
  const full = resolve(route.root, '.' + '/' + rel);
  if (full !== route.root && !full.startsWith(route.root)) return null;
  if (existsSync(full) && statSync(full).isFile()) return full;
  // stored compressed only (tools/host-install.ts): sent with Content-Encoding: br
  return existsSync(full + '.br') ? { br: full + '.br' } : null;
}

async function sendBody(res, file, start, end) {
  const CHUNK = 64 * 1024;
  const fh = await openAsync(file, 'r');
  try {
    for (let p = start; p <= end; p += CHUNK) {
      const n = Math.min(CHUNK, end - p + 1);
      const buf = Buffer.allocUnsafe(n);
      await fh.read(buf, 0, n, p);
      await take(n);
      if (res.destroyed) break;
      if (!res.write(buf)) await new Promise((r) => { res.once('drain', r); res.once('close', r); });
    }
  } finally { await fh.close(); }
  res.end();
}

async function handle(req, res) {
  const url = new URL(req.url, 'https://127.0.0.1');
  if (url.pathname === '/__stats') {
    if (req.method === 'POST' || url.searchParams.has('reset')) { const old = stats; stats = { since: Date.now(), byRoute: {}, byFile: {} }; log = []; res.writeHead(200, { ...CORS, 'content-type': 'application/json' }); return res.end(JSON.stringify(old)); }
    res.writeHead(200, { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(url.searchParams.has('log') ? { ...stats, log } : stats));
  }
  if (req.method === 'OPTIONS') {
    note('preflight', 0, 204);
    res.writeHead(204, { ...CORS, 'access-control-allow-methods': 'GET, HEAD', 'access-control-allow-headers': 'range', 'access-control-max-age': '86400' });
    return res.end();
  }
  const route = routes.find((r) => url.pathname.startsWith(r.prefix));
  if (!route || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404, CORS); return res.end(); }
  let rel;
  try { rel = decodeURIComponent(url.pathname.slice(route.prefix.length)); } catch { res.writeHead(400, CORS); return res.end(); }
  const name = route.prefix.slice(1, -1);
  let file = lookup(route, rel);
  if (latency) await new Promise((r) => setTimeout(r, latency));
  if (!file) { note(name, 0, 404); res.writeHead(404, { ...CORS, 'cache-control': 'no-store' }); return res.end(); }
  if (typeof file === 'object') {
    const bs = statSync(file.br);
    const etag = `"br-${bs.size.toString(16)}-${Math.floor(bs.mtimeMs).toString(16)}"`;
    const h = { ...CORS, 'cache-control': cacheControl, etag, 'content-type': 'application/octet-stream', vary: 'accept-encoding' };
    if (req.headers['if-none-match'] === etag) { note(name, 0, 304); res.writeHead(304, h); return res.end(); }
    if (!/\bbr\b/.test(req.headers['accept-encoding'] ?? '')) {
      const body = brotliDecompressSync(readFileSync(file.br));
      note(name, body.length, 200, rel.toLowerCase()); logReq(name, rel.toLowerCase(), 0, body.length);
      res.writeHead(200, { ...h, 'content-length': String(body.length) });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
    res.writeHead(200, { ...h, 'content-encoding': 'br', 'content-length': String(bs.size) });
    if (req.method === 'HEAD') { note(name, 0, 200); return res.end(); }
    note(name, bs.size, 200, rel.toLowerCase()); logReq(name, rel.toLowerCase(), 0, bs.size);
    return sendBody(res, file.br, 0, bs.size - 1);
  }
  const st = statSync(file);
  const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const base = { ...CORS, 'cache-control': cacheControl, etag, 'last-modified': st.mtime.toUTCString(), 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream', vary: 'accept-encoding' };
  if (req.headers['if-none-match'] === etag) { note(name, 0, 304); res.writeHead(304, base); return res.end(); }
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) { note(name, 0, 416); res.writeHead(416, { ...base, 'content-range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...base, 'content-range': `bytes ${start}-${end}/${st.size}`, 'content-length': String(end - start + 1) });
    if (req.method === 'HEAD') { note(name, 0, 206, rel.toLowerCase()); return res.end(); }
    note(name, end - start + 1, 206, rel.toLowerCase()); logReq(name, rel.toLowerCase(), start, end - start + 1);
    return sendBody(res, file, start, end);
  }
  // whole file: a precompressed sibling when the client takes brotli
  const br = file + '.br';
  if (!route.index && /\bbr\b/.test(req.headers['accept-encoding'] ?? '') && existsSync(br)) {
    const bs = statSync(br);
    res.writeHead(200, { ...base, 'content-encoding': 'br', 'content-length': String(bs.size) });
    if (req.method === 'HEAD') { note(name, 0, 200); return res.end(); }
    note(name, bs.size, 200, rel.toLowerCase()); logReq(name, rel.toLowerCase(), 0, bs.size);
    return sendBody(res, br, 0, bs.size - 1);
  }
  res.writeHead(200, { ...base, 'content-length': String(st.size) });
  if (req.method === 'HEAD' || st.size === 0) { note(name, 0, 200, rel.toLowerCase()); return res.end(); }
  note(name, st.size, 200, rel.toLowerCase()); logReq(name, rel.toLowerCase(), 0, st.size);
  return sendBody(res, file, 0, st.size - 1);
}

const onRequest = (req, res) => { handle(req, res).catch((e) => { try { res.writeHead(500, CORS); res.end(String(e)); } catch { /* closed */ } }); };
const server = args.h1 ? https.createServer({ key, cert }, onRequest) : http2.createSecureServer({ key, cert, allowHTTP1: true }, onRequest);
server.on('sessionError', () => {});
server.listen(port, '127.0.0.1', () => {
  console.log(`cdn-serve: https://127.0.0.1:${port}/ (${args.h1 ? 'HTTP/1.1' : 'HTTP/2'}; ${routes.map((r) => r.prefix + ' -> ' + r.root + (r.index ? ` (${r.index.size} files)` : '')).join(', ')})`);
  console.log(`cdn-serve: cache-control ${cacheControl}${latency ? `, +${latency} ms` : ''}${mbit ? `, ${mbit} Mbit/s` : ''}`);
  console.log(`cdn-serve: spki ${spki}`);
});
