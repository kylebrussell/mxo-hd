# The renderer in a worker (design)

Status: design, approved 2026-11-30 (item 4 of the frame-time plan, docs/PERF.md). Delivered in steps behind a setting
that stays off until the last step flips it after measurement. The main-thread path stays, and any browser without
WebGPU in workers keeps using it.

## Why

With the main thread slowed 4x (`tools/perf-run.mjs --throttle 4`, a rough model of a laptop CPU), the game at Mara on
high runs at 15–24 fps, and the main thread is busy 99% of the time. Everything runs there one after the other: the
frame's game logic, the world's draw encoding and the GPU submission, the browser's own style, layout and paint for
the DOM HUD, timers, promise continuations and GC. A dedicated worker that owns the canvas and every GPU object can
encode and submit a frame while the main thread does the rest at the same time.

## Browser support (MDN browser-compat-data, `api/WorkerNavigator.json` `gpu`, `api/OffscreenCanvas.json` `getContext.webgpu_context`)

| Browser | WebGPU in a dedicated worker (`WorkerNavigator.gpu`) | OffscreenCanvas `getContext('webgpu')` | `OffscreenCanvas` |
|---|---|---|---|
| Chrome / Edge, desktop | 113 (ChromeOS, macOS, Windows); 144 adds Linux (Intel Gen12+) | the same | 69 |
| Chrome, Android | 121 | 121 | 69 |
| Firefox | 141, Windows; macOS on Apple silicon from 145 (Tahoe) / 147 (older); not Intel macOS, not Linux | 141, Windows only | 105 |
| Safari (macOS, iOS) | 26 | 26 | 16.4 |

Wherever WebGPU works on the page, it also works in a dedicated worker with an OffscreenCanvas, with one gap in the
data: Firefox's `webgpu_context` note says Windows only, while `WorkerNavigator.gpu` lists Apple silicon from 145.
The choice is therefore made by feature detection, not by browser name:

1. `HTMLCanvasElement.prototype.transferControlToOffscreen` exists, and
2. a probe worker gets an adapter and a device from `navigator.gpu`, and an `OffscreenCanvas` gives a `webgpu`
   context that accepts `configure()`.

If either fails, or the setting says so, the game renders on the main thread exactly as today. The decision is made
once at start-up, before the canvas is used: `transferControlToOffscreen()` can't be undone, so changing it later is
a reload.

**Setting:** `settings.renderWorker`, one of `'auto' | 'on' | 'off'`, default `'off'` until the last step, then
`'auto'`. `&worker=0/1` overrides it for a page load (harness A/B). A failure to start the worker (or device loss in
it before the first frame) records `'off'` for the next load and says so in the log.

## The measured split (master `6e34349`, 4x throttle, high, Mara; machine 70–78% loaded by other agents)

CPU inside `frame()` per frame (`partsMeanMs`, two runs each):

