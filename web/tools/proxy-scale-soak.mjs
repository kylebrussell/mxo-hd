#!/usr/bin/env node
/**
 * docs/HOSTING.md "Soak test": N players through the real WebSocket proxy (wss behind a TLS front, as in production)
 * for a while, with the server side sampled. Each session signs up (or reuses) its own account through the account
 * API, logs in from its own client address (X-Forwarded-For, so the proxy's per-address caps apply as for real
 * players; web/tools/tls-front.mjs passes X-Soak-Client on as the client address), creates a character the first time, enters the world, walks from the spawn to its group's spot at run
 * speed and then circles it (10 position updates a second while moving, as play.ts sends), says a line now and then,
 * and times a /whereami round trip (81 54) every 10 s.
 *
 *   node --experimental-websocket web/tools/proxy-scale-soak.mjs --ws wss://127.0.0.1:5593/ws --api http://127.0.0.1:5592 \
 *     --origin https://play.example.org --sessions 200 --minutes 45 [--every 60] [--group 10] [--ramp 4] [--prefix soak]
 *     [--sample "bash web/tools/soak-sample-docker.sh mxotest-soak"] [--insecure]
 *
 * --ramp: new sessions a second. --group: players per spot (each sees the others move). --sample: a command that
 * prints one JSON object (server memory, handles, DB connections ...), run every --every seconds and merged into the
 * sample line. Prints one JSON line per sample, then a summary (RTT p50/p95, errors, disconnects, growth per minute).
 */
import { execSync } from 'node:child_process';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => {
  if (v.startsWith('--')) a.push([v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return a;
}, []));
if (args.insecure) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // a self-signed test certificate
const wsUrl = args.ws, api = args.api, origin = args.origin ?? 'https://play.example.org';
const total = Number(args.sessions ?? 50), minutes = Number(args.minutes ?? 10), every = Number(args.every ?? 60);
const group = Number(args.group ?? 10), ramp = Number(args.ramp ?? 4), prefix = String(args.prefix ?? 'soak');
const sampleCmd = typeof args.sample === 'string' ? args.sample : null;

const f32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v, true); return [...b]; };
const hex = (bytes) => bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
const moveList = (x, y, z, yaw) => hex([0x02, 0x00, 0x01, 0x0c, yaw & 0xff, ...f32(x), ...f32(y), ...f32(z), 0, 0]);
const sayRecord = (text) => { const b = [...new TextEncoder().encode(text)], n = b.length + 1; return hex([0x28, 0x10, 0x00, 0x08, 0, 0, 0, 0, n & 0xff, n >> 8, ...b, 0]); };
const readF32 = (h, at) => new DataView(Uint8Array.from(h.slice(at * 2, at * 2 + 8).match(/../g).map((x) => parseInt(x, 16))).buffer).getFloat32(0, true);

const stats = { inWorld: 0, closed: 0, errors: 0, problems: 0, refused: 0, rtts: [], received: 0, firstErrors: [] };
const note = (kind, text) => { if (stats.firstErrors.length < 20) stats.firstErrors.push(`${kind}: ${text}`); };

async function signup(user, pass, ip) {
  const r = await fetch(api + '/api/signup', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: JSON.stringify({ username: user, password: pass }) }).catch((e) => ({ status: 0, text: async () => e.message }));
  if (r.status !== 201 && r.status !== 409) { stats.refused++; note('signup', `${user} ${r.status} ${await r.text()}`); }
}

