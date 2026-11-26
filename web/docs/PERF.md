# Performance (load time, frame time, hitches)

The aim, from the 2026-11-25 brief, was 10x on the worst metrics: load time and p95/p99 frame time or hitches. This
page has the method, the baseline, the hotspots, what changed, the results, and what bounds the metrics that didn't
reach 10x.

## How it's measured

- **`?e2e=perf`** (`src/perf/perf-e2e.ts`, instruments in `src/perf/perf.ts`) logs in and enters the world. It marks
  every load phase from the login click (`perfMark` in `play.ts`), then waits until the streaming world has nothing
  pending or queued ("settled"). It then **stands 30 s at the Mara spawn**, and **runs a fixed 10-leg route**
  (`ROUTE`, offsets from the seeded spot `MARA`, at run speed over the nav mesh, about 32 s). At the end it sends
  `?gotopos` home and saves, so the next run loads at the same spot. `&perfcold=1` clears the OPFS derived cache first,
  `&stand=` sets the standing time, `&run=0` skips the route, and `&route=explore` finds a new route.
- **Each window records:**
  - every rAF interval;
  - main-thread CPU inside `frame()`;
  - GPU ms (the post chain's timestamp queries; treat it as indicative, since it swings between runs);
  - hitches over 50 ms per minute and the longest frame;
  - long animation frames (LoAF) with the scripts that took the time;
  - a sampling profile of the main thread (JS Self-Profiling API; the dev and preview servers send
    `Document-Policy: js-profiling`), with self and total time by function;
  - JS heap (`performance.memory`) and GPU memory (`src/game/memory.ts` counts every buffer and texture);
  - for frames over 25 ms, which part took the time: entities, objects, streaming, combat, render, and inside render
    each drawable and pass (`slowFrames`).
- **`node --experimental-websocket tools/perf-run.mjs --out <dir> --label <name> [--fresh] [--delay 35]`** runs it in
  headless Chrome over CDP, with a throwaway profile at a fixed 1600x900 viewport. `--fresh` deletes the profile, so
  OPFS and the HTTP cache are empty (a cold load). Re-using the profile gives a warm load. `--delay 35` waits out the
  server's 30 s character hold from the previous run. `--trace` also saves a Chrome performance trace, and
  `--e2e <name>` runs another e2e on the same build. Results go to `--out`, which must be outside the repo.
- **`node tools/perf-table.mjs <dir> <labels…>`** turns the saved JSON into the tables below. Runs that share a label
  prefix also get a median row.
- **Build measured:** the production bundle, built with `vite build --minify false` (names readable in profiles) and
  served by `vite preview` (`vite.config.ts` gives preview the same `/install/` route, `/proxy` and profiling header as
  the dev server). The dev server reloads the page when a source file changes, and its unbundled modules make worker
  start-up slower than users see.
- **Rig:**
  - an RTX (Ampere) and 16 cores;
  - Chrome 158, headless;
  - medium preset;
  - the disposable server (`MXO_MOBS=world`, port 5191), with WebRunner at the seeded Mara spot (17020, 495, 2693);
  - the install read over the dev `/install/` HTTP range route.
- **Frame time is capped at vsync:** headless frames run at 60 Hz, so frame p50 and p95 sit at 16.7 ms whatever the
  cost. The CPU and GPU columns show the real headroom, and hitches show what the vsync cap hides.

## Baseline (master `53bcae3` + instrumentation only)

Runs `b-cold1/2` (fresh profile) and `b-warm1/2` (same profile, OPFS cache filled).

**Load** (ms after the login click; phases in ms)

| run | controllable | settled | select→controllable | spawn→world created | world ready | nav (from cooked) | ready→first frame | long frames total | blocking | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| b-cold1 | 11,673 | 13,451 | 10,789 | 1,362 | 6,951 | 1,460 | 2,113 | 2,297 | 738 | 402 |
| b-cold2 | 12,839 | 15,230 | 11,526 | 1,837 | 6,856 | 1,783 | 2,512 | 2,924 | 894 | 435 |
| b-warm1 | 5,333 | 5,364 | 4,782 | 1,111 | 1,409 | 1,369 | 1,974 | 1,525 | 575 | 373 |
| b-warm2 | 6,767 | 6,822 | 6,202 | 1,163 | 2,406 | 1,605 | 2,294 | 1,802 | 521 | 404 |
| **b-cold (median of 2)** | 12,256 | 14,341 | 11,158 | 1,600 | 6,904 | 1,622 | 2,313 | 2,611 | 816 | 419 |
| **b-warm (median of 2)** | 6,050 | 6,093 | 5,492 | 1,137 | 1,908 | 1,487 | 2,134 | 1,664 | 548 | 389 |

**Standing at Mara** (ms per frame)

| run | CPU p50 | CPU p95 | CPU p99 | GPU p95 | frame p99 | hitches >50 ms / min | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|
| b-cold1 | 7.1 | 10.4 | 12.1 | 5.1 | 16.8 | 0.0 | 17.1 |
| b-cold2 | 6.9 | 11.0 | 19.7 | 4.6 | 23.7 | 4.0 | 50.2 |
| b-warm1 | 6.6 | 10.6 | 17.6 | 4.6 | 22.1 | 2.0 | 50.1 |
| b-warm2 | 4.6 | 7.0 | 10.2 | 4.5 | 16.8 | 0.0 | 17.2 |
| **b-cold (median of 2)** | 7.0 | 10.7 | 15.9 | 4.8 | 20.3 | 2.0 | 33.7 |
| **b-warm (median of 2)** | 5.6 | 8.8 | 13.9 | 4.5 | 19.5 | 1.0 | 33.6 |

**Running the route** (ms per frame)

| run | CPU p50 | CPU p95 | CPU p99 | GPU p95 | frame p99 | hitches >50 ms / min | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|
| b-cold1 | 7.7 | 12.6 | 14.8 | 4.7 | 33.3 | 1.9 | 50.1 |
| b-cold2 | 8.8 | 14.2 | 18.9 | 4.4 | 37.3 | 20.7 | 66.9 |
| b-warm1 | 6.7 | 12.8 | 21.1 | 4.5 | 33.5 | 13.2 | 116.6 |
| b-warm2 | 8.2 | 13.6 | 16.0 | 4.8 | 33.4 | 9.4 | 66.6 |
| **b-cold (median of 2)** | 8.3 | 13.4 | 16.9 | 4.6 | 35.3 | 11.3 | 58.5 |
| **b-warm (median of 2)** | 7.4 | 13.2 | 18.6 | 4.7 | 33.5 | 11.3 | 91.6 |

**Memory** (MiB)

| run | JS heap loaded | JS heap after run | GPU loaded | GPU after run |
|---|---:|---:|---:|---:|
| b-cold1 | 341 | 412 | 191 | 230 |
| b-cold2 | 348 | 405 | 191 | 231 |
| b-warm1 | 479 | 486 | 190 | 231 |
| b-warm2 | 515 | 382 | 184 | 232 |
| **b-cold (median of 2)** | 344 | 409 | 191 | 231 |
| **b-warm (median of 2)** | 497 | 434 | 187 | 231 |

Load phases, warm (median): login → character select 0.6 s (auth, then the dev `/dev/rsi` looks query), select →
spawn 0.3 s (server), spawn → world created **1.1 s** (a new worker pool per world: each worker reads and parses
rezmap.ltb and the material libraries), world ready **1.9 s**, then nav **1.5 s** and combat **0.6 s**, both after
ready. Cold: world ready **6.9 s** (sector builds in the workers) and the same 2 s tail.

## Hotspots (ranked)

**Load:**

1. **Serial phases.** Pool start (1.1 s), world ready, nav for 49 sectors (1.4 s, main thread) and the combat data
   (interlock master, FX pack, animation table: 0.4–0.6 s, parsed on the main thread) ran one after another.
2. **Cold sector builds were bound by read latency.** Each prefab, prop and render style was awaited one by one. The
   browser has 6 HTTP/1.1 connections to the dev server for all workers together, so every read waited in that queue.
   The Mara spawn sector (915) took 2.25 s to build.
3. **Near textures waited behind far work.** Texture jobs had priority d + 500. The ~400 far-silhouette (slod) jobs
   have 6000 + 0.3 d, so a near sector's textures at d > 5500 waited behind all of them. On a warm load the last of the
   268 near textures came 1.6 s after their geometry. On a cold load the bundles sat until the 2.5 s stage timeout.
4. **Workers awaited each OPFS cache write before replying** (bundles and textures), which delayed every cold result.
5. **Smaller items:** `serverPlacementShift`, a byte-by-byte `.sidi` scan, cost 200 ms per load on the main thread,
   and play.ts discards its result. The metr was parsed twice and rezmap.ltb read and parsed again per world.

**Frame** (main-thread self time standing, warm, 11.4 s busy of 30 s):

| Function | File | ms / 30 s |
|---|---|---:|
| `World.drawShadow` | world/world.ts | 945 |
| `CharacterRenderer.upload` (4 `writeBuffer` per character per frame, changed or not) | render/skinned.ts | 907 |
| `CharacterRenderer.drawShadow` / `draw` / `drawMotion` (no frustum culling in the main and motion passes) | render/skinned.ts | 861 / 749 / 249 |
| `size()`: `canvas.clientWidth` read after the debug HUD's per-frame text change, a forced layout | play.ts (missions markers) | 593 (857 running) |
| `aabbVisible` | render/math.ts | 475 |
| `CombatAudio.setListener`: 9 AudioParam writes a frame | audio/combat-audio.ts | 418 (789 running) |
| `BitmapText` pass: the target window's nearby list rebuilt 24 bitmap-text canvases 4 times a second while running, and the font module kept every one | ui/uia/hud.ts, font.ts | 783 running |

Hitches while running came from those per-frame costs piling up when streaming uploaded in the same frame. The worst
was 117 ms.

## What changed

| Change | Where | Effect |
|---|---|---|
| One worker pool per install, started at install time and shared by every world; worlds reuse the page's AssetStore and parsed sector list | play.ts, world/world.ts (`openExecutor`, `WorldOptions.executor/store/infos`), workers/pool.ts (`cancelQueued`) | spawn → world created 1.1 s → about 0 |
| World opened while the server spawns us (it needs no position), combat mounted alongside, nav for the 9 nearest sectors in parallel with streaming (the rest of the ring in the background, deduplicated) | play.ts `loadInto`, `loadNav` | the serial 2 s tail after ready → 25 ms |
| Combat data loaded and parsed once per install, at install time | combat/mount.ts `preloadCombat` | 0.4–0.6 s off every world entry |
| `ready()` blocks only on the near sectors within 1500 of the spawn; the rest of the near ring streams in while you can already move (`&readyRadius=` to compare) | world/world.ts `ready(pos, timeout, radius)` | |
| Near textures before far silhouettes (priority d / 4 + 100) | world/world.ts `flushTextureRequests` | warm staged → shown 1.6 s → 0.2 s |
| Sector builds prefetch all their prefabs, props and render styles in parallel; interiors likewise | world/sector-build.ts `prefetchSector` | |
| Install reads under 512 KB come from aligned 512 KB blocks, fetched once and kept (64 per reader) | vfs.ts `HttpRangeFS` | spawn sector build 2.25 s → 0.47 s cold |
| OPFS cache writes happen after the worker replies | workers/handler.ts | cold near sectors built 2.9 s → 0.7 s after the world opened |
| The unused `.sidi` placement scan skipped in play | world/interior-nav.ts (`{ serverShift: false }`) | 200 ms main thread |
| Canvas CSS size from a ResizeObserver (missions markers, nameplates, combat UI); the canvas sizer checks `clientWidth` every 30th frame only; the debug readout rebuilds at 4 Hz | play.ts, combat/mount.ts, render/post/view.ts | no forced layouts per frame |
| Audio listener written only when the camera moved or turned, and not while the context is suspended | audio/combat-audio.ts | |
| Characters frustum-culled in the main and motion passes; a character whose pose and placement didn't change keeps its buffers | render/skinned.ts | character draw calls 298 → 63 at Mara |
| Nearby rows reused and updated in place; live bitmap texts held by WeakRef | ui/uia/hud.ts, ui/uia/font.ts | no canvas churn, no unbounded set |
| Door and booth objects re-planned when the eye moves 50, the object set changes, or every 100 ms (not every frame over every static); shadow-caster pipeline cached per batch | world/objects.ts, world/world.ts | |

Tried and reverted: reading OPFS through `createSyncAccessHandle` in the workers. Under 24 concurrent jobs the handle's
exclusive lock stalled reads for 1–2 s (warm load 2.8 s → 6.3 s).

## Results

Runs `s-cold1/2` and `s-warm1/2/3` on the build of every change above except the last two load fixes (combat
data at character select, the nav ring in batches). A traced warm run with those (`tr-warm2`) came in at 2.17 s.

**Before → after (medians)**

| Metric | Baseline | Now | Factor |
|---|---:|---:|---:|
| Login → controllable, cold | 12,256 ms | 5,239 ms | 2.3x |
| Login → controllable, warm | 6,050 ms | 2,142 ms | 2.8x |
| Select → controllable, cold | 11,158 ms | 4,205 ms | 2.7x |
| Select → controllable, warm | 5,492 ms | 1,216 ms | 4.5x |
| World ready → first controllable frame | 2,134 ms | 33 ms | 65x |
| Spawn → world created | 1,137 ms | 5 ms | 200x |
| Running: hitches over 50 ms per minute | 11.3 | 0 | — |
| Running: longest frame | 91.6 ms | 18.5 ms | 5x |
| Running: frame p99 | 33.5 ms | 17.3 ms (vsync) | 1.9x |
| Running: CPU per frame p95 / p99 | 13.2 / 18.6 ms | 5.6 / 7.6 ms | 2.4x |
| Standing: CPU per frame p95 / p99 | 8.8 / 13.9 ms | 5.4 / 6.6 ms | 1.6x / 2.1x |
| Standing: hitches per minute | 1.0 | 0 | — |
| GPU memory loaded / after the run | 187 / 231 MiB | 192 / 233 MiB | same |

The scene is the same: 889,288 triangles, 913 world draws and 25 characters at Mara. Character draw calls went from 298
to 63 because the characters behind the camera are culled. The JS heap figures (`performance.memory`) include garbage
that hasn't been collected yet, so they swing between 400 and 1,100 MiB in both builds.

**Functional checks on the optimised build:** `?e2e=base` passes (nav, avatars, indoor route, DB save, no problems), and
so does `?e2e=fight`. `?e2e=world` fails only its music part, and fails it on the baseline build too: a headless page has
no user gesture, so the AudioContext stays suspended. Its hyper-jump part failed once on a garbled server echo and
passed on the rerun; on the baseline build it passes. tsc and the 529 unit tests are clean.

**Load** (ms after the login click; phases in ms)

| run | controllable | settled | select→controllable | spawn→world created | world ready | nav (from cooked) | ready→first frame | long frames total | blocking | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| s-cold1 | 5,286 | 11,129 | 4,273 | 149 | 3,570 | 490 | 21 | 2,192 | 375 | 326 |
| s-cold2 | 5,191 | 10,811 | 4,136 | 12 | 3,540 | 896 | 21 | 2,279 | 293 | 439 |
| s-warm1 | 1,950 | 4,134 | 967 | 5 | 657 | 197 | 40 | 2,058 | 614 | 514 |
| s-warm2 | 2,295 | 4,190 | 1,351 | 6 | 968 | 546 | 22 | 1,888 | 551 | 421 |
| s-warm3 | 2,142 | 4,207 | 1,216 | 4 | 908 | 532 | 33 | 1,955 | 611 | 505 |
| **s-cold (median of 2)** | 5,239 | 10,970 | 4,205 | 81 | 3,555 | 693 | 21 | 2,236 | 334 | 383 |
| **s-warm (median of 3)** | 2,142 | 4,190 | 1,216 | 5 | 908 | 532 | 33 | 1,955 | 611 | 505 |

**Standing at Mara** (ms per frame)

| run | CPU p50 | CPU p95 | CPU p99 | GPU p95 | frame p99 | hitches >50 ms / min | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|
| s-cold1 | 3.2 | 4.9 | 6.2 | 5.1 | 17.2 | 0.0 | 17.4 |
| s-cold2 | 3.1 | 5.0 | 7.4 | 5.2 | 17.3 | 0.0 | 32.9 |
| s-warm1 | 3.6 | 5.0 | 5.7 | 5.0 | 16.8 | 0.0 | 17.2 |
| s-warm2 | 3.6 | 5.4 | 6.6 | 5.1 | 16.8 | 0.0 | 20.7 |
| s-warm3 | 3.5 | 5.7 | 7.3 | 5.2 | 17.2 | 0.0 | 33.3 |
| **s-cold (median of 2)** | 3.2 | 5.0 | 6.8 | 5.1 | 17.3 | 0.0 | 25.1 |
| **s-warm (median of 3)** | 3.6 | 5.4 | 6.6 | 5.1 | 16.8 | 0.0 | 20.7 |

**Running the route** (ms per frame)

| run | CPU p50 | CPU p95 | CPU p99 | GPU p95 | frame p99 | hitches >50 ms / min | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|
| s-cold1 | 4.2 | 7.6 | 9.9 | 4.8 | 17.0 | 0.0 | 17.4 |
| s-cold2 | 3.5 | 7.0 | 9.1 | 5.0 | 17.2 | 0.0 | 19.6 |
| s-warm1 | 3.4 | 5.6 | 7.6 | 4.9 | 17.3 | 0.0 | 17.4 |
| s-warm2 | 3.2 | 5.4 | 7.1 | 5.0 | 17.3 | 0.0 | 18.5 |
| s-warm3 | 3.7 | 7.7 | 15.0 | 4.9 | 23.0 | 1.9 | 50.1 |
| **s-cold (median of 2)** | 3.9 | 7.3 | 9.5 | 4.9 | 17.1 | 0.0 | 18.5 |
| **s-warm (median of 3)** | 3.4 | 5.6 | 7.6 | 4.9 | 17.3 | 0.0 | 18.5 |

**Memory** (MiB)

| run | JS heap loaded | JS heap after run | GPU loaded | GPU after run |
|---|---:|---:|---:|---:|
| s-cold1 | 652 | 537 | 192 | 233 |
| s-cold2 | 605 | 431 | 194 | 233 |
| s-warm1 | 840 | 431 | 193 | 233 |
| s-warm2 | 499 | 1,117 | 192 | 233 |
| s-warm3 | 888 | 485 | 192 | 232 |
| **s-cold (median of 2)** | 628 | 484 | 193 | 233 |
| **s-warm (median of 3)** | 840 | 485 | 192 | 233 |

## Round 2: paired runs under machine load

Later in the day other agents kept the machine at about 60% CPU, and every function got about 2x slower in both builds.
Numbers from different hours don't compare, so from here the baseline (`EB-*`, port 5182) and optimised (`EO-*`, port
5181) builds alternate run by run against the same server. Each build has its own profile and OPFS origin.

