#!/usr/bin/env node
/**
 * docs/HOSTING.md "Production smoke": checks a running `--public` proxy's admission rules with raw WebSocket upgrades
 * (so the Origin header can be set): the configured origin is accepted (101 and a hello), a foreign origin, a local page
 * and a missing Origin get 403, the (per-ip + 1)th open connection from this address gets 429, and a connection that
 * never logs in is closed after the login deadline. --login <user> [--pass <p>] then logs in through it with an
 * X-Forwarded-For address (the proxy forwards it to auth when it trusts this peer) and expects the character list.
 *
 *   node tools/proxy-smoke.mjs --url ws://127.0.0.1:5497/ws --origin https://play.example.org --per-ip 2 [--login-deadline 5]
 *        [--login webrunner --pass x]
 *
 * Run the proxy with a small --max-sessions-per-ip (and --login-deadline) so this finishes quickly. Exit 0 = all pass.
 */
import { request } from 'node:http';
import { randomBytes } from 'node:crypto';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => {
  if (v.startsWith('--')) a.push([v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return a;
}, []));
const url = new URL((args.url ?? 'ws://127.0.0.1:5497/ws').replace(/^ws/, 'http'));
const origin = args.origin ?? 'https://play.example.org';
const perIp = Number(args['per-ip'] ?? 2);
const deadline = args['login-deadline'] ? Number(args['login-deadline']) : null;

/** One upgrade: resolves { status, socket?, hello? } (a 101 waits for the first text frame). */
function upgrade(originHeader, extra = {}) {
  return new Promise((ok, fail) => {
    const headers = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64') };
    if (originHeader) headers.Origin = originHeader;
    Object.assign(headers, extra);
    const req = request({ host: url.hostname, port: url.port, path: url.pathname, headers });
    req.on('response', (res) => { res.resume(); ok({ status: res.statusCode }); });
    req.on('upgrade', (res, socket, head) => {
      socket.on('error', () => {}); // a shed session ends with a close frame, then a reset
      const first = (d) => {
        const len = d[1] & 0x7f, off = len === 126 ? 4 : 2; // server frames are unmasked; the hello is short
        ok({ status: res.statusCode, socket, hello: d.subarray(off, off + (len === 126 ? d.readUInt16BE(2) : len)).toString('utf8') });
      };
      if (head?.length) first(head); else socket.once('data', first); // the hello can come with the 101
    });
    req.on('error', fail);
    req.end();
  });
}

/** Resolves the close code when the server closes the socket (a close frame), or 'ended' / 'timeout'. */
function closed(socket, ms) {
  return new Promise((ok) => {
    const t = setTimeout(() => ok('timeout'), ms);
    socket.on('data', (d) => { if ((d[0] & 0x0f) === 0x8) { clearTimeout(t); ok(d.length >= 4 ? d.readUInt16BE(2) : 'close'); } });
    socket.on('end', () => { clearTimeout(t); ok('ended'); });
    socket.on('error', () => { clearTimeout(t); ok('ended'); });
  });
}

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) failed++; };

const allowed = await upgrade(origin);
check(allowed.status === 101 && /"t":"hello"/.test(allowed.hello ?? ''), `allowed origin ${origin}: ${allowed.status} ${allowed.hello ?? ''}`);
check(!/"server"/.test(allowed.hello ?? ''), 'hello names no emulator address');
for (const o of ['https://evil.example', 'http://127.0.0.1:5440', null]) {
  const r = await upgrade(o);
  check(r.status === 403, `origin ${o ?? '(none)'} refused: ${r.status}`);
}

const open = [allowed.socket];
for (let i = 1; i < perIp; i++) open.push((await upgrade(origin)).socket);
const over = await upgrade(origin);
check(over.status === 429, `connection ${perIp + 1} from one address refused: ${over.status}`);
over.socket?.destroy();

if (deadline) {
  const started = Date.now();
  const code = await closed(open[0], (deadline + 5) * 1000);
  check(code === 1008, `no login: closed with ${code} after ${((Date.now() - started) / 1000).toFixed(1)} s (deadline ${deadline} s)`);
  // A slot freed by the close admits a new connection again (the proxy waits up to 2 s for the close's answer).
  await new Promise((r) => setTimeout(r, 3500));
  const again = await upgrade(origin);
  check(again.status === 101, `after a close, a new connection is admitted: ${again.status}`);
  again.socket?.destroy();
}
for (const s of open) s?.destroy();

if (typeof args.login === 'string') {
  await new Promise((r) => setTimeout(r, 300));
  const r = await upgrade(origin, { 'X-Forwarded-For': '203.0.113.50' });
  const text = JSON.stringify({ t: 'login', user: args.login, pass: String(args.pass ?? 'x') });
  const body = Buffer.from(text), mask = randomBytes(4); // client frames are masked
  const head = body.length < 126 ? Buffer.from([0x81, 0x80 | body.length]) : Buffer.from([0x81, 0x80 | 126, body.length >> 8, body.length & 0xff]);
  r.socket.write(Buffer.concat([head, mask, Buffer.from(body.map((b, i) => b ^ mask[i % 4]))]));
  const reply = await new Promise((ok) => {
    let seen = '';
    const t = setTimeout(() => ok(seen || 'timeout'), 20000);
    r.socket.on('data', (d) => { seen += d.toString('latin1'); if (/"t":"(auth|error)"/.test(seen)) { clearTimeout(t); ok(seen); } });
  });
  check(/"t":"auth"/.test(reply), `login through the proxy with a forwarded address: ${(reply.match(/\{"t":"(auth|error)"[^}]*/) ?? [reply.slice(0, 120)])[0]}`);
  r.socket.destroy();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
