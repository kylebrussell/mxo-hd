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
 * Every run ends with (docs/PERF.md frame round 25) a `heap:` line, the V8 heap after a forced GC on the page and on
 * each worker it started (asset workers, the render worker), grouped by script, and a `history:` line, the records the
 * page's proxy client holds of those it received, with their payload; both are saved in the JSON (`heap`, `history`).
 *
 * --size is the viewport in CSS pixels and --dpr its device pixel ratio, so `--size 1536x1152 --dpr 2` renders
 * 3072x2304 device pixels like a high-DPI laptop. The ratio comes from Chrome's --force-device-scale-factor: an emulated
 * one (Emulation.setDeviceMetricsOverride's deviceScaleFactor) changes devicePixelRatio but not ResizeObserver's
 * device-pixel-content-box, so the canvas would stay at CSS size. --throttle N slows the page's main
 * thread N times (CDP Emulation.setCPUThrottlingRate) to model a laptop CPU; workers and the GPU are not slowed (CDP
 * answers "only supported for pages, not workers"). docs/RENDER-WORKER.md "Measuring": the render worker's model is
 * `--query workerslow=N`.
 *
 * docs/PERF.md "Hosted load":
 *   --cdn https://127.0.0.1:5390   read the install from tools/cdn-serve.mjs (adds &assets=<cdn>/install/, trusts its
 *                                  certificate by SPKI, resets and saves its request / byte counts)
 *   --derived                      also read the prebuilt derived data from <cdn>/derived/ (tools/prebuild.ts output,
 *                                  served by cdn-serve.mjs --derived <dir>)
 *   --hosted                       read the install's browser layout from <cdn>/hosted/ (tools/host-install.ts output,
 *                                  served by cdn-serve.mjs --hosted <dir>)
 *   --rtt <ms> --down <Mbit/s> [--up <Mbit/s>]   CDP network throttling on the page and every worker it starts
 *   --cpu <rate>                   CDP CPU throttling (4 = a quarter of this machine's speed), page and workers
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir, cpus } from 'node:os';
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
const cdn = typeof args.cdn === 'string' ? args.cdn.replace(/\/+$/, '') : null;
const query = `${args.e2e === 'none' ? 'offline=1' : 'e2e=' + (args.e2e ?? 'perf')}&preset=${args.preset ?? 'medium'}&splash=0${args.uncapped ? '&uncapped=1' : ''}${cdn ? '&assets=' + encodeURIComponent(cdn + '/install/') : ''}${cdn && args.derived ? '&derived=' + encodeURIComponent(cdn + '/derived/') : ''}${cdn && args.hosted ? '&hosted=' + encodeURIComponent(cdn + '/hosted/') : ''}${args.query ? '&' + args.query : ''}`;
// the harness's own requests to the local CDN (stats) accept its self-signed certificate
if (cdn) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const spki = cdn ? readFileSync(join(tmpdir(), 'mxo-web-perf', 'cert', 'spki.txt'), 'utf8').trim() : null;
// One global rule (empty urlPattern) for every target: the page's and the workers' requests share one link.
// Network.emulateNetworkConditionsByRule, because the older emulateNetworkConditions is "Not supported" on workers.
const net = args.rtt || args.down ? { latency: Number(args.rtt ?? 0), downloadThroughput: args.down ? Number(args.down) * 1e6 / 8 : -1, uploadThroughput: args.up ? Number(args.up) * 1e6 / 8 : (args.down ? Number(args.down) * 1e6 / 8 : -1) } : null;
const cpuRate = args.cpu ? Number(args.cpu) : 0;
mkdirSync(out, { recursive: true });
// --delay <s>: wait first (the server holds a character 30 s after its last session's UDP: docs/SESSION.md)
if (args.delay) await new Promise((r) => setTimeout(r, Number(args.delay) * 1000));
if (args.fresh && existsSync(profile)) rmSync(profile, { recursive: true, force: true });

