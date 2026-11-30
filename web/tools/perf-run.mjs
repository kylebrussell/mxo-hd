#!/usr/bin/env node
/**
 * docs/PERF.md: runs ?e2e=perf in a headless Chrome with its own throwaway profile, so every run starts from the same
 * state and window size, and saves the e2e's JSON (and optionally a Chrome performance trace) OUTSIDE the repo.
 *
 *   node --experimental-websocket tools/perf-run.mjs --out <dir> --label <name> [--profile <dir>] [--fresh]
 *        [--url http://127.0.0.1:5181] [--query "stand=30"] [--trace] [--size 1600x900] [--chrome <path>]
 *        [--dpr 2] [--throttle 4]
 *
 * --fresh deletes the profile directory first (cold: no OPFS derived cache, no HTTP cache). Without it a second run with
 * the same --profile is the warm load. The vite dev server and the game proxy must already be running.
 *
 * --size is the viewport in CSS pixels and --dpr its device pixel ratio, so `--size 1536x1152 --dpr 2` renders
 * 3072x2304 device pixels like a high-DPI laptop. The ratio comes from Chrome's --force-device-scale-factor: an emulated
 * one (Emulation.setDeviceMetricsOverride's deviceScaleFactor) changes devicePixelRatio but not ResizeObserver's
 * device-pixel-content-box, so the canvas would stay at CSS size. --throttle N slows the page's main
 * thread N times (CDP Emulation.setCPUThrottlingRate) to model a laptop CPU; workers and the GPU are not slowed.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => {
  if (v.startsWith('--')) a.push([v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return a;
}, []));
const out = resolve(args.out ?? '.');
const label = args.label ?? 'run';
const profile = resolve(args.profile ?? join(out, 'chrome-profile'));
const base = args.url ?? 'http://127.0.0.1:5181';
const size = (args.size ?? '1600x900').split('x').map(Number);
const dpr = Number(args.dpr ?? 1);
const throttle = Number(args.throttle ?? 1);
const chrome = args.chrome ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = Number(args.port ?? 9333);
const query = `${args.e2e === 'none' ? 'offline=1' : 'e2e=' + (args.e2e ?? 'perf')}&preset=${args.preset ?? 'medium'}&splash=0${args.uncapped ? '&uncapped=1' : ''}${args.query ? '&' + args.query : ''}`;
mkdirSync(out, { recursive: true });
// --delay <s>: wait first (the server holds a character 30 s after its last session's UDP: docs/SESSION.md)
if (args.delay) await new Promise((r) => setTimeout(r, Number(args.delay) * 1000));
if (args.fresh && existsSync(profile)) rmSync(profile, { recursive: true, force: true });

const proc = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--window-size=${size[0]},${size[1]}`,
  '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist',
  '--enable-precise-memory-info',
  ...(dpr !== 1 ? [`--force-device-scale-factor=${dpr}`] : []),
  // --uncapped: no vsync and no frame-rate limit, so frames run as fast as the CPU and GPU allow (real fps; draw-distance costs show)
  ...(args.uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
  // --chromeflag <flag>: one more Chrome switch for an experiment (e.g. a Dawn feature)
  ...(typeof args.chromeflag === 'string' ? ['--' + args.chromeflag] : []), // --chromeflag name=value (no leading dashes)
  'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function json(path, method = 'GET') {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method }); if (r.ok) return await r.json(); } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error('no devtools endpoint');
}

function cdp(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const waits = new Map();
  const listeners = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waits.has(m.id)) { const w = waits.get(m.id); waits.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); }
    else for (const l of listeners) l(m);
  };
  return new Promise((ok) => ws.onopen = () => ok({
    send: (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; waits.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); }),
    on: (f) => listeners.push(f),
    close: () => ws.close(),
  }));
}

let exitCode = 0;
try {
  const targets = await json('/json/list');
  const page = targets.find((t) => t.type === 'page');
  const c = await cdp(page.webSocketDebuggerUrl);
  await c.send('Runtime.enable');
  // console warnings and errors (WebGPU validation messages land here), saved with the result
  const consoleLines = [];
  c.on((m) => {
    if (m.method === 'Runtime.consoleAPICalled' && /warn|error/.test(m.params.type) && consoleLines.length < 50) consoleLines.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400));
    if (m.method === 'Log.entryAdded' && /warn|error/.test(m.params.entry.level) && consoleLines.length < 50) consoleLines.push(m.params.entry.text.slice(0, 400));
  });
  await c.send('Log.enable').catch(() => null);
  await c.send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: dpr !== 1 ? 0 : 1, mobile: false });
  if (throttle > 1) await c.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  const traceChunks = [];
  let traceDone = null;
  if (args.trace) {
    c.on((m) => { if (m.method === 'Tracing.dataCollected') traceChunks.push(...m.params.value); if (m.method === 'Tracing.tracingComplete') traceDone?.(); });
    await c.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'v8.execute', 'blink.user_timing', 'gpu', 'disabled-by-default-v8.cpu_profiler', 'loading', 'latencyInfo'] },
    });
  }
  const t0 = Date.now();
  await c.send('Page.navigate', { url: `${base}/play.html?${query}` });
  let result = null;
  const limit = Number(args.timeout ?? 400) * 1000;
  while (Date.now() - t0 < limit) {
    await sleep(2000);
    const r = await c.send('Runtime.evaluate', { expression: 'window.mxoPlay?.state?.e2e?.finished ? JSON.stringify(window.mxoPlay.state.e2e) : null', returnByValue: true }).catch(() => null);
    if (r?.result?.value) { result = JSON.parse(r.result.value); break; }
  }
  // --shot: a screenshot of the page as the run ended (game textures: it goes to --out, never the repo)
  if (args.shot) {
    const shot = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 }).catch(() => null);
    if (shot?.data) writeFileSync(join(out, `${label}.jpg`), Buffer.from(shot.data, 'base64'));
  }
  const lines = await c.send('Runtime.evaluate', { expression: 'JSON.stringify(window.mxoPlay?.state?.lines ?? [])', returnByValue: true }).catch(() => null);
  if (args.trace) {
    const done = new Promise((r) => traceDone = r);
    await c.send('Tracing.end');
    await done;
    writeFileSync(join(out, `${label}.trace.json`), JSON.stringify({ traceEvents: traceChunks }));
  }
  writeFileSync(join(out, `${label}.json`), JSON.stringify({ label, query, size, dpr, throttle, console: consoleLines, result, lines: lines?.result?.value ? JSON.parse(lines.result.value) : [] }, null, 1));
  if (!result) { console.error(`${label}: no result in ${limit / 1000} s`); exitCode = 1; }
  else {
    const p = result.perf ?? {};
    const L = p.load ?? {};
    const f = (w) => w ? `fps p50/p1 ${w.fpsP50}/${w.fpsP1}, frame p50/p95/p99 ${w.frameMs.p50}/${w.frameMs.p95}/${w.frameMs.p99} ms, cpu p95 ${w.cpuMs.p95}, gpu p95 ${w.gpuMs?.p95 ?? '?'}, hitches ${w.hitchesPerMin}/min, longest ${w.longestFrameMs} ms` : '-';
    console.log(`${label}: pass ${result.pass} ${result.error ?? ''}\n  load: controllable ${L.toControllableMs} ms, settled ${L.toSettledMs} ms\n  stand: ${f(p.stand)}\n  run:   ${f(p.run)}`);
  }
  await c.send('Browser.close').catch(() => null);
  c.close();
} catch (e) {
  console.error(e); exitCode = 1;
} finally {
  await sleep(500);
  try { proc.kill(); } catch { /* gone */ }
}
process.exit(exitCode);