| Part | Standing | Running | Goes to the worker? |
|---|---:|---:|---|
| render (frame host, post chain, every drawable's draw / shadow / motion, submit) | 15.9–17.5 ms | 17.1–17.7 ms | yes |
| streaming (`World.update`: plan, uploads) | 2.5–2.8 ms | 6.1–6.4 ms | yes |
| objects (doors and booths: plan, animation, uploads) | 2.7 ms | 3.7–4.0 ms | yes |
| entities (placement, avatar animation and uploads, nameplate layout) | 6.1–6.4 ms | 2.2–2.7 ms | the avatar part (`avatars.update`, 0.8–7.9 ms) |
| nameplate occlusion (depth readback) | 0.3–0.4 ms | 0.2 ms | yes |
| combat, input, the debug readout | ~1 ms | ~0.9 ms | no |
| **all of `frame()`** | **28.4–30.7 ms** | **30.3–31.9 ms** | ~80% of it |

The whole main thread, from a Chrome trace of 10 s standing (4x throttle, 24 fps), per frame:

| Task kind | ms per frame | Stays on the main thread? |
|---|---:|---|
| the `frame()` callback | 15.2 | ~4–5 ms of it |
| style, layout and paint of the DOM HUD after it | 6.6 | yes |
| promise continuations (GPU readbacks, fetches) and GC | 10.3 | the GPU readbacks and part of the GC move |
| other browser tasks (IPC, GPU command buffer) | 5.2 | mostly move |
| timers (HUD timer, props refresh) | 3.6 | yes |
| **busy** | **41.0 (99% of wall time)** | |

The traced run's `frame()` (15.2 ms) is shorter than the untraced runs' (28–31 ms): different moments on a machine
other agents keep busy. The shares are what the estimate uses.

**Expected:** the main thread keeps about 5 ms of `frame()`, 6.6 ms of paint and ~10 ms of timers, promises and GC
(about 20–24 ms); the worker takes about 24 ms of render, streaming, doors and avatars. Both run at once, so the frame
goes from ~41 ms to the larger of the two, ~24 ms: about **1.7x** on this laptop model. It grows when the worker side
shrinks: the merged world recordings (round 5/6) and GPU animation (item 1) cut the worker's ~24 ms; the main side
then bounds it.

## What moves, what stays

**Into the render worker** (everything that owns GPU objects; a `GPUDevice` can't be shared between threads):

- `Renderer`, `FrameHost` (post chain, shadows, features, timers), the canvas context.
- `World` (streaming, far LOD, HLOD, culler, sky), its asset-worker executor (the worker starts the pool; nested
  dedicated workers are supported in Chrome, Firefox and Safari), and the install reader it uses (HTTP / OPFS / the
  hosted layout; a picked folder's `FileSystemDirectoryHandle` is structured-cloneable and is passed across).
- `Avatars` (models, animation players, `CharacterRenderer`, impostors), `WorldObjects`' renderer and door
  animation, `WorldProps`, `MarkerRenderer`, `FxRenderer`, `PlateOcclusion`, the character-select lineup.

**Stays on the main thread:** network and session, entities and their sampling, input, camera and movement, nav and
collision, combat logic and audio, the HUD (UIA DOM), nameplates' DOM layout, the settings store (localStorage) and
panel, the objects' index of statics and doors (game logic reads it), the e2e and perf harness.

## What crosses the boundary

**Main → worker, once per main-thread frame** (one message, the newest replacing any not yet handled):

- camera (position, yaw, pitch, field of view), time and dt, third-person flag;
- entity placements as one transferable `Float32Array` (id, position, yaw, speed, hidden, flags), plus
  appearance, animation and door-state changes as a small list of events;
- FX events from combat, marker changes;
- on change only: canvas size in device pixels (from the main thread's `CanvasSizer`, cap applied), settings,
  lighting overrides, world changes (district, spawn).

**Worker → main**, after each frame (applied by the main thread on its next frame):

- head tops and model heights per entity (nameplate anchors), on change;
- nameplate occlusion results;
- frame stats for the HUD readout and the perf harness: CPU per drawable and pass, GPU ms, draws, triangles,
  `readyTrace`, `stats()`;
- streaming state for gameplay waits (`ready(pos)` resolves via a request/response message);
- errors and device loss.

**Not crossing:** the view-projection for nameplates and click-picking. The main thread computes it from the same
camera, field of view and output aspect with the same functions (`perspectiveReversedLH`, `viewLH`, Hor+), so
nameplates and picking stay on the frame the player sees without a round trip. Picking already works from entity
positions (`pickEntity`), not GPU readback.

## Input latency

The main thread handles input and moves the camera in its `requestAnimationFrame` callback, as today, and posts the
frame message at the end of it. The worker renders on receipt (no timer or worker `requestAnimationFrame` in between)
and presents through the OffscreenCanvas, which the compositor shows like the canvas today. When the worker is still
busy with the previous frame, the newer message replaces the queued one, so the worker always draws the latest
camera: at most one frame of latency is added, and only when the worker is the bottleneck. The perf harness records
the time from the main-thread frame to the worker's submit (`frameToSubmitMs`) to check this.

## Resize, DPR, settings, device loss, harness

- **Resize / DPR:** the main thread keeps the `ResizeObserver` (`device-pixel-content-box`) and the resolution cap,
  and sends the output size; the worker sets the OffscreenCanvas's `width` / `height`. The CSS size never changes.
- **Settings:** the main thread's `SettingsStore` stays the source of truth (storage, panel, presets, first-run
  probe). Every change sends the whole settings object; the worker has a mirror store without storage. The first-run
  GPU probe runs in the worker in worker mode (the adapter is there) and reports back.
- **Device loss:** the worker reports it with the reason. The main thread shows the error and offers a reload; a loss
  before the first frame records `renderWorker: 'off'` for the next load.
- **Perf harness and e2e:** `mxoPlay.renderer` / `mxoPlay.streaming` become proxies with the same fields the harness
  reads (`lastGpuMs`, `lastParts`, `host.chain.stats`, `stats()`, `culler`). Values arrive a frame late and the
  FrameWindow merges the worker's per-frame CPU (`render:*` parts) with the main thread's. `tick()` (directly drawn
  frames) posts frames and waits for the worker's acknowledgements. Same-page A/B is by reload (`&worker=0/1`),
  since the canvas can only be transferred once.

## Steps (each a PR; the game works throughout with the worker off)

1. **The seam** (this doc): a `RenderBackend` interface for everything play.ts asks of the renderer, the world, the
   avatars, objects, props, markers, FX and occlusion, implemented by today's objects on the main thread; play.ts
   calls only it. Feature detection and the `renderWorker` setting (off). No behaviour change; measured A/B to show
   no cost.
2. **The worker backend for the world:** renderer, post chain, world streaming and sky in the worker; frame message,
   size, settings, stats. Entities still missing in worker mode (setting off, experimental).
3. **Entities in the worker:** avatars, objects, props, markers, FX, impostors, occlusion, the select lineup;
   nameplate anchors back; harness proxies. Worker mode at parity.
4. **Measure and flip:** same-page-by-reload A/B and the 4x model on the perf route, standing and running; default
   `'auto'` if it wins, with the main-thread path kept as the fallback.

Coordination: play.ts changes stay narrow (the backend calls and the start-up decision). The load-time agent is
moving load-time parsing into workers; the asset executor and install reader move with the world in step 2 and are
opened through one function both sides share.

## Step 1: the seam (2026-11-30)

- `src/render/backend.ts`: `RenderBackend` and the main-thread `LocalBackend`. play.ts's `drawFrame` now makes one
  call, `backend.frame(...)`: doors and booths, world streaming, the combat hook (between streaming and the render, as
  before), the render, and the nameplate occlusion test, each timed into the same `frameParts`. The nameplates'
  view-projection, `tick()`'s GPU wait and the perf window's GPU and per-drawable numbers come from the backend too.
- `renderWorkerSupport()`: the feature detection (transferControlToOffscreen, then a probe worker that gets a device
  and configures an OffscreenCanvas `webgpu` context). `&workerprobe=1` runs it and logs the answer; headless Chrome
  here says "supported".
- Not through the seam yet: the combat mount (FX drawable, its UI's projection), items, social, the select lineup and
  the character preview still take the renderer or the avatars directly. Step 3 moves them.
- **No cost** (master `0a36558` against this; 4x throttle, Mara, high; three alternating loads each, 5 blocks of 60
  directly drawn frames per load; machine 62–83% loaded): CPU per frame median 22.27 ms (16.1–28.2) on master,
  21.15 ms (14.4–26.7) with the seam; per frame the same 27 render passes, 26.2–26.4 `writeBuffer`s and 301–326
  `drawIndexed`. The perf e2e passes (load, standing, route) with the same console messages as master.

**What stays on the main thread and caps the gain** (from the 4x trace above, per frame; follow-up candidates):

| Main-thread cost | ms per frame | Where it comes from | Candidate |
|---|---:|---|---|
| Paint, layerize, commit and pre-paint of the DOM | 5.6 (paint 2.7, layerize 1.6, commit 0.9, pre-paint 0.3) | something repaints every frame (style recalculation touches only ~7 elements and layout ~1 object a frame); moving nameplates and HUD pieces on their own layers | nameplates drawn into one canvas (or by the renderer) instead of ~6–25 transformed DOM elements; HUD updates that repaint only when a value changes |
| Promise continuations | 3.4 + URL loads ~1.1 | GPU readbacks (the timestamp query's `mapAsync` every frame, the nameplate occlusion readback), fetches | in worker mode the readbacks move with the renderer; on the main path, read timestamps every few frames |
| Garbage collection | 1.6 (minor 0.7, scavenger 0.6, major 0.3) | per-frame allocations: `drawEntities`' map and plate objects, the plate anchor list, `[...drawables].sort`, per-frame `Float32Array`s | reuse the per-frame maps and arrays |
| Timers | 3.6 | the HUD's 250 ms timer, the props refresh timer, the debug readout | the HUD timer's work only when values change |
| Style and layout | 0.9 | as above | — |

## Step 2: the world in the render worker (2026-11-30)

Behind `settings.renderWorker` (`'off'` by default; the setting isn't part of a preset) or `&worker=1` / `&worker=0`:

- **Worker** (`src/render/render-worker.ts`): gets the transferred `OffscreenCanvas` and creates the GPU device, the
  `Renderer` and its post chain (`RendererOptions.offscreenHost`). It opens its own install reader from the page's
  `installSource(fs)`, its own `AssetStore` and asset workers (`openExecutor`, the load agent's stable seam; the
  near-ring hold is forwarded as `hold`). It streams the `World` and its sky. Each `frame` message (camera, send
  time) runs `world.update` and `renderer.render`, then reports back: CPU and GPU times, parts, passes, chain stats,
  and the world's stats every 4th frame. Frames skip the message queue's promise chain, so a world opening doesn't
  hold them up.
- **Page** (`src/render/worker-backend.ts`): `WorkerBackend` implements the step-1 `RenderBackend`. A frame sends
  one message; while one is in flight, the newest camera replaces the waiting one, so the worker never works through
  a backlog. It mirrors the settings and sends the output size: `CanvasSizer.peek()` measures with the page's
  `ResizeObserver` and the worker's `FixedSizer` writes the size to its canvas. The page computes the same view
  projection (`cameraMatrices`, shared with `FrameHost`) for nameplates and picking, so there's no round trip.
  `WorldProxy` stands in for the `World` that play.ts held: `ready`, `stats`, `setQuality`, `dispose`, the A/B
  flags and `sky.night`. The page keeps input, HUD, net and a small asset pool (2 workers) for its own jobs (nav,
  GOB tables).
- **Not drawn yet in worker mode** (step 3): characters, doors, props, markers and combat FX. The page keeps them on
  a headless renderer (`OffscreenCanvas(1, 1)`, no post chain) so play.ts runs unchanged, but they aren't drawn.
  `&noentities=1` does the same in page mode: the fair A/B for this step.
- **Fallback**: if the worker fails after the canvas has been handed over, the page turns the setting off and
  reloads (`&worker=1` forced: it throws instead). If `renderWorkerSupport()` says no, the page draws on its own
  canvas.
- **Perf numbers**: `FrameWindow.presented` counts the frames that reached the screen. In page mode those are the
  page's frames; in worker mode they are the worker's submits, with the page-to-submit latency and the worker's CPU
  time. Reports from frames sent before the window opened are left out. `perf.render.backend` says which thread drew.

### Measuring

CDP's `Emulation.setCPUThrottlingRate` does not reach dedicated workers. On a worker session it answers "only
supported for pages, not workers", and perf-run swallows the error. A 2e7-iteration busy loop takes 577 ms on the
page and 58 ms in a worker at rate 1; at rate 4 it takes 2040 ms on the page and 43 ms in the worker. With `--cpu 4`
the render worker (and every asset worker, in either mode) runs at desktop speed. `&workerslow=N` is the render
worker's laptop model: after each frame it waits out (N-1) times that frame's CPU time, as an N-times slower core
would. It doesn't slow the worker's other tasks (asset-worker results, world opening).

### Results (high preset, Mara `stand=20` then the route; machine CPU recorded per run, loaded by other agents)

Page mode is `&worker=0&noentities=1`: the same things drawn as worker mode in this step. Worker mode is
`&worker=1`, plus `&workerslow=4` for the laptop model. Uncapped (`--uncapped`: no vsync, no frame-rate limit).
"Presented" counts frames that reached the screen. "Page" is the page's `frame()` CPU time. "Draw CPU" is the
world update plus render, on whichever thread draws.

| Run (machine CPU) | Presented fps standing / running | 1 % low standing / running | Page CPU p50 standing / running | Draw CPU p50 standing / running | Page busy s standing / running |
|---|---|---|---|---|---|
| Laptop model, page (71 %) | 44.1 / 36.5 | 17.6 / 9.9 | 13.0 / 11.0 ms | 6.6 / 6.5 ms | 11.8 / 19.2 |
| Laptop model, page (86 %) | 35.2 / 31.8 | 14.4 / 7.8 | 16.6 / 11.5 ms | 8.5 / 6.6 ms | 11.4 / 20.9 |
| Laptop model, worker + `workerslow=4` (75 %) | 52.4 / 56.6 | 11.2 / 10.2 | 3.9 / 1.5 ms | 5.6 / 4.8 ms | 7.0 / 11.4 |
| Desktop, page (89 %) | 242 / 209 | 93.5 / 64.1 | 2.2 / 2.1 ms | 1.1 / 1.4 ms | 9.6 / 27.9 |
| Desktop, worker (87 %) | 165 / 98 | 52.4 / 29.7 | 0.8 / 0.4 ms | 1.6 / 1.9 ms | 2.7 / 3.0 |
| Desktop, page with entities (77 %) | 172 / 207 | 58.1 / 38.3 | 3.5 / 2.6 ms | 2.0 / 1.8 ms | 13.5 / 24.1 |

Findings:

- **The laptop model gains, the desktop loses throughput.** On the laptop model, worker mode presents 19–49 % more frames
  standing and 55–78 % more running. The page's `frame()` drops from 11–17 ms to 1.5–4 ms, and the page is busy
  for about 40 % less time. The 1 % lows don't improve. They come from hitches on both threads while the machine is
  70–86 % loaded.
- **Desktop uncapped, worker mode presents fewer frames** (165 vs 242 standing, 98 vs 209 running). With
  vsync it holds the display's 120 Hz (the e2e). The worker's draw CPU is 1.6–1.9 ms and page-to-submit is 2.3–2.5 ms
  p50. So the limit beyond the refresh rate is the frame round trip: the page frame, the message, the worker, the
  report. One frame is in flight at a time, and an uncapped page frame doesn't line up with the worker's
  presentation. Frames past the refresh rate are dropped by the compositor anyway. Step 4 measures the vsync case
  that decides the flip.
- The laptop model's `workerslow=4` matches: worker-mode draw CPU of 4.8–5.6 ms against the page path's 6.5–8.5 ms
  for the same draw at 4x. The model is close but slightly kind to the worker; the rest of the gap isn't broken down.
- One worker-mode laptop run of the first series (without `workerslow`) showed a 1.4 s presented-frame gap. The
  page's longest frame was 333 ms and page-to-submit never exceeded 66 ms. That is a report from a frame sent
  before the perf window opened, counted against the window's first interval. `presented()` now leaves such
  frames out.

### E2E in worker mode

`tools/perf-run.mjs --query worker=1` (desktop, vsync): load, standing and the route pass; controllable at 4626 ms.
Presented 120 fps (the display's rate), page-to-submit p50 1.7 ms. The console shows the same messages as master
(powerPreference, AudioContext, the one 404). The offline walk (`&offline=1&worker=1`) draws the same frames as the
page.

## Step 3a: avatars and markers in the render worker (2026-11-30)

With the render worker on, characters and their fallback markers now load, animate and draw in the worker. Doors,
props, combat FX and the nameplate occlusion test are steps 3b and 3c. The character preview in the Status and
Inventory windows still draws on the page, with our own model loaded there.

- **Worker:** `avatarsInit`, sent after the install, creates the worker's `Avatars` and `MarkerRenderer` with the
  worker's own `AssetStore` and, when the GPU has no BC formats, its own WASM decoder. Each frame runs
  `avatars.update` (speeds, animation LOD, poses, impostors) between the world update and the render. The view
  projection for the off-screen rate comes from the shared `cameraMatrices`. The time shows as the `worker.avatars`
  part.
- **Page** (`src/game/avatars-remote.ts`): `AvatarsRemote` implements `AvatarsApi`, the calls play.ts, combat,
  items, emotes and the select screen make. `Avatars` implements it too, and those modules now take the interface.
  - **Calls:** set, remove, clear, hidden, lod, play, stop, prefetch and prune are queued in call order and sent at
    the end of the task (a microtask), or with the frame.
  - **Placements:** every entity's placement each frame goes in one `Float64Array` (6 numbers each), transferred,
    and is applied after that frame's calls.
  - **Unchanged calls aren't sent:** a `set` with the same look, or a `setHidden` that changes nothing.
- **Back from the worker:**
  - Each appearance's `AvatarFacts` (model, height, ground offset or the failure). A fact for a look the entity no
    longer has is dropped.
  - Each clip's result, and its `.ana` events when the caller asked for them (combat's hit timing).
  - With every 4th frame report: the stats, and each character's locomotion state and speed.
  - `settled()` sends what is queued, then waits for the worker's `Avatars.settled()`.
- **Answered on the page:** positions (the page placed them), the head's height (placed position plus the model's
  height, 180 for a marker), the feet (placed position minus 95, which is where the worker puts a loaded
  character), and our own model for the character preview (loaded on the page on first use).
- **Clip requests** are numbered across all remotes. An answer for a set of avatars replaced by a new install can't
  resolve a newer request.
- **A/B:** `&noentities=static` leaves doors and props undrawn on the page but keeps avatars and markers. That
  matches what worker mode draws after this step.
- **Tests** (`tests/avatars-remote.test.ts`): call order and batching, packed placements, facts into info, head
  height and character, stale facts, clip results and events, a clip for a character the worker no longer has,
  settled, prune, clear, lod, the frame report, and the backend's routing with the placements transferred.
- **Not measured yet; browser QA wanted:** worker-mode load, standing and route with NPCs drawn; `avatarCheck` and the
  combat e2e's clip counts (`clips.played`, `noCharacter`); emotes; character select; and the pair against
  `&worker=0&noentities=static`.

## Step 3b: doors, booths and props in the render worker (2026-11-30)

With the render worker on, the doors, hardline booths and props now draw in the worker, and the page keeps the
gameplay index. Combat FX and the nameplate occlusion test are step 3c.

- **The page keeps the index** (`src/world/objects-remote.ts`). `ObjectsRemote` is an `ObjectIndex`: every static,
  the server's object views and their states, the elevator data and the nav gate. Use, doors, the gate, elevators
  and missions ask the page as before. Reading a sector's statics moved from `WorldObjects` into `ObjectIndex`
  (`readSector`), so both read the same way.
- **The worker draws.** `objectsInit` creates a `WorldObjects` and a `WorldProps` over the worker's own store. The
  page forwards, in call order at the end of each task:
  - each sector's statics;
  - the object views' events (a slim copy of the entity, updated in place in the worker, because `WorldObjects`
    re-reads it when it plans);
  - the 08 creations' static ids, `clear` and `reset`.

  Each worker frame runs `objects.update`. The props layer plans on its own timer there, as it did on the page.
- **Back to the page with every 8th frame:** each shown static's model and clip state (`info()` joins it with the
  page's view state, as `WorldObjects.info` did), the failures, and the props layer's numbers. The shown props
  `[key, model, failure]` are sent only when that set changed (`WorldProps.version`).
- **Props on the page** (`PropsRemote`, the same `PropsApi` as `WorldProps`): picks, use handlers and the candidates
  come from the page's index and its gob catalog. Which props are drawn comes from the worker. `refresh` and
  `playClip` are forwarded.
- **Interfaces:** `WorldObjectsApi` (implemented by `WorldObjects` and `ObjectsRemote`) and `PropsApi` are what
  play.ts, the backend and the e2e modules take.

**Fixed with this, from step 3a:** in worker mode a clip's `.ana` events stopped after its first frame. The page
dropped the listener when the worker answered "playing", which comes when the clip starts. Now the listener stays
until the worker reports the clip's end (`avatarClipEnd`), another clip replaces it on that entity, or the entity
stops or goes away. A caller's `onEnd` is now supported too. In the fight below, worker mode went from 1 clip event
for 24 clips (and 16 for 115) to 59 for 26; the page path had 16 for 11 and 62 for 23. Damage matched in every run
through combat's fallback timing, which is why only the new e2e showed it.

### Checks: `?e2e=worker` (src/render/worker-e2e.ts)

The generic world e2e (character select, `avatarCheck`, the indoor check with its doors and gate), plus:

- **emote:** `/clap` through the HUD's chat line; our own view's emote block arrives and its clip plays on our
  character.
- **preview:** the Status window and the Inventory paper doll draw our character on the page (frames, model,
  canvases).
- **props:** props drawn near us.
- **combat:** a fight, with its clip counts (requested, played, missing, without a character) and `.ana` events.

It reports which backend drew, so `&worker=1` and `&worker=0` give the pair:
`tools/perf-run.mjs --e2e worker --query worker=1`.

Results at this branch (desktop, vsync; machine 96–100% loaded by other agents):

| Check | `worker=1` | `worker=0` |
|---|---|---|
| Backend | worker | main |
| Character select (both rows as avatars) | pass | pass |
| `avatarCheck` | 27/27 | 26/26 |
| Doors drawn open with their opening clip; gate blocks / passes | 2/2; 20 / 6 | 2/2; 20 / 6 |
| Emote `/clap` (`stand_emote_clap` played on our character) | pass | pass |
| Status / Inventory preview (frames drawn) | pass (15) / pass | pass (7) / pass |
| Props drawn near us | 51 | 51 |
| Fight: clips played / requested, missing, without a character; `.ana` events | 26/26, 0, 0; 59 | 11/11, 0, 0; 16 |
| Overall | pass | pass |

Tests: `tests/objects-remote.test.ts` covers forwarding in order, page-side queries and the gate, updates in place
on the worker's entity copy, creations, clear/reset with the reset hooks, `info()` from both halves, props picks,
handlers, drawn props, clips and refresh, and the backend's routing. `tests/worker-e2e.test.ts` covers the e2e's
steps and failures. `tests/avatars-remote.test.ts` covers clip events after the start, ending, replacement and
stop.

## Step 3c: combat FX and the nameplate occlusion test in the render worker; no renderer on the page (2026-12-01)

With the render worker on, everything that draws into the game's canvas now draws in the worker. The page has no
`Renderer` any more (it kept a headless one for the entities until now). What stays on the page: input, HUD, net,
the gameplay state and index, and the character preview's own small canvases.

- **Combat FX** (`src/render/fx-remote.ts`): combat and items hold an `FxApi`. That's `FxRenderer` on the page, or
  `FxRemote`, which forwards `play`, `stop` and `preload` in call order.
  - **Anchors** are page functions (a fighter's interlock spot, a character's position). Combat's per-frame
    `fx.update` evaluates them and sends `[handle, x, y, z]` for every anchored effect, just before the frame
    message. The worker's effects read those positions as their anchors.
  - **The worker** creates its own `FxLibrary` and `FxRenderer` (`fxInit`) and advances the effects each frame.
  - **Every 8th frame** it reports back: the numbers, the effects that finished (the page stops following their
    anchors) and the ids that failed to load (`play` then answers `undefined` on the page, as `FxRenderer` does).
  - `FxRenderer.stats.framesDrawn` counts the frames that drew any effect, for the checks.
- **Combat's scene** (`CombatScene` in `src/combat/mount.ts`): combat takes an FX-layer factory and `viewProj()`
  instead of the renderer. **Fixed with this:** in worker mode, click-targeting and the combat UI's anchors (damage
  numbers) read the headless renderer's `lastViewProj`, which was never set. They now use the backend's matrices.
- **The nameplate occlusion test** (`PlateOcclusion`) runs where the frame is drawn. Each frame message carries
  that frame's plate anchors `[id, x, y, z]`, unless `&plates=all` turned the test off. The worker tests them
  against its depth buffer after the render and sends the hidden ids when a new answer comes. The page's
  `OcclusionRemote` answers `occluded(id)` and `last`.
- **No page renderer:** play.ts keeps a small `gfx` record (the settings store, BC support) in place of the
  renderer's.
  - The character preview and the first-run GPU probe get a WebGPU device of the page's own (`pageGpu()`, asked
    for on first use).
  - Unloading a world waits for the worker (`backend.idle()`), which releases its textures and lighting itself.
  - With the worker off, nothing changes: the renderer is created on the page as before.
- **`worker.entities`** (was `worker.avatars`): the frame part for the avatars', doors' and effects' updates in the
  worker.

### Checks: `?e2e=worker`

Two new steps:
- **plates:** the occlusion test answers and the page has the camera matrices.
- **combat FX:** the fight's effects were played and drew in some frames; a fight that passes with no effect drawn
  now fails the step.

Results at this branch (desktop, vsync; machine 90–93% loaded by other agents):

| Check | `worker=1` | `worker=0` |
|---|---|---|
| Backend | worker | main |
| Character select, `avatarCheck` | pass, 28/28 | pass, 26/26 |
| Doors drawn open (opening clip); gate blocks / passes | 2/2; 20 / 6 | 2/2; 20 / 6 |
| Emote, Status / Inventory preview, props near us | pass, pass / pass, 51 | pass, pass / pass, 51 |
| Plates: occlusion answers (tested / hidden of shown); camera matrices | 5 / 2 of 28; yes | 2 / 0 of 28; yes |
| Fight: clips played / requested, none without a character; `.ana` events | 27/27; 70 | 10/10; 15 |
| Fight FX: played; frames drawn; load failures | 69; 1,434; 0 | 16; 277; 0 |
| Overall | pass | pass |

`avatarCheck`'s plate numbers in worker mode now come from the worker's test (6 tested, 3 hidden in this run). Through
step 3b they were 0, because the test didn't run in worker mode.

**Two e2e fixes from this step's QA** (both test harness; neither touches drawing):

- **The fight e2e's gun phase** (`src/combat/e2e.ts`) failed in page mode in 3 of 3 QA runs and in 3 of 4 of mine
  (`gunOk`: no shots). In every failing run the server answered the shot with "Target is out of sight". The
  straight-line approach to the nearest NPC was blocked by a wall, so every shot was refused. The phase's stop
  condition also counted deaths from before it fired, so it could end at once on an NPC that had already died.
  - Which NPC is nearest depends on where the previous run left the character on the same server. That's why
    consecutive runs on one QA pair failed together.
  - Now NPCs combat saw die are skipped, only deaths after the shot count, and a target that takes no shot within
    6 s is left for the next nearest (up to 3). `?e2e=worker` reports the fight's melee and gun details.
- **The world e2e's observer relay check** failed in later runs on the same QA pair. The relayed position lagged
  1,817 and 2,203 units, then the observer didn't see us at all. The cause is drift: each run saves where the
  character ended and the next run starts there. Over a dozen runs the spawn moved from (17020, 2693), beside the
  observer bot at (17320, 2693), to (21479, 5539). Past about 3,000 units the observer's view of us lags; past
  about 4,000 it loses us.
  - A fresh proxy (a new throwaway database) puts the character back at the start.
  - The check also now waits up to 3 s for the observer's view of our last move before comparing, a margin for
    genuine lag.
  - Back-to-back runs on one server also fail the login at first: the server holds a character for about 30 s
    after its session ends ("Character 4101 is already in use"). Leave about 45 s between runs.

Tests: `tests/fx-remote.test.ts` covers anchored and fixed effects, the anchors sent each frame, finished effects
and failed ids, stop and dispose, and the backend's FX routing, plate anchors on frames (and none with
`&plates=all`) and the occlusion answers. `tests/worker-e2e.test.ts` covers the plates step and a fight with no
effect drawn.

## Step 4: measured; the default stays off (2026-12-01)

Worker mode (`&worker=1`) against page mode (`&worker=0`) on one build, master `5d8a001b` (steps 2–3c). The perf
e2e (load, 20 s standing at the Mara spawn, the fixed run), high preset, at vsync (the display's 120 Hz), three
rounds per condition, the order flipped every other round, 45 s apart on one disposable server:

- **Desktop:** this machine as it is.
- **Laptop model:** `--cpu 4` on the page, plus `&workerslow=4` for the render worker (CDP's throttling doesn't
  reach workers, "Measuring" above).

Every run passed. Machine CPU was 68–98% (other agents' work, plus our own threads: worker mode runs more in parallel
and read 92–98% against 70–98% for page mode).

Since `5d8a001b`, master changed the page side only: #1470 (the select screen) and #1472 (the HUD's compass ring
turns every frame). Both apply to both modes; the numbers below stand.

Medians of 3 runs (fps = presented frames per second; latency = the page's frame to the worker's submit):

| | Page mode | Worker mode |
|---|---:|---:|
| **Desktop, standing:** fps / 1 % low | 111.8 / 59.9 | 97.4 / 28.2 |
| frame p95 / p99 (ms); hitches per minute | 16.6 / 16.7; 0 | 22.8 / 35.4; 12 |
| page `frame()` CPU p50 / p95 (ms); page busy (s of 20) | 3.4 / 5.4; 8.3 | 0.5 / 1.0; 0.7 |
| draw CPU p50 / p95 (ms; the worker's in worker mode); latency p50 / p95 (ms) | 1.9 / 3.2; — | 4.0 / 10.3; 5.0 / 14.9 |
| **Desktop, running:** fps / 1 % low; hitches per minute | 97.6 / 40.0; 1.9 | 90.2 / 26.3; 17 |
| **Desktop:** load to controllable (ms) | 3,172 | 2,066 |
| **Laptop model, standing:** fps / 1 % low | 25.8 / 9.3 | 28.3 / 9.3 |
| page `frame()` CPU p50 (ms); page busy (s of 20) | 23.5; 12.2 | 2.6; 6.7 |
| latency p50 / p95 (ms) | (in the frame: ~23) | 28.1 / 58.1 |
| **Laptop model, running:** fps / 1 % low; hitches per minute | 12.7 / 4.3; 483 | 19.8 / 5.2; 451 |
| **Laptop model:** load to controllable (ms) | 9,061 | 4,686 |

What it says:

- **On a CPU-bound machine (the laptop model) the worker wins.**
  - Running presents 56% more frames; standing is level to slightly better.
  - The page's own work per frame drops by about 9x.
  - The world is controllable in about half the time, because the page thread is free while the world loads.
  - Latency to the screen is about what page mode spends inside its own frame (~23–31 ms there, 28–35 ms here).
- **On a fast desktop at vsync the worker is worse for smoothness.** Page mode sits on the refresh: 16.6 ms p95, no
  hitches; even its run at 98% machine load had a 1% low of 40 and no hitches. Every worker run had a 1% low of
  19–33 fps and 3–61 hitches a minute.
  - **Likely cause:** pacing. The worker draws when the page's frame message arrives, one frame in flight. It isn't
    driven by its own display clock, so a late message or a busy worker misses the vblank. The worker's whole frame
    (world update, entities, render) is 4.0 / 10.3 ms p50 / p95. Page mode's 1.9 / 3.2 ms is its render alone, so
    the two aren't directly comparable; where the worker's p95 goes is part of the pacing work.
  - The page-side win is still there: 0.5 ms a frame, and 92% less busy.

### NOTE: recommendation

**Don't switch worker mode on by default yet.** Keep `renderWorker: 'off'`, and use the `&worker=1` and settings
opt-in for testing.

1. **Next (its own PR):** frame pacing in the worker. Drive frames from the worker's own `requestAnimationFrame`
   (Chrome has it on `DedicatedWorkerGlobalScope`) with the newest camera the page sent, instead of from the page's
   message. Trim the worker's per-frame extras: the world, objects and props reports are already every 4th or 8th
   frame; check what else is per frame.
2. **Then re-measure this table.** Flip when the desktop at vsync matches page mode on the 1% low and hitches
   (within noise) and the laptop model keeps its gain.
3. **Flip to `'auto'`, not `'on'`.** The worker when `renderWorkerSupport()` says yes, the page otherwise. A
   device-class gate (worker only on CPU-bound machines) is the fallback if pacing can't be fixed. The laptop
   model's gain is large enough to want it there even then.

### Failure modes to watch, during the pacing work and after a flip

- **Pacing and smoothness:** the 1% low and hitches at vsync on fast machines (above), and on 144/240 Hz displays,
  where one frame in flight caps the presented rate (step 2: about 165 fps standing uncapped against 242 on the
  page).
- **Latency to the screen:** the page-to-submit time (`presented.toSubmitMs`). On the laptop model it's already
  20–35 ms p50 with p95 up to 115 ms running. Mouse-look feel is what would show it.
- **One-frame mismatch:** nameplates and picking use the page's matrices for the frame it sends. The image on screen
  is the worker's last submitted frame, so plates can lead the world by a frame when turning fast. The occlusion
  answers come a frame later too.
- **Resources:** worker mode has a second install reader, the render worker's own asset pool next to the page's
  2-worker pool, its own WASM and FX libraries, and a second GPU device on the page for the character preview. Watch
  memory and the thread count on 4-core laptops: the render worker competes with asset workers for cores.
- **Coverage drift:** anything a later PR draws on the page (a new drawable, a renderer call in play.ts) silently
  doesn't appear in worker mode, because the page has no renderer there. `?e2e=worker` covers today's set (select,
  avatars, doors and props, emote, previews, plates, combat clips and FX). New drawables need a step in it, and the
  e2e should run in CI or nightly in both modes.
- **Support and recovery:** browsers without WebGPU in workers fall back through `renderWorkerSupport()`. A worker
  that dies after the canvas was handed over can only recover by turning the setting off and reloading. Device loss
  in the worker is reported as fatal and takes the same path. Watch for reload loops (the setting is turned off
  first, so a loop needs `&worker=1` forced).
- **Measurement:** CDP's `--cpu` doesn't reach workers. Laptop-model numbers for the worker rely on `&workerslow=N`,
  which slows only its frames, not its message handling. Confirm on a real laptop before relying on the flip.

## Frame pacing: the worker draws on its own requestAnimationFrame (2026-12-01)

Step 4 found worker mode less smooth than page mode on a fast desktop at vsync. Pacing was the likely cause: each
worker frame started when the page's frame message arrived, one frame in flight, so a late message or a busy worker
missed the vblank.

- **The worker now drives its frames** from its own `requestAnimationFrame` (Chrome has it on
  `DedicatedWorkerGlobalScope` with an OffscreenCanvas), drawing the newest camera the page sent.
  - A frame message only replaces that camera; the page posts every frame's camera at once, with no in-flight gate.
  - The worker draws on every vblank, again with the last camera if no new one came, so animation keeps moving
    while the page is busy.
  - The plate anchors are depth-tested once, with the frame that first draws their camera.
- **`FramePace`** (`'raf'` / `'message'`) is chosen at `init`. `&workerpace=message` keeps the old pacing, which is
  also the fallback where a worker has no `requestAnimationFrame`. The worker's `ready` reports the pacing it uses,
  and so do the perf result's `render.pace` and the log.
- **Frame reports say whether a frame drew a camera for the first time** (`fresh`). The page-to-submit latency
  counts only those, so a redraw of an older camera isn't counted as latency.

### Measured: before and after (one build, one session)

`b20b5073`, the perf e2e at vsync (120 Hz), high preset. Three modes per condition in one series, 3 rounds, the
mode order rotated each round, 45 s apart on one server, all 18 runs passing:

- page mode (`&worker=0`);
- worker with the old pacing (`&worker=1&workerpace=message`, "before");
- worker with the new pacing (`&worker=1`, "after").

The laptop model is `--cpu 4`, plus `&workerslow=4` for the worker. Machine CPU was 54–81%, lower than step 4's
68–98%, so compare within this table; step 4's numbers are the same comparison on a busier machine.

| Medians of 3 | Page mode | Worker, before (message) | Worker, after (rAF) |
|---|---:|---:|---:|
| **Desktop standing:** fps / 1 % low | 111.2 / 59.9 | 116.7 / 52.4 | **119.8 / 95.2** |
| frame p95 / p99; longest (ms) | 16.6 / 16.7; 25.0 | 10.3 / 19.1; 36.4 | **9.6 / 10.5; 12.9** |
| hitches per minute | 0 | 0 | 0 |
| **Desktop running:** fps / 1 % low; p99 (ms) | 108.8 / 59.5; 16.8 | 117.0 / 56.5; 17.7 | **117.6 / 67.1; 14.9** |
| **Desktop:** page `frame()` CPU p50 (ms); page busy standing (s of 20) | 3.6; 8.3 | 0.5; 1.9 | 0.4; 1.7 |
| **Desktop:** page-to-submit p50 / p95 (ms) | (in the frame: ~3.5) | 3.1 / 4.9 | 10.5 / 11.9 |
| **Laptop model standing:** fps / 1 % low; hitches per minute | 20.1 / 9.1; 514 | 62.0 / 22.6; 18 | **64.4 / 33.0; 3** |
| **Laptop model running:** fps / 1 % low; hitches per minute | 11.2 / 4.4; 476 | 32.3 / 6.6; 297 | **56.4 / 18.1; 42** |
| **Laptop model:** page `frame()` CPU p50 (ms) | 32.1 | 1.9 | 2.2 |
| **Laptop model:** page-to-submit p50 / p95, standing (ms) | (in the frame: ~32) | 15.9 / 28.0 | 20.1 / 31.9 |
| Load to controllable (ms), desktop / laptop model | 2,486 / 5,992 | 1,710 / 4,055 | 2,166 / 5,139 |

- **Desktop at vsync:** the worker now sits on the refresh. Its 1% low is 95 against 60 for page mode and 52 for the
  old pacing; p99 is 10.5 ms; its longest frame was 12.9 ms. Step 4's shortfall is gone, and it now beats page mode,
  whose frames occasionally take two vblanks (p95 16.6 ms).
- **Laptop model:** the new pacing keeps the old pacing's frame rate standing and adds a lot running: 56 fps against
  32 and 11 on the page, with a 1% low of 18 against 7 and 4. Hitches per minute drop to 3 standing and 42 running.
- **The cost is one frame of latency.** The worker draws the camera the page sent on the previous vblank: 10.5 ms
  page-to-submit on the desktop against 3.1 ms with message pacing, about one frame at 120 Hz. At 60 Hz it would be
  about 16.7 ms more. On the laptop model it's still less than page mode spends inside its own frame (20 ms
  against ~32).
  - A later step can win most of it back with a late latch: the worker waits a few ms after its rAF for the camera
    of the current vblank before drawing.
- Load to controllable moves within the noise between the worker modes; both are faster than page mode.

### NOTE: recommendation (updated)

With this pacing the step 4 condition is met: on the desktop at vsync worker mode now matches page mode on the 1%
low and hitches, and does better on p99 and the longest frame. It keeps a large lead on the laptop model.

**Recommend flipping the default to `renderWorker: 'auto'` in its own PR** (not this one): the worker where
`renderWorkerSupport()` says yes, the page otherwise. Before that PR:

1. Check on a real laptop (the laptop model is CDP plus `workerslow`, not a slow CPU) and on a 60 Hz display, where
   the added frame of latency is 16.7 ms. If mouse-look feels late there, do the late latch first.
2. Run `?e2e=worker` in both modes on that PR (and in CI or nightly afterwards). Today's set passes in both at this
   PR, below.

`?e2e=worker` at `b20b5073` (the worker's log: "frames on its own requestAnimationFrame"):

| | `worker=1` (rAF pacing) | `worker=0` |
|---|---|---|
| select, `avatarCheck`, doors drawn open | pass, 28/28, 2/2 | pass, 27/27, 2/2 |
| emote, Status / Inventory preview, props near us | pass, pass, 51 | pass, pass, 50 |
| plates: tested / hidden | 5 / 2 | 3 / 2 |
| fight clips; `.ana` events; FX played / frames drawn; gun shots (per target tried) | 101/101; 178; 172 / 3,246; 5 | 53/53; 83; 78 / 1,627; 0 then 5 |
| overall | pass | pass |

The failure modes from step 4 still apply. Pacing is no longer one of them; latency at 60 Hz moves up the list.

## Late latch, and a stricter re-measurement: the default stays off (2026-12-01)

The coordinator's 3 rotated rounds on this desktop put `raf` and `message` pacing level: both about 116 fps
standing, 1% low about 60, once a dip under load was excluded. The 95-against-52 1% low in "Frame pacing" didn't
reproduce. So, before any `'auto'` flip: implement the late latch, and re-measure with 5 rounds per mode on a quieter
machine, reporting the spread.

**Late latch** (`src/render/frame-latch.ts`, a pure class with tests; `&latch=<ms>`):
- When a vblank finds no camera newer than the one last drawn, the worker waits up to `latch` ms for the page's
  camera and draws as soon as it arrives, or with the last camera when the wait runs out.
- A wait still running at the next vblank is that vblank's frame.
- The worker reports how often it waited and how often the fresh camera came in time; perf results show it under
  `render.latch`.

**Series:**
- Build `9f432b02` (this branch's first commit; the latch then defaulted to 4 ms), high preset, vsync (120 Hz), 5 rounds.
- Modes in rotated order:
  - desktop: page, `message` pacing, `raf` without latch, `raf` with a 4 ms latch;
  - laptop model (`--cpu 4`, worker `&workerslow=4`): page, `raf` without latch, `raf` with a 4 ms latch.
- 45 s apart, all 35 runs passing.
- **Load:** each run waited for a 5 s CPU sample under 40% (at most 10 min in round 1, then 3 min). The machine
  rarely got there; during runs it read 67–98%, partly our own Chrome, server and asset workers.

Median [min–max] over 5 runs:

| Desktop, standing | Page | Worker `message` | Worker `raf` | Worker `raf` + latch 4 ms |
|---|---:|---:|---:|---:|
| fps | 103.1 [88.1–107.7] | 112.4 [88.0–114.1] | 105.1 [95.1–116.2] | 117.1 [102.6–119.8] |
| 1 % low | **59.5 [58.8–59.5]** | 42.6 [33.9–54.1] | 42.2 [34.2–60.6] | 57.8 [43.7–99.0] |
| p99 (ms) | **16.8 [16.8–17.0]** | 23.5 [18.5–29.5] | 23.7 [16.5–29.2] | 17.3 [10.1–22.9] |
| hitches per minute | 0 [0–3] | 3 [0–3] | 0 [0–3] | 0 [0–0] |
| page-to-submit p50 (ms) | — | 3.9 | 11.1 | 10.1 |

| Desktop, running | Page | Worker `message` | Worker `raf` | Worker `raf` + latch |
|---|---:|---:|---:|---:|
| fps | 103.2 [86.3–110.3] | 100.7 [97.6–116.4] | 100.2 [95.2–113.4] | 102.6 [95.1–113.1] |
| 1 % low | 40.0 [39.8–59.5] | 33.7 [31.7–53.5] | 40.0 [35.8–52.1] | 39.2 [36.1–50.0] |
| p99 (ms) | 25.0 [16.8–25.1] | 29.7 [18.7–31.5] | 25.0 [19.2–27.9] | 25.5 [20.0–27.7] |
| hitches per minute | 0 [0–7.6] | 1.9 [0–9.5] | 3.8 [1.9–9.5] | 3.8 [0–11.4] |

| Laptop model | Page | Worker `raf` | Worker `raf` + latch |
|---|---:|---:|---:|
| standing: fps / 1 % low | 29.1 [15.4–33.4] / 13.3 [7.5–17.1] | **69.1 [63.3–77.5] / 38.2 [29.2–42.9]** | 60.6 [52.8–75.0] / 26.5 [24.5–42.4] |
| standing: hitches per minute | 195 [75–635] | **0 [0–0]** | 6 [0–27] |
| running: fps / 1 % low | 15.0 [9.3–16.6] / 5.0 [3.4–5.7] | **59.3 [54.6–60.8] / 19.2 [18.5–20.2]** | 53.5 [46.8–60.8] / 18.3 [15.6–20.4] |
| running: hitches per minute | 483 [457–518] | 41 [36–59] | 50 [29–69] |
| page `frame()` CPU p50, standing (ms) | 20.8 | 2.4 | 2.5 |
| page-to-submit p50, standing (ms) | — | 18.7 | 20.0 |

**What it says:**

- **Desktop: no clear win for the worker.**
  - Page mode's 1% low and p99 are the steadiest of all: frames sometimes take two vblanks, never more.
  - `raf` without the latch is level with page mode on the median and wider in spread: on the 1% low standing, and
    a few more hitches running.
  - With the latch it is close to page mode standing (median 1% low 57.8 against 59.5, with a much wider range),
    level running, and has a little more hitching.
  - This agrees with the coordinator's run. The "Frame pacing" section's 95 against 52 came from a quieter session
    and doesn't hold here.
- **Laptop model: the worker wins by a wide margin** on fps, 1% low and hitches, standing and running. The page
  frame drops from about 21 ms to about 2.4 ms.
- **The latch rarely catches the page's camera:** 20–33% of its waits on the desktop (51–94 of 193–340), 5–9% on the
  laptop model (27–43 of 414–958). The page's frame (its rAF) runs well after the worker's vblank, so a 4 ms wait
  mostly runs out. It saves about 1 ms of latency, and on the laptop model it costs jitter: standing 1% low 26.5
  against 38.2 without it, 6 hitches a minute against 0. **The latch stays, opt-in (`&latch=<ms>`, default 0).**
  Catching the camera would need the page to send it earlier in its frame, or the worker to time the page's frames.

### NOTE: decision

No `'auto'` flip: on a fast desktop at vsync the worker doesn't clearly beat page mode on the 1% low or hitches.
`renderWorker` stays `'off'`, with `&worker=1` and the setting as the opt-in.

The case for the worker is CPU-bound machines, where the laptop model's gain is large and consistent. A gated
default (worker only on a slow-CPU device class) is the way to use that, but it needs real-laptop numbers first. CDP
throttling plus `workerslow` is a model, and the gate needs a device signal that works in the field (core count, the
first-run GPU probe, a measured frame-time budget).

**Next: the biggest page-mode frame costs.** These are the default path. Medians of the page-mode runs above, ms per
frame (`partsMeanMs`):

| Part | Desktop standing / running | Laptop model standing / running |
|---|---:|---:|
| render CPU, total | 2.65 / 3.10 | 13.7 / 18.0 |
| of which scene encoding (`host.scene`) | 1.17 / 1.62 | 5.5 / 8.6 |
| of which sun-shadow cascades (`host.shadows`) | 0.86 / 0.82 | 4.5 / 6.0 |
| of which post chain (`chain`) | 0.77 / 0.78 | 4.6 / 4.5 |
| entities (placement, nameplates) | 0.92 / 0.38 | 4.3 / 2.4 |
| streaming (world update) | 0.37 / 0.58 | 2.2 / **7.5** |

The shadow cascades (re-encoded every frame) and the world update while running are the next targets on the page.