const proc = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--window-size=${size[0]},${size[1]}`,
  '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist',
  '--enable-precise-memory-info', '--autoplay-policy=no-user-gesture-required',
  ...(dpr !== 1 ? [`--force-device-scale-factor=${dpr}`] : []),
  ...(spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : []),
  // --uncapped: no vsync and no frame-rate limit, so frames run as fast as the CPU and GPU allow (real fps; draw-distance costs show)
  ...(args.uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
  // --chromeflag <flag>: one more Chrome switch for an experiment (e.g. a Dawn feature)
  ...(typeof args.chromeflag === 'string' ? ['--' + args.chromeflag] : []), // --chromeflag name=value (no leading dashes)
  'about:blank',
], { stdio: 'ignore' });
const procExited = new Promise((r) => proc.once('exit', r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The machine's CPU load while the run plays (every core, every process): other agents' work shows in the numbers,
// so each run records it (mean and max of 2 s samples, %).
const cpuTimes = () => cpus().reduce((a, c) => { const t = c.times; a.busy += t.user + t.nice + t.sys + t.irq; a.all += t.user + t.nice + t.sys + t.irq + t.idle; return a; }, { busy: 0, all: 0 });
const cpuLoad = { samples: [] };
let cpuLast = cpuTimes();
const cpuTimer = setInterval(() => { const n = cpuTimes(); cpuLoad.samples.push(+(100 * (n.busy - cpuLast.busy) / Math.max(1, n.all - cpuLast.all)).toFixed(1)); cpuLast = n; }, 2000);
const machineCpu = () => { const s = cpuLoad.samples; return s.length ? { mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(1), max: Math.max(...s), samples: s.length } : null; };

async function json(path, method = 'GET') {
  for (let i = 0; i < 300; i++) {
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
    // sessionId: a flattened child target (a worker attached by Target.setAutoAttach)
    send: (method, params = {}, sessionId) => new Promise((resolve, reject) => { const i = ++id; waits.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); }),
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
  // docs/PERF.md "Hosted load": the same network and CPU throttling on the page and on each worker before it runs
  // every target's throttling result, saved with the run; a target left unthrottled fails the run (below)
  const throttled = [];
  const throttleTarget = async (sessionId, type = 'page') => {
    if (net) {
      await c.send('Network.enable', {}, sessionId).catch(() => null);
      const ok = await c.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: [{ urlPattern: '', ...net }] }, sessionId).then(() => true, (e) => { console.error(`network throttle (${type}):`, e.message); return false; });
      throttled.push({ type, network: ok });
    }
    if (cpuRate > 1) await c.send('Emulation.setCPUThrottlingRate', { rate: cpuRate }, sessionId).catch((e) => sessionId ? null : console.error('cpu throttle:', e.message));
  };
  const workers = [];
  // Every worker the page starts (asset workers, the render worker) is attached, so its heap can be read at the end
  // (docs/PERF.md frame round 25); with throttling it is held at start until throttled, as before.
  const workerSessions = new Map(); // sessionId -> script name
  const holdWorkers = !!(net || cpuRate > 1);
  c.on((m) => {
    if (m.method === 'Target.detachedFromTarget') { workerSessions.delete(m.params.sessionId); return; }
    if (m.method !== 'Target.attachedToTarget') return;
    const sid = m.params.sessionId, info = m.params.targetInfo;
    workers.push(info.type);
    if (info.type === 'worker') workerSessions.set(sid, (info.url || info.title || 'worker').split(/[/?#]/).filter(Boolean).pop() ?? 'worker');
    void (async () => {
      if (holdWorkers) await throttleTarget(sid, info.type);
      await c.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: holdWorkers, flatten: true }, sid).catch(() => null);
      if (holdWorkers) await c.send('Runtime.runIfWaitingForDebugger', {}, sid).catch(() => null);
    })();
  });
  if (holdWorkers) await throttleTarget();
  await c.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: holdWorkers, flatten: true });
  if (cdn) await fetch(cdn + '/__stats', { method: 'POST' }).catch((e) => console.error('cdn stats:', e.message));
  const traceChunks = [];
  let traceDone = null;
  if (args.trace) {
    c.on((m) => { if (m.method === 'Tracing.dataCollected') traceChunks.push(...m.params.value); if (m.method === 'Tracing.tracingComplete') traceDone?.(); });
    await c.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'v8.execute', 'blink.user_timing', 'gpu', 'disabled-by-default-v8.cpu_profiler', 'loading', 'latencyInfo'] },
    });
  }
  // --check-throttle: no e2e; time the same 16 MiB range of the CDN's install on the page and in a worker, to show
  // that both are throttled (a worker at loopback speed means its requests escape the emulated link)
  if (args['check-throttle'] && cdn) {
    await c.send('Page.navigate', { url: `${cdn}/__stats` });
    await sleep(1500);
    const expr = `(async () => {
      const url = ${JSON.stringify(cdn + '/install/packmaps/gameobjects.pkb')}, n = 16 << 20;
      const job = 'const f = async (u, n, k) => { const t = performance.now(); const r = await fetch(u + "?k=" + k, { headers: { Range: "bytes=0-" + (n - 1) }, cache: "no-store" }); const b = await r.arrayBuffer(); return { ms: Math.round(performance.now() - t), bytes: b.byteLength }; };';
      const page = await (new Function('return (async () => { ' + job + ' return f; })()'))().then((f) => f(url, n, 'page'));
      const w = new Worker(URL.createObjectURL(new Blob([job + ' onmessage = async (e) => postMessage(await f(e.data.url, e.data.n, "worker"));'], { type: 'text/javascript' })));
      const worker = await new Promise((ok) => { w.onmessage = (e) => ok(e.data); w.postMessage({ url, n }); });
      return JSON.stringify({ page, worker, pageMbit: +(page.bytes * 8 / page.ms / 1000).toFixed(1), workerMbit: +(worker.bytes * 8 / worker.ms / 1000).toFixed(1) });
    })()`;
    const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    console.log(`throttle check: ${r.result?.value ?? JSON.stringify(r.exceptionDetails ?? r)}; targets ${JSON.stringify(throttled)}`);
    await c.send('Browser.close').catch(() => null);
    c.close();
    await sleep(500);
    try { proc.kill(); } catch { /* gone */ }
    process.exit(throttled.every((t) => t.network) ? 0 : 1);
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
  // docs/PERF.md frame round 25: what the proxy client holds (records and their bytes per stream; master's plain arrays
  // read the same), then the V8 heap after a forced GC on the page and on every worker.
  const history = result ? await c.send('Runtime.evaluate', { returnByValue: true, expression: `(() => {
    const c = window.mxoPlay?.client; if (!c) return null;
    const one = (h, size) => { let n = 0, bytes = 0; for (const x of h) { n++; bytes += size(x); } return { total: h.length, held: n, bytes }; };
    const attrs = (e) => Object.entries(e.attrs ?? {}).reduce((a, [k, v]) => a + k.length + String(v).length, 0) * 2;
    return { rpcs: one(c.rpcs, (r) => r.bytes.byteLength), views: one(c.views, (v) => v.bytes.byteLength), creations: one(c.creations, attrs), problems: one(c.problems, (p) => p.length * 2) };
  })()` }).then((r) => r?.result?.value ?? null, () => null) : null;
  let heap = null;
  if (result) {
    // V8 heap (usedSize) and ArrayBuffer backing stores (backingStorageSize: typed arrays, fetched blocks, WASM memory)
    const mb = (x) => +(x / 1048576).toFixed(2);
    const used = async (sid) => {
      await c.send('HeapProfiler.collectGarbage', {}, sid).catch(() => null);
      const h = await c.send('Runtime.getHeapUsage', {}, sid).catch(() => null);
      return h ? { mib: mb(h.usedSize), buffersMiB: h.backingStorageSize != null ? mb(h.backingStorageSize) : null } : null;
    };
    const main = await used();
    const mainMiB = main?.mib ?? null, mainBuffersMiB = main?.buffersMiB ?? null;
    const byWorker = [];
    // docs/PERF.md frame round 27: each asset worker's build caches (entries, bytes, hits, misses, evicted), before the GC
    const caches = {};
    for (const [sid] of workerSessions) {
      const r = await c.send('Runtime.evaluate', { expression: 'JSON.stringify(globalThis.__mxoWorkerStats?.() ?? null)', returnByValue: true }, sid).catch(() => null);
      const st = r?.result?.value ? JSON.parse(r.result.value) : null;
      for (const [k, v] of Object.entries(st ?? {})) {
        if (!v) continue;
        const a = (caches[k] ??= { entries: 0, bytes: 0, hits: 0, misses: 0, evicted: 0 });
        for (const f of Object.keys(a)) a[f] += v[f] ?? 0;
      }
    }
    // docs/PERF.md frame round 28: the install readers' blocks and hosted whole files, on the page and in every worker
    const fsStats = async (sid) => { const r = await c.send('Runtime.evaluate', { expression: 'JSON.stringify(globalThis.__mxoFsStats?.() ?? null)', returnByValue: true }, sid).catch(() => null); return r?.result?.value ? JSON.parse(r.result.value) : null; };
    const fs = { page: await fsStats(), workers: null };
    for (const [sid] of workerSessions) {
      const st = await fsStats(sid);
      if (!st) continue;
      fs.workers ??= { blocks: { fetched: 0, hits: 0, released: 0, held: 0 }, wholes: { fetched: 0, hits: 0, released: 0, held: 0, heldBytes: 0 }, records: { fetched: 0, bytes: 0 } };
      for (const g of ['blocks', 'wholes']) for (const k of Object.keys(fs.workers[g])) fs.workers[g][k] += st[g]?.[k] ?? 0;
      if (st.records) { fs.workers.records.fetched += st.records.fetched; fs.workers.records.bytes += st.records.bytes; }
    }
    for (const [sid, name] of workerSessions) { const u = await used(sid); if (u) byWorker.push({ name, ...u }); }
    const workersMiB = +byWorker.reduce((a, w) => a + w.mib, 0).toFixed(2);
    const workerBuffersMiB = +byWorker.reduce((a, w) => a + (w.buffersMiB ?? 0), 0).toFixed(2);
    // grouped by script (hashed bundle names: asset-worker-<hash>.js and the render worker)
    const kinds = {};
    for (const w of byWorker) { const k = w.name.replace(/-[\w-]{8}(?=\.js$)/, ''); (kinds[k] ??= { n: 0, mib: 0, buffersMiB: 0 }); kinds[k].n++; kinds[k].mib = +(kinds[k].mib + w.mib).toFixed(2); kinds[k].buffersMiB = +(kinds[k].buffersMiB + (w.buffersMiB ?? 0)).toFixed(2); }
    heap = mainMiB == null ? null : { mainMiB, workersMiB, totalMiB: +(mainMiB + workersMiB).toFixed(2), mainBuffersMiB, workerBuffersMiB, workers: byWorker, kinds, caches, fs };
  }
  const cdnStats = cdn ? await fetch(cdn + '/__stats?log=1').then((r) => r.json()).catch(() => null) : null;
  const unthrottled = throttled.filter((t) => !t.network);
  if (unthrottled.length) { console.error(`${label}: ${unthrottled.length} of ${throttled.length} targets NOT throttled (${unthrottled.map((t) => t.type).join(', ')})`); exitCode = 1; }
  clearInterval(cpuTimer);
  writeFileSync(join(out, `${label}.json`), JSON.stringify({ label, query, size, dpr, throttle, net, cpuRate, workers, throttled, machineCpu: machineCpu(), cdn: cdnStats, heap, history, console: consoleLines, result, lines: lines?.result?.value ? JSON.parse(lines.result.value) : [] }, null, 1));
  if (!result) { console.error(`${label}: no result in ${limit / 1000} s`); exitCode = 1; }
  else {
    const p = result.perf ?? {};
    const L = p.load ?? {};
    const f = (w) => w ? `fps p50/p1 ${w.fpsP50}/${w.fpsP1}, frame p50/p95/p99 ${w.frameMs.p50}/${w.frameMs.p95}/${w.frameMs.p99} ms, cpu p95 ${w.cpuMs.p95}, gpu p95 ${w.gpuMs?.p95 ?? '?'}, hitches ${w.hitchesPerMin}/min, longest ${w.longestFrameMs} ms` : '-';
    const kb = (s) => s ? Object.entries(s.byRoute).map(([k, v]) => `${k} ${v.requests} req ${(v.bytes / 1048576).toFixed(1)} MiB`).join(', ') : '-';
    const gm = p.run?.memory?.gpu, rw = p.run?.world, jh = p.run?.memory?.jsHeapMiB;
    const mib = (b) => b != null ? (b / 1048576).toFixed(1) : '?';
    const gpuLine = gm || rw ? `\n  gpu:   total ${gm?.totalMiB ?? '?'} MiB (buf ${gm?.bufferMiB ?? '?'}, tex ${gm?.textureMiB ?? '?'}; world ${mib(rw?.gpuBytes)} MiB [buf ${mib(rw?.bufferBytes)}, tex ${mib(rw?.textureBytes)}], extCache ${mib(rw?.extReuse?.cacheBytes)}/${mib(rw?.extReuse?.capBytes)}, intCache ${mib(rw?.intParts?.cacheBytes)}/${mib(rw?.intParts?.capBytes)}, tier ${rw?.cacheBudget?.tier ?? '?'}; jsHeap ${jh ?? '?'} MiB)` : '';
    const kinds = heap ? Object.entries(heap.kinds).map(([k, v]) => `${v.n}x ${k} ${v.mib} + ${v.buffersMiB}`).join(', ') : '';
    const heapLine = heap ? `\n  heap:  main ${heap.mainMiB} MiB + workers ${heap.workersMiB} MiB (${kinds || 'none'}) = ${heap.totalMiB} MiB V8 after GC; buffers main ${heap.mainBuffersMiB ?? '?'} + workers ${heap.workerBuffersMiB} MiB` : '';
    const cs = heap?.caches && Object.keys(heap.caches).length ? Object.entries(heap.caches).map(([k, v]) => `${k} ${v.entries} ${(v.bytes / 1048576).toFixed(1)} MiB (${v.misses} miss, ${v.hits} hit, ${v.evicted} out)`).join(', ') : '';
    const cacheLine = cs ? `\n  caches (all workers): ${cs}` : '';
    const fw = (w) => w ? `wholes ${w.wholes.held} held ${(w.wholes.heldBytes / 1048576).toFixed(1)} MiB (${w.wholes.fetched} fetched, ${w.wholes.hits} hits, ${w.wholes.released} let go), blocks ${w.blocks.held} held (${w.blocks.fetched} fetched, ${w.blocks.released} let go)${w.records?.fetched ? `, records ${w.records.fetched} fetched (${(w.records.bytes / 1048576).toFixed(1)} MiB)` : ''}` : '-';
    const fsLine = heap?.fs && (heap.fs.page || heap.fs.workers) ? `\n  fs:    page ${fw(heap.fs.page)}; workers ${fw(heap.fs.workers)}` : '';
    const hs = (x) => x ? `${x.held}/${x.total} ${(x.bytes / 1048576).toFixed(2)} MiB` : '?';
    const histLine = history ? `\n  history: rpcs ${hs(history.rpcs)}, views ${hs(history.views)}, creations ${hs(history.creations)}, problems ${hs(history.problems)} (held/received, payload)` : '';
    console.log(`${label}: pass ${result.pass} ${result.error ?? ''} (machine CPU ${machineCpu()?.mean}% mean, ${machineCpu()?.max}% max)\n  load: controllable ${L.toControllableMs} ms (from navigation ${L.fromNavigationMs}), settled ${L.toSettledMs} ms${cdn ? `\n  cdn at control: ${kb(L.cdn?.atControl)}; total: ${kb(cdnStats)}` : ''}\n  stand: ${f(p.stand)}\n  run:   ${f(p.run)}${gpuLine}${heapLine}${cacheLine}${fsLine}${histLine}`);
  }
  await c.send('Browser.close').catch(() => null);
  c.close();
} catch (e) {
  console.error(e); exitCode = 1;
} finally {
  // Wait for Chrome to exit cleanly after Browser.close() so back-to-back runs sharing --profile don't race on its lockfile.
  await Promise.race([procExited, sleep(5000)]);
  if (proc.exitCode === null) {
    try { proc.kill(); } catch { /* gone */ }
    await Promise.race([procExited, sleep(3000)]);
  }
}
clearInterval(cpuTimer);
process.exit(exitCode);
