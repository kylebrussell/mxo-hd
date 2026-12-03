#!/usr/bin/env node
/**
 * docs/HOSTING.md "Memory": holds game sessions in the world through a running proxy for a while and samples the proxy
 * process, to show whether its memory and CPU grow with a session's length. Each session logs in, enters the world and
 * walks a small circle around one spot (--center x,y,z; position updates at 10 Hz, as play.ts sends while moving), so
 * the server keeps sending each session the others' movement.
 *
 *   node --experimental-websocket tools/proxy-soak.mjs --url ws://127.0.0.1:5471/ws --pid <proxy pid>
 *        [--minutes 10] [--every 30] [--user webrunner] [--chars WebRunner,WebScout] [--chat 5]
 *
 * --pid: the proxy's process (Windows: Get-Process, so private bytes and CPU time); the dev proxy's /health also
 * reports its live managed heap. --chat N: each session also says a line N times a second (a busy area: every
 * session hears every line), so the proxy forwards more RPCs. Prints one JSON line per sample, then a summary with the growth per minute after warm-up.
 */
import { execFileSync } from 'node:child_process';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => {
  if (v.startsWith('--')) a.push([v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return a;
}, []));
const url = args.url ?? 'ws://127.0.0.1:5175/ws';
const minutes = Number(args.minutes ?? 10);
const every = Number(args.every ?? 30);
const user = args.user ?? 'webrunner';
const chars = String(args.chars ?? 'WebRunner,WebScout').split(',');
const pid = args.pid ? Number(args.pid) : null;
const chat = Number(args.chat ?? 0);
// Every session circles the same spot so each sees the others move (the world sends them view updates).
const center = String(args.center ?? '17020,495,2693').split(',').map(Number);
const health = url.replace(/^ws/, 'http').replace(/\/ws$/, '/health?gc=1');

const f32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v, true); return [...b]; };
const hex = (bytes) => bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
const sayRecord = (text) => { const b = [...new TextEncoder().encode(text)], n = b.length + 1; return hex([0x28, 0x10, 0x00, 0x08, 0, 0, 0, 0, n & 0xff, n >> 8, ...b, 0]); };
const moveList = (x, y, z, yaw) => hex([0x02, 0x00, 0x01, 0x0c, yaw & 0xff, ...f32(x), ...f32(y), ...f32(z), 0, 0]);

function session(handle) {
  return new Promise((ok, fail) => {
    const ws = new WebSocket(url);
    const s = { handle, ws, received: 0, bytes: 0, timer: null, closed: false };
    ws.addEventListener('message', (m) => {
      s.received++; s.bytes += m.data.length;
      const e = JSON.parse(m.data);
      if (e.t === 'hello') ws.send(JSON.stringify({ t: 'login', user, pass: 'x' }));
      else if (e.t === 'auth') {
        const c = e.characters.find((c) => c.handle === handle);
        if (!c) return fail(new Error(`${handle} isn't one of ${user}'s characters`));
        ws.send(JSON.stringify({ t: 'select', charId: c.charId }));
      } else if (e.t === 'rpc' && e.src === 'self' && e.hex.startsWith('06') && !s.ready) {
        // The world load (06): "map loaded" (05), then LoadingComplete (0c 01), as play.ts does; until then the
        // server doesn't show the character to anyone.
        s.ready = true;
        ws.send(JSON.stringify({ t: 'rpc', hex: '05' }));
        setTimeout(() => ws.send(JSON.stringify({ t: 'rpc', hex: '0c01' })), 1000);
      } else if (e.t === 'udp') {
        let t = 0;
        s.timer = setInterval(() => {
          const [x, y, z] = center;
          t += 0.1;
          ws.send(JSON.stringify({ t: 'view', hex: moveList(x + 3 * Math.cos(t / 3), y, z + 3 * Math.sin(t / 3), Math.round(t * 10)) }));
        }, 100);
        let said = 0;
        if (chat > 0) s.chatTimer = setInterval(() => ws.send(JSON.stringify({ t: 'rpc', hex: sayRecord(`soak ${handle} ${++said}`) })), 1000 / chat);
        ok(s);
      } else if (e.t === 'error') console.error(`[${handle}] proxy error: ${e.text}`);
    });
    ws.addEventListener('close', () => { s.closed = true; clearInterval(s.timer); clearInterval(s.chatTimer); fail(new Error(`${handle}: proxy closed the connection`)); });
    ws.addEventListener('error', () => fail(new Error(`${handle}: connection failed`)));
  });
}

function processSample() {
  if (!pid) return {};
  const out = execFileSync('powershell', ['-NoProfile', '-Command',
    `$p = Get-Process -Id ${pid}; "$($p.PrivateMemorySize64) $($p.TotalProcessorTime.TotalMilliseconds)"`], { encoding: 'utf8' }).trim().split(' ');
  return { privateMB: +(Number(out[0]) / 1048576).toFixed(1), cpuMs: Math.round(Number(out[1])) };
}

const sessions = [];
for (const c of chars) sessions.push(await session(c));
console.error(`in world: ${chars.join(', ')}; sampling every ${every} s for ${minutes} min`);
const start = Date.now();
const samples = [];
for (;;) {
  const h = await fetch(health).then((r) => r.json()).catch(() => ({}));
  const sample = { min: +((Date.now() - start) / 60000).toFixed(2), ...processSample(), heapMB: h.heapBytes ? +(h.heapBytes / 1048576).toFixed(1) : undefined,
    received: sessions.reduce((n, s) => n + s.received, 0), open: sessions.filter((s) => !s.closed).length };
  samples.push(sample);
  console.log(JSON.stringify(sample));
  if (sample.min >= minutes || sample.open < sessions.length) break;
  await new Promise((r) => setTimeout(r, every * 1000));
}
for (const s of sessions) { clearInterval(s.timer); clearInterval(s.chatTimer); s.ws.send(JSON.stringify({ t: 'logout' })); s.ws.close(); }

// Growth after the first two minutes (world entry and JIT are done by then): least-squares slope per minute.
const slope = (key) => {
  const pts = samples.filter((s) => s.min >= 2 && s[key] !== undefined);
  if (pts.length < 3) return null;
  const mx = pts.reduce((a, p) => a + p.min, 0) / pts.length, my = pts.reduce((a, p) => a + p[key], 0) / pts.length;
  const num = pts.reduce((a, p) => a + (p.min - mx) * (p[key] - my), 0), den = pts.reduce((a, p) => a + (p.min - mx) ** 2, 0);
  return +(num / den).toFixed(2);
};
const cpuPerMin = samples.slice(1).map((s, i) => s.cpuMs !== undefined ? Math.round((s.cpuMs - samples[i].cpuMs) / (s.min - samples[i].min)) : undefined);
console.log(JSON.stringify({ summary: true, sessions: chars.length, minutes: samples.at(-1).min, received: samples.at(-1).received,
  privateMBPerMin: slope('privateMB'), heapMBPerMin: slope('heapMB'), cpuMsPerMin: cpuPerMin }));
process.exit(samples.at(-1).open < sessions.length ? 1 : 0);