function session(i) {
  const user = `${prefix}${i}`, pass = `Soak-${prefix}-${i}-pw`, ip = `10.${(i >> 8) & 255}.${i & 255}.7`;
  const g = Math.floor(i / group), angle = (g * 2.399) % (2 * Math.PI), radius = 3000 + 1500 * Math.sqrt(g); // groups 30-200 m out
  const s = { i, user, ws: null, open: false, inWorld: false, timers: [], pendingRtt: null };
  return signup(user, pass, ip).then(() => new Promise((ok) => {
    const ws = new WebSocket(wsUrl, { headers: { Origin: origin, 'X-Soak-Client': ip } }); // tls-front.mjs reports it as the client
    s.ws = ws;
    const send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
    let spawn = null, pos = null, target = null, t = 0, entered = false, loaded = false;
    ws.addEventListener('open', () => { s.open = true; });
    ws.addEventListener('message', (m) => {
      stats.received++;
      const e = JSON.parse(m.data);
      if (e.t === 'hello') send({ t: 'login', user, pass });
      else if (e.t === 'auth') {
        const c = e.characters?.[0];
        if (c) send({ t: 'select', charId: c.charId });
        else send({ t: 'create', handle: `${prefix}c${i}`.replace(/[^A-Za-z0-9]/g, ''), first: 'Soak', last: 'Runner', background: 'soak' });
      } else if (e.t === 'rpc' && e.src === 'self' && e.hex.startsWith('06') && !loaded) {
        loaded = true; send({ t: 'rpc', hex: '05' });
        setTimeout(() => send({ t: 'rpc', hex: '0c01' }), 1000);
      } else if (e.t === 'udp' && !entered) {
        entered = true; s.inWorld = true; stats.inWorld++; ok(s);
        send({ t: 'rpc', hex: '8154' }); s.pendingRtt = performance.now();
        s.timers.push(setInterval(() => { if (s.pendingRtt === null) { s.pendingRtt = performance.now(); send({ t: 'rpc', hex: '8154' }); } }, 10000));
        s.timers.push(setInterval(() => send({ t: 'rpc', hex: sayRecord(`soak ${i} ${Date.now() % 100000}`) }), 30000 + (i % 10) * 1000));
        s.timers.push(setInterval(() => {
          if (!pos) return;
          if (target) { // walk to the group's spot at 15 m/s, then circle it (3 m)
            const dx = target[0] - pos[0], dz = target[2] - pos[2], d = Math.hypot(dx, dz);
            if (d <= 150) { pos = [target[0], pos[1], target[2]]; target = null; }
            else pos = [pos[0] + dx / d * 150, pos[1], pos[2] + dz / d * 150];
          } else {
            t += 0.1; pos = [spawn.goal[0] + 300 * Math.cos(t / 3), pos[1], spawn.goal[2] + 300 * Math.sin(t / 3)];
          }
          send({ t: 'view', hex: moveList(pos[0], pos[1], pos[2], Math.round(t * 10)) });
        }, 100));
      } else if (e.t === 'rpc' && e.hex.startsWith('8154') && e.hex.length >= 28) {
        if (s.pendingRtt !== null) { stats.rtts.push(performance.now() - s.pendingRtt); s.pendingRtt = null; }
        if (!spawn) {
          const at = [readF32(e.hex, 2), readF32(e.hex, 6), readF32(e.hex, 10)];
          spawn = { at, goal: [at[0] + radius * Math.cos(angle), at[1], at[2] + radius * Math.sin(angle)] };
          pos = at.slice(); target = spawn.goal;
        }
      } else if (e.t === 'problem') { stats.problems++; note('problem', `${user} ${e.text}`); }
      else if (e.t === 'error') { stats.errors++; note('error', `${user} ${e.text}`); }
    });
    ws.addEventListener('close', (c) => {
      s.timers.forEach(clearInterval);
      if (s.inWorld) { stats.inWorld--; s.inWorld = false; }
      if (!stopping) { stats.closed++; note('close', `${user} ${c.code} ${c.reason}`); }
      ok(s);
    });
    ws.addEventListener('error', () => {});
    setTimeout(() => ok(s), 90000); // never block the ramp on one slow session
  }));
}

let stopping = false;
const sessions = [];
const started = Date.now();
console.error(`ramping ${total} sessions at ${ramp}/s to ${wsUrl}`);
const ramping = [];
for (let i = 0; i < total; i++) {
  ramping.push(session(i).then((s) => sessions.push(s)));
  await new Promise((r) => setTimeout(r, 1000 / ramp));
}
await Promise.all(ramping);
console.error(`ramp done in ${((Date.now() - started) / 1000).toFixed(0)} s: ${stats.inWorld} of ${total} in the world`);

const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))].toFixed(1); };
const samples = [];
const t0 = Date.now();
for (;;) {
  let server = {};
  if (sampleCmd) { try { server = JSON.parse(execSync(sampleCmd, { encoding: 'utf8', timeout: 60000 }).trim().split('\n').at(-1)); } catch (e) { server = { sampleError: String(e.message).slice(0, 120) }; } }
  const rtts = stats.rtts.splice(0);
  const sample = { min: +((Date.now() - t0) / 60000).toFixed(2), inWorld: stats.inWorld, closed: stats.closed, errors: stats.errors,
    problems: stats.problems, received: stats.received, rttN: rtts.length, rttP50: pct(rtts, 50), rttP95: pct(rtts, 95), rttMax: pct(rtts, 100), ...server };
  (samples.allRtts ??= []).push(...rtts);
  samples.push(sample);
  console.log(JSON.stringify(sample));
  if (sample.min >= minutes) break;
  await new Promise((r) => setTimeout(r, every * 1000));
}
stopping = true;
for (const s of sessions) { s.timers.forEach(clearInterval); try { s.ws.send(JSON.stringify({ t: 'logout' })); s.ws.close(); } catch { /* closed */ } }

const slope = (key) => {
  const pts = samples.filter((s) => s.min >= 5 && typeof s[key] === 'number');
  if (pts.length < 3) return null;
  const mx = pts.reduce((a, p) => a + p.min, 0) / pts.length, my = pts.reduce((a, p) => a + p[key], 0) / pts.length;
  const num = pts.reduce((a, p) => a + (p.min - mx) * (p[key] - my), 0), den = pts.reduce((a, p) => a + (p.min - mx) ** 2, 0);
  return +(num / den).toFixed(3);
};
const keys = Object.keys(samples.at(-1)).filter((k) => typeof samples.at(-1)[k] === 'number' && !['min', 'rttN', 'rttP50', 'rttP95', 'rttMax'].includes(k));
console.log(JSON.stringify({ summary: true, sessions: total, minutes: samples.at(-1).min, inWorldAtEnd: samples.at(-1).inWorld,
  disconnects: stats.closed, errors: stats.errors, problems: stats.problems, signupRefused: stats.refused,
  rttP50: pct(samples.allRtts, 50), rttP95: pct(samples.allRtts, 95), rttP99: pct(samples.allRtts, 99), rttN: samples.allRtts.length,
  perMinuteAfter5: Object.fromEntries(keys.map((k) => [k, slope(k)])), firstErrors: stats.firstErrors }));
setTimeout(() => process.exit(stats.closed ? 1 : 0), 2000);