| Change | Where |
|---|---|
| The HUD's decoded layouts, art (with its tinted copies) and fonts are kept per install; a world change remounts without decoding again | ui/uia/hud.ts `loadHudLayouts` |
| Build target ES2022: native class fields, not a `__publicField` defineProperty call per field (that helper was a top self time in the parsers) | vite.config.ts |
| HUD flip-book animations write styles only when their frame changes (every element every 50 ms was the HUD's top self time) | ui/uia/render.ts |
| Urgent lane in the job queue: while a job with priority < 1600 (the spawn's sectors, near textures) is queued or running, nothing else starts | workers/pool.ts `urgentBelow`, play.ts (`&urgent=0` turns it off) |
| One vertex and one index buffer per character model, opaque pieces first: the shadow and motion passes draw a character in one call (was about 12) | render/skinned.ts |

Tried and reverted: parsing the combat interlock (ILDB) in a worker. Its result is a large object graph, and
deserialising it on the main thread (`HandlePostMessage`) cost the same ~300 ms as the parse. It also landed in the
world load instead of at character select.

**Before → after, paired (medians):**

| Metric | Baseline | Now | Factor |
|---|---:|---:|---:|
| Login → controllable, cold | 14,643 ms | 5,211 ms | 2.8x |
| Login → controllable, warm | 8,530 ms | 2,554 ms | 3.3x |
| Select → controllable, cold | 13,176 ms | 3,913 ms | 3.4x |
| Select → controllable, warm | 7,781 ms | 1,257 ms | 6.2x |
| Running: hitches over 50 ms per minute (cold / warm) | 92.4 / 52.4 | 0 / 1.9 | 28x+ |
| Running: frame p99 (cold / warm) | 66.8 / 66.7 ms | 25.1 / 17.0 ms | 2.7x / 3.9x |
| Running: longest frame (cold / warm) | 116.7 / 150 ms | 33.6 / 50.1 ms | 3x+ |
| Running: CPU per frame p95 (cold / warm) | 18.9 / 16.7 ms | 9.3 / 11.6 ms | 2x / 1.4x |
| Standing: CPU per frame p95 (cold / warm) | 14.2 / 14.7 ms | 8.2 / 9.4 ms | 1.7x / 1.6x |
| Standing: frame p99 | 33.2–33.3 ms | 16.9 ms (vsync) | 2x |

**Load** (ms after the login click; phases in ms)

| run | controllable | settled | select→controllable | spawn→world created | world ready | nav (from cooked) | ready→first frame | long frames total | blocking | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| EB-cold1 | 15,587 | 20,978 | 14,096 | 2,597 | 7,752 | 2,326 | 3,393 | 5,073 | 1,265 | 727 |
| EB-cold2 | 13,699 | 18,896 | 12,256 | 1,237 | 5,916 | 2,656 | 4,004 | 4,288 | 1,007 | 670 |
| EB-warm1 | 9,419 | 9,476 | 8,327 | 1,506 | 2,665 | 2,662 | 3,768 | 3,838 | 1,095 | 593 |
| EB-warm2 | 7,842 | 7,877 | 6,923 | 1,355 | 2,181 | 2,199 | 3,072 | 3,112 | 933 | 495 |
| EB-warm3 | 8,530 | 8,571 | 7,781 | 1,346 | 2,720 | 2,411 | 3,363 | 3,790 | 1,271 | 639 |
| EO-cold1 | 4,843 | 18,159 | 3,767 | 14 | 3,002 | 198 | 21 | 1,253 | 144 | 257 |
| EO-cold2 | 5,578 | 18,325 | 4,058 | 119 | 3,556 | 449 | 24 | 2,344 | 1,241 | 515 |
| EO-warm1 | 2,554 | 4,493 | 1,257 | 27 | 902 | 360 | 42 | 1,307 | 630 | 388 |
| EO-warm2 | 3,560 | 6,130 | 1,705 | 34 | 1,202 | 414 | 54 | 2,181 | 918 | 513 |
| EO-warm3 | 2,515 | 5,184 | 1,183 | 7 | 779 | 683 | 44 | 1,614 | 632 | 371 |
| **EB-cold (median of 2)** | 14,643 | 19,937 | 13,176 | 1,917 | 6,834 | 2,491 | 3,699 | 4,681 | 1,136 | 698 |
| **EB-warm (median of 3)** | 8,530 | 8,571 | 7,781 | 1,355 | 2,665 | 2,411 | 3,363 | 3,790 | 1,095 | 593 |
| **EO-cold (median of 2)** | 5,211 | 18,242 | 3,913 | 67 | 3,279 | 324 | 23 | 1,799 | 693 | 386 |
| **EO-warm (median of 3)** | 2,554 | 5,184 | 1,257 | 27 | 902 | 414 | 44 | 1,614 | 632 | 388 |

**Standing at Mara** (ms per frame)

| run | CPU p50 | CPU p95 | CPU p99 | GPU p95 | frame p99 | hitches >50 ms / min | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|
| EB-cold1 | 8.9 | 14.3 | 16.8 | 4.6 | 33.2 | 0.0 | 33.5 |
| EB-cold2 | 9.6 | 14.1 | 17.4 | 4.6 | 33.2 | 0.0 | 33.6 |
| EB-warm1 | 9.8 | 14.7 | 17.4 | 4.7 | 33.3 | 0.0 | 33.5 |
| EB-warm2 | 13.2 | 16.9 | 19.2 | 4.8 | 33.4 | 0.0 | 50.0 |
| EB-warm3 | 9.9 | 13.9 | 16.9 | 4.8 | 33.3 | 2.0 | 66.9 |
| EO-cold1 | 3.5 | 5.7 | 9.6 | 5.1 | 16.8 | 0.0 | 33.3 |
| EO-cold2 | 6.9 | 10.7 | 12.5 | 4.5 | 16.9 | 0.0 | 18.3 |
| EO-warm1 | 5.0 | 8.0 | 9.8 | 5.0 | 16.9 | 0.0 | 17.7 |
| EO-warm2 | 5.8 | 9.6 | 11.6 | 4.9 | 16.9 | 0.0 | 33.5 |
| EO-warm3 | 5.7 | 9.4 | 11.7 | 4.9 | 16.9 | 0.0 | 17.2 |
| **EB-cold (median of 2)** | 9.3 | 14.2 | 17.1 | 4.6 | 33.2 | 0.0 | 33.5 |
| **EB-warm (median of 3)** | 9.9 | 14.7 | 17.4 | 4.8 | 33.3 | 0.0 | 50.0 |
| **EO-cold (median of 2)** | 5.2 | 8.2 | 11.1 | 4.8 | 16.9 | 0.0 | 25.8 |
| **EO-warm (median of 3)** | 5.7 | 9.4 | 11.6 | 4.9 | 16.9 | 0.0 | 17.7 |

**Running the route** (ms per frame)

| run | CPU p50 | CPU p95 | CPU p99 | GPU p95 | frame p99 | hitches >50 ms / min | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|
| EB-cold1 | 14.4 | 19.9 | 23.9 | 7.2 | 66.8 | 113.8 | 100.1 |
| EB-cold2 | 12.6 | 17.8 | 20.6 | 5.7 | 66.7 | 71.0 | 133.3 |
| EB-warm1 | 11.6 | 16.7 | 19.6 | 4.8 | 66.6 | 52.0 | 100.3 |
| EB-warm2 | 10.8 | 16.4 | 20.1 | 5.2 | 66.7 | 52.4 | 150.0 |
| EB-warm3 | 12.6 | 17.5 | 20.9 | 5.7 | 66.7 | 64.0 | 150.1 |
| EO-cold1 | 3.9 | 7.5 | 10.7 | 4.9 | 16.9 | 0.0 | 17.3 |
| EO-cold2 | 6.6 | 11.0 | 14.5 | 4.5 | 33.2 | 0.0 | 50.0 |
| EO-warm1 | 7.0 | 11.8 | 14.7 | 4.5 | 17.0 | 0.0 | 33.5 |
| EO-warm2 | 5.7 | 11.4 | 14.3 | 4.9 | 16.9 | 1.9 | 133.3 |
| EO-warm3 | 6.4 | 11.6 | 14.8 | 4.5 | 33.3 | 5.7 | 50.1 |
| **EB-cold (median of 2)** | 13.5 | 18.9 | 22.3 | 6.5 | 66.8 | 92.4 | 116.7 |
| **EB-warm (median of 3)** | 11.6 | 16.7 | 20.1 | 5.2 | 66.7 | 52.4 | 150.0 |
| **EO-cold (median of 2)** | 5.3 | 9.3 | 12.6 | 4.7 | 25.1 | 0.0 | 33.6 |
| **EO-warm (median of 3)** | 6.4 | 11.6 | 14.7 | 4.5 | 17.0 | 1.9 | 50.1 |

**Memory** (MiB)

| run | JS heap loaded | JS heap after run | GPU loaded | GPU after run |
|---|---:|---:|---:|---:|
| EB-cold1 | 509 | 401 | 192 | 231 |
| EB-cold2 | 578 | 564 | 192 | 231 |
| EB-warm1 | 398 | 385 | 190 | 231 |
| EB-warm2 | 450 | 410 | 190 | 231 |
| EB-warm3 | 609 | 430 | 190 | 231 |
| EO-cold1 | 641 | 378 | 192 | 232 |
| EO-cold2 | 520 | 376 | 192 | 231 |
| EO-warm1 | 410 | 411 | 192 | 232 |
| EO-warm2 | 462 | 443 | 191 | 232 |
| EO-warm3 | 666 | 592 | 192 | 231 |
| **EB-cold (median of 2)** | 543 | 482 | 192 | 231 |
| **EB-warm (median of 3)** | 450 | 410 | 190 | 231 |
| **EO-cold (median of 2)** | 580 | 377 | 192 | 232 |
| **EO-warm (median of 3)** | 462 | 443 | 192 | 232 |

A traced warm load on this build (`tools/perf-run.mjs --trace`, main-thread tasks over 150 ms) still has one, the
HUD build (`mountUiaHud`, 0.2 s, mostly `tinted`: a PNG encode per tinted sprite on the first mount after install).

## What bounds the metrics that didn't reach 10x

- **Load, warm (2.1 s; 10x would be about 0.6 s).** About 1.0 s of it is the dev harness's character select: it
  queries the looks from MySQL with `docker exec` (`/dev/rsi`), which a retail login doesn't do. Select →
  controllable is 1.2 s:
  - the server handshake (world session, RPC 06, the self spawn): about 0.3 s;
  - world ready: 0.6–0.9 s, of which the near sectors' OPFS reads are about 300 ms each (`File.arrayBuffer()` with 24
    reads in flight; sync access handles were worse) and the rest is their textures;
  - the HUD build: 0.18 s on the main thread.
  The floor with this design is about 0.3 s of server plus about 0.3 s to show the ground. That's 6–8x on select →
  controllable, if the near ring were one OPFS read and the HUD and interlock parses left the main thread.
- **Load, cold (5.2 s).** The near sectors are built from the install in the workers (now 0.3–0.9 s each; the spawn
  sector takes 0.47 s), and their textures are read and decoded. All install reads on the dev route share Chrome's 6
  HTTP/1.1 connections to the dev server; the 512 KB blocks cut the request count but don't remove that limit. With a
  picked folder (directory handle) the 6-connection limit doesn't apply. Below about 1.5–2 s needs the near ring's
  build split across workers, or a prebuilt local cache, which is the warm case.
- **Frame time p95/p99.** On this rig both were already at the 60 Hz vsync (16.7 ms) standing, and p99 is there now when
  running too. 10x isn't measurable at vsync. The CPU cost under it is 5.4–5.6 ms p95, so the frame has about 3x
  headroom at 60 Hz and fits 144 Hz with the GPU at 5 ms. The hitches that were there went to 0 per minute.
- **No server-side limit found.** At Mara with `MXO_MOBS=world` the server's view traffic never showed in a slow frame,
  so there's no proposal.

## Next

1. The first HUD mount's tints (0.2 s): CSS multiply with an alpha mask instead of a PNG encode per sprite, or cache
   them in OPFS like the UI art. The interlock parse needs a smaller result (moves indexed lazily) before a worker
   helps, because cloning the parsed result costs as much as parsing it.
2. GPU render bundles for the world's main and shadow passes: `World.draw` and `drawShadow` plus the culling are still
   the largest per-frame cost, about 1–1.5 ms.
3. OPFS: one file per sector neighbourhood (or per world) for the near ring, so a warm load is one read. Also try
   fewer jobs in flight per worker.
4. The JS heap: the character library keeps every raw file it reads (`CharacterLibrary.bytes`), and the 512 KB read
   blocks hold up to 32 MiB per reader.
5. Re-check the Claude browser pane (3072x2304, its hidden-pane 30 Hz cap) on the built bundle: on the dev server it
   showed 1 s frames while running, with little script time (GPU or presentation).
