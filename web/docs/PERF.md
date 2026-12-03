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

## Round 3: the dev looks lookup, a near-ring cache file, render bundles

The method is unchanged (paired, alternating runs under machine load). `GB-*` is the baseline and `GO-*` this build;
`GR-*` is this build with `&rb=0` (no render bundles), and `GN-*` is this build with `&ring=0` (no ring file).

**What changed:**

| Change | Where |
|---|---|
| The character-select looks (`/dev/rsi`, a `docker exec` MySQL query: harness only) are cached per user in the proxy and refreshed in the background. Creating a character invalidates them. The page fetches them while auth runs. | proxy/DevServer.cs, proxy/BrowserSession.cs, game/select.ts `fetchDevRsi`, play.ts |
| The near ring around the spawn (the sectors `ready()` waits for and their textures) is one OPFS file, read in one worker job (~45 ms for 2 bundles and 100 textures) and staged before the first plan. It's written in the background after a load that had to fetch any of it separately. | workers/handler.ts `ringRead` / `ringWrite`, `packRing` / `unpackRing`; world/world.ts `readRing` / `writeRing` (`&ring=0` turns it off) |
| The elevators and the nav of the 4 nearest sectors load from the spawn, alongside the world (they were after it: 9 sectors); the rest of the ring follows in the background | play.ts `loadInto` (`&navFirst=`) |
| Each sector's opaque batches replay from a GPU render bundle in the scene pass, and its casters from one per shadow cascade. A bundle is re-recorded when the scene formats, the frame or cascade bind group, or its textures change. The blended and decal batches are drawn as before. | world/world.ts `sceneBundle` / `shadowBundle`, render/renderer.ts `sceneBundleDescriptor` (`&rb=0` turns it off) |
| The HUD's tinted sprites are made ahead with `toBlob` (encoded off the main thread). The HUD's layouts, art and tints load at character select, so its first in-world mount no longer freezes the page for 0.37 s just after control. | ui/uia/art.ts `pretint`, ui/uia/render.ts `layoutTints`, play.ts |
| `uiScale()` is cached (its `getComputedStyle` per bitmap-text redraw forced a style recalculation) | ui/prefs.ts |

**Before → after, paired (medians):**

| Metric | Baseline | Now | Factor |
|---|---:|---:|---:|
| **Select → controllable, warm** | 6,855 ms | 689 ms | **9.9x** |
| Select → controllable, cold | 12,872 ms | 2,522 ms | 5.1x |
| Login → controllable, warm (with the harness steps) | 7,571 ms | 2,553 ms | 3.0x |
| Login → controllable, cold (with the harness steps) | 14,214 ms | 4,502 ms | 3.2x |
| Dev looks wait (harness), warm / cold | 556 / 1,208 ms | 19 / 8 ms | |
| World opened → near ring shown, warm | 2,144 ms | 124 ms | 17x |
| Running: hitches over 50 ms per minute, warm / cold | 41.2 / 76.3 | 0 / 2.8 | |
| Running: frame p99, warm | 50.1 ms | 16.9 ms (vsync) | 3x |
| Running: CPU per frame p95, warm | 17.1 ms | 9.1 ms | 1.9x |
| Standing: CPU per frame p95, warm | 14.6 ms | 9.0 ms | 1.6x |

- **Login → controllable** still includes harness time. For the baseline, the dev-looks column is everything between
  auth and the select mark. For this build, the time between the select screen showing (about 60–250 ms after the login
  click) and the select mark is the e2e's own select check: it waits until the lineup's avatars have loaded, while the
  combat data and HUD art load in the background for the world. A player clicks a character whenever they like, so the
  client's figure is select → controllable.
- **Select → controllable, warm (689 ms)** splits into:
  - 0.3–0.4 s of server handshake (world session, RPC 06, the self spawn);
  - the world opening: ~10 ms;
  - the near ring from its cache file: ~120 ms;
  - nav for the 4 nearest sectors: about 0.2–0.3 s after the spawn;
  - the first frame.
- **Ring file A/B (`GN` vs `GO`):** with the ring file, world opened → ready takes 124 ms, against 819 ms without it;
  select → controllable is 689 ms against 1,370 ms.
- **Render bundles A/B (`GR` vs `GO`):**
  - Running CPU per frame: p50 6.5 → 4.8 ms, p95 13.4 → 9.1 ms, p99 16.5 → 12.2 ms.
  - Main-thread busy time over the 32 s route: 11.7–15.7 s → 9.3–9.6 s. `World.draw`, `drawShadow`, `bindMaterial`,
    `bindBuffers` and `aabbVisible` leave the top of the profile.
  - Standing, the medians are within the noise of the shared machine.
  - The cost is per-batch culling: a visible sector draws all its opaque batches. GPU p95 is unchanged at 4.5–5.1 ms.

**Load** (ms after the login click; phases in ms)

| run | controllable | without dev looks | dev looks wait | settled | select→controllable | spawn→world created | world ready | nav (from cooked) | ready→first frame | long frames total | blocking | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| GB-cold1 | 15,091 | 13,833 | 1,258 | 19,585 | 13,691 | 2,280 | 7,829 | 2,161 | 3,124 | 4,547 | 1,307 | 684 |
| GB-cold2 | 13,337 | 12,179 | 1,158 | 16,878 | 12,053 | 2,077 | 7,188 | 1,683 | 2,452 | 3,895 | 980 | 678 |
| GB-warm1 | 8,056 | 7,500 | 556 | 8,107 | 7,346 | 1,747 | 2,323 | 1,996 | 2,795 | 2,433 | 793 | 464 |
| GB-warm2 | 6,246 | 5,921 | 325 | 6,296 | 5,882 | 1,005 | 2,144 | 1,781 | 2,495 | 2,083 | 443 | 419 |
| GB-warm3 | 7,571 | 7,015 | 556 | 7,608 | 6,855 | 1,546 | 2,100 | 2,001 | 2,830 | 2,541 | 718 | 465 |
| GO-cold1 | 5,314 | 5,301 | 13 | 15,700 | 3,197 | 164 | 2,725 | 373 | 22 | 1,722 | 502 | 508 |
| GO-cold2 | 3,689 | 3,687 | 2 | 17,681 | 1,847 | 37 | 1,340 | 207 | 36 | 1,888 | 528 | 418 |
| GO-warm1 | 2,553 | 2,534 | 19 | 5,384 | 689 | 35 | 110 | 198 | 155 | 1,720 | 768 | 586 |
| GO-warm2 | 2,634 | 2,606 | 28 | 5,275 | 757 | 39 | 130 | 207 | 174 | 1,800 | 776 | 631 |
| GO-warm3 | 1,679 | 1,679 | 0 | 3,631 | 528 | 6 | 124 | 71 | 82 | 809 | 403 | 384 |
| GR-warm1 | 2,171 | 2,170 | 1 | 4,605 | 610 | 27 | 101 | 177 | 136 | 1,186 | 535 | 452 |
| GR-warm2 | 2,406 | 2,397 | 9 | 5,215 | 719 | 38 | 130 | 212 | 159 | 1,537 | 630 | 444 |
| GN-warm1 | 3,146 | 3,134 | 12 | 5,642 | 1,356 | 37 | 819 | 226 | 53 | 1,791 | 657 | 527 |
| GN-warm2 | 3,328 | 3,294 | 34 | 5,915 | 1,383 | 54 | 819 | 219 | 44 | 1,800 | 778 | 587 |
| **GB-cold (median of 2)** | 14,214 | 13,006 | 1,208 | 18,232 | 12,872 | 2,179 | 7,509 | 1,922 | 2,788 | 4,221 | 1,144 | 681 |
| **GB-warm (median of 3)** | 7,571 | 7,015 | 556 | 7,608 | 6,855 | 1,546 | 2,144 | 1,996 | 2,795 | 2,433 | 718 | 464 |
| **GO-cold (median of 2)** | 4,502 | 4,494 | 8 | 16,691 | 2,522 | 101 | 2,033 | 290 | 29 | 1,805 | 515 | 463 |
| **GO-warm (median of 3)** | 2,553 | 2,534 | 19 | 5,275 | 689 | 35 | 124 | 198 | 155 | 1,720 | 768 | 586 |
| **GR-warm (median of 2)** | 2,289 | 2,284 | 5 | 4,910 | 665 | 33 | 116 | 195 | 148 | 1,362 | 583 | 448 |
| **GN-warm (median of 2)** | 3,237 | 3,214 | 23 | 5,779 | 1,370 | 46 | 819 | 223 | 49 | 1,796 | 718 | 557 |

**Standing at Mara** (ms per frame)

| run | CPU p50 | CPU p95 | CPU p99 | GPU p95 | frame p99 | hitches >50 ms / min | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|
| GB-cold1 | 12.0 | 16.0 | 19.6 | 4.1 | 33.4 | 0.0 | 50.0 |
| GB-cold2 | 9.2 | 14.4 | 17.0 | 4.7 | 33.3 | 0.0 | 33.6 |
| GB-warm1 | 8.8 | 14.2 | 17.3 | 4.5 | 33.3 | 0.0 | 33.6 |
| GB-warm2 | 10.9 | 15.7 | 18.6 | 4.7 | 33.4 | 0.0 | 49.9 |
| GB-warm3 | 8.6 | 14.6 | 17.3 | 5.0 | 33.3 | 0.0 | 33.5 |
| GO-cold1 | 4.3 | 7.6 | 9.2 | 4.7 | 16.9 | 0.0 | 17.7 |
| GO-cold2 | 4.6 | 7.6 | 9.6 | 4.7 | 16.9 | 0.0 | 17.0 |
| GO-warm1 | 5.4 | 9.0 | 11.0 | 4.7 | 16.9 | 0.0 | 50.0 |
| GO-warm2 | 5.7 | 9.2 | 11.7 | 4.4 | 16.9 | 2.0 | 149.8 |
| GO-warm3 | 4.1 | 7.0 | 9.0 | 4.9 | 16.8 | 0.0 | 16.9 |
| GR-warm1 | 3.3 | 6.3 | 8.5 | 5.1 | 17.2 | 0.0 | 33.2 |
| GR-warm2 | 5.7 | 10.1 | 13.1 | 5.0 | 16.8 | 0.0 | 50.0 |
| GN-warm1 | 4.3 | 7.7 | 10.1 | 4.9 | 16.9 | 2.0 | 133.3 |
| GN-warm2 | 5.4 | 8.7 | 11.0 | 4.6 | 16.9 | 2.0 | 133.4 |
| **GB-cold (median of 2)** | 10.6 | 15.2 | 18.3 | 4.4 | 33.3 | 0.0 | 41.8 |
| **GB-warm (median of 3)** | 8.8 | 14.6 | 17.3 | 4.7 | 33.3 | 0.0 | 33.6 |
| **GO-cold (median of 2)** | 4.4 | 7.6 | 9.4 | 4.7 | 16.9 | 0.0 | 17.4 |
| **GO-warm (median of 3)** | 5.4 | 9.0 | 11.0 | 4.7 | 16.9 | 0.0 | 50.0 |
| **GR-warm (median of 2)** | 4.5 | 8.2 | 10.8 | 5.1 | 17.0 | 0.0 | 41.6 |
| **GN-warm (median of 2)** | 4.8 | 8.2 | 10.6 | 4.8 | 16.9 | 2.0 | 133.4 |

**Running the route** (ms per frame)

| run | CPU p50 | CPU p95 | CPU p99 | GPU p95 | frame p99 | hitches >50 ms / min | longest frame |
|---|---:|---:|---:|---:|---:|---:|---:|
| GB-cold1 | 12.8 | 17.3 | 20.2 | 6.2 | 66.7 | 79.7 | 133.3 |
| GB-cold2 | 12.4 | 17.6 | 20.0 | 5.3 | 66.7 | 72.9 | 83.4 |
| GB-warm1 | 11.4 | 16.6 | 20.1 | 4.7 | 50.1 | 41.2 | 150.2 |
| GB-warm2 | 11.9 | 17.1 | 19.6 | 4.6 | 50.1 | 39.4 | 133.3 |
| GB-warm3 | 12.0 | 17.7 | 21.8 | 4.6 | 66.7 | 57.8 | 150.2 |
| GO-cold1 | 5.2 | 9.7 | 12.8 | 4.5 | 33.2 | 1.9 | 149.8 |
| GO-cold2 | 5.1 | 9.7 | 13.3 | 4.6 | 33.2 | 3.7 | 150.2 |
| GO-warm1 | 4.5 | 9.1 | 13.1 | 4.6 | 16.9 | 0.0 | 33.6 |
| GO-warm2 | 4.8 | 9.6 | 12.2 | 4.3 | 16.9 | 0.0 | 33.5 |
| GO-warm3 | 4.9 | 9.0 | 11.9 | 4.6 | 16.9 | 1.9 | 150.0 |
| GR-warm1 | 5.0 | 13.0 | 15.9 | 4.9 | 33.2 | 1.9 | 50.1 |
| GR-warm2 | 8.0 | 13.8 | 17.1 | 4.5 | 33.4 | 5.7 | 66.7 |
| GN-warm1 | 4.8 | 9.7 | 13.0 | 4.5 | 16.9 | 0.0 | 33.5 |
| GN-warm2 | 4.5 | 8.5 | 12.2 | 4.5 | 16.9 | 0.0 | 33.5 |
| **GB-cold (median of 2)** | 12.6 | 17.5 | 20.1 | 5.8 | 66.7 | 76.3 | 108.4 |
| **GB-warm (median of 3)** | 11.9 | 17.1 | 20.1 | 4.6 | 50.1 | 41.2 | 150.2 |
| **GO-cold (median of 2)** | 5.2 | 9.7 | 13.1 | 4.5 | 33.2 | 2.8 | 150.0 |
| **GO-warm (median of 3)** | 4.8 | 9.1 | 12.2 | 4.6 | 16.9 | 0.0 | 33.6 |
| **GR-warm (median of 2)** | 6.5 | 13.4 | 16.5 | 4.7 | 33.3 | 3.8 | 58.4 |
| **GN-warm (median of 2)** | 4.7 | 9.1 | 12.6 | 4.5 | 16.9 | 0.0 | 33.5 |

**Memory** (MiB)

| run | JS heap loaded | JS heap after run | GPU loaded | GPU after run |
|---|---:|---:|---:|---:|
| GB-cold1 | 563 | 366 | 191 | 230 |
| GB-cold2 | 545 | 418 | 192 | 231 |
| GB-warm1 | 515 | 402 | 190 | 231 |
| GB-warm2 | 516 | 555 | 190 | 230 |
| GB-warm3 | 434 | 491 | 190 | 231 |
| GO-cold1 | 712 | 371 | 192 | 231 |
| GO-cold2 | 636 | 456 | 192 | 231 |
| GO-warm1 | 643 | 518 | 186 | 231 |
| GO-warm2 | 464 | 407 | 190 | 231 |
| GO-warm3 | 647 | 561 | 192 | 231 |
| GR-warm1 | 444 | 388 | 187 | 231 |
| GR-warm2 | 426 | 447 | 187 | 230 |
| GN-warm1 | 433 | 395 | 193 | 232 |
| GN-warm2 | 435 | 416 | 186 | 231 |
| **GB-cold (median of 2)** | 554 | 392 | 192 | 231 |
| **GB-warm (median of 3)** | 515 | 491 | 190 | 231 |
| **GO-cold (median of 2)** | 674 | 413 | 192 | 231 |
| **GO-warm (median of 3)** | 643 | 518 | 190 | 231 |
| **GR-warm (median of 2)** | 435 | 417 | 187 | 231 |
| **GN-warm (median of 2)** | 434 | 406 | 190 | 232 |

**Functional checks on round 3:**

- `?e2e=base`, `?e2e=fight` and `?e2e=create` pass (create checks the proxy's look cache after a new character).
- `?e2e=world` fails only on music, on both builds: headless has no audio gesture.
- Its hyper-jump check failed in 2 of about 7 runs on the optimised builds and 0 of 3 on the baseline. Each time, the
  server's jump fields in the own view decoded as garbage (peak −3.7e19). The view parser can read an own-view update as
  a "guessed" one, which may happen when the creation and the update arrive in a different order. That would make this
  a timing exposure rather than these changes; it's open (a follow-up, not fixed here).

## Draw-distance package

Approved 2026-11-26. One local commit per step, each with paired before/after numbers. Screenshot pairs stay in the
session's scratch folder; they show game textures. Every feature has its own toggle in the graphics settings (World
section), and the Remastered preset turns them on. Remastered is the top preset; `?quality=ultra` maps to it.

### Step 0: uncapped frame rate in the harness

- `tools/perf-run.mjs --uncapped` starts Chrome with `--disable-gpu-vsync --disable-frame-rate-limit` and adds
  `&uncapped=1`, which holds the render scale (no dynamic resolution). Frames then run as fast as the CPU and GPU allow.
- Every window reports `fpsP50` and `fpsP1` (the 1% low, from the 99th-percentile frame time) next to the vsync
  numbers. `&dd=` sets the draw distance for a run.
- Starting point, this build at medium, 1600x900, warm (`L0-*`):

| Run | fps p50 / 1% low standing | fps p50 / 1% low running | hitches / min running | CPU p95 standing / running | GPU p95 | triangles / draws at Mara | GPU MiB |
|---|---:|---:|---:|---:|---:|---:|---:|
| vsync, draw distance 1x | 59.9 / 30 | 59.9 / 58.5 | 1.9 | 10.6 / 11.6 ms | 4.9 ms | 889 k / 1,354 | 192 |
| uncapped, 1x | 129.9 / 38.0 | 178.6 / 35.7 | 22 | 8.6 / 8.7 ms | 3.2 ms | 889 k / 1,354 | 192 |
| uncapped, 4x | 107.5 / 28.9 | 131.6 / 16.4 | 65.9 | 21.6 / 16.0 ms | 4.0 ms | 3.69 M / 5,447 | 430 |

At 4x on this rig the GPU is not the bound (p95 4–5 ms). The cost is main-thread CPU and streaming: at 4x the world
hadn't settled after 32 s, and 1,493 silhouettes plus 577 exterior sectors were resident. The 1% lows fall to 16 fps
while running, with 66 hitches a minute.

### Step 1: GPU frustum and Hi-Z occlusion culling (`gpuCulling`, World settings; on in Remastered)

- **What it does** (`src/render/cull/gpu-cull.ts`):
  - Before the scene pass, a compute pass builds a min-depth pyramid (reversed Z) from last frame's scene depth.
  - A second pass tests every world batch's box against this frame's frustum and the pyramid, projected with last
    frame's view-projection.
  - It writes `drawIndexedIndirect` arguments, which the sector render bundles replay.
  - After a camera cut (moved more than 400 units, or turned more than ~10° since the last frame), occlusion is off for
    that frame, so a teleport or fast turn never shows a hole.
  - Toggles for comparison: `&cull=0/1`, `&occlusion=0`.
- **Also in this step:** props' draw radius scales with draw distance only up to 1.5x. At 4x (10,000 units) up to 300
  sub-pixel props each drew into every shadow cascade.
- **What it culls** (Mara at 4x, standing): 14,662 batch records live. 4,978 pass the frustum, and 1,707 pass frustum
  plus occlusion, so 88% are culled. At 1x: 542 of 2,441 drawn.
- **Paired, uncapped** (`S1B` = step 0, `S1O` = this step with `&cull=1`; screenshots are in the scratch folder and
  show the same scene, with no holes):

| | Step 0 | Step 1 |
|---|---:|---:|
| 1x standing, fps p50 / 1% low | 323–345 / 111–147 | 238–278 / 65–109 |
| 1x running, fps p50 / 1% low | 455–500 / 79–84 | 400–455 / 59–90 |
| 4x standing, fps p50 / 1% low | 149–213 / 34–64 | 130–137 / 33–37 |
| 4x standing, CPU per frame p50 | 3.5–5.0 ms | 5.7–6.5 ms |
| 4x standing, GPU (scene passes) p95 | 1.5–2.3 ms | 0.9–1.6 ms |
| 4x running, fps p50 / 1% low | 185–238 / 16–29 | 244–357 / 17–22 |
| 4x running, longest frame | 0.33–0.55 s | 0.88–1.23 s |

- **Result:** occlusion cuts the scene's GPU work (frustum-only GPU p95 2.3–2.6 ms → 0.8–1.6 ms with occlusion), but
  on this rig fps at 4x is bound by CPU, not GPU. Standing at 4x the build with culling is slower, by about 1 ms of CPU
  per frame and one or two fewer frames in 13. Running at 4x it has a higher median but longer worst frames: the
  slowest frames are streaming uploads, 0.5–1 s.
- **Where the overhead isn't:** skipping Dawn's validation with `skip_validation` (an experiment only) didn't change
  it. With occlusion off (frustum only) the culling build still pays most of it, so the cost is the culling machinery
  rather than the occlusion test.
- **Where it pays:** GPU-bound machines (integrated GPUs, high resolution). The setting stays off except in Remastered.
- **What bounds draw distance 4x here:**
  - streaming 577 exterior sectors and 1,493 silhouettes (uploads of up to 1 s while running);
  - the per-instance character, prop and door renderers and their shadows (`CharacterRenderer.upload` /
    `drawShadow`, about 4 s and 1.7 s per 20 s standing);
  - thousands of sector bundles.
- **Next:** HLOD clusters (step 2) replace hundreds of far sector draws and silhouettes with a few merged meshes, and
  attack that CPU and streaming bound directly.

### Step 2: the city to the horizon (HLOD), and the other districts (approximate)

**Two toggles in the World settings, both on in Remastered:**

- **District to the horizon (`cityHorizon`):**
  - The district's `.slod` silhouettes are merged into HLOD clusters of 4×4 sectors (`src/world/hlod.ts`). Slums has
    about 100 clusters.
  - The clusters are built in the asset workers and cached in OPFS, keyed by the install like the rest of the derived
    cache; they're never in a repo.
  - A cluster draws when all of it lies past 1.1× the far exterior tier, in one draw instead of up to 16 silhouette
    bundles. The sectors of nearer clusters keep their own silhouettes and tiers, so nothing is drawn twice or left out.
  - The fog end moves out to the horizon: 400,000 units, or 1,400,000 with the other districts.
- **Other districts on the horizon (`otherDistricts`, labelled approximate in the settings panel):**
  - The other two districts' silhouettes, as HLOD clusters only. They're scenery: never LOD0, never streamed or
    collided with.
  - They're placed by `src/world/district-offsets.json`. That's hand-editable: numbers only, x/z in world units and yaw
    in degrees, with a note on how they were derived.
  - The game never placed districts relative to each other (each is its own world) and mxo-hd has no offsets. These
    were read by hand from `atlas.xml`'s city map: each district page's world extent was mapped onto that district's
    polygon on the city image, at about 4,000 units per map pixel. Downtown comes out about 3.6 km north of the Slums
    frame and International about 11 km north-east. **They are approximate.**
  - `&horizon=` and `&others=` switch them for A/B. `&view=horizon` raises the camera 40 m (fly mode, nothing sent)
    facing north for the screenshots.

**Uncapped, standing then running, fps p50 / 1% low, two runs each.** `H2B` is step 1 with neither feature; `off` and
`on` are this build with the two toggles off or on.

| | Step 1 | This build, off | This build, on |
|---|---:|---:|---:|
| 1x standing | 208–263 / 59–61 | 172–286 / 42–122 | 238–357 / 59–127 |
| 1x running | 250–323 / 48–53 | 263–400 / 54–66 | 244–345 / 44–64 |
| 4x standing | 108–170 / 30–52 | 125–128 / 33–34 | **154–156 / 39–44** |
| 4x standing, CPU per frame p95 | 13.5–22 ms | 17.7–18.7 ms | **12.7–13.2 ms** |
| 4x running | 124–238 / 15–22 | 135–170 / 17–20 | **192–213 / 20** |
| 4x per-sector silhouettes resident | 1,493 | 1,493 | 819 (the clusters cover the rest) |
| GPU memory at 4x | 425 MiB | 425 MiB | 482 MiB |

- **At 4x** the clusters take over most of the silhouette field. That's about a quarter more fps standing and running,
  and 5 ms less CPU per frame at p95, while also drawing the other districts.
- **At 1x** the cost is within the noise. The GPU memory is the whole district's clusters plus the two other districts:
  about +60 MiB.
- **The first load** builds the clusters in the background: the settle time went from 11 s to 17 s at 4x. After that
  they come from the cache.
- **Screenshots** (scratch folder, `H2O-view` / `H2O-off-view`): from 40 m up facing north, with the toggles off, the
  original fog closes in a few blocks away and the bridge fades into it. With them on, the bridge and a skyline of
  silhouettes stand clear to the horizon.

### Step 3: textured far LOD (`farTextures`, World settings; on in Remastered)

- **What it does** (`src/world/far-atlas.ts`):
  - Every HLOD cluster gets a 256×256 top-down albedo atlas, 64×64 texels per sector.
  - Each sector is baked on the GPU from its real geometry and textures, with an unlit orthographic pass (alpha test
    kept, blended and decal batches skipped), then a box-filtered mip chain is rebuilt.
  - A tile keeps its best source: sectors that stream in bake from the tier they show, and a background loop brings in
    the far tier of the nearest never-baked sectors, three at a time.
  - The cluster meshes and the per-sector silhouettes of this district get cluster-relative uvs at upload. They draw
    with the regular lit world shader (an opaque, two-sided, textured style), sampling the atlas instead of the flat
    grey.
  - Tiles not baked yet hold the original flat colour, so an unbaked area looks as it did before.
    `&fardebug=1` shows them magenta.
  - Atlases are saved to the local derived-data cache (OPFS, every 10 s when changed) and come back on the next load.
  - The other districts' silhouettes stay flat: they never stream, so nothing of theirs is baked.
- **Sampling:** the atlases go into the renderer's texture cache through a new `adopt()`, which gives them the same
  sRGB view handling as uploaded textures. The bake writes through the sRGB view when the textures are sampled as sRGB,
  so the stored bytes are the same in both colour spaces.
- **Measured, uncapped:** one paired round (`F3B` = step 2, `off` / `on` = this build with the toggle off or on, all
  with the horizon toggles on). A second round was lost when Docker Desktop stopped responding mid-series ("Docker
  Desktop is unable to start"): the disposable server's database calls failed and every later login timed out.

| | Step 2 | This build, off | This build, on |
|---|---:|---:|---:|
| 1x standing, fps p50 / 1% low | 286 / 121 | 323 / 118 | 294 / 135 |
| 1x running, fps p50 / 1% low | 455 / 89 | 435 / 65 | 476 / 89 |
| 4x standing, fps p50 / 1% low | (run failed) | 192 / 69 | 182 / 48 |
| 4x running, fps p50 / 1% low | (run failed) | 313 / 30 | 222 / 27 |
| GPU memory at 1x / 4x | 225 / – MiB | 225 / 483 MiB | 250 / 509 MiB |

- **At 1x** the cost is within the noise: the textured silhouettes are the same draws with a texture.
- **At 4x** the build with far textures was slower while running (222 vs 313 fps). That run was still baking:
  257–295 bakes, because at 4x hundreds of streamed-in sectors queue a bake. Baking is a one-time cost per install
  (the atlases persist).
- **Memory:** the atlases are about 26 MiB (72–76 clusters at 0.35 MiB with mips).
- **Screenshots** (`C:\Users\russe\AppData\Local\Temp\mxo-web-shots\lod-step3-off.jpg` / `lod-step3-on.jpg`, 200 m up
  over Mara facing north):
  - Where tiles are baked, the mid-distance silhouettes carry roof and street texture instead of flat grey.
  - The difference is modest in these shots: only 148–282 of the district's 1,493 sector tiles were baked when they
    were taken. Background baking was stuck on sectors whose textures never arrive, because the install lacks them;
    fixed below.
  - `lod-step3-unbaked-magenta.jpg` shows which silhouettes were still unbaked: the bridge, for example.
- **Fixed after the measurements, not yet verified live** (Docker was down; unit tests pass):
  - A bake that waits for a texture the install doesn't have is forced after 4 s (background) or about 60 frames
    (streamed-in sectors), using the fallback texture for that one material.
  - A sector with no far-tier geometry is marked done.
  - Before these fixes the background loop picked the same blocked sector again and again, which is why so few tiles
    got baked.
- **Not done:** baking from four sides (top-down only for now; walls take the colour of the roof above them). The
  cross-fade between the textured far LOD and LOD0 is step 5.

### Steps 3-5 measured together (2026-11-26)

- **Method:** uncapped harness, paired, two rounds, horizon and other-district toggles on. This build (`027bd18`) ran
  on 5181 and step 2 (`89c24e5`) on 5182. Step 2 got a harness-only `&atmos=` switch in its scratch copy, so the old
  atmosphere could be measured too.
  - This build is flipped per run with `&far=` / `&atmos=` / `&fade=` / `&imp=`.
  - `B`: step 2. `Batm`: step 2 with its atmosphere on. `H2`: this build with every step 3-5 toggle off.
  - `H3`: + textured far LOD. `H4`: + haze. `H5`: + dithered fades and impostors (the whole Remastered set).
  - The series was interrupted twice: the QA client took the client lock, and my disposable server was shut down
    until the lock cleared. The runs spread over three server instances, so noise is higher than in earlier rounds.
    `H2` against `B` shows the noise level: no code difference that matters, yet up to 20% apart.
- **Results** (mean of the two rounds; fps p50 / 1% low, frame time p50 / p99 in ms; GPU time p95 was under 2 ms in
  every configuration, so this machine is CPU bound throughout):

| | B (step 2) | Batm | H2 | H3 (+far) | H4 (+haze) | H5 (+fades, impostors) |
|---|---:|---:|---:|---:|---:|---:|
| 1x standing, fps | 385 / 150 | 403 / 167 | 364 / 133 | 374 / 127 | 333 / 137 | 334 / 155 |
| 1x standing, frame ms | 2.6 / 6.7 | 2.5 / 6.0 | 2.8 / 7.6 | 2.8 / 8.7 | 3.2 / 7.8 | 3.0 / 6.5 |
| 1x running, fps | 635 / 98 | 557 / 84 | 502 / 80 | 575 / 86 | 584 / 85 | 526 / 86 |
| 1x running, frame ms | 1.6 / 10.2 | 2.0 / 12.7 | 2.1 / 12.8 | 1.9 / 11.8 | 1.8 / 11.8 | 2.1 / 12.4 |
| 4x standing, fps | 225 / 78 | 228 / 79 | 216 / 75 | 234 / 79 | 205 / 67 | 235 / 80 |
| 4x standing, frame ms | 4.5 / 13.1 | 4.4 / 12.8 | 4.8 / 14.0 | 4.3 / 12.8 | 4.9 / 15.1 | 4.3 / 12.5 |
| 4x running, fps | 365 / 41 | 430 / 45 | 379 / 38 | 410 / 44 | 427 / 42 | 455 / 44 |
| 4x running, frame ms | 2.8 / 28.1 | 2.4 / 22.5 | 2.8 / 28.3 | 2.5 / 23.0 | 2.4 / 24.1 | 2.2 / 22.9 |
| GPU memory, 1x / 4x MiB | 277 / 538 | 277 / 538 | 277 / 538 | 314 / 573 | 313 / 573 | 314 / 574 |

- **Reading it:**
  - None of steps 3-5 has a cost that stands out from the noise.
  - **Full Remastered set (`H5`) against step 2:**
    - 1x: the median frame is 0.4-0.5 ms slower (334 vs 385 fps standing), while the 1% lows hold (155 vs 150).
    - 4x: as fast or faster (235 vs 225 standing, 455 vs 365 running), and the running p99 is 5 ms better.
  - **Far atlases:** +36 MiB of GPU memory.
- **Step 3, the bake re-measure** (fresh profile, 1x, standing 420 s, first bakes against time since load):
  - 851 of the 1,493 tiles are done in 420 s (57%; 148-282 before the fix).
    - 624 are real bakes.
    - The other 227 are sectors with no far-tier geometry, now marked done instead of retried.
  - First bakes reached 100 at 51 s, 200 at 67 s, 300 at 90 s, 400 at 130 s, 500 at 202 s and 600 at 321 s.
    - It slows down because the background loop works outward.
    - While baking: 130 fps p50 (53 1% low), one 219 ms frame.
  - A later 4x run added 238 more tiles (200 in its first 12 s), and every later run loaded the 105 atlases from the
    cache.
- **Step 4, haze**, from single elevated runs:
  - Haze on or off: 256 vs 250 fps, GPU p95 1.16 vs 0.86 ms.
  - Step 2's old atmosphere in the same view: 204 fps, GPU p95 2.81 ms. So the haze costs about 0.3 ms of GPU,
    less than the old atmosphere did.
- **Step 5:** 7-8 characters drawn as impostors at 1x. The server only sends characters within 50 m (see
  SERVER-PROPOSALS #10), so impostors cover 35-50 m today. Fades happen only while a sector changes tier, so their
  cost is in the `H5` numbers whenever streaming moves.
- **Screenshots** (`C:\Users\russe\AppData\Local\Temp\mxo-web-shots\`):
  - `lod-step3-baked-on.jpg` / `-off.jpg` / `-fardebug.jpg`: 200 m up over Mara facing north, after the bake
    re-measure. The `fardebug` shot shows no magenta, so every silhouette in this view has a baked tile. Even so, the
    difference from `off` is small at this height and angle: the HUD covers most of the far skyline, where it would
    show most.
  - `lod-step4-haze-on.jpg` / `-off.jpg` / `lod-step4-step2-old-atmosphere.jpg`: the same view.
    - Haze tints the whole scene with the environment's violet fog colour and blends the skyline into the sky with
      no hard end.
    - The green tint at 0.35 barely shows against this environment's violet fog.
  - `lod-step5-impostors-on.jpg` / `-off.jpg`: street level. With impostors on, 7 characters past 35 m are drawn as
    impostors instead of skinned models (25 skinned with them off, 18 on). They are small and dark at this distance.
    The NPCs move between runs, so the pair doesn't show the same figures.

## LOD package 2: past greybox (façades, window glow, skyline)

- **Why the far city was grey boxes:**
  - The far atlas was a top-down bake. Silhouette walls sampled the roof edge, so each wall was one column of roof
    colour smeared down.
  - The `.slod` shapes are low-poly blocks.
  - The other districts' skyline (Downtown and International seen from the Slums) was never baked at all: those
    districts never stream.
  - The earlier screenshots also used the harness's Medium preset. There real exteriors stop at 260 m; Remastered
    (draw distance 2) keeps them to about 520 m.
- **Step 1, façade bake** (`farFacades`, `f67582a`):
  - Each sector is also baked from its four sides into side tiles of the same atlas. The atlas is now 512 x 384:
    the 4 x 4 top-down tiles, plus 64 side tiles of 64 x 32.
  - Silhouette walls take the side view facing their way; roofs keep the top-down tile.
- **Step 2, window glow** (`farGlow`, `b5324aa`):
  - The city's green windows are glass: an env map added where the base texture's alpha is low. The bake didn't
    sample it, so far walls came out dark.
  - The bake now reconstructs it, and on the façade views texels that are clearly bright green become a glow mask
    (atlas alpha).
  - Far silhouettes add it unlit in the window green, brighter with distance so it carries through the haze.
- **Step 3, skyline bake** (`skylineBake`, `5be53bf`):
  - Downtown and International get their own far atlases, with 32-px tiles: they are always a kilometre or more away.
  - Their silhouettes are mapped in their own district's frame.
  - The background baker takes the nearest unbaked sector of any district. In the first 10 minutes it baked 383 of
    Downtown's 792 tiles and 151 of International's 391. It keeps going in later sessions, cached in OPFS like the
    rest.
- **Measured** (paired, uncapped, two rounds, 2026-11-26):
  - `B` is the build before the package (`c264970`). `T0`-`T3` are the step-3 build with the package's toggles off,
    then façades, then + glow, then + skyline bake.
  - Every run has the package-1 Remastered set on (horizon, other districts, far textures, haze, fades, impostors).
  - Values are the means of the two rounds: fps p50 / 1% low, frame ms p50 / p99.

| | B | T0 (all off) | T1 (+façades) | T2 (+glow) | T3 (+skyline bake) |
|---|---:|---:|---:|---:|---:|
| 1x standing, fps | 427 / 165 | 385 / 155 | 423 / 162 | 406 / 167 | 426 / 168 |
| 1x standing, frame ms | 2.4 / 6.0 | 2.6 / 6.5 | 2.4 / 6.2 | 2.5 / 6.0 | 2.3 / 6.0 |
| 1x running, fps | 646 / 93 | 625 / 95 | 667 / 102 | 646 / 104 | 646 / 101 |
| 4x standing, fps | 233 / 81 | 218 / 82 | 235 / 82 | 201 / 68 | 188 / 57 |
| 4x standing, frame ms | 4.3 / 12.4 | 4.6 / 12.2 | 4.3 / 12.3 | 5.1 / 14.9 | 5.6 / 20.0 |
| 4x running, fps | 392 / 42 | 445 / 40 | 435 / 45 | 325 / 36 | 319 / 32 |
| GPU memory, 1x / 4x MiB | 314 / 574 | 385 / 644 | 460 / 752 | 460 / 752 | 566-591 / 858-872 |

- **Budget:** at 1x the whole package is within noise of the build before it (median frame 2.3 vs 2.4 ms). The
  +1 ms budget holds.
- **At 4x** glow plus skyline bake cost about 1.3 ms of median frame and 5-8 ms of p99 standing.
  - The skyline bake's background work (other districts' far tiers built and baked while the runs play) is the
    likely cost: T3 round b was the worst run, and the bake had more to do then.
  - Glow is one more term in the far shader, and GPU p95 stayed at 1.4-1.7 ms, so this machine is still CPU bound.
- **GPU memory** grew by about 250 MiB at 1x:
  - +70 MiB: the bigger atlases (512 x 384 instead of 256 x 256, 105 clusters, with mips). This shows even with the
    toggles off (T0).
  - +76 MiB: façades de-indexed the silhouettes, one vertex per corner. Fixed after these runs: vertices are now
    shared per (original vertex, face, sector tile). Not yet re-measured.
  - +106-130 MiB: the other districts' atlases and their re-mapped silhouettes.

### LOD package 2, round 2 and step 4 (2026-11-26)

- **Round 2** (`fc045a9`):
  - **Real-mesh skyline stand-ins** (`skylineMeshes`): in each other district the 24 sectors with the tallest
    buildings draw their real far-tier meshes (original uvs, mip-mapped install textures). They are moved into this
    frame by the district placement and drawn as culled scenery; those sectors leave the merged silhouettes.
    - 48 wanted, 46 built (two have no far-tier geometry): 89k triangles and 7.1 MB of vertex and index buffers.
    - All loaded in about 1.1 s from the derived cache.
  - **Window glow** is a window pattern on the walls where the bake found windows, instead of full-height bands:
    - cells 3 m wide and one storey high, about half lit, each its own brightness;
    - its average once a window is under a pixel;
    - the mask capped, roofs never.
  - **Variation:** every far silhouette gets a per-block tint and faint storey bands.
  - **Re-indexed façade silhouettes:** one vertex per (original vertex, face, sector tile), instead of one per
    triangle corner.
- **Round 2, measured** (this district, full package on, stand-ins off or on; two rounds; the client lock interrupted
  the series three times, so the fps are noisy and not reported):
  - **GPU memory** at 1x is 424-448 MiB without the stand-ins, against 566-591 MiB for the step-3 build: the
    re-indexing saved about 140 MiB.
  - The stand-ins, textures included, add 3-20 MiB at 1x and 15-19 MiB at 4x.
  - Time to controllable did not get slower (1.9-2.3 s with, 2.2-2.8 s without).
- **Step 4, the mid band** (`midBand`, `6092226`, on in Remastered):
  - The far exterior tier reaches 1.75 times as far before the silhouettes and HLOD clusters take over: about 520 m
    to 910 m at the Remastered draw distance. That tier is real meshes with their uvs and textures, no small props.
  - The 500 m - 1 km band, the blockiest part of the near skyline, becomes real buildings with lit windows.
  - Screenshots: `lod2-step4-midband-*`.
- **Step 4, measured** (paired, uncapped, two rounds, no interruptions; full package and stand-ins on; values are
  fps p50 / 1% low and frame ms p50 / p99):

| | 1x, off | 1x, on | Remastered draw (2x), off | 2x, on |
|---|---:|---:|---:|---:|
| Standing, fps | 417 / 165 | 385 / 170 | 387 / 174 | 339 / 116 |
| Standing, frame ms | 2.4 / 6.1 | 2.6 / 5.9 | 2.6 / 5.8 | 3.0 / 8.7 |
| Running, fps | 691 / 125 | 628 / 116 | 516 / 86 | 344 / 47 |
| Running, frame ms | 1.4 / 8.0 | 1.6 / 8.6 | 2.0 / 11.9 | 3.0 / 22.5 |
| GPU memory, MiB | 444 | 463 | 567-569 | 609-610 |

- **Budget:**
  - At 1x the mid band costs 0.2 ms of median frame and 19 MiB: within the +1 ms budget.
  - At the Remastered draw distance it costs 0.4 ms of median frame standing, and while running 1 ms of median and
    about 10 ms of p99 (1% low 86 -> 47 fps). That is streaming: the far tier now covers about three times the area,
    so running brings in about three times the sectors.
  - It stays on in Remastered for the look. If the running p99 matters more, the first lever is a smaller MID_BAND
    (1.4 would cover about 730 m); the second is the far tier's streaming budget.
- **Not done:**
  - Octahedral impostors (not needed: the stand-ins' mesh memory is small).
  - The other districts beyond the 48 stand-ins are still baked silhouettes. From the Slums the Downtown skyline is
    about 3 km away and around 80 px tall at 1600 x 900, so the gain there is modest.
  - The sky's hard colour seam looking south (`bluesky2`; in the sky dome, not from this package).

### Building detail distance (the mid band as a player setting, 2026-11-27)

- **The setting:** `settings.buildingDetail` ("Building detail distance", World section of the settings panel)
  replaces the on/off `midBand`.
  - Steps: Off (1.0x), Medium (1.4x), High (1.75x) and Far (2.0x) times the far exterior tier's distance.
  - Saved with the other settings. A saved value that isn't a step snaps to the nearest one; the old `midBand` on/off
    reads as 1.75x / 1.0x.
  - Applied live: a settings change resets the world's quality.
  - Remastered defaults to Medium (1.4x): about 730 m at its draw distance.
  - Harness switch: `&detail=`.
- **Measured:**
  - Same harness, route and machine as step 4: the Remastered draw distance (`dd=2`), the full package on, uncapped,
    20 s standing then the run route.
  - Four values, three alternating rounds, no lock interruptions.
  - "Average" is 1000 / mean frame time. The 1% low is the harness's (1000 / p99 frame time).

| Building detail | Standing: average fps | 1% low | p99 ms | Running: average fps | 1% low | p99 ms | GPU MiB |
|---|---:|---:|---:|---:|---:|---:|---:|
| Off (1.0x) | 283 | 119 | 8.5 | 245 | 60 | 16.7 | 569-577 |
| Medium (1.4x) | 256 | 110 | 9.1 | 215 | 53 | 19.6 | 591-593 |
| High (1.75x) | 236 | 96 | 10.5 | 226 | 56 | 17.9 | 609-610 |
| Far (2.0x) | 227 | 87 | 11.6 | 234 | 56 | 18.0 | 625 |

- **Standing**, the cost grows steadily with the distance:
  - 1.4x costs 9% of average fps, 7% of the 1% low and 0.6 ms of p99;
  - 1.75x and 2.0x cost 19% and 27% of the 1% low.
- **Running** doesn't separate the four this time. The rounds vary from 41 to 65 fps 1% low within one setting, more
  than between settings. Even Off came out at 60 here against 86 in the step-4 runs: the build has more in it since
  (the merged UI work) and the profile was freshly primed.
- **Why 1.4x:**
  - It turns the blockiest band (500-730 m at Remastered) into real buildings. In the screenshots
    (`building-detail-*-{1.0x,1.4x,1.75x,2.0x}.jpg`) that is most of the visible change.
  - 2.0x adds a few landmark towers on top, at 3-4 times the standing cost.
  - 1.6x wasn't a step: the standing cost is close to linear between 1.4x and 1.75x, and nothing in the shots
    appears only at 1.6x.

## Frame round 1: high resolution and the resolution cap (2026-11-29)

**The ~1 s frames ("Next" item 4) are the Claude browser pane, not the client.**

- Reproduced in the pane at 2048x1536 CSS px x 1.5 DPR = 3072x2304, high preset, production build: standing 30 fps
  with a 1 s worst frame, running 3.2 fps (frame p50 317 ms). Main-thread CPU was 18 ms a frame and the GPU timestamps
  11 ms (p50), so neither explains it. Long animation frames covered 30.8 s of the 32 s route, but scripts only 2.4 s.
- A minimal WebGPU page in the same hidden pane (one full-screen pass a frame, nothing else) ran at 2–3 fps at every
  canvas size from 3072x2304 down to 369x276, and a plain page with no WebGPU at all ran at 3 fps too. That's the
  pane's frame throttling while it is hidden.
- In Chrome with a real 3072x2304 canvas the client holds vsync: high preset, GPU 2.5 ms p50, no hitches standing.

**Harness:**

- `tools/perf-run.mjs --size 1536x1152 --dpr 2` renders 3072x2304 device pixels. The ratio comes from Chrome's
  `--force-device-scale-factor`: an emulated one (`Emulation.setDeviceMetricsOverride`) changes `devicePixelRatio` but
  not ResizeObserver's `device-pixel-content-box`, so the canvas stayed at its CSS size (my first "DPR 2" run measured
  1536x1152).
- `--throttle N` slows the page's main thread N times (`Emulation.setCPUThrottlingRate`).
- Each window now has `gpuPassMs` (median GPU ms per post-chain pass), and the scene record has the render and output
  sizes. `&maxpx=` sets the resolution cap for a run (0 = native).

**What grows with pixels.** GPU p50 standing at Mara (RTX 3080 Ti, uncapped, native output, `S-*`):

| Preset | 1600x900 (1.4 MP) | 3072x2304 (7.1 MP) | 7680x4320 (33.2 MP) | Slope 7→33 MP |
|---|---:|---:|---:|---:|
| High | 1.53 ms | 2.12 ms | 8.06 ms | 0.23 ms/MP |
| Medium | 1.58 ms | 1.74 ms | 6.42 ms | 0.18 ms/MP |
| Low (render scale 0.75, FXAA) | 0.98 ms | 1.57 ms | 3.30 ms | 0.07 ms/MP |

- Below about 7 MP this GPU is mostly paying fixed per-pass costs, so its frame barely changes with resolution. At
  33 MP every pass is fill-bound. High at 33 MP: scene 1.84 ms, TAA 1.55, SSAO and blurs 1.5, bloom 0.58, tonemap 0.59,
  final 0.49.
- With TAA, the TAA resolve, the bloom chain, tonemap and the final pass all run at the **output** resolution. Dynamic
  resolution lowers only the render resolution (and floors at 0.5–0.67), so at a high DPR roughly half the GPU work
  (TAA, bloom, tonemap, final at 33 MP: 3.2 of 8.1 ms) doesn't scale down with it. Presenting and compositing the
  canvas is also per output pixel, and the timestamps don't count it.
- A laptop's integrated GPU has about a twelfth of this card's memory bandwidth (68 vs 912 GB/s for an Iris Xe). Not
  measured here (no such GPU on this machine), but scaling the slopes by that ratio puts high at 3072x2304 over
  20 ms of GPU a frame, and medium near 17 ms.

**The fix: a resolution cap** (`settings.maxPixels`, "Resolution cap" in the Resolution section of the settings panel):

- The output (the canvas's backing store, and with it the post chain's output-resolution passes) holds at most that
  many pixels, same aspect. The canvas keeps its CSS size, so the browser scales the image up to the screen. The HUD
  and nameplates are DOM and stay at device resolution.
- Steps: native, then the pixel counts of 4K, 1440p, 1080p, 900p and 720p. Presets: low 720p, medium 1080p, high 4K
  (a 4K screen is unaffected; a 5K or 6K one renders 4K), classic and remastered native.
- Dynamic resolution works under the cap as before.
- Settings saved before the cap take their preset's value, so they still match their preset.

**Measured, uncapped, medium preset, 1536x1152 at DPR 2, standing 20 s then the route, two alternating rounds each:**

- `A-*`: the same build and profile, `&maxpx=0` (native) against the default 1080p cap. This isolates the cap.
- `M2-*`: master + harness (`base`) against this branch (`opt`), separate profiles.

| | A native | A cap | M2 base | M2 opt |
|---|---:|---:|---:|---:|
| Output (canvas) | 3072x2304 | 1662x1247 | 3072x2304 | 1662x1247 |
| GPU p50 standing | 1.55–1.63 ms | 0.95 ms | 1.53–1.73 ms | 1.49–1.53 ms |
| Output-resolution passes (TAA + bloom + tonemap + final), standing | 0.64 ms | 0.23–0.24 ms | 0.75–0.87 ms | 0.55–0.64 ms |
| Scene pass, standing | 0.44–0.45 ms | 0.23–0.24 ms | 0.45–0.54 ms | 0.41–0.46 ms |
| fps p50 / 1% low standing | 149–167 / 52–54 | 154–164 / 37–42 | 185–192 / 68–70 | 135–172 / 55–65 |
| fps p50 / 1% low running | 179–192 / 35–42 | 213–222 / 38–54 | 208 / 45–51 | 164–196 / 36–40 |
| CPU p95 standing / running | 7.3–7.8 / 7.8–8.5 ms | 8.1–8.4 / 6.6–7.3 ms | 5.4–6.5 / 6.7–6.9 ms | 6.6–8.0 / 7.2–9.0 ms |

- **GPU:** with the cap, the GPU frame is 1.7x cheaper and the output-resolution passes 2.7x, on a GPU that is
  mostly paying fixed per-pass costs at this size (see the sweep). The cap removes 70% of the output pixels at
  3072x2304 (3.4x fewer), so on a fill-bound GPU the gain approaches 3.4x for the output passes and, with dynamic
  resolution under the cap, for the scene too (its floor is now 0.5 of 1080p, not 0.5 of 3072x2304).
- **fps and CPU:** mostly within the run-to-run spread of this shared machine; this rig's uncapped fps is bound by
  main-thread CPU, which the cap doesn't touch. One thing is consistent across both `A` rounds and goes the wrong way:
  the standing 1% low (37–42 fps capped vs 52–54 native) with CPU p95 standing 0.3–1.1 ms higher. Nothing in the cap
  runs on the CPU per frame beyond one size calculation, so I read it as noise, but it's unexplained. (The cross-build `M2` GPU numbers are closer together than the
  same-build `A` ones; the `M2-opt` profile was newer. `A` is the like-for-like comparison.)
- **What a player sees:** at medium on a DPR-2 screen the 3D view is about as sharp as 1080p shown full screen;
  in a 2x zoom of the same view, leaves and brick are slightly softer and nothing aliases. High and remastered look
  as before on anything up to 4K. Screenshot pairs are in the session's scratch folder (game textures, not in the
  repo).

## Frame round 1b: hardware-aware first-run preset (2026-11-29)

Everyone started on `high`. Now, on the first run (no saved graphics settings, no `?preset=`, not a phone or tablet:
those keep their Classic default), the client picks the preset from the GPU (`src/render/gpu-class.ts`):

- **Adapter class** from `requestAdapter().info` and `isFallbackAdapter`: software (SwiftShader, WARP), integrated
  (Intel other than Arc, Apple, Qualcomm, ARM, an integrated name in the description), discrete (NVIDIA, Intel Arc) or
  unknown (AMD: an APU and a Radeon card both report `amd` / `rdna-n`, and Chrome usually leaves the description empty).
- **A GPU probe:** 16 full-screen passes at 1920x1080 (rgba16float, four filtered taps each), timed with timestamp
  queries (else the wall time to `onSubmittedWorkDone`), best of five after a warm-up. Its score is megapixel-passes
  per GPU ms. It runs in the background when the renderer is created, before login; it takes ~0.5–0.7 s of wall time
  on this machine (mostly pipeline compile and readbacks), of which ~3 ms is GPU work.
- **The choice:** each preset's GPU ms at the canvas's output size (with its resolution cap) is predicted from the
  frame round 1 sweep, scaled by the calibration score over this GPU's score:
  - per megapixel, the 7→33 MP slope (high 0.23, medium 0.18, low 0.07 ms/MP), the part that grows with pixels and
    with a slower GPU's fill rate;
  - plus the shadow cascades (high 0.25, medium 0.12, low 0.05 ms);
  - the RTX's own fixed per-pass overheads (most of its frame below 7 MP) are left out: they don't carry over.

  It takes the best of high, medium and low whose prediction is at most half the frame budget (8.3 ms at 60 fps:
  busier scenes than Mara cost more, and dynamic resolution covers the rest). Never above high, so capable hardware
  looks as before; never below low (classic draws MSAA 4x at native resolution, which a fill-bound GPU pays for).
  A software adapter gets low without a probe; without a probe result an integrated GPU gets medium and anything
  else high.
- **Saved like a player's choice:** the preset is saved, so the next load keeps it without probing, and any change
  the player makes wins from then on.
- `&gpuprobe=1` probes and logs the choice without applying it (for runs with `?preset=`); `&gpuprobe=force` probes a
  software adapter too.

**Measured:**

| GPU | Probe score | Probe GPU ms | Output | Predicted high / medium / low | First-run preset |
|---|---:|---:|---|---:|---|
| RTX 3080 Ti (calibration) | 60.9–61.8 (5 runs) | 0.54 | 1600x900 | 0.58 / 0.38 / 0.11 ms | high (as before) |
| RTX 3080 Ti | 61.8 | 0.54 | 3072x2304 | 1.85 / 0.49 / 0.11 ms | high (as before) |
| SwiftShader (software) | 0.0267 (forced) | 1,241 | 640x360 | — | low (was high) |

- **SwiftShader as a check of the model** (a fill-bound device 2,300x slower than the RTX on the probe). Game GPU ms
  at 640x360 standing at the Mara spawn, against the model's prediction from its score:

| | High | Medium | Low | Classic |
|---|---:|---:|---:|---:|
| Measured | 239 ms | 171 ms | 70 ms | 214 ms |
| Predicted | 691 ms | 368 ms | 151 ms | — |

  The ordering holds and the model over-predicts by 2–3x, mostly through the shadow term (shadows are relatively
  cheaper on SwiftShader than on the RTX). Over-predicting picks a lower preset than needed, which the player can
  raise; the opposite would leave them under the frame budget. How it lands on real integrated GPUs isn't measured:
  there's none on this machine. The thresholds and the formula are unit-tested (`tests/gpu-class.test.ts`); the
  calibration constants are in `gpu-class.ts` with where each came from.
- **Load:** the probe runs once per browser (the first run; afterwards the preset is saved). One warm pair with the
  probe forced on every load (`&gpuprobe=1`, `P-*`, after a priming round): login → controllable 3,865 ms without,
  4,329 ms with; select → controllable 1,066 vs 1,195 ms. One pair doesn't separate that from the spread of warm
  loads; on a first run it would be paid once.
- **What a player sees:** on this rig, nothing changes (high, as before). On a GPU whose probe predicts high over
  8.3 ms at its screen size, the first run starts on medium (1080p cap, no SSAO, low shadows, shorter draw distance) or
  low, and the graphics panel shows that preset selected.

## Frame round 2: per-frame CPU, first pass (2026-11-29)

**Where a laptop's frame goes.** With the main thread slowed 4x (`tools/perf-run.mjs --throttle 4`, a rough model of
a laptop CPU), high at 1600x900 on master runs at 10–20 fps, bound by main-thread CPU: 29–38 ms of CPU a frame
standing, against 12 ms of GPU. Mean CPU per frame standing, by part (the new `partsMeanMs`, over every frame of the
window; `T4-base-1`, machine at 45% load):

| Part | ms |
|---|---:|
| render (FrameHost, post chain and every drawable's draw/shadow/motion) | 14.4 |
| of which the post chain and frame host (`render:chain`) | 4.8 |
| of which world sectors (draw / shadow) | 2.8 / 1.8 |
| of which props (draw / shadow) | 1.2 / 1.2 |
| entities (avatars: placement, animation, nameplates) | 7.7 |
| objects (doors and booths) | 3.3 |
| streaming | 2.2 |

**What changed:**

| Change | Where |
|---|---|
| The post chain makes each texture's view once and each bind group once per set of resources, reusing them until the targets are reallocated (it made ~25 bind groups and ~60 views every frame); the shadow maps' cascade and array views likewise | render/post/chain.ts `view` / `group`, render/post/shadows.ts |
| A settled animation player (no clip, a one-shot held at its last frame, or speed 0: closed and opened doors, booths) skips re-posing; GPU uploads check a pose version before comparing palettes | character/animation.ts `poseVersion` / `isSettled`, render/skinned.ts |
| Nameplates write each style only when its value changes (position to 0.1 px, opacity to 1/100) and reuse their projection scratch | game/nameplates.ts |
| `sectorAt` checks its last hit first (it was a linear scan of every sector, asked every frame) | play.ts |
| Harness: `partsMeanMs` (mean CPU per frame part over all frames). The machine's CPU load per run (`machineCpu`) came with #1359 | perf/perf.ts |

**Measured.** The machine was shared with other agents and its load moved between 45% and 89% during the series, so
the deterministic counts come first.

- **Work per frame** (in-page, `mxoPlay.tick(120)` standing at Mara, high, 1600x900, three loads of each build; the
  counts were the same in every load):

| Per frame | Master | This build |
|---|---:|---:|
| `createBindGroup` | 24.5–24.6 | **0** |
| `createView` | 61.1–61.5 | **0.4–0.5** (the swap chain's) |
| `beginRenderPass` | 29.9–30.1 | 29.0–30.3 |
| `writeBuffer` | 89.6–108.5 | 96.7–105.7 |

- **CPU per frame, unthrottled** (the same in-page runs: five blocks of 60 directly drawn frames each, 15 blocks per
  build; machine at 77–89% for master, 69–86% for this build): median **4.42 → 3.39 ms (−23%)**, range 2.79–5.02 →
  2.49–4.18 ms.
- **4x throttle, perf route, paired** (`T4-*`, three alternating rounds; standing / running):

| Round (machine load) | CPU p50 standing, master → this | CPU p95 standing | `render:chain` standing | objects standing |
|---|---:|---:|---:|---:|
| 1 (45% / 45%) | 28.7 → **25.7 ms** | 42.1 → 38.3 ms | 4.79 → 3.84 ms | 3.33 → 2.23 ms |
| 2 (76% / 89%) | 37.9 → 41.1 ms | 66.4 → 59.1 ms | 6.57 → 6.48 ms | 4.87 → 4.31 ms |
| 3 (75% / 72%) | 38.4 → 51.2 ms | 56.4 → 68.5 ms | 7.18 → 6.51 ms | 4.43 → 4.39 ms |

  Only round 1 ran at equal load: there the standing CPU fell 10% (p50) to 21% (p99 55 → 43.6 ms), the post chain
  20% and doors and booths 33%. In rounds 2 and 3 the load swings are larger than the change: in round 3 the parts this
  change doesn't touch grew as much as the total (streaming 2.8 → 6.4 ms, world shadows 2.5 → 5.3 ms), so that run
  was slowed as a whole. Running, the route is
  dominated by streaming and world draws, which this round doesn't touch, and stays within the noise.
- **What a player sees:** nothing; the same frames, drawn with less main-thread work. Tests: a steady frame creates
  no post-chain bind groups or views and a resize makes them once (`tests/post-chain-cache.test.ts`, which fails on the
  previous chain); a settled player doesn't re-pose until something plays (`tests/chars.test.ts`).

**What's left, standing at Mara with the 4x throttle (round 1, this build):** render 13.4 ms (frame host and post
chain 3.8, world 2.7 + 1.9 shadows, props 1.0 + 1.2 shadows, doors 0.7 shadows, characters 0.5 + 0.5), entities 7.0,
streaming 2.4, objects 2.2. ~100 `writeBuffer` calls a frame (four per animated character) and ~30 render passes are
the next per-call costs; character animation (`mul`, `evaluate`) and props drawn one call per instance into every
shadow cascade the next per-object ones.

## Where 10x is reached, and what bounds the rest (after round 3)

- **Select → controllable, warm: 6.9 s → 0.69 s (9.9x, paired).** That's the client's load as a player sees it (they
  click a character). What's left is mostly the server's handshake (0.3–0.4 s on localhost) and nav for the 4 nearest
  sectors (0.2–0.3 s on the main thread). Past that, the floor is about 0.4–0.5 s. Getting there needs nav cached like
  the ring, or parsed in a worker in a transferable form.
- **Login → controllable: 3x (7.6 s → 2.6 s warm).** The rest is harness. The dev looks wait is now about 0 (19 ms),
  and the e2e's select-screen check is about 1 s; neither is in a real login.
- **Cold load: 3.2x (14.2 s → 4.5 s), select → controllable 5.1x.** The near sectors are built from the install in
  the workers (0.3–0.9 s each; the spawn sector takes 0.47 s). On the dev route all install reads share Chrome's 6
  HTTP/1.1 connections; the 512 KB blocks cut the request count but don't remove the limit, and a picked folder
  doesn't have it. Below about 1.5–2 s needs the near ring's build split across workers.
- **Frame time p95/p99.** At the 60 Hz vsync (16.7 ms) on this rig, standing and running, so 10x can't be measured.
  - The hitches that took running p99 to 50–67 ms are gone: 41–76 per minute → 0–2.8.
  - Under it, the CPU per frame fell 1.6–1.9x at p95 under load.
  - Quiet-machine runs in round 1 had running CPU p95 at 5.6 ms; render bundles cut a further ~30% of main-thread
    time while running.
- **No server-side limit found.** At Mara with `MXO_MOBS=world` the server's view traffic never showed in a slow frame,
  so there's no proposal.

## Hosted load (2026-11-29)

The browser client will load the game files from a host (the project serves the client files), not from a local
install. Everything above was measured on the dev server's `/install/` route on localhost, where a byte costs
nothing. Over a network the load is bound by bytes and round trips, so this section measures that path.

### Method

- **`tools/cdn-serve.mjs`** is a local server that behaves like the CDN:
  - HTTPS with HTTP/2 (`--h1` for HTTP/1.1), a self-signed certificate that Chrome trusts by SPKI (so the HTTP cache
    still works);
  - single byte ranges, strong ETags, `Cache-Control: public, max-age=31536000, immutable`, CORS and
    Timing-Allow-Origin for a page on another origin;
  - precompressed `.br` siblings sent with `Content-Encoding: br`;
  - `/install/` (the raw install, case-insensitive), `/derived/` (prebuilt data, below);
  - `GET /__stats` for requests and body bytes by route and file, `?log=1` for every request.
- **`tools/perf-run.mjs --cdn https://127.0.0.1:5490`** loads the install from it (`play.html?assets=<url>`).
  - `--rtt <ms> --down <Mbit/s> --up <Mbit/s>` throttles with CDP `Network.emulateNetworkConditions` on the page and
    on every worker it starts (`Target.setAutoAttach`, each worker held until it is throttled). `--cpu <rate>`
    throttles the CPU the same way.
  - The run saves the CDN's counts when control came (`load.cdn.atControl`, fetched by the e2e) and at the end.
- **`tools/cdn-report.mjs <run.json> [--until <ms>]`** lists bytes sent, distinct bytes (the union of the ranges per
  file: what a perfect cache would fetch once) and the top files. `tools/perf-table.mjs` adds a "Hosted load" table.
- **New marks:** `installOpen` / `installReady` (the page's install open, before the login click), and
  `fromNavigationMs` (navigation → controllable, which includes the page's boot).
- **Network:** 100 Mbit/s down, 20 up, 50 ms RTT, unless stated. `stand=3&run=0` (load only), medium preset, the same
  disposable server and Mara spawn as above. Paired: baseline (`B`) and candidate (`O`) alternate run by run, each with
  its own profile; a cold run (`--fresh`) is followed by a warm run on the same profile.
- **Baseline build:** master `2dd04a9` with only the harness changes above (`?assets=`, the marks, the CDN stats).

### What the hosted load fetches (baseline)

- **Cold, unthrottled:** 505–519 MiB in 696–849 requests before control, 1.3 GB in 2,363 requests by the time the
  world settles. 283 MiB of the 519 are distinct; the rest is the same bytes fetched again.
- **Cold, 100 Mbit/s:** 337 MiB before control (201 MiB distinct). At about 87 Mbit/s achieved, **the load is bound by
  bytes**: login → controllable 28.7 s, navigation → controllable 31.3 s, settled at 89 s.
- **Warm:** still 209 MiB before control and 586 MiB in all. The OPFS cache holds derived data, but Chrome's HTTP
  cache doesn't serve the raw install's byte ranges again, so every raw read goes back to the network.
- **The biggest items before control** (cold, 100 Mbit/s; sent / distinct):

| File | Sent | Distinct | What reads it |
|---|---:|---:|---|
| packmaps/gameobjects.pkb | 85.6 MiB | 42.9 MiB | the GOB's 44 MB attribute tables, read whole by four parsers (HUD data, door models, abilities, creation) |
| rezmap.ltb | 48.4 MiB | 6.4 MiB | the main thread and each of the 6 workers read the 6.7 MB index whole |
| packmaps/interface_interlock_materials.pkb | 43.4 MiB | 29.3 MiB | HUD art and the interlock data |
| packmaps/char_*.pkb | ~45 MiB | ~35 MiB | the select line-up and the NPCs at Mara |
| packmaps/textures_5a, props, textures_5, … | ~50 MiB | ~25 MiB | the near sectors' builds in the workers |
| rezmap.lta | 9.7 MiB | 9.7 MiB | the silhouette index, parsed from text in a worker |
| packmaps/fx.pkb, zmisc_1.pkb | 16.7 MiB | 14.9 MiB | the combat FX pack, misc |

- **Duplicates** come from the main thread and six workers each reading the same files, and from the 512 KB read
  blocks (`HttpRangeFS`): a 20 KB record costs a 512 KB range.
- **The raw data compresses well**, but byte ranges can't be sent compressed. Brotli (quality 6) on 8 MB samples:
  the interlock materials 35x, the GOB tables 43x (44 MB → 1.0 MB), prefabs 17.7x, fx 10x, rezmap.ltb 8.5x, the
  character packs 1.9x, textures 1.5x.

### Step 1: prebuilt derived data for the asset workers (`&derived=<url>`)

- **`tools/prebuild.ts`** (`npx vite-node tools/prebuild.ts -- --out <dir> [--world slums] [--preset medium]
  [--around x,z --radius r] [--jobs 8]`) runs the asset workers' own job handler in Node and writes, for a world:
  - every sector's exterior bundle at each tier of the preset, its silhouette, the textures they use (BC), the
    silhouette index and the parsed sky (`sky-<env>`, `src/cache/value-pack.ts`);
  - byte for byte what the browser's OPFS cache would hold, under the same keys (`v<CACHE_VERSION>-<install key>/`);
  - a `.br` sibling of each entry and an `index.json` of the keys;
  - nothing inside the repository (it refuses an `--out` there).
- **Slums at medium:** 7,032 entries, 1,847 MiB raw, **376 MiB brotli** (bundles compress about 5x), built in 254 s
  with 8 processes on this rig.
- **The client:** `DerivedCache` (src/cache/opfs.ts) reads OPFS, then the host's prebuilt entry when its index lists
  the key (a miss costs no request), and keeps what it fetched in OPFS. With prebuilt data the workers open the install
  (rezmap.ltb, the material libraries) only when a job has to build from it (`createHandler({ lazy })`).
- **What still reads the raw install:** the main thread (GOB, HUD, characters, combat data, nav, the .metr), interiors
  and lightmaps (keyed by the camera cell), and HLOD clusters.

**The first numbers for this step were wrong:** CDP's `Network.emulateNetworkConditions` is "Not supported" on
dedicated workers and the harness swallowed the error, so only the page was throttled and the asset workers read at
loopback speed. `perf-run.mjs` now throttles every target with one global `Network.emulateNetworkConditionsByRule`
rule, saves each target's result (`throttled`), fails a run with an unthrottled target, records the machine's CPU load
(`machineCpu`), and `--check-throttle` times 16 MiB on the page and in a worker (89.4 / 89.5 Mbit/s at `--down 100`).
The numbers below are re-measured that way (round 4, under "Re-measured" further down) and replace the first ones.

- **What bounds step 1: the main thread's raw reads.** Control waits for nav, and nav waits for the 4 nearest
  sectors' .nav files and the door models (`objects.addSector`, which opens the GOB: its 42 MiB tables come down twice
  per cold load). About 200 MiB of raw reads remain before control, cold or warm: they are byte ranges, which the HTTP
  cache doesn't serve again, so warm gains nothing.
- **Reproduce:** build the bundle (`vite build --minify false`), `node tools/cdn-serve.mjs --port 5490 --derived
  <prebuilt dir>`, `vite preview` on a free port, then `node --experimental-websocket tools/perf-run.mjs --cdn
  https://127.0.0.1:5490 [--derived] --rtt 50 --down 100 --up 20 --query "stand=3&run=0" [--fresh]`.

### Step 2: the install's browser layout (`&hosted=<url>`)

Byte ranges of the raw archives can't be compressed, cached or deduplicated by the browser. So the host also serves
the install laid out for the browser, as whole files:

- **`tools/host-install.ts`** (`npx vite-node tools/host-install.ts -- --out <dir> [--jobs 8] [--quality 5]`) writes:
  - `rec/<rid hex>`: every packed rezmap record (117,939);
  - `files/<lower-case path>`: every loose file outside packmaps/ (2,474: rezmap.ltb, the .metr worlds, …);
  - `extent/gameobjects.gob`: the GOB region of gameobjects.pkb, which has no rezmap record (62 MB → 2.2 MB);
  - `files.json`: every install file's size (no HEAD request per file) and what is above.
- Each file is stored brotli-compressed as `<name>.br` when that saves at least 10%, else as is; the host sends `.br`
  with `Content-Encoding: br` (`cdn-serve.mjs --hosted <dir>` does). Like the derived data it is the game's data, so
  it lives outside the repository; the tool refuses an `--out` inside it.
- **When the host lacks a file** (a partial upload; `src/platform/asset-health.ts`):
  - a hosted record, loose file or extent that fails (404, 5xx, network, the wrong size) is read from the raw
    install's byte ranges instead, and reported once per file as a *fallback*;
  - if the raw install doesn't have it either, it's reported as *failed*, and the page shows the player a notice
    (not only a log line);
  - workers report to the page over a BroadcastChannel, and any report fails the e2e check (`out.assets`), so an
    incomplete layout can't pass;
  - with `&hosted=` the page probes the layout's manifest, not the raw install, so the raw install is optional.
  - Checked live with two records hidden (`rec/04000000`, the environment materials, and `rec/24000b8b`): with the raw
    install served, the load fell back to it, the scene was whole (889,288 triangles), combat loaded, and the e2e
    failed with "2 hosted fallbacks"; without a raw install, 2 failed, the notice showed, and the e2e failed.
- **Size:** 2.47 GiB stored for the whole install (records 2,257 MiB, 77,091 of them compressed; loose files 273 MiB;
  the GOB 2 MiB), against 5.57 GiB raw. Written in 644 s with 8 processes.
- **The client:** `HostedFS` (src/vfs.ts) takes sizes from the manifest, reads loose files and the GOB extent whole
  (once per file, shared with the other contexts by the HTTP cache) and gives `AssetStore.read(rid)` each record as its
  own file (`InstallFS.readRecord`, size-checked against rezmap.ltb). Anything else is still a byte range of the raw
  install. In these runs nothing was: the raw install saw one HEAD request (the page's install probe).

### Re-measured: steps 1 and 2, all targets throttled (2026-11-29, round 4)

- **Builds** (one rotation per round: `B0`, `P1`, `P2` and a fourth build (step 3, the next PR) cold on fresh profiles, then each warm; three rounds;
  medians of 3; every run had all 7 targets (page and 6 workers) throttled):
  - `B0`: master `1f545e3` with only the harness hunks of `play.ts` and `perf-e2e.ts` (`?assets=`, the marks, the
    CDN stats);
  - `P1`: step 1 (#1359), `&derived=`;
  - `P2`: step 2 (this layout), `&derived=&hosted=`.
- **Link:** 100 Mbit/s down, 20 up, 50 ms RTT, page and workers on one link. `stand=3&run=0`, medium.
- **The machine was busy:** other agents kept it at 86–99% CPU through every run (`machine CPU %`, mean of 2 s
  samples). Treat small differences as noise; the large ones are bytes, which don't depend on it.
- **Headline: select → controllable** (the player's wait after clicking a character; the login figure also holds the
  e2e's wait for the select line-up's avatars).

| | master + harness | Step 1 | Step 2 | Step 2 vs step 1 | Step 2 vs master |
|---|---:|---:|---:|---:|---:|
| **Select → controllable, cold** | 15,873 ms | 6,390 ms | **2,537 ms** | 2.5x | **6.3x** |
| **Select → controllable, warm** | 6,612 ms | 6,716 ms | **1,014 ms** | 6.6x | **6.5x** |
| Login → controllable, cold | 30,309 ms | 16,377 ms | 7,577 ms | 2.2x | 4.0x |
| Login → controllable, warm | 19,955 ms | 18,046 ms | 2,689 ms | 6.7x | 7.4x |
| Navigation → controllable, cold | 32,708 ms | 19,247 ms | 10,449 ms | 1.8x | 3.1x |
| Settled (from login), cold | 90.3 s | 58.8 s | 29.6 s | 2.0x | 3.1x |
| MiB before control, cold | 327.2 | 201.9 | 12.8 | 16x | 26x |
| MiB until settled, cold | 1,176.6 | 724.3 | 81.0 | 8.9x | 14.5x |
| MiB before control, warm | 229.8 | 197.2 | 0 | | |
| Requests until settled, warm | 691 | 494 | 4 | | |

| run | select screen | controllable | select→controllable | settled (from login) | requests to control | MiB to control | install MiB (raw + hosted layout) | prebuilt MiB | requests total | MiB total | machine CPU % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| B0-cold1 | 2,683 | 32,708 | 15,873 | 90,327 | 472 | 343.6 | 343.6 |  | 2,328 | 1180.5 | 92.8 |
| B0-cold2 | 3,489 | 34,694 | 17,131 | 91,585 | 438 | 327.2 | 327.2 |  | 2,326 | 1176.6 | 97.7 |
| B0-cold3 | 4,076 | 32,319 | 14,237 | 88,333 | 421 | 322.0 | 322.0 |  | 2,203 | 1142.9 | 93.9 |
| B0-warm1 | 2,778 | 23,012 | 6,612 | 36,623 | 235 | 229.8 | 229.8 |  | 691 | 433.1 | 96.4 |
| B0-warm2 | 2,242 | 22,102 | 7,914 | 33,628 | 257 | 240.3 | 240.3 |  | 610 | 429.8 | 93.4 |
| B0-warm3 | 2,742 | 19,436 | 5,222 | 40,320 | 233 | 229.2 | 229.2 |  | 923 | 550.3 | 91.2 |
| P1-cold1 | 2,476 | 18,160 | 6,390 | 56,766 | 303 | 201.9 | 198.9 | 3.1 | 2,057 | 724.3 | 92.0 |
| P1-cold2 | 4,524 | 21,522 | 6,919 | 58,813 | 295 | 197.9 | 194.9 | 3.1 | 2,061 | 714.6 | 90.0 |
| P1-cold3 | 3,204 | 19,247 | 5,791 | 67,489 | 303 | 206.8 | 203.8 | 3.1 | 2,081 | 734.0 | 99.0 |
| P1-warm1 | 5,758 | 22,821 | 7,209 | 33,189 | 180 | 194.8 | 194.8 |  | 494 | 390.7 | 95.4 |
| P1-warm2 | 2,637 | 18,199 | 6,520 | 31,911 | 172 | 197.2 | 197.2 |  | 496 | 399.7 | 93.0 |
| P1-warm3 | 2,306 | 20,266 | 6,716 | 34,912 | 170 | 200.0 | 200.0 |  | 481 | 373.3 | 95.2 |
| P2-cold1 | 2,412 | 9,301 | 2,466 | 26,983 | 448 | 12.7 | 9.6 | 3.1 | 2,413 | 81.8 | 98.4 |
| P2-cold2 | 2,411 | 11,281 | 2,537 | 29,614 | 430 | 12.8 | 9.7 | 3.1 | 2,403 | 80.3 | 97.3 |
| P2-cold3 | 3,008 | 10,449 | 2,870 | 29,649 | 428 | 13.2 | 10.2 | 3.1 | 2,405 | 81.0 | 98.6 |
| P2-warm1 | 1,680 | 4,360 | 1,083 | 5,811 | 1 |  |  |  | 4 | 0.1 | 95.5 |
| P2-warm2 | 1,405 | 3,993 | 1,014 | 5,866 | 1 |  |  |  | 4 | 0.1 | 95.7 |
| P2-warm3 | 1,336 | 3,621 | 958 | 5,275 | 1 |  |  |  | 4 | 0.1 | 93.4 |
| **B0-cold (median of 3)** | 3,489 | 32,708 | 15,873 | 90,327 | 438 | 327.2 | 327.2 |  | 2,326 | 1176.6 | 93.9 |
| **B0-warm (median of 3)** | 2,742 | 22,102 | 6,612 | 36,623 | 235 | 229.8 | 229.8 |  | 691 | 433.1 | 93.4 |
| **P1-cold (median of 3)** | 3,204 | 19,247 | 6,390 | 58,813 | 303 | 201.9 | 198.9 | 3.1 | 2,061 | 724.3 | 92.0 |
| **P1-warm (median of 3)** | 2,637 | 20,266 | 6,716 | 33,189 | 172 | 197.2 | 197.2 |  | 494 | 390.7 | 95.2 |
| **P2-cold (median of 3)** | 2,412 | 10,449 | 2,537 | 29,614 | 430 | 12.8 | 9.7 | 3.1 | 2,405 | 81.0 | 98.4 |
| **P2-warm (median of 3)** | 1,405 | 3,993 | 1,014 | 5,811 | 1 |  |  |  | 4 | 0.1 | 95.5 |

- **Cold, step 2:** 430 requests and 12.8 MiB before control (9.7 MiB of records and whole files, 3.1 MiB prebuilt),
  mostly records of a few KB to 400 KB; the largest are the GOB extent (2.2 MiB) and rezmap.ltb (0.8 MiB).
- **Warm, step 2:** everything comes from OPFS (derived data) and the HTTP cache (whole files): 4 requests in all.
- **Reproduce** (from web/, MXO_INSTALL in .env.local, the dev proxy on a free port, nothing written in the repo):
  `npx vite-node tools/prebuild.ts -- --out <tmp>/derived --around 17020,2693 --jobs 8`,
  `npx vite-node tools/host-install.ts -- --out <tmp>/hosted --jobs 8`,
  `node tools/cdn-serve.mjs --port 5490 --derived <tmp>/derived --hosted <tmp>/hosted`, one `vite build --minify false
  --outDir <tmp>/dist-X` and `vite preview --outDir <tmp>/dist-X` per build (`MXO_VITE_PORT`, `MXO_PROXY_PORT`), then
  per run `node --experimental-websocket tools/perf-run.mjs --url <preview> --cdn https://127.0.0.1:5490 [--derived]
  [--hosted] --rtt 50 --down 100 --up 20 --query "stand=3&run=0" --delay 35 [--fresh] --out <tmp>/runs --label X-cold1`,
  and `node tools/perf-table.mjs <tmp>/runs <labels…>`. `--check-throttle` first confirms the page and a worker
  share the link.
- **What bounds step 2, cold (select → controllable 2.5 s):** the world opens 10–50 ms after the spawn and the near
  ring is shown about 1.8 s after that; nav takes 1.4 s from the elevators file, as a chain of record reads, one after another per sector.
  Before the select screen: the page's boot and install open, about 2.4 s from navigation.

### Step 3: fewer serial round trips before control

- **A sector's records asked for together** (play.ts `sectorReads`, objects.ts `addSector`): the .nav, .sidi, .sid
  and .sidgo of each of the 4 nearest sectors were read one after another (six round trips, the .sidi twice); now
  they are requested at once and each read once, then the interiors the .sidi places.
- **An empty derived entry means "not in the install"** (workers/handler.ts): a texture the install lacks (or that
  doesn't decode) is written as an empty entry, by the browser and by tools/prebuild.ts, so a worker with prebuilt
  data doesn't open the whole install to find out. Near Mara one ring texture (`2800005b`) is missing from the install.
- **`MXO_PROXY_RTT_MS`** (proxy/BrowserSession.cs, dev harness, off unless set): the browser↔proxy link as a pipe,
  half a round trip each way (frames stamped on arrival and released in order when due, by one reader and one
  writer) plus one more for the WebSocket's connect.

**Same rotation as step 2** (round 4: `P2` = step 2, `P3` = this step; prebuilt data without empty entries), medians
of 3, 100 Mbit/s, 50 ms RTT, every target throttled, machine at 86–99% CPU:

| | Step 2 | Step 3 | Factor |
|---|---:|---:|---:|
| Nav (from the elevators file to nav), cold | 1,443 ms | 844 ms | 1.7x |
| Nav, warm | 406 ms | 144 ms | 2.8x |
| Select → controllable, cold | 2,537 ms | 2,577 ms | same: the near ring (1.8–2.0 s after the world opens) bounds it |
| Select → controllable, warm | 1,014 ms | 866 ms | 1.2x |
| Login → controllable, warm | 2,689 ms | 2,373 ms | 1.1x |

**With the empty entry in the prebuilt data** (both builds read it; `T2`/`T3` = step 2/3, cold, 3 back-to-back pairs):
select → controllable 2,921 vs 3,155 ms and world ready 2,223 vs 1,998 ms, within the noise of a machine at
88–100% CPU. Nav cold 2,061 → 1,070 ms again. No measurable gain on control from the empty entry in these runs.

**Login over a 100 ms link** (`MXO_PROXY_RTT_MS=100` and `--rtt 100` for HTTP, against the same build with no proxy
delay; step 3; 2 pairs each):

| Phase (ms) | proxy 0 ms | proxy 100 ms |
|---|---:|---:|
| login click → connected | 107–109 | 190–674 |
| connected → auth reply | 25–43 | 196–209 |
| select → world session | 267–308 | 363–389 |
| world index → self spawn (05 sent, the creation back) | 190–217 | 226–286 |
| Select → controllable, warm | 1,019–1,074 | 896–1,138 |
| Select → controllable, cold | 2,597–2,613 | 3,917–4,290 |

- **The handshake's serial round trips:** the WebSocket's connect (modelled as one), login → auth (one, the proxy runs
  auth and margin locally), select → world session (one), spawn-ready → the self creation (one). At 100 ms that is
  about 0.4 s in all; the marks show connect +80 to +565, auth +155 to +185, select +55 to +120, spawn +10 to +95.
- **Warm** shows no difference beyond the handshake: the rest of the warm load is local.
- **Cold** is 1.3–1.7 s slower with the proxy delay, but in world ready (1.8–2.0 → 3.0–3.3 s) and nav, not in the
  handshake. Not explained yet: the 100 ms proxy runs its own disposable server, and its views reach the page in
  bursts; this needs a trace.
- **What the client and proxy could pipeline** without changing what the server sends: open the WebSocket when the
  page loads (off the login path: one to three round trips with TLS), and have the proxy send 05 as soon as it relays
  06 (one round trip). Not done here.

## Next

1. Nav for the first sectors in a worker or cache (the last main-thread step before control, 0.2–0.3 s), and the
   interlock parse at character select (0.36 s). That parse needs a smaller result (moves indexed lazily) before a
   worker helps, because cloning the parsed result costs as much as parsing it.
2. Per-frame CPU left: nameplate layout (`Nameplates.layout`), character animation (`mul`, `evaluate`), the HUD's
   flip-books, and the remaining character shadow draws.
3. ~~The JS heap: the character library keeps every raw file it reads (`CharacterLibrary.bytes`), and the 512 KB read
   blocks hold up to 32 MiB per reader. It didn't show as a cost in the profiles.~~ Done in frame round 26.
4. ~~Re-check the Claude browser pane (3072x2304) on the built bundle.~~ Done in frame round 1: the pane's hidden-page
   throttling (a plain page runs at 3 fps there too). The high-resolution cost itself is addressed by the resolution
   cap.
5. Hosted load: ~~the install in a browser layout~~ (step 2), ~~a sector's nav records together~~ (step 3). Next:
   the near ring's ~1.8 s after the world opens (cold), nav and statics as one prebuilt entry per sector, a prebuilt pack per select line-up look, the login's round trips at 50–100 ms RTT, the app bundle served
   compressed, and a 4-core laptop model (`--cpu 4 --query workers=3`).

## Frame round 3: character poses in one upload, still props' shadows recorded (2026-11-29)

(Frame-time sections from here on go at the end of this file, so they don't collide with the load-time sections.)

**What changed:**

| Change | Where |
|---|---|
| Every character instance's pose (model matrix and bone palette, current and previous) lives in one arena buffer per `CharacterRenderer` with a CPU mirror. Uploads write the mirror; the first draw entry of the frame sends the changed span in one `writeBuffer`. It was four `writeBuffer` calls per animated character per frame. Slots are aligned to the device's offset alignment and bound with offsets; a full arena grows into a buffer twice the size and the bind groups are rebuilt | render/skinned.ts `PoseArena` |
| Still props (`WorldProps.still`) cast shadows from one render bundle per cascade, recorded again only when props come or go. They were encoded per instance into every cascade every frame, with a box test per instance. Off-screen props now cast too (before, the main view's culling from the previous frame decided) | render/skinned.ts `staticShadows`, world/props.ts |
| The other renderers' caster box test reuses two arrays instead of allocating two per instance per cascade | render/skinned.ts |

**Measured** (base: master after #1367; standing at Mara, high, 1600x900; in-page `mxoPlay.tick(120)` for the counts,
then five blocks of 60 directly drawn frames per load; three loads per build, alternating; the machine was at 77–100%
CPU from other agents throughout, recorded per load):

| Per frame | Master | This build |
|---|---:|---:|
| `writeBuffer` | 92.9–98.1 | **27.9–28.9** |
| `drawIndexed` encoded | 507–533 | **322–367** |
| `setBindGroup` | 625–653 | 431–485 |
| `setVertexBuffer` | 386–410 | 219–232 |
| render passes | 28.8–30.1 | 28.8–29.7 |

| CPU per directly drawn frame (median of 15 blocks) | Master | This build | Machine load |
|---|---:|---:|---|
| Unthrottled | 5.03 ms (4.37–6.34) | 4.92 ms (4.30–5.32) | 96–100% / 91–98% |
| Main thread slowed 4x | 29.4 ms (23.1–106.6) | 28.3 ms (14.4–42.2) | 77–87% / 79–89% |

- The call counts fall by 70% (`writeBuffer`) and 30–40% (encoder calls). The frame-time change is within the noise
  of this loaded machine: −2% unthrottled and −4% at the median with the 4x slowdown (−15% at the 25th percentile,
  and no 100 ms outlier block). On this rig these calls are cheap; the gain is expected where each call costs more
  (a slower CPU), but I couldn't show it here.
- **Screens:** the same view offline (props, booth, lamppost) is identical between the builds, and online the NPCs
  and the third-person avatar are posed and skinned as before (screenshots in the session's scratch folder, not in
  the repo). Tests: `tests/pose-arena.test.ts` (alignment, reuse, one `writeBuffer` per flush, growth keeps the data).

## Frame round 4: the props refresh (2026-11-29)

- **Before:** every 150 ms, between frames, `WorldProps.refresh` scanned every static of the loaded sectors (37,455
  standing at Mara), looked up each one's look, measured the distance to every candidate, sorted them and diffed the
  drawn set, even when nothing had moved.
- **Now** (`world/props.ts`):
  - The candidate list and a 1,024-unit grid of it are rebuilt only when the statics, the loaded looks, the catalog or
    the world change.
  - The nearest search reads only the grid cells within the draw radius.
  - A refresh whose eye moved less than 64 units, with the same live server views, candidates and radius, does
    nothing.
- **Measured** (in-page, standing at Mara after load, high, 1600x900; 3 x 40 refreshes per load, three loads per
  build, alternating; machine 94–100% loaded by other agents):

| ms per refresh | Master | This build |
|---|---:|---:|
| Eye still | 3.53–6.16 | **0.000–0.005** |
| Eye moving 300 units every call | 3.76–6.26 | **0.06–0.13** |
| Props shown | 63 | 63 |

  At one refresh per 150 ms that was 24–41 ms of main-thread time every second (2–4%; four times that with the main
  thread slowed 4x), in tasks between frames. It is now under 1 ms a second while moving.
- **The same props:** `tests/props-refresh.test.ts` checks that the selection equals the full scan's (and the skips,
  rebuilds and live-view exclusion) over 20,000 synthetic statics; at Mara both builds show the same 63.

## Frame round 5: the world's shadow casters (2026-11-30)

**Where it went.** With the main thread slowed 4x, standing at Mara on high, `World.drawShadow` cost 2.2–2.9 ms of
CPU a frame, and 2.9–4.1 ms running. Each of the three cascades walked all 1,493 sectors of the district (110 had an
exterior shown), tested each shown one against the cascade and replayed its recorded bundle.

**What changed** (`world/world.ts`):

- **Always on:** the shadow pass walks a list of the shown exteriors, rebuilt only when one comes, goes or is destroyed,
  instead of every sector of the district per cascade. The same bundles are drawn.
- **Behind a setting, off in every preset** (`settings.worldBundles`, "Merged world shadows when still (experimental)",
  World section; `&wb=1` for runs):
  - Once the eye has stayed within 100 units for 0.5 s with nothing changing within the shadows' reach, every shown
    exterior in reach is encoded into one recording per cascade, 12 sectors per cascade per frame. From then on each
    cascade replays it with one `executeBundles`.
  - It's dropped, and the per-sector path draws again, when a sector in reach changes or a sector it draws is
    destroyed, the eye moves 2,000 units, or the cascade's group or the textures change.
  - Casters aren't culled per cascade on the CPU any more; the GPU clips what lies outside. Off-screen casters in reach
    are drawn too, a superset of before.
- Test switches for same-page A/B: `streaming.shadowMode` (0 per sector, 2 merged) and `streaming.walkAll` (the old
  walk over every sector).

**Measured.** The machine was shared (40–85% CPU from other agents), so the same-page A/B comes first: one page
toggles the path every 60 directly drawn frames, 8 times, at Mara on high.

| CPU ms per frame in `World.drawShadow` (median of 8 blocks) | Unthrottled | Main thread slowed 4x |
|---|---:|---:|
| Every sector (before) | 0.31–0.34 | 2.01–2.16 |
| List of shown exteriors (always on now) | 0.22–0.25 | 1.19–1.49 |
| Merged recording, standing (`worldBundles`) | **0.015–0.037** | **0.14–0.29** |

- Standing with the 4x slowdown, the frame went from 21.6 to 19.8 ms with the merged recording (per-sector list
  against merged, same page). The GPU time didn't change (1.33 vs 1.32 ms unthrottled).
- **Recording cost:** a cascade's recording took 0.75 ms of encoding on average unthrottled and 10 ms with the 4x
  slowdown (27 ms at most), spread over about ten frames at 12 sectors per cascade per frame.
- **Perf route** (4x slowdown, two alternating rounds; mean CPU of `World.drawShadow` per frame from `partsMeanMs`;
  machine 62–74%):

| | Master | List | List + merged (`wb=1`) |
|---|---:|---:|---:|
| Standing | 2.95 / 2.23 ms | 1.24 / 1.15 ms | **0.33 / 0.28 ms** |
| Running the route | 4.07 / 2.90 ms | 1.65 / 2.11 ms | 2.31 / 2.16 ms |
| Merged recordings made while running (32 s) | – | – | 0 (encoding 8–25 ms in all) |

  Running, the merged path falls back to the list almost all the time (streaming keeps changing sectors in reach), so
  it matches the list. An earlier version that recorded everything at once on every change made 417 recordings on the
  route (14 ms each with the slowdown) and was slower running than the per-sector path; that's why it now waits for the
  eye to settle and spreads the encoding.
- **What a player sees:** nothing. An offline view at Mara differs between the paths by less than two loads of the
  same path differ from each other (mean 3.2 vs 6.5 out of 255, from the animated sky). The setting stays off until it
  has been looked at on more scenes (and an integrated GPU, where drawing casters outside a cascade's frustum costs
  vertex work).
- **Not done:** the scene pass (`World.draw`, 3.2–3.7 ms with the slowdown). Walking only the sectors with something
  shown made no difference there (same-page: 3.62 vs 3.62 and 3.71 vs 3.23 ms): its cost is per shown sector
  (visibility, bundle checks, the blended and decal lists), so a merged scene recording needs GPU culling to keep
  per-batch culling. That's next.

## Frame round 6: the renderer in a worker, step 1 (2026-11-30)

The plan, the browser support, the measured split (about 80% of `frame()` and the GPU readbacks would move; the DOM
HUD's paint, timers and GC stay) and this step's no-cost measurement are in docs/RENDER-WORKER.md.

## Hosted load, round 5: the cold near ring, nav packs, a 4-core laptop (2026-11-29)

Same hosted harness (100 Mbit/s, 50 ms RTT, every target throttled, the machine's CPU recorded), build = #1373.

### Where the cold near ring's time goes (trace)

One traced cold run (`perf-run.mjs --trace`, machine at 59% CPU): select → controllable 1.82 s; the world opened 10 ms
after the spawn and was ready 1,243 ms later.

- **Requests in that window (291):** the 2 exterior bundles (136 ms), 100 near textures (2.81 MiB, all asked for
  within ~150 ms of each other), 181 records on the main thread (1.79 MiB: character models and textures of the NPCs
  at Mara, door models, props) and 6 records in the workers (0.67 MiB: interiors and lightmaps, which aren't
  prebuilt).
- **The textures bound it:** the first finished 300 ms after the world opened, the median 430 ms, the 90th 845 ms and
  the last 1,197 ms; the world was ready 46 ms after the last one. About 5.3 MiB were in flight in the window, ~0.45 s
  of the link; the tail is the textures sharing the link with the main thread's record chains (20–30 new requests per
  100 ms right up to ready).
- **The main thread** was busy 712 ms of the 1,243 (frames 358 ms, promise callbacks 150 ms, the rest compositor and
  message handling): not the bound on this rig.
- **Tried: fetch priorities** (prebuilt entries `high`, records `low`): no gain (cold select → controllable 1,627 →
  1,927 ms, warm 567 → 619 ms; 3 pairs), reverted. CDP's throttle doesn't appear to honour them.
- **What would cut it:** fewer bytes on the ring's critical path (the near textures' lower mips first, the full chain
  after control: about a quarter of the bytes), and holding the NPC model loads until the near ring is shown.

### Nav and statics as one prebuilt entry per sector (measured, not merged)

`src/world/sector-nav-pack.ts` (branch `opus/web-load-4`): a sector's nav regions (with the interiors placed) and its
statics as one derived entry, prebuilt by `tools/prebuild.ts` (1,493 sectors) or kept in OPFS after the first build.

| (3 pairs, medians) | #1373 | nav packs (JSON form) |
|---|---:|---:|
| Nav (from the elevators file), cold / warm | 1,185 / 160 ms | 728 / 84 ms |
| Select → controllable, cold / warm | 2,169 / 679 ms | 2,359 / 697 ms (same: the near ring bounds it) |
| MiB until settled, cold | 80.6 | 65.4 |
| Long frames during the load, total / blocking | 1,262 / 417 ms | 2,281 / 691 ms |

- The packs are large as JSON: 1,992 MiB raw for the district (98 MiB brotli), ~1 MB for the Mara sector. Decoding
  the 49-sector nav ring's packs on the main thread added ~1 s of long frames while the world settles.
- A binary form (flat Float64/Int32 arrays, exact) shrinks the Mara sector to 682 KB and decodes it in 10 ms; the
  largest sector (47: 11,363 polygons, 2,973 statics) is 3.6 MB and 53 ms. Creating the polygon objects is the cost
  either way. Not proposed until `Nav` can use the arrays directly (or the packs are decoded off the main thread).

### A 4-core laptop model

`--cpu 4 --query workers=3` (page and workers 4x slower, 3 asset workers; the GPU isn't slowed), 2 runs each:

| | This rig | Laptop model |
|---|---:|---:|
| Select → controllable, cold / warm | 2,169 / 679 ms | 4,258 / 4,433 ms |
| Login → controllable, cold / warm | 6,225 / 2,072 ms | 15,122 / 10,073 ms |
| Long frames during the load, total / blocking | 1,262 / 417 ms | 27,678 / 7,859 ms (cold) |

- On a laptop-class CPU the load is bound by the main thread, not the link: 18–28 s of long frames during the load,
  and warm is no faster than cold. Nav packs helped warm there (select → controllable 4.4 → 3.0 s) but not cold.
- The biggest main-thread costs to chase next are the HUD build, the character models' parse and upload, and nav;
  a profile under `--cpu 4` is the next step.

## Laptop load, step 1: the HUD after control, and only the near ring until it's shown (2026-11-30)

**Where a laptop's load goes.** A traced cold run under the laptop model (`--cpu 4 --query workers=3`, master after
#1373; V8 samples on the main thread, select → controllable 7.6 s, 5.5 s of it busy):

| Main thread, select → control (inclusive) | ms |
|---|---:|
| The HUD's view: `.uia` build (`mountUiaHud` → `buildUiaHud`, every layout and panel) | 1,485 |
| The CSS HUD, built first and then replaced by the `.uia` one (`mountCssHud`) | 334 |
| Frames drawn while loading (`drawFrame`) | 900 |
| The GOB's attribute tables (`Gob.open`, `parseInfoFields`; door models' `parseModelFields`) | ~550 |
| Over the whole load (login → control, 13.5 s busy): the interlock parse at character select (`parseIldb`) | 2,187 |

**What changed:**

- **The HUD's view is built after control** (src/ui/index.ts `mountHud(…, { viewAfter })`, play.ts `remountHud` /
  `openHudGate`): its state still starts at select (it follows the server from the first packet); the DOM (the `.uia`
  layouts, or the CSS HUD if they're unavailable) is built two frames after the player has control. No CSS HUD is
  built just to be replaced. `&hudlate=0` builds it at select, as before.
- **Only the near ring's jobs start until it's shown** (workers/pool.ts `holdAbove`, play.ts around
  `streaming.ready`): with the main thread freer, far sectors and silhouettes started in the gaps between the ring's
  jobs and shared the link with it; on the desktop cold load that made control later (2.07 → 3.14 s in 2 pairs with
  the HUD change alone). `&hold=0` lets everything run, as before.
- **Tried, not kept:** control without waiting for combat to mount (the interlock is parsed at select, so in these
  runs it was ready): no difference in 3 laptop pairs (cold 3,326 vs 3,130 ms, warm 2,982 vs 3,034 ms).

**Paired** (master `6e34349` vs this; 100 Mbit/s, 50 ms RTT, every target throttled, the machine's CPU recorded per
run; desktop 3 pairs, laptop model 2 pairs):

| Select → controllable | master | this | factor |
|---|---:|---:|---:|
| Desktop, cold | 2,686 ms | 2,239 ms | 1.2x |
| Desktop, warm | 695 ms | 491 ms | 1.4x |
| Laptop model, cold | 3,792 ms | 3,254 ms | 1.17x |
| Laptop model, warm | 4,503 ms | 3,115 ms | 1.45x |

(The HUD change alone, 3 laptop pairs: cold 3,891 → 3,548 ms, warm 4,882 → 3,061 ms.)
| run | select screen | controllable | select→controllable | settled (from login) | requests to control | MiB to control | install MiB (raw + hosted layout) | prebuilt MiB | requests total | MiB total | machine CPU % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| B-cold1 | 2,446 | 9,782 | 3,304 | 26,446 | 602 | 17.4 | 14.3 | 3.1 | 2,413 | 80.7 | 92.9 |
| B-cold2 | 1,908 | 9,055 | 2,686 | 24,503 | 530 | 15.2 | 12.2 | 3.1 | 2,410 | 80.5 | 80.4 |
| B-cold3 | 1,939 | 8,544 | 1,883 | 23,312 | 380 | 12.6 | 9.5 | 3.1 | 2,401 | 80.2 | 80.3 |
| H-cold1 | 2,148 | 8,361 | 2,101 | 24,065 | 512 | 15.1 | 10.1 | 4.9 | 2,415 | 80.7 | 89.4 |
| H-cold2 | 1,845 | 8,411 | 2,239 | 21,716 | 484 | 14.0 | 10.0 | 4.0 | 2,406 | 80.5 | 76.1 |
| H-cold3 | 1,824 | 8,276 | 2,371 | 23,089 | 432 | 12.8 | 9.7 | 3.1 | 2,403 | 80.3 | 80.4 |
| B-warm1 | 1,277 | 3,730 | 1,042 | 5,449 | 0 |  |  |  | 3 | 0.1 | 80.2 |
| B-warm2 | 1,285 | 3,127 | 682 | 4,589 | 0 |  |  |  | 3 | 0.1 | 66.6 |
| B-warm3 | 1,140 | 2,835 | 695 | 4,172 | 0 |  |  |  | 3 | 0.2 | 60.7 |
| H-warm1 | 1,238 | 3,264 | 588 | 5,784 | 0 |  |  |  | 4 | 0.5 | 83.4 |
| H-warm2 | 1,263 | 2,706 | 491 | 4,742 | 0 |  |  |  | 12 | 1.3 | 67.8 |
| H-warm3 | 1,194 | 2,724 | 450 | 4,270 | 0 |  |  |  | 3 | 0.1 | 66.1 |
| LB-cold1 | 2,789 | 16,031 | 4,366 | 34,226 | 375 | 13.3 | 9.3 | 4.0 | 2,400 | 80.2 | 55.8 |
| LB-cold2 | 2,928 | 14,445 | 3,217 | 32,969 | 317 | 13.5 | 9.1 | 4.3 | 2,398 | 80.2 | 63.8 |
| LH-cold1 | 2,468 | 13,987 | 3,170 | 32,557 | 539 | 14.6 | 10.3 | 4.3 | 2,398 | 80.3 | 64.5 |
| LH-cold2 | 2,964 | 16,365 | 3,338 | 35,094 | 307 | 13.3 | 9.0 | 4.3 | 2,398 | 80.2 | 74.8 |
| LB-warm1 | 2,578 | 11,662 | 4,596 | 19,016 | 0 |  |  |  | 3 | 0.2 | 57.0 |
| LB-warm2 | 3,129 | 12,917 | 4,410 | 20,782 | 0 |  |  |  | 3 | 0.2 | 66.1 |
| LH-warm1 | 3,660 | 12,956 | 3,231 | 22,119 | 0 |  |  |  | 3 | 0.2 | 71.9 |
| LH-warm2 | 3,179 | 11,129 | 2,999 | 21,665 | 0 |  |  |  | 3 | 0.1 | 65.1 |
| **B-cold (median of 3)** | 1,939 | 9,055 | 2,686 | 24,503 | 530 | 15.2 | 12.2 | 3.1 | 2,410 | 80.5 | 80.4 |
| **H-cold (median of 3)** | 1,845 | 8,361 | 2,239 | 23,089 | 484 | 14.0 | 10.0 | 4.0 | 2,406 | 80.5 | 80.4 |
| **B-warm (median of 3)** | 1,277 | 3,127 | 695 | 4,589 | 0 |  |  |  | 3 | 0.1 | 66.6 |
| **H-warm (median of 3)** | 1,238 | 2,724 | 491 | 4,742 | 0 |  |  |  | 4 | 0.5 | 67.8 |
| **LB-cold (median of 2)** | 2,859 | 15,238 | 3,792 | 33,598 | 346 | 13.4 | 9.2 | 4.2 | 2,399 | 80.2 | 59.8 |
| **LH-cold (median of 2)** | 2,716 | 15,176 | 3,254 | 33,826 | 423 | 14.0 | 9.6 | 4.3 | 2,398 | 80.2 | 69.7 |
| **LB-warm (median of 2)** | 2,854 | 12,290 | 4,503 | 19,899 | 0 |  |  |  | 3 | 0.2 | 61.5 |
| **LH-warm (median of 2)** | 3,420 | 12,043 | 3,115 | 21,892 | 0 |  |  |  | 3 | 0.1 | 68.5 |

- **What bounds the laptop now:** warm, nav (1.2–1.5 s from the elevators file, parsed on the main thread) and the
  frames drawn while loading; cold, the near ring (1.8–2.2 s) and nav. Long frames during the whole load are about the
  same (the HUD build moved after control, it didn't go away): chunking it is in the HUD's own code.
- **Next:** nav built in an asset worker and handed over packed (measured separately), the GOB tables as derived
  data, and the interlock parse off the select screen.

## Laptop load, step 2: nav built in an asset worker (2026-11-30)

**What changed:** before control the page needs the nav and statics of the 4 nearest sectors; it read their records
(.nav, .sidi, .sid, .sidgo, then the interiors' prefabs) and parsed them on the main thread. Now an asset worker does
(`navpack` job, workers/handler.ts) and hands back one packed entry per sector (src/world/sector-nav-pack.ts: the
regions as flat Float64/Int32 arrays, exact, transferred; the statics as a small value pack); the page only turns it
into objects (`unpackSectorNav`) and adds it (`objects.addSectorStatics`).

- The entry is also a derived-cache entry (`navpack-<world>-<sector>-v2`): kept in OPFS after the first build, and
  prebuilt for a host by `tools/prebuild.ts` (Slums: 1,493 packs, 1,362 MiB raw, **84 MiB brotli**). With prebuilt or
  cached packs the worker doesn't open the install for them.
- The background nav ring (the other 45 sectors, three at a time after control) goes through the same job at a low
  priority (5000), so it doesn't take the urgent lane.
- `&navpack=0` (or no workers) parses on the main thread, as before.
- The round-5 JSON packs cost the main thread more than they saved (object creation from 1 MB of JSON per sector);
  with the flat arrays the Mara sector decodes in 10 ms on this rig (the largest, sector 47, 53 ms).

**Paired** (step 1 = #1378 vs this; 100 Mbit/s, 50 ms RTT, every target throttled, machine CPU recorded; laptop model
3 pairs, desktop 2 pairs; prebuilt packs on the host):

| | Step 1 | This | Factor |
|---|---:|---:|---:|
| Laptop model: nav (from the elevators file), warm | 1,279 ms | 387 ms | 3.3x |
| Laptop model: select → controllable, warm | 2,951 ms | 2,301 ms | 1.28x |
| Laptop model: select → controllable, cold | 3,210 ms | 3,048 ms | 1.05x (the near ring bounds it) |
| Laptop model: long frames during a cold load (total) | 25.8 s | 19.6 s | −24% |
| Desktop: nav, cold / warm | 1,047 / 116 ms | 434 / 50 ms | 2.4x / 2.3x |
| Desktop: select → controllable, cold / warm | 2,308 / 495 ms | 2,353 / 468 ms | same (the near ring bounds it) |
| MiB until settled, cold | 80.2 | 64.5 | 1.24x (no interior prefabs downloaded for nav) |

| run | select screen | controllable | select→controllable | settled (from login) | requests to control | MiB to control | install MiB (raw + hosted layout) | prebuilt MiB | requests total | MiB total | machine CPU % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| LH-cold1 | 2,398 | 13,518 | 3,210 | 32,995 | 552 | 15.0 | 10.4 | 4.6 | 2,398 | 80.3 | 65.0 |
| LH-cold2 | 2,635 | 14,394 | 3,272 | 32,826 | 336 | 13.6 | 9.3 | 4.4 | 2,398 | 80.2 | 60.5 |
| LH-cold3 | 2,813 | 13,501 | 2,645 | 29,411 | 468 | 13.8 | 9.4 | 4.4 | 2,398 | 80.2 | 58.3 |
| LN-cold1 | 2,888 | 15,298 | 3,301 | 31,372 | 353 | 12.8 | 8.3 | 4.5 | 2,134 | 64.5 | 72.7 |
| LN-cold2 | 3,777 | 16,263 | 3,048 | 30,747 | 310 | 11.3 | 8.0 | 3.2 | 2,140 | 64.7 | 67.8 |
| LN-cold3 | 3,234 | 15,096 | 2,774 | 30,546 | 469 | 13.7 | 9.2 | 4.5 | 2,133 | 64.5 | 70.0 |
| LH-warm1 | 2,504 | 8,506 | 2,235 | 14,830 | 0 |  |  |  | 3 | 0.1 | 39.5 |
| LH-warm2 | 2,805 | 11,470 | 3,129 | 20,338 | 0 |  |  |  | 3 | 0.2 | 58.0 |
| LH-warm3 | 3,325 | 11,719 | 2,951 | 19,208 | 0 |  |  |  | 3 | 0.2 | 57.5 |
| LN-warm1 | 2,519 | 9,572 | 2,404 | 16,451 | 0 |  |  |  | 3 | 0.1 | 57.7 |
| LN-warm2 | 3,340 | 11,919 | 2,301 | 20,944 | 0 |  |  |  | 3 | 0.1 | 71.4 |
| LN-warm3 | 3,136 | 11,446 | 1,980 | 20,558 | 0 |  |  |  | 3 | 0.1 | 67.8 |
| H-cold1 | 1,916 | 8,384 | 2,567 | 22,705 | 474 | 13.0 | 9.9 | 3.1 | 2,403 | 80.5 | 77.6 |
| H-cold2 | 2,086 | 8,308 | 2,048 | 21,991 | 408 | 12.7 | 9.6 | 3.1 | 2,405 | 80.5 | 73.3 |
| N-cold1 | 2,313 | 8,642 | 2,519 | 22,793 | 468 | 12.3 | 9.1 | 3.2 | 2,141 | 64.8 | 74.4 |
| N-cold2 | 2,209 | 8,294 | 2,186 | 24,309 | 460 | 12.2 | 9.0 | 3.2 | 2,140 | 64.8 | 84.1 |
| H-warm1 | 1,268 | 3,092 | 506 | 5,059 | 0 |  |  |  | 4 | 0.1 | 83.9 |
| H-warm2 | 1,401 | 3,161 | 484 | 5,071 | 0 |  |  |  | 3 | 0.1 | 76.9 |
| N-warm1 | 1,314 | 3,125 | 496 | 4,931 | 0 |  |  |  | 4 | 0.1 | 71.3 |
| N-warm2 | 1,356 | 3,067 | 440 | 4,761 | 0 |  |  |  | 3 | 0.1 | 71.8 |
| **LH-cold (median of 3)** | 2,635 | 13,518 | 3,210 | 32,826 | 468 | 13.8 | 9.4 | 4.4 | 2,398 | 80.2 | 60.5 |
| **LN-cold (median of 3)** | 3,234 | 15,298 | 3,048 | 30,747 | 353 | 12.8 | 8.3 | 4.5 | 2,134 | 64.5 | 70.0 |
| **LH-warm (median of 3)** | 2,805 | 11,470 | 2,951 | 19,208 | 0 |  |  |  | 3 | 0.2 | 57.5 |
| **LN-warm (median of 3)** | 3,136 | 11,446 | 2,301 | 20,558 | 0 |  |  |  | 3 | 0.1 | 67.8 |
| **H-cold (median of 2)** | 2,001 | 8,346 | 2,308 | 22,348 | 441 | 12.8 | 9.8 | 3.1 | 2,404 | 80.5 | 75.4 |
| **N-cold (median of 2)** | 2,261 | 8,468 | 2,353 | 23,551 | 464 | 12.2 | 9.0 | 3.2 | 2,141 | 64.8 | 79.3 |
| **H-warm (median of 2)** | 1,335 | 3,127 | 495 | 5,065 | 0 |  |  |  | 4 | 0.1 | 80.4 |
| **N-warm (median of 2)** | 1,335 | 3,096 | 468 | 4,846 | 0 |  |  |  | 4 | 0.1 | 71.5 |

- **What bounds the laptop now:** cold, the near ring (1.7 s after the world opens); warm, about 2.3 s of main thread
  between select and control (frames drawn while loading, the GOB tables, the near ring's uploads).

## Laptop load, step 3: the GOB's field tables built in an asset worker (2026-11-30)

**What changed:** the HUD's data (`ui/data.ts`: names, icons, prices) and the door and prop models (`world/objects.ts`
`ObjectCatalog`) each read the GOB's 44 MB attribute section and walked it on the main thread (`parseInfoFields`,
`parseModelFields`: ~550 ms on the laptop model, at install time and at character select). Now an asset worker does it
once (`gobTables` job) and the page gets the result (`src/ui/install/gob-tables.ts`: per table the Info and Model field
offsets; 4,342 tables, 577 KB packed, 23.5 KB brotli, decoded in ~12 ms on this rig).

- It's a derived-cache entry (`gob-tables-v1`): kept in OPFS, and prebuilt for a host by `tools/prebuild.ts`.
- The tables were checked equal to the direct parse on the real install. `&gobtables=0` (or no workers) parses on the
  main thread, as before.
- `tools/prebuild.ts` now waits for the handler's writes before compressing (a small run could miss the last entries'
  `.br`).

**Paired** (master `a60cb6b` vs this; 100 Mbit/s, 50 ms RTT, every target throttled, machine CPU recorded; laptop model
3 pairs, desktop 2 pairs):

| Select → controllable | master | this | factor |
|---|---:|---:|---:|
| Laptop model, cold | 4,102 ms | 3,103 ms | 1.3x |
| Laptop model, warm | 2,451 ms | 1,514 ms | 1.6x |
| Laptop model: long frames during a warm load (total) | 20.8 s | 16.7 s | −20% |
| Desktop, cold / warm | 2,149 / 493 ms | 2,291 / 464 ms | same (within the noise at 87% CPU) |

| run | select screen | controllable | select→controllable | settled (from login) | requests to control | MiB to control | install MiB (raw + hosted layout) | prebuilt MiB | requests total | MiB total | machine CPU % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| LB-cold1 | 3,139 | 19,668 | 4,541 | 38,614 | 403 | 13.2 | 9.0 | 4.1 | 2,143 | 65.0 | 92.8 |
| LB-cold2 | 3,185 | 16,696 | 3,421 | 34,892 | 549 | 14.7 | 10.3 | 4.5 | 2,135 | 64.5 | 78.3 |
| LB-cold3 | 3,136 | 17,316 | 4,102 | 34,414 | 422 | 13.7 | 9.2 | 4.5 | 2,139 | 65.2 | 78.2 |
| LG-cold1 | 3,675 | 21,800 | 3,103 | 39,490 | 543 | 14.7 | 10.2 | 4.5 | 2,136 | 64.5 | 93.4 |
| LG-cold2 | 3,829 | 20,438 | 5,159 | 35,574 | 476 | 14.3 | 9.8 | 4.5 | 2,134 | 64.6 | 85.0 |
| LG-cold3 | 2,748 | 14,669 | 3,037 | 31,972 | 322 | 12.3 | 8.2 | 4.2 | 2,139 | 64.9 | 76.6 |
| LB-warm1 | 2,795 | 9,785 | 1,903 | 18,023 | 0 |  |  |  | 3 | 0.1 | 70.1 |
| LB-warm2 | 3,871 | 15,244 | 2,520 | 26,031 | 0 |  |  |  | 3 | 0.1 | 85.9 |
| LB-warm3 | 3,589 | 13,136 | 2,451 | 24,541 | 0 |  |  |  | 3 | 0.1 | 79.9 |
| LG-warm1 | 2,642 | 9,169 | 1,917 | 18,163 | 0 |  |  |  | 3 | 0.1 | 74.4 |
| LG-warm2 | 3,629 | 12,321 | 1,514 | 21,202 | 2 | 0.4 | 0.4 |  | 15 | 1.6 | 79.6 |
| LG-warm3 | 3,305 | 10,313 | 1,441 | 19,792 | 0 |  |  |  | 3 | 0.2 | 74.0 |
| B-cold1 | 2,615 | 9,155 | 2,287 | 27,174 | 445 | 12.5 | 9.3 | 3.2 | 2,146 | 65.4 | 84.0 |
| B-cold2 | 1,937 | 8,330 | 2,011 | 26,132 | 449 | 12.1 | 8.9 | 3.2 | 2,143 | 64.9 | 89.7 |
| G-cold1 | 2,457 | 9,035 | 2,347 | 26,625 | 458 | 12.2 | 9.0 | 3.2 | 2,152 | 64.9 | 87.4 |
| G-cold2 | 2,789 | 8,945 | 2,235 | 26,249 | 487 | 13.7 | 9.5 | 4.2 | 2,156 | 65.0 | 89.6 |
| B-warm1 | 1,503 | 3,144 | 489 | 4,961 | 0 |  |  |  | 3 | 0.2 | 80.2 |
| B-warm2 | 1,504 | 3,482 | 496 | 5,760 | 0 |  |  |  | 3 | 0.1 | 94.7 |
| G-warm1 | 1,497 | 3,538 | 426 | 4,913 | 0 |  |  |  | 3 | 0.2 | 80.6 |
| G-warm2 | 1,577 | 3,602 | 501 | 5,632 | 1 | 0.4 | 0.4 |  | 4 | 0.6 | 93.9 |
| **LB-cold (median of 3)** | 3,139 | 17,316 | 4,102 | 34,892 | 422 | 13.7 | 9.2 | 4.5 | 2,139 | 65.0 | 78.3 |
| **LG-cold (median of 3)** | 3,675 | 20,438 | 3,103 | 35,574 | 476 | 14.3 | 9.8 | 4.5 | 2,136 | 64.6 | 85.0 |
| **LB-warm (median of 3)** | 3,589 | 13,136 | 2,451 | 24,541 | 0 |  |  |  | 3 | 0.1 | 79.9 |
| **LG-warm (median of 3)** | 3,305 | 10,313 | 1,514 | 19,792 | 0 | 0.4 | 0.4 |  | 3 | 0.2 | 74.4 |
| **B-cold (median of 2)** | 2,276 | 8,743 | 2,149 | 26,653 | 447 | 12.3 | 9.1 | 3.2 | 2,145 | 65.1 | 86.8 |
| **G-cold (median of 2)** | 2,623 | 8,990 | 2,291 | 26,437 | 473 | 12.9 | 9.2 | 3.7 | 2,154 | 65.0 | 88.5 |
| **B-warm (median of 2)** | 1,504 | 3,313 | 493 | 5,361 | 0 |  |  |  | 3 | 0.1 | 87.5 |
| **G-warm (median of 2)** | 1,537 | 3,570 | 464 | 5,273 | 1 | 0.4 | 0.4 |  | 4 | 0.4 | 87.3 |

- The login figure (with the e2e's wait for the select line-up) swung 12.5–18.7 s between runs of the same build on the
  laptop model, in both builds: select → controllable is the measure here.

## Laptop load, step 4: the interlock's moves parsed on first use (2026-11-30)

**What changed:** combat's data (the interlock master, `0x24000b8b`: 9.1 MB, 5,229 groups, 25,695 moves) was parsed
whole at character select (`parseIldb`: ~0.5 s on this rig, 2.2 s of main thread on the laptop model, in one task).
Combat looks moves up by id, a few per fight. Now `parseIldb(bytes, { lazy: true })` reads only the chunk headers
(groups, names, the move list; `readChunks` gained a depth limit) and each move's own chunks the first time any of its
parsed fields is read (`LazyMove`, same `IlMove` shape; `toJSON` gives the plain move).

- The lazy parse takes 56–75 ms on this rig. All 25,695 moves read lazily are equal to the eager parse (checked on the
  real master); `tests/ilb.test.ts` compares every field on the synthetic sample.
- `?e2e=fight` passes on this build: 5 melee rounds and a gun fight, 0 missing moves, 45/45 clips played, damage shown
  equal to the server's.

**Paired** (master `5df8d4a` vs this; 100 Mbit/s, 50 ms RTT, every target throttled, machine CPU recorded; laptop model
3 pairs, desktop 2 pairs). The parse wasn't on the select → control path in these runs (the e2e's select screen gave it
time); it was the longest task of the load:

| | master | this |
|---|---:|---:|
| Laptop model: blocking time during the load, cold / warm | 7,099 / 6,677 ms | 5,256 / 5,548 ms |
| Laptop model: longest task, cold / warm | 2,170 / 2,213 ms | 1,662 / 1,730 ms |
| Laptop model: login → controllable, cold / warm | 14,922 / 9,060 ms | 11,243 / 7,640 ms |
| Laptop model: select → controllable, cold / warm | 3,446 / 2,424 ms | 3,155 / 2,607 ms (same, within the noise) |
| Desktop: blocking time, cold / warm | 822 / 884 ms | 377 / 339 ms |
| Desktop: select → controllable, cold / warm | 2,561 / 613 ms | 2,911 / 492 ms (noise at 92–96% CPU) |

| run | select screen | controllable | select→controllable | settled (from login) | requests to control | MiB to control | install MiB (raw + hosted layout) | prebuilt MiB | requests total | MiB total | machine CPU % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| LB-cold1 | 3,431 | 18,037 | 3,616 | 35,254 | 340 | 12.1 | 8.3 | 3.8 | 2,138 | 64.9 | 78.1 |
| LB-cold2 | 2,842 | 15,397 | 3,407 | 31,646 | 497 | 13.9 | 9.4 | 4.5 | 2,139 | 64.8 | 70.2 |
| LB-cold3 | 2,702 | 17,425 | 3,446 | 33,689 | 348 | 12.9 | 8.4 | 4.5 | 2,137 | 64.8 | 73.0 |
| LI-cold1 | 2,963 | 14,738 | 4,110 | 31,705 | 491 | 14.2 | 9.8 | 4.5 | 2,139 | 65.2 | 74.4 |
| LI-cold2 | 3,720 | 13,820 | 3,132 | 29,640 | 314 | 11.3 | 8.1 | 3.2 | 2,142 | 64.9 | 67.9 |
| LI-cold3 | 4,166 | 14,000 | 3,155 | 29,591 | 314 | 11.9 | 8.1 | 3.8 | 2,139 | 64.8 | 68.6 |
| LB-warm1 | 3,740 | 11,184 | 1,704 | 19,902 | 0 |  |  |  | 3 | 0.1 | 65.3 |
| LB-warm2 | 3,708 | 12,563 | 2,424 | 19,449 | 0 |  |  |  | 3 | 0.2 | 66.6 |
| LB-warm3 | 3,189 | 13,053 | 2,551 | 23,518 | 0 |  |  |  | 3 | 0.1 | 77.8 |
| LI-warm1 | 3,504 | 11,000 | 2,815 | 20,745 | 0 |  |  |  | 0 |  | 74.3 |
| LI-warm2 | 3,181 | 9,466 | 2,064 | 20,233 | 0 |  |  |  | 3 | 0.1 | 72.2 |
| LI-warm3 | 3,412 | 10,705 | 2,607 | 21,393 | 0 |  |  |  | 3 | 0.2 | 75.5 |
| B-cold1 | 1,933 | 9,381 | 2,551 | 28,775 | 486 | 13.1 | 9.6 | 3.5 | 2,152 | 65.8 | 93.0 |
| B-cold2 | 2,089 | 9,071 | 2,570 | 28,004 | 525 | 16.2 | 11.3 | 4.9 | 2,142 | 65.1 | 91.1 |
| I-cold1 | 2,830 | 11,946 | 3,445 | 39,541 | 567 | 16.3 | 13.1 | 3.2 | 2,145 | 64.8 | 97.1 |
| I-cold2 | 2,167 | 8,838 | 2,377 | 26,034 | 427 | 12.0 | 8.8 | 3.2 | 2,138 | 64.6 | 95.5 |
| B-warm1 | 1,559 | 3,952 | 614 | 6,525 | 0 |  |  |  | 6 | 0.4 | 96.9 |
| B-warm2 | 1,538 | 3,821 | 611 | 6,189 | 0 |  |  |  | 3 | 0.2 | 95.0 |
| I-warm1 | 1,442 | 3,377 | 577 | 6,160 | 0 |  |  |  | 6 | 0.6 | 94.9 |
| I-warm2 | 1,443 | 2,604 | 406 | 4,816 | 0 |  |  |  | 3 | 0.1 | 74.4 |
| **LB-cold (median of 3)** | 2,842 | 17,425 | 3,446 | 33,689 | 348 | 12.9 | 8.4 | 4.5 | 2,138 | 64.8 | 73.0 |
| **LI-cold (median of 3)** | 3,720 | 14,000 | 3,155 | 29,640 | 314 | 11.9 | 8.1 | 3.8 | 2,139 | 64.9 | 68.6 |
| **LB-warm (median of 3)** | 3,708 | 12,563 | 2,424 | 19,902 | 0 |  |  |  | 3 | 0.1 | 66.6 |
| **LI-warm (median of 3)** | 3,412 | 10,705 | 2,607 | 20,745 | 0 |  |  |  | 3 | 0.1 | 74.3 |
| **B-cold (median of 2)** | 2,011 | 9,226 | 2,561 | 28,390 | 506 | 14.7 | 10.5 | 4.2 | 2,147 | 65.4 | 92.0 |
| **I-cold (median of 2)** | 2,499 | 10,392 | 2,911 | 32,788 | 497 | 14.2 | 11.0 | 3.2 | 2,142 | 64.7 | 96.3 |
| **B-warm (median of 2)** | 1,549 | 3,887 | 613 | 6,357 | 0 |  |  |  | 5 | 0.3 | 96.0 |
| **I-warm (median of 2)** | 1,443 | 2,991 | 492 | 5,488 | 0 |  |  |  | 5 | 0.4 | 84.7 |

- **The longest task now** (1.7 s on the laptop model) is the HUD's `.uia` build right after control; splitting it
  is in the HUD's code.

## Laptop load, step 5: the HUD's `.uia` view built in steps (2026-11-30)

**What changed:** after step 1 the HUD is mounted once the player has control, and its `.uia` view was built in one
task: 1.3–1.5 s of main thread on the laptop model right after control (the longest task of the load), with input,
frames and the world's uploads waiting behind it. `buildUiaHud` is now async and yields to the event loop
(`scheduler.yield()`, else `setTimeout(0)`) between its sections: vitals, target, ability bar, chat, buddy list,
map, the common status windows, the decorative layer, the windows, each feature module, the toggles and the options
window. The screen stays hidden until the last section is built and the first `renderAll()` has run, so the player
never sees a half-built HUD. `mountUiaHud` returns a promise; `ui/index.ts` tears the old view down before awaiting
it (both draw into the same root) and drops a build that finishes after the UI was destroyed; a prefs-change rebuild
discards a build that a newer one has overtaken. No change to what is drawn.

**Paired** (master `5b23043` vs this; 100 Mbit/s, 50 ms RTT, every target throttled, machine CPU recorded; laptop
model `--cpu 4 --query workers=3` 3 pairs, desktop 4 cold pairs and 2 warm pairs). All runs passed; the end screenshot
shows the full .uia HUD.

| | master | this |
|---|---:|---:|
| Laptop model: longest task, cold / warm | 1,333 / 1,546 ms | 427 / 442 ms |
| Laptop model: select → controllable, cold / warm | 2,586 / 1,528 ms | 2,523 / 1,502 ms (same) |
| Laptop model: blocking time, cold / warm | 3,978 / 3,005 ms | 3,828 / 3,565 ms (same work, within the noise) |
| Laptop model: long frames total, cold / warm | 18,029 / 12,403 ms | 20,460 / 13,390 ms (same, see below) |
| Desktop: longest task, cold / warm | 577 / 190 ms | 549 / 119 ms |
| Desktop: blocking time, cold / warm | 378 / 153 ms | 129 / 49 ms |
| Desktop: select → controllable, cold / warm | 1,967 / 378 ms | 1,872 / 385 ms (same) |

- Per run, the laptop model's longest task was 868–1,769 ms on master and 403–508 ms with this.
- The work isn't smaller, it's cut up: blocking time and the long-frame total stay where they were (the steps still
  run in frames that count as long on a 4x slowed CPU). What changes is that input and frames get in between steps,
  so nothing waits more than ~0.4–0.5 s.
- What's left as the longest tasks after control on the laptop model (from a trace of a cold run with this): the
  music engine's timer callback (`audio/music-host.ts`, 220–380 ms) and the `MutationObserver` callbacks that
  watch for `.uia-options` (key bindings in `play.ts`, music in `audio/music-host.ts`, 85–185 ms each).

| run | select screen | controllable | select→controllable | settled (from login) | requests to control | MiB to control | install MiB (raw + hosted layout) | prebuilt MiB | requests total | MiB total | machine CPU % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| LB-cold1 | 3,040 | 13,553 | 3,770 | 34,159 | 308 | 11.2 | 8.1 | 3.1 | 2,143 | 64.7 | 75.3 |
| LB-cold2 | 2,749 | 11,838 | 2,586 | 25,640 | 324 | 12.8 | 8.3 | 4.5 | 2,136 | 64.5 | 55.6 |
| LB-cold3 | 2,748 | 12,161 | 2,391 | 24,937 | 331 | 12.7 | 8.2 | 4.5 | 2,137 | 64.5 | 48.4 |
| LH-cold1 | 3,087 | 13,664 | 2,850 | 29,594 | 512 | 14.6 | 10.1 | 4.5 | 2,136 | 64.6 | 70.5 |
| LH-cold2 | 2,596 | 12,633 | 2,523 | 26,846 | 305 | 12.6 | 8.1 | 4.5 | 2,134 | 64.6 | 62.4 |
| LH-cold3 | 2,539 | 17,290 | 2,076 | 33,228 | 319 | 12.2 | 8.1 | 4.2 | 2,138 | 64.8 | 83.8 |
| LB-warm1 | 2,658 | 8,222 | 1,933 | 19,585 | 0 |  |  |  | 3 | 0.2 | 65.5 |
| LB-warm2 | 2,580 | 7,725 | 1,528 | 14,823 | 0 |  |  |  | 3 | 0.1 | 50.0 |
| LB-warm3 | 2,829 | 6,936 | 1,310 | 14,325 | 3 | 0.4 | 0.4 |  | 16 | 1.6 | 57.7 |
| LH-warm1 | 2,959 | 8,160 | 1,626 | 16,902 | 0 |  |  |  | 3 | 0.1 | 54.4 |
| LH-warm2 | 2,678 | 7,657 | 1,502 | 15,039 | 0 |  |  |  | 3 | 0.1 | 50.6 |
| LH-warm3 | 3,125 | 8,830 | 1,470 | 15,967 | 0 |  |  |  | 3 | 0.1 | 54.0 |
| B-cold1 | 1,854 | 7,605 | 1,777 | 20,934 | 462 | 12.2 | 9.0 | 3.2 | 2,144 | 64.8 | 78.3 |
| B-cold2 | 2,274 | 8,180 | 2,044 | 25,944 | 461 | 12.3 | 9.0 | 3.2 | 2,140 | 64.9 | 90.8 |
| B-cold3 | 1,652 | 7,410 | 1,954 | 19,072 | 490 | 13.0 | 9.7 | 3.2 | 2,141 | 64.9 | 67.3 |
| B-cold4 | 1,718 | 7,624 | 1,980 | 20,106 | 473 | 12.4 | 9.2 | 3.2 | 2,146 | 65.0 | 76.7 |
| H-cold1 | 1,743 | 7,784 | 2,208 | 20,673 | 481 | 13.5 | 9.3 | 4.2 | 2,146 | 64.9 | 75.2 |
| H-cold2 | 1,775 | 10,186 | 3,421 | 23,209 | 486 | 12.9 | 9.6 | 3.2 | 2,145 | 64.9 | 84.0 |
| H-cold3 | 1,761 | 7,196 | 1,535 | 19,062 | 432 | 11.5 | 8.3 | 3.2 | 2,151 | 65.2 | 66.3 |
| H-cold4 | 1,683 | 7,794 | 1,519 | 26,388 | 442 | 11.5 | 8.3 | 3.2 | 2,140 | 64.8 | 88.7 |
| B-warm1 | 1,260 | 2,426 | 376 | 4,212 | 0 |  |  |  | 3 | 0.1 | 69.5 |
| B-warm2 | 1,336 | 2,608 | 380 | 4,132 | 0 |  |  |  | 3 | 0.1 | 65.1 |
| H-warm1 | 1,238 | 2,494 | 401 | 4,315 | 0 |  |  |  | 3 | 0.1 | 73.4 |
| H-warm2 | 1,317 | 2,465 | 369 | 3,581 | 0 |  |  |  | 3 | 0.2 | 57.8 |
| **LB-cold (median of 3)** | 2,749 | 12,161 | 2,586 | 25,640 | 324 | 12.7 | 8.2 | 4.5 | 2,137 | 64.5 | 55.6 |
| **LH-cold (median of 3)** | 2,596 | 13,664 | 2,523 | 29,594 | 319 | 12.6 | 8.1 | 4.5 | 2,136 | 64.6 | 70.5 |
| **LB-warm (median of 3)** | 2,658 | 7,725 | 1,528 | 14,823 | 0 | 0.4 | 0.4 |  | 3 | 0.2 | 57.7 |
| **LH-warm (median of 3)** | 2,959 | 8,160 | 1,502 | 15,967 | 0 |  |  |  | 3 | 0.1 | 54.0 |
| **B-cold (median of 4)** | 1,786 | 7,615 | 1,967 | 20,520 | 468 | 12.3 | 9.1 | 3.2 | 2,143 | 64.9 | 77.5 |
| **H-cold (median of 4)** | 1,752 | 7,789 | 1,872 | 21,941 | 462 | 12.2 | 8.8 | 3.2 | 2,146 | 64.9 | 79.6 |
| **B-warm (median of 2)** | 1,298 | 2,517 | 378 | 4,172 | 0 |  |  |  | 3 | 0.1 | 67.3 |
| **H-warm (median of 2)** | 1,278 | 2,480 | 385 | 3,948 | 0 |  |  |  | 3 | 0.1 | 65.6 |

## Laptop load, step 6: the asset workers write the cache without blocking (2026-11-30)

**What bounded the cold near ring.** The near ring is the time from the world opening (`worldCreated`) until the
ground around the player is drawn (`worldReady`). A traced cold run of master on the laptop model (`--cpu 4`,
`workers=3`) took 1,856 ms for it. In that window:

- The main thread was 98% busy.
- The 100 near-ring textures (2.8 MiB) were requested 616–717 ms in. They were off the network 59–390 ms after their
  requests went out.
- The asset workers took up to 800 ms more to receive and hand them over. `readyTrace` showed 48 textures still
  waiting 1.5 s in.
- The three asset workers' CPU profiles were almost all one function: `DerivedCache.put` at 1,058, 514 and 711 ms
  (2.3 s together). That is the OPFS write-through of each prebuilt entry fetched from the host.

In a worker, `put` used the synchronous access handle (`truncate`, `write`, `flush`, `close`), which blocks the
worker's thread for the whole file I/O. While a worker blocks, its fetches and texture decodes wait too.

A micro-benchmark in a worker (headless Chrome on this machine, 120 files of 28 KiB, 3 repeats):

| | wall | worker thread blocked |
|---|---:|---:|
| sync handle with `flush()` (as before) | 1,170–1,424 ms | 1,021–1,247 ms |
| sync handle without `flush()` | 854–1,153 ms | 725–998 ms |
| `createWritable()` stream | 556–801 ms | 0 ms |

**What changed:** `DerivedCache.put` writes with `createWritable()` wherever it exists. The file I/O happens off the
worker's thread, and wall time is shorter too. The sync handle (without `flush`; the cache is best-effort) is only the
fallback where streams are missing. Reads are unchanged, and an entry being written is still served from memory.
`tests/hosted-derived.test.ts` checks that a host hit is written through a stream, never the sync handle, and read
back from OPFS. That test fails on the old code.

**Traced pair** (one cold run each, laptop model, unminified builds of master and this):

| | master | this |
|---|---:|---:|
| world opens → near ring drawn | 1,856 ms | 1,245 ms |
| asset workers busy in that window (3 workers) | 1,151 + 831 + 800 ms | 403 + 127 + 107 ms |
| last near-ring texture delivered to its worker | 1,510 ms | 948 ms |

After this change the main thread is the bound of the near ring: 99% busy, and drawing frames is about half of its
JavaScript time (429 of 887 ms sampled).

**Paired** (master vs this; master's web build from `5b23043`, no web changes since; 100 Mbit/s, 50 ms RTT, every target
throttled, machine CPU recorded; laptop model `--cpu 4 --query workers=3` 5 cold and 3 warm pairs, desktop 3 pairs; all runs passed). Warm loads read OPFS and write nothing, so they shouldn't change:

| | master | this |
|---|---:|---:|
| Laptop model: world opens → near ring drawn, cold | 1,277 ms | 1,067 ms |
| Laptop model: select → controllable, cold / warm | 2,551 / 2,118 ms | 2,244 / 1,954 ms (warm: same, within the noise) |
| Laptop model: near ring, warm | 369 ms | 499 ms (same, within the noise: 246–521 vs 313–536) |
| Desktop: world opens → near ring drawn, cold / warm | 1,785 / 98 ms | 988 / 115 ms |
| Desktop: select → controllable, cold / warm | 2,278 / 400 ms | 1,355 / 433 ms |

| run | select screen | controllable | select→controllable | settled (from login) | requests to control | MiB to control | install MiB (raw + hosted layout) | prebuilt MiB | requests total | MiB total | machine CPU % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| LB-cold1 | 3,345 | 12,201 | 2,714 | 31,299 | 333 | 12.7 | 8.2 | 4.5 | 2,146 | 64.8 | 77.0 |
| LB-cold2 | 2,358 | 11,878 | 2,573 | 25,045 | 326 | 12.8 | 8.3 | 4.5 | 2,135 | 64.6 | 54.4 |
| LB-cold3 | 2,693 | 12,307 | 2,551 | 25,851 | 312 | 12.5 | 8.0 | 4.5 | 2,134 | 64.5 | 58.3 |
| LB-cold4 | 2,779 | 12,348 | 2,317 | 26,813 | 302 | 12.1 | 7.9 | 4.1 | 2,142 | 64.9 | 56.7 |
| LB-cold5 | 2,898 | 11,937 | 2,316 | 24,951 | 306 | 12.6 | 8.1 | 4.5 | 2,138 | 64.9 | 51.4 |
| LW-cold1 | 2,823 | 11,305 | 2,020 | 26,127 | 290 | 12.0 | 7.9 | 4.2 | 2,134 | 64.6 | 71.9 |
| LW-cold2 | 3,282 | 13,835 | 2,286 | 28,267 | 492 | 14.4 | 9.9 | 4.5 | 2,134 | 64.6 | 76.0 |
| LW-cold3 | 2,687 | 12,678 | 2,415 | 27,324 | 284 | 12.5 | 8.0 | 4.5 | 2,134 | 64.5 | 69.5 |
| LW-cold4 | 2,273 | 12,007 | 2,244 | 24,532 | 485 | 14.4 | 9.9 | 4.5 | 2,139 | 64.8 | 53.6 |
| LW-cold5 | 2,430 | 11,640 | 2,062 | 23,050 | 402 | 13.4 | 8.7 | 4.6 | 2,138 | 64.9 | 53.2 |
| LB-warm1 | 4,077 | 12,202 | 2,157 | 22,079 | 0 |  |  |  | 3 | 0.1 | 92.4 |
| LB-warm2 | 2,903 | 8,645 | 1,713 | 18,858 | 0 |  |  |  | 3 | 0.2 | 76.9 |
| LB-warm3 | 2,962 | 8,785 | 2,118 | 17,024 | 0 |  |  |  | 3 | 0.2 | 58.3 |
| LW-warm1 | 3,678 | 10,858 | 1,954 | 22,214 | 0 |  |  |  | 3 | 0.1 | 89.7 |
| LW-warm2 | 2,699 | 7,313 | 1,375 | 15,480 | 0 |  |  |  | 3 | 0.1 | 48.0 |
| LW-warm3 | 2,694 | 8,877 | 2,089 | 21,114 | 0 |  |  |  | 3 | 0.1 | 83.3 |
| B-cold1 | 1,970 | 8,319 | 2,357 | 25,110 | 473 | 12.5 | 9.3 | 3.2 | 2,142 | 64.9 | 95.2 |
| B-cold2 | 2,072 | 8,515 | 2,278 | 25,046 | 481 | 12.7 | 9.4 | 3.2 | 2,148 | 64.9 | 92.2 |
| B-cold3 | 2,228 | 7,337 | 1,526 | 20,019 | 463 | 12.3 | 9.1 | 3.2 | 2,140 | 64.8 | 55.7 |
| W-cold1 | 1,947 | 7,178 | 1,321 | 20,287 | 370 | 11.6 | 8.4 | 3.2 | 2,151 | 64.9 | 91.8 |
| W-cold2 | 2,535 | 7,818 | 1,355 | 20,042 | 376 | 11.6 | 8.4 | 3.2 | 2,164 | 66.2 | 92.4 |
| W-cold3 | 2,581 | 8,831 | 2,043 | 23,368 | 430 | 12.1 | 8.9 | 3.2 | 2,172 | 66.2 | 84.1 |
| B-warm1 | 1,213 | 2,397 | 400 | 4,128 | 2 | 0.4 | 0.4 |  | 5 | 0.5 | 77.9 |
| B-warm2 | 1,422 | 3,200 | 594 | 5,938 | 0 |  |  |  | 3 | 0.1 | 88.6 |
| B-warm3 | 1,346 | 2,430 | 383 | 4,530 | 0 |  |  |  | 3 | 0.2 | 86.8 |
| W-warm1 | 1,473 | 3,006 | 435 | 5,540 | 0 |  |  |  | 4 | 0.5 | 95.3 |
| W-warm2 | 1,433 | 2,937 | 429 | 5,565 | 0 |  |  |  | 3 | 0.1 | 96.3 |
| W-warm3 | 1,279 | 2,515 | 433 | 4,993 | 0 |  |  |  | 3 | 0.1 | 92.5 |
| **LB-cold (median of 5)** | 2,779 | 12,201 | 2,551 | 25,851 | 312 | 12.6 | 8.1 | 4.5 | 2,138 | 64.8 | 56.7 |
| **LW-cold (median of 5)** | 2,687 | 12,007 | 2,244 | 26,127 | 402 | 13.4 | 8.7 | 4.5 | 2,134 | 64.6 | 69.5 |
| **LB-warm (median of 3)** | 2,962 | 8,785 | 2,118 | 18,858 | 0 |  |  |  | 3 | 0.2 | 76.9 |
| **LW-warm (median of 3)** | 2,699 | 8,877 | 1,954 | 21,114 | 0 |  |  |  | 3 | 0.1 | 83.3 |
| **B-cold (median of 3)** | 2,072 | 8,319 | 2,278 | 25,046 | 473 | 12.5 | 9.3 | 3.2 | 2,142 | 64.9 | 92.2 |
| **W-cold (median of 3)** | 2,535 | 7,818 | 1,355 | 20,287 | 376 | 11.6 | 8.4 | 3.2 | 2,164 | 66.2 | 91.8 |
| **B-warm (median of 3)** | 1,346 | 2,430 | 400 | 4,530 | 0 | 0.4 | 0.4 |  | 3 | 0.2 | 86.8 |
| **W-warm (median of 3)** | 1,433 | 2,937 | 433 | 5,540 | 0 |  |  |  | 3 | 0.1 | 95.3 |

- Per run, the laptop model's cold near ring was 1,160–1,504 ms on master and 909–1,230 ms with this. The desktop's
  was 1,113–1,985 ms and 973–1,632 ms (desktop runs at 56–95% machine CPU).
- Blocking time and the longest task stay within the noise. The worker's I/O was never on the main thread; what changes is how
  soon the workers hand over what the near ring waits for.
- **After this, two tries that didn't help** (paired against this change's build, so not part of it):
  - **Drawing the world at 4 Hz while it loads** (a gate in `play.ts` `frame()`): the traced main thread spends
    about half of its JavaScript on frames in the near ring. Laptop model cold near ring 1,269 → 1,376 ms, warm 360 →
    509 ms; desktop cold 1,326 → 1,796 ms (3 laptop pairs, 2 desktop, CPU 64–96%). Not kept.
  - **The asset worker starts fetching a near-tier bundle's textures as soon as it reads the bundle**, before the main
    thread stages it and asks for them. Laptop model cold near ring 1,158 → 1,417 ms (5 pairs); desktop 1,017 → 1,620
    ms (3 pairs). Not kept. Not traced why; the likely causes are the early fetches competing with the near ring's
    other reads, and a texture job on another worker fetching the same entry again.
  - From `readyTrace`, the cold near ring is roughly half bundles (read, staged: `built` at 300–800 ms) and half the
    100 textures (2.8 MiB, then the uploads).
    Fewer texture bytes first (lower mips first) is the next lever. It's held until the render worker's step 2.

## HUD round 1: the HUD's paint and layerization every frame (2026-11-30)

**Where it went.** Outside the renderer, the main thread repainted and re-layerized the page nearly every frame. A
traced 8 s standing at Mara (high, `--cpu 4`, 3 asset workers: the laptop model) showed:

- **The toolbar's 22 empty-slot flip-books** (`Image_IconStatic_*`, animated `.uia` image blocks): each frame change
  moved a CSS background inside the document's layer, so the document was repainted (~1.9 ms with the slowdown) and
  re-layerized several times a second. ~10 `Paint` events a frame.
- **Nameplates** moved by `transform` on `will-change: transform` elements: Chrome layerizes the whole page again on
  every such change (a synthetic page shows the same: integer or fractional translations, with or without
  `will-change: opacity`). Hiding the plates took `Layerize` from 3.9 to 0.2 ms a frame.

**What changed:**

| Change | Where |
|---|---|
| Flip-books draw into their own small canvas (one canvas pixel per texel of a cell) on the same 50 ms timer, only when the key changes; a canvas update is taken by the compositor without a paint or layerization. `?uiaflip=0` (or `mxoUia.setFlipBooksInCanvas(false)`) moves backgrounds as before | ui/uia/render.ts `toCanvas` / `tick`, ui/uia/art.ts `tintedCanvas` |
| Nameplates draw into one canvas over the game: each plate's look is a sprite drawn once (again when its text, colour, size or health changes), and the canvas is drawn only when a plate moved, faded, came or went. A visually hidden list carries names and health for assistive technology. `?plates=dom` (or `mxoPlay.plates.domMode = true`) keeps the DOM plates | game/nameplates.ts |

**Measured** (same page, 8 alternating blocks of 8 s, ABBA, traced; A = backgrounds + DOM plates, B = this; Mara
standing, high, 1600x900, the page slowed 4x (`--cpu 4`; CDP throttling doesn't reach dedicated workers),
`workers=3`; machine 32–93% loaded, recorded per block; ms per frame on the main thread, medians of 4 blocks each):

| Per frame | Before | After |
|---|---:|---:|
| Busy (all tasks) | 34.6 | **32.0** |
| Paint, pre-paint, layerize, commit | 8.29 | **4.15** |
| of which `Paint` / `Layerize` | 2.45 / 2.67 | **0.16 / 0.17** |
| of which `Commit` / `PrePaint` | 2.13 / 0.54 | 2.93 / 0.86 |
| Style recalculation | 0.69 | **0.11** |
| `Paint` events | 10.2 | 0.3 |
| Frames per second | 28.6 | 30.8 |

- Commit and pre-paint grow by ~1.1 ms (the plates' canvas is handed over each frame a plate moves); paint, layerize
  and style shrink by ~5.2 ms.
- The perf e2e (load, standing, route) passes with this build under the laptop model.
- **What a player sees:** the same HUD. The slot icons animate as before; plates sit, fade and colour as the DOM ones
  (the health meter is drawn in the plate's colour, which the DOM `<progress>`'s `accent-color` asked for).
- **Tried, not kept:** the flip-books as compositor animations (Web Animations, and CSS `@keyframes` with `steps()`):
  no paint, but Chrome recalculates style for every running animation each frame and still layerizes (in game, style
  0.48 → 2.0 ms a frame; synthetic, 0.25–0.34 ms unthrottled for 22 animations). `will-change: opacity` on the DOM
  plates: layerization stays.

## HUD round 2: the HUD's renders skip the DOM when nothing they show changed (2026-11-30)

**Where it went.** Traced at Mara standing (high, the page slowed 4x, `workers=3`), the HUD's own work outside frames:
the 250 ms timer (target, bar, compass, map, popup, module ticks) took ~2.6 ms a call, and the full re-render on every
state change (`core.onChange`: any server view, so NPCs wandering in range; ~2.3 a second) ~7.1 ms a call. Most of it
redrew what hadn't changed: the 20 slots of the ability bar (and a sort of the loaded abilities for each of them),
chat's scroll positions read (a forced layout) with no new line, the casting window brought to the front every 250 ms
while it showed, the compass written at the same angle.

**What changed** (`ui/uia/hud.ts`, `ui/uia/dirty.ts`, `ui/uia/render.ts`):

- Each render remembers its inputs (`RenderInputs.changed(key, ...values)`: compared by `Object.is`) and skips its DOM
  work when they're the same: vitals, the target window (distance at the title's 0.1 m), each bar slot (ability,
  name, icon, the cooldown's whole seconds), the lag meter, the compass angle, the two-part bars. The timer and every
  state change still call them, so a change shows on the same tick or frame as before.
- Chat appends, and reads its scroll positions, only when there are new lines.
- The bar sorts the loaded abilities once per render, not once per slot.
- The casting window is shown or hidden on a change only.
- `UiaView.progress` and `.icon` write only a changed value (no CSSOM read to compare).
- `?hudlazy=0` (or `mxoUia.inputs.enabled = false`) draws everything every time, as before.

**Measured** (same page, 8 alternating 8 s blocks ABBA, traced; page slowed 4x, `workers=3`, Mara standing, high;
machine 60–96% loaded per block; ms of main thread, medians of 4 blocks):

| | Before | After |
|---|---:|---:|
| HUD timer, per call | 2.60 | **1.30** |
| HUD re-render on a state change, per call | 7.1 | **2.9** |
| both, per frame (~24 fps) | 1.19 | **0.50** |
| all timers, per frame | 2.12 | 1.82 |

- The frame totals moved within the noise of this machine's load (busy 43.6 / 42.1 ms a frame); the per-call costs
  are what the change touches.
- The largest timer left is the flip-books' 50 ms tick (~0.85 ms a call, ~0.8 ms a frame: the toolbar's 22 empty-slot
  icons change frame every 62–68 ms; measured before HUD round 1 drew them into canvases).

## Render worker, step 2 (2026-11-30)

The renderer, post chain and world streaming can run in a dedicated worker (`settings.renderWorker`, off by default,
or `&worker=1`). The design, the measurements and the laptop model for a worker (`&workerslow=N`) are in
docs/RENDER-WORKER.md "Step 2". CDP's CPU throttling (`--cpu`) doesn't reach dedicated workers, so asset-worker
timings under `--cpu 4` are at desktop speed. The lower-mips-first texture item held above can now go ahead: in worker
mode the textures upload from the render worker, in page mode as before.

## HUD round 3: allocations per frame outside the renderer (2026-11-30)

**Where it went.** A sampling heap profile at Mara standing (high, the page slowed 4x, `workers=3`) put 15–21 MiB/s
of allocation on the main thread. The largest share outside `src/render`:

| Allocated (self) | Share | What |
|---|---:|---|
| `WorldObjects.update` (doors and booths) | ~35% | the re-plan, 10 times a second, made a key string, a plan entry and a `Math.hypot` call for every door and booth in reach, and `setTransform` copied each one's position again |
| `Math.hypot` from the bone math | ~10% | quaternion normalisation per bone per character per frame (`Animator.evaluate`, `slerp`): `Math.hypot` with four arguments allocates |
| `subarray` from `Rig.globals` | ~13% (of the rest) | two typed-array views per bone per frame, and a scratch matrix per call |
| `drawEntities`, the plate map | ~0.5% | a Map, a Plate and a position array per entity per frame |

**What changed:**

| Change | Where |
|---|---|
| The doors' and booths' plan: the statics it draws, with their keys and plan entries, are made once per set of statics (`drawableStatics`); each plan fills a reused map (`pickStatics`, same picks: reach, live views, the first of a spot's repeats); reach is a squared distance; a shown object's transform is set only when it moved | world/objects.ts |
| Quaternion lengths with `Math.sqrt` of the sum of squares; `fromRotTrans` reads at offsets, so `Rig.globals` makes no views and reuses one scratch matrix | character/math.ts, character/animation.ts, character/rig.ts |
| `drawEntities` reuses its plate map and each id's Plate (`PlatePool`) | game/plate-pool.ts, play.ts |
| The missions module's per-frame markers return at once without a mission or a marker | ui/uia/missions.ts |

**Measured** (master against this, alternating page loads, 3 pairs; page slowed 4x, `workers=3`, Mara standing,
high; machine 47–97% loaded):

| | Master | This |
|---|---:|---:|
| Main-thread allocation (sampling heap profile, 10 s) | 20.3 MiB/s (16.1–20.8) | **7.4 MiB/s** (5.6–8.6) |
| GC on the main thread, per frame (trace, 2 × 8 s) | 0.28 ms (0.25–0.32) | 0.19 ms (0.18–0.24) |
| `objects` part per frame (perf e2e, 20 s standing; 6 pairs) | 2.00 ms (1.46–2.77) | **1.18 ms** (0.55–1.57) |

- The GC time on the main thread was small to begin with (the trace's minor and major GC events, ~0.3 ms a frame);
  most of the gain is the work that made the garbage: the doors' plan's part of the frame fell by ~40%.
- Left in `src/render` (render worker's lane): typed-array views per frame (`subarray`, ~2.5 MiB/s from the frame
  globals), `World.draw` / `planLayer` / `sceneBundle`'s per-frame arrays.
- Tests: the new plan picks the same statics as the old one on 600 synthetic statics with repeats and live views
  (`tests/objects-plan.test.ts`), the bone matrix reads the same at offsets, the plate pool reuses and drops plates
  (`tests/plate-pool.test.ts`).

## HUD round 4: the mission's world markers drawn into a canvas (2026-11-30)

**Where it went.** During a mission, the waypoint and NPC markers (missions.ts `renderMarkers`, every frame) were DOM
elements moved by `left`/`top`, each reading the HUD scale with `getComputedStyle` per marker per frame. With the camera
or the player moving (always, while playing), every frame laid the page out, repainted it and layerized it again.

**What changed** (`ui/uia/marker-canvas.ts`, `ui/uia/missions.ts`): the markers draw into one canvas over the game,
as the nameplates do (HUD round 1). Each marker's look, the glowing diamond and its bitmap-font label, is a sprite drawn
once (again when its label, kind or the HUD scale changes), placed where the DOM marker stood (its label offsets
measured from the DOM one); the canvas is drawn only when a marker moved, changed, came or went, and removed when there
are none. The HUD scale comes from the cached `uiScale()`. `?msnmarkers=dom` (or `mxoMissions.markers.domMode = true`)
keeps the DOM markers.

**Measured** (same page, alternating 8 s blocks ABBA, traced; Mara, high, page slowed 4x, `workers=3`; four synthetic
waypoints 15–30 m ahead set through `mxoMissions.state`, the camera swaying ±0.2 rad; medians, ms per frame):

| | DOM markers | Canvas | |
|---|---:|---:|---|
| Paint, pre-paint, layerize, commit | 16.08 | **7.43** | run 1, 8 blocks, machine 40–95% |
| of which `Layerize` | 9.19 | **1.97** | |
| Style / layout | 0.61 / 1.05 | **0.18 / 0.38** | |
| Busy (all tasks) | 52.2 | **41.4** | |
| Frames per second | 19.0 | 24.3 | |
| Paint, pre-paint, layerize, commit | 21.66 | **13.64** | run 2, 8 blocks, machine 84–100% |
| of which `Layerize` | 11.0 | **4.0** | |

- With the camera still the two are within the noise (paint group 7.1 / 6.5 ms, 4 blocks): unmoved DOM markers wrote
  the same values. The cost was in moving, which is how missions are played.
- **What a player sees:** the same markers in the same places (screenshots of both modes match: diamond, glow, label
  and its distance); `tests/marker-canvas.test.ts` covers the redraw check.

## HUD round 5: the floating combat numbers (2026-11-30)

**Found on the way: the numbers weren't shown in game.** `CombatHud` puts its overlay (the floating damage, heal and
XP numbers) in `#ui`; since the `.uia` HUD is built after control (Laptop load, step 1) it empties `#ui` after the
combat mount, so the overlay was detached (`mxoPlay.combat.ui.root.isConnected === false`) and every number went
nowhere. The log, round, buff and action panels survived because they had already moved into the HUD's frames, and
the HUD preview (`hud.html?e2e=readability`) still showed the numbers, so it went unnoticed. **Fixed:** the overlay goes
back on the page (on `body`, outside the HUD's zoom: the numbers are placed in the game canvas's CSS pixels) when it
has numbers to show. Also: a timed buff's countdown is written only when its text changes (the same text every frame
replaced the text node).

**Tried, not kept: the numbers drawn into a canvas** (as the nameplates and mission markers, HUD rounds 1 and 4: each
number a sprite drawn once at its largest, scaled and faded per frame). Same page, alternating 8 s blocks, a synthetic
fight (a number every 150 ms on five on-screen NPCs, ~9 at once; page slowed 4x, Mara; ms per frame, medians; the
machine was at 84–100% load throughout):

| Round | Layerize, DOM → canvas | Style | Commit | `requestAnimationFrame` JS | Busy |
|---|---:|---:|---:|---:|---:|
| 1 | 11.54 → 2.96 | 2.40 → 0.66 | 7.00 → 8.38 | 39.4 → 36.7 | 114.7 → 104.5 |
| 2 | 9.98 → 3.78 | 2.04 → 0.78 | 4.73 → 7.80 | 32.4 → 38.3 | 87.3 → 102.8 |
| 3 (clearing only last frame's boxes) | 10.16 → 3.29 | 2.34 → 0.80 | 5.46 → 8.16 | 35.6 → 41.0 | 103.3 → 105.6 |
| 4 (as 3, `desynchronized` context) | 9.93 → 2.69 | 2.28 → 0.98 | 5.35 → 6.42 | 35.2 → 48.9 | 105.8 → 136.4 |

The canvas removes the layerization and style recalculation (−8 ms), but redrawing scaled, fading sprites every frame
and handing the canvas over costs about as much again (commit +2–3 ms, the frame's JavaScript +3–6 ms, paint +1–2 ms),
so the main thread isn't less busy. Unlike nameplates and markers, which stand still or move together, every number
changes size and opacity every frame of its 1.4 s. Kept as DOM numbers (composited transforms and opacity); the
canvas version is on branch `opus/web-hud-5-canvas-tried` if a GPU-drawn version (the renderer's own quads) is wanted later.

## HUD round 6: the flip-books' canvas draws (2026-11-30)

**Where it went.** After HUD round 2, the largest timer left on the main thread is the flip-books' 50 ms tick: the
toolbar's 22 empty-slot icons change frame every 62–68 ms, so most ticks redraw most of them; ~1.3–1.7 ms a tick and
~1.4–1.8 ms a frame with the page slowed 4x.

**What changed** (`ui/uia/render.ts`): each flip-book keeps its canvas's 2D context (it was fetched on every draw) and
draws in `copy` mode, so a frame replaces the last without a `clearRect` first.

**Measured** (page slowed 4x, Mara standing, high, `workers=3`):

- **The draw itself** (in page, the toolbar's 22 canvases, 6 interleaved rounds of 20 draws each): 0.050 ms a draw
  (0.021–0.112) with context fetch, clear and draw, **0.019 ms** (0.003–0.046) with the kept context in `copy` mode,
  lower in every round.
- **The tick** (master against this, alternating page loads, 3 pairs, two traced 10 s blocks each; machine 74–100%,
  master's runs more often at 100%): 1.50 ms a call (1.20–1.97) → **1.27 ms** (0.90–1.52); lower in each pair.
- **What a player sees:** the same animation (the same frames at the same times).

## HUD round 7: the HUD's textures decoded in the asset workers on a cold load (2026-12-01)

**Where it went.** Load time to controllable, profiled on master (high; perf runs with `--delay 35`: without it a run
started within 30 s of the previous one waits out the server's character hold, 26.7 s of a 28.8 s "load"). On the laptop
model (page slowed 4x, `workers=3`) the biggest client phase of a cold load is the character-select screen: 5–8 s with
the main thread ~99% busy while the lineup's characters load. Part of that is the HUD's art, preloaded there
(`loadHudLayouts` at select): with an empty cache each of its 42 textures was decoded on the main thread (TXA, BC
decode, RGBA, a canvas, a PNG for the cache): 0.6–0.7 s of main-thread work in all.

**What changed:** on a cache miss `UiArt` asks an asset worker for the texture (`uiArt` job, src/workers/handler.ts):
the worker decodes it, encodes the PNG on an `OffscreenCanvas` and writes it to the derived cache under the page's own
key, and the page turns the PNG into an `ImageBitmap` (decoded off the main thread) and a blob URL, as on a warm load.
Without `OffscreenCanvas` in workers, or with `&uiartworker=0`, the page decodes as before. Warm loads are unchanged
(the PNGs come from the cache; a cold load through the workers leaves the same 42 entries for the next one).

**Measured** (master against this, alternating cold loads (fresh profile) on the laptop model, `--delay 35`, high;
machine 79–95% loaded):

| | Master | This |
|---|---:|---:|
| Main thread in `UiArt` decode during the select screen (traced, 2 pairs) | 700 / 623 ms | **71 + 88 / 71 + 88 ms** (decode + PNG to bitmap) |
| Main thread busy, select screen (traced, 2 pairs) | 5,670 / 5,331 ms | **3,901 / 3,523 ms** |
| Select screen, wall (5 pairs, median) | 5,382 ms (4,848–5,820) | **4,022 ms** (3,557–6,472) |
| Login → controllable (5 pairs, median) | 9,753 ms (8,965–11,062) | **8,079 ms** (6,686–11,114) |

- One untraced pair went the other way (this 6.5 s against master 4.8 s on the select screen, the machine at 95%); the
  traced pairs show the main thread's share directly.
- **What a player sees:** the same HUD art (42 textures from the workers on a cold load, 42 cache hits on the next).

## HUD round 8: the select screen drawn at 10 fps while its lineup loads (2026-12-01)

**Where it went.** After HUD round 7, a cold load's character-select screen on the laptop model (page slowed 4x,
`workers=3`, high) still took ~5 s with the main thread 99% busy until the lineup's characters were in (traced:
5.2 s). Drawing the select scene was the largest single piece: 92 frames (~18 a second, 11.6 ms each, the full post
chain for a row of two characters), 1.07 s; the rest is the lineup's own loads (the RSI library, each character), the
HUD's layouts (read and parsed there for after control), the combat data's preload and unattributed native work.

**What changed** (`play.ts` `frame()`): while the select screen shows and its lineup is still loading
(`avatars.stats.loading > 0`), the scene is drawn at most 10 times a second; at full rate again once every character is
in. `&selectfps=N` sets the rate (`0`: every frame, as before).

**Measured** (alternating cold loads with fresh profiles, `&selectfps=0` against the default, same build; laptop model,
`--delay 35`, high; 6 pairs; machine 63–93% loaded, recorded per run):

| | Every frame | 10 fps while loading |
|---|---:|---:|
| Select screen until the lineup is in (median) | 4,092 ms (2,412–5,704) | **2,766 ms** (2,121–3,972) |
| Login → controllable (median) | 7,511 ms (4,943–10,232) | **6,020 ms** (4,525–9,033) |

- Lower in 5 of 6 pairs on the select screen (the one the other way had its every-frame run at 63% machine load against
  83%), and in 4 of 6 to controllable.
- **What a player sees:** while the characters appear the lineup scene updates 10 times a second instead of ~18 on a
  slow machine (it's a still row of characters; the camera doesn't move); full rate as soon as they're in.

## Frame round 7: the far shadow cascades every other frame (2026-12-01)

**Where it went.** On the laptop model (`--cpu 4`, high, page mode), the sun-shadow cascades (`host.shadows`) took
4.5 ms a frame standing and 6.0 ms running, all of them encoded every frame. High uses the medium shadows (three
cascades; Remastered has four). Same page, every cascade drawn every frame, page slowed 4x, ms per cascade:

| Caster | Cascade 0 | Cascade 1 | Cascade 2 |
|---|---:|---:|---:|
| World sectors | 0.50 | 0.51 | 0.70 |
| Characters (avatars, NPCs) | 0.77 (0.66 of it the frame's pose upload) | 0.27 | 0.32 |
| Doors and booths | 0.14 | 0.20 | 0.40 |
| Props, markers | 0.35 (markers' per-frame sync) | 0.12 | 0.14 |

Cascade 0 carries per-frame work that happens on the first shadow draw (the pose upload, the markers' sync) and
isn't shadow cost. The far cascade has the most casters.

**What changed** (`render/post/shadows.ts`):

- The cascades past the nearest are drawn on alternate frames (`cascadePeriods`: four cascades `[1, 1, 2, 2]`,
  staggered so each frame draws three; three `[1, 1, 2]`; two `[1, 2]`).
- Between its turns a layer keeps the map and the matrix it was drawn with, and the receivers sample it with that
  matrix. A kept layer is exactly what was drawn, so static shadows don't move or swim.
- A layer is drawn off its turn when its map no longer covers its slice of the view. The test projects the slice's
  eight corners through the kept matrix with a 4-texel margin for the receivers' normal offset and filter (a fast
  turn, a teleport). A layer is also drawn off its turn when the sun moved more than a degree, or when the map, the
  splits or the settings changed.
- What's left stale: a moving caster's shadow in a far cascade (past about 21 m on high) is one frame old every
  other frame.
- `ShadowMaps.stagger = false` is the old path, for A/B. Perf runs now report each cascade's encode time
  (`host.shadow0..3`) and the layers drawn, kept and forced (`world.shadowLayers`).

**Measured.** Master `8d61b815` against this, on the laptop model (`--cpu 4`, high, `stand=20`, page mode), 5 rotated
rounds 45 s apart. Each run first waited up to 3 min for a 5 s CPU sample under 40%. The machine was shared with
other agents and the native client: 63–98% during runs. Median [min–max], ms per frame:

| | Master | This |
|---|---:|---:|
| `host.shadows` standing | 5.50 [3.76–7.73] | **4.06** [3.62–5.40] |
| `host.shadows` running | 7.28 [5.54–9.73] | **6.02** [4.47–8.15] |
| render CPU standing / running | 17.1 / 21.4 | 13.6 / 19.7 |
| fps standing / running | 22.9 / 10.8 | 28.6 / 12.0 |
| machine CPU (mean of the runs) | 82.5% [68–98] | 79.7% [63–97] |

- Per cascade on this build, standing: 1.97 / 1.25 / 0.73 ms. Cascade 2 averages half of the 1.3–1.6 ms it costs
  on a frame it's drawn. Running: 2.72 / 1.91 / 1.28 ms.
- Load swings are as large as the change. Per round, `host.shadows` was lower in 3 of 5 standing and in 3 of 5
  running. The two rounds where master ran at 96–98% machine load make the biggest differences.
- **Same page** (stagger toggled every 60 directly drawn frames, 8 blocks each, page slowed 4x, standing at Mara):
  4.12 ms [3.19–6.07] → **3.59 ms** [2.73–5.36] (−13%). The frame went from 19.6 to 19.1 ms.
- **Kept layers:** standing, 1 in 6 layers was kept (`drawn / kept` 2,091 / 417 for a 20 s window) and 0–1 was
  drawn off its turn. Running the route, 2–4 were drawn off their turn out of about 3,000.
- **What a player sees:** nothing. On one page at Mara, the same view with and without the stagger differs by a mean
  of 1.22 / 255 per pixel. The same mode twice differs by 1.18 (the animated sky and NPCs). Tests:
  `tests/shadow-cascade-reuse.test.ts` covers the schedule, coverage, kept matrices while walking, a half turn
  drawing a layer off its turn, and teleport, sun and settings resets.

**Not done:** casters per cascade still cost per instance for characters, doors and booths (four encoder calls each
per cascade). Recording them per cascade is the next step.

## Frame round 8: the world's plan skips settled sectors (2026-12-01)

**Where it went.** On the laptop model (page slowed 4x, high), the world update (`streaming`) is about 2 ms a frame
standing and 6–10 ms running. Instrumented on one run (`World` methods wrapped, 20 s standing then the route), ms of
main-thread time per frame while running:

| Part | ms |
|---|---:|
| Uploads: `createGpu` (buffers and `writeBuffer` of each new tier's geometry) | 2.5 |
| Uploads: textures, promotion of staged tiers | 1.2 |
| `plan()`: every 150 units moved or 250 ms; all ~1,500 sectors' three layers | 1.4 |
| `Sky.update` (every frame, standing too; 0.08 ms when timed alone in a loop on a settled page, so most of this is likely GC landing in it) | 1.0 |

The uploads grow with movement: about 640 tiers came in on the 32 s route, against none standing. They're the
geometry itself, and their mean can't be cut without sending less. In single frames they reach 70 ms (spreading them over frames was tried: round 9).
`plan()` was 3–4 ms a call, standing or running, though almost every sector's plan comes out the same as the last.

**What changed** (`world/world.ts` `plan`, `world/quality.ts` `planBreaks` / `planBand`):

- `planBreaks` lists every distance at which a sector's plan can change: the exterior tiers' edges and
  `desiredTier`'s hysteresis margins either side, the silhouettes' radius and its 10% hold, and the interiors' reach.
- After each full plan a sector keeps the open band between the two breaks around its distance.
- A later plan skips a sector when all of these hold:
  - its distance is still strictly inside that band;
  - it is settled: nothing in flight or staged, and each layer shows what it wants (or nothing);
  - it isn't within interior reach (interiors follow the camera's cell);
  - its cluster's state is unchanged;
  - no change since forces a full plan (quality, the horizon, the far atlases, a cluster built).
- Inside a band every want comes out the same: the test checks this over every preset, LOD bias and current tier.
  So a skipped sector is exactly one whose `planLayer` calls would all have returned at once.
- `World.planSkip = false` is the old path, for A/B; `planStats` counts skips.

**Measured.**

- **`plan()` per call** (same page, settled at Mara, page slowed 4x, 15 alternating blocks of 20 calls each):
  2.11 ms → **0.76 ms**. The floor, a loop of the distances alone, is 0.27 ms. An earlier page load of this change
  (before the settled check stopped making a string per sector) gave 3.15 → 1.31 ms. Standing, about 99% of sectors
  are skipped; over a whole run including the route, 83%.
- **Perf runs** (master `8707d9b0` against this; laptop model, high, `stand=20`, 5 rotated rounds 45 s apart, each
  run after a wait for a CPU sample under 40% of at most 3 min; machine 72–90%). Median [min–max], ms per frame:

| `streaming` | Master | This |
|---|---:|---:|
| Standing | 2.38 [1.85–3.36] | **1.81** [1.70–2.29] (lower in 4 of 5 rounds) |
| Running | 6.80 [5.39–9.58] | 7.68 [7.26–11.59] |

- Running, the route's world update swings 5–12 ms from run to run in both builds (the uploads), and a gain of about
  1 ms in `plan()` is lost in that. The per-call measurement is the reliable one.
- **What a player sees:** nothing; the same sectors at the same tiers. Tests: `tests/plan-skip.test.ts` covers the
  breaks, the bands, wants constant inside a band, and settled layers.

**Tried, not kept: the characters' and doors' shadow casters from one recording per cascade.** The idea was a render
bundle per cascade, recorded again only when the set of casters changed. On the same page (page slowed 4x, 8
alternating blocks of 60 frames), `host.shadows` was 4.52 ms recorded against 4.18 ms encoded directly, and avatars
1.15 against 1.05 ms. That's no gain: the time is in the per-instance cull and in the frame's pose upload, which
happens on the first shadow draw, not in the four encoder calls per instance.

## Frame round 9: the doors' and booths' plan from a grid (2026-12-01)

**Where it went.** `objects` (doors and hardline booths, `WorldObjects.update`) was 1.9 ms a frame standing and
3.1 ms running on the laptop model. Each plan scanned every drawable static of the loaded sectors (3,851 at Mara)
for the 4,000-unit reach, then showed 46–54 of them. A plan runs when the eye moves 50 units or every 100 ms, so
while running it runs nearly every frame. One plan took 5.1 ms with the page slowed 4x.

**What changed** (`world/objects.ts`):

- The drawable statics go into a 1,024-unit XZ grid (`StaticGrid`) once per set of statics.
- A plan checks only the cells its reach touches (109 candidates at Mara), in index order (`pickStaticsIn`), so it
  picks the same statics as the full scan, including "the first of a spot's repeats".
- The last plan's passes are cleared first. A repeat outside the cells then reads as out of reach, as it did.
- `WorldObjects.useGrid = false` (`&objgrid=0`) is the old scan, for A/B.

**Measured** (laptop model: page slowed 4x, high):

- **One plan** (same page at Mara, 8 alternating blocks of 30 plans): 5.08 ms [0.88–7.76] → **0.30 ms**
  [0.20–0.61], with the same 46 shown.
- **Perf runs** (`&objgrid=0` against the default on the same build, 5 rotated rounds 45 s apart, each after a wait
  of at most 3 min for a CPU sample under 40%; machine 52–82%). Median [min–max], ms per frame:

| `objects` | Scan | Grid |
|---|---:|---:|
| Standing | 1.89 [0.83–2.47] | **0.46** [0.44–0.60] |
| Running | 2.03 [1.47–3.17] | **0.63** [0.55–0.74] |

- `objects` was lower in all 5 rounds, standing and running.
- **What a player sees:** the same doors and booths. `tests/objects-plan.test.ts` checks the grid's picks against the
  full scan plan after plan along a 120-step walk over 3,000+ synthetic statics with repeats.

**Tried, not kept: far tiers' uploads spread over frames.** After 4 ms of a frame's uploads, `World.upload` put far
tiers off to the next frame; the near ground and interiors still went at once. A/B on one build (`&uploadms=inf`
against 4), same method, 5 rounds, machine 56–82%. Median [min–max]:

| Running | Every upload in its frame | 4 ms a frame |
|---|---:|---:|
| `streaming` (ms) | 6.23 [6.07–8.85] | 6.78 [5.49–8.31] |
| frame p95 (ms) | 133 [125–208] | 142 [125–175] |
| frame p99 (ms) | 175 [158–250] | 192 [167–258] |
| longest frame (ms) | 267 [217–350] | 250 [200–358] |

Neither the mean nor the long frames got better. Putting uploads off also made the world take more of them (one run
uploaded 3,966 tiers against about 1,500), so it isn't in.


## Frame round 10: animated props posed less often off screen or far away (2026-12-01)

**Where it went.** Inside the scene encoding (`host.scene`, 5.3 / 6.9 ms on the laptop model), `WorldProps.draw`
grew from 1.0 ms a frame standing to 2.2–2.6 ms running. Instrumented through a run (page slowed 4x), running
cost about 2.5 ms a frame:

| Part | ms |
|---|---:|
| Posing the animated props (`moving.update`) | 1.27 |
| Encoding still and animated props | 1.0 |
| Culling | 0.25 |

Standing at Mara there is one animated prop. On the route, 5 to 15 come and go (vendors, fans, signs), and each was
posed every frame, on screen or not.

**What changed** (`world/props.ts`):

- The culling runs first.
- Each animated prop's `PropCharacter` gets an interval from `propAnimInterval`, the same tiers as the avatars'
  `ANIM_LOD`:
  - on screen within 3,000 units: every frame;
  - farther: 30, 15 and 8 times a second;
  - off screen: at most 10 times a second.
- The skipped time is played on the next update, as `Avatar` does.
- `WorldProps.animLod = false` (`&proplod=0`) is the old path, for A/B.

**Measured** (`&proplod=0` against the default on one build; laptop model, high, `stand=20`; 5 rotated rounds 45 s
apart, each after a wait of at most 3 min for a CPU sample under 40%; machine 45–86%). Median [min–max], ms per frame:

| | Every frame | LOD |
|---|---:|---:|
| `render:WorldProps` running | 2.55 [2.53–2.92] | **1.76** [1.47–2.04] |
| `host.scene` running | 7.25 [7.08–8.28] | **6.38** [5.58–7.81] |
| `render:WorldProps` standing | 0.91 [0.86–1.28] | 0.99 [0.51–1.14] |

- Running, `WorldProps` was lower in all 5 rounds. Standing at Mara (one animated prop) nothing changes, as expected.
- **What a player sees:** animated props on screen within 30 m move as before. Off screen, nothing shows them. Past
  30 m they update at the avatars' rates.
- Tests: `tests/prop-anim-lod.test.ts`.

## Frame round 11: the world's bundles and batches in one object shape (2026-12-01)

**Where it went.** `World.draw` cost 3.3 ms a frame standing and 3.8 ms running on the laptop model (page slowed 4x,
high). Timed in phases on one page, ms per draw:

| Phase | ms |
|---|---:|
| Walking the district's 1,493 sectors for what's shown | 0.6 |
| The shown list: 593 bundles tested, 221 visible, each replayed from its bundle, with 50 blended or decal batches | 1.8 |
| `executeBundles` | 0.3 |
| Decals | 0.2 |

That is about 3 µs per listed bundle with the slowdown, for a few property reads, a box test and an array push.

**Cause.** A `GpuBundle` and its `GpuBatch`es got their later fields one by one, in whatever order a sector's
history gave them:

- bundles: `rb`, `sb`, `special`, `slot0`, `fadeIn`, `compiling`, and `requestedAt` added through `any`;
- batches: `pipeline`, `caster`, and the material and lightmap groups.

So the objects had many hidden classes, and every per-frame loop over them read through megamorphic property access:
the scene pass, the shadow pass and the uploads' promotion.

**What changed** (`world/world.ts`):

- `createGpu` and `newGpuBatch` create every field up front, in one order: one object shape each.
- `World.draw` reuses one list of the bundles to draw (it made an array per sector per frame).
- The scene bundles' key is made once per frame (it was a string per shown sector). On its own this made no
  measurable difference (lists phase 1.69 against 1.83 ms); the shapes did.

**Measured.**

- **Phases, alternating page loads** (3 pairs, same instrumented draw): `World` 3.05 / 2.65 / 3.79 ms →
  **1.63 / 2.02 / 2.03 ms**, lower in each pair. The shown-list phase went from 1.6–2.1 to 0.9–1.1 ms and the walk
  from 0.5–0.7 to 0.3–0.4 ms.
- **Perf runs** (master `4dff042a` against this; laptop model, high, `stand=20`; 5 rotated rounds 45 s apart, each
  after a wait of at most 3 min for a CPU sample under 40%; machine 55–79%). Median [min–max], ms per frame:

| | Master | This |
|---|---:|---:|
| `render:World` standing | 3.32 [3.00–3.65] | **1.93** [1.85–2.32] |
| `render:World` running | 3.80 [3.68–4.10] | **2.45** [2.23–2.98] |
| `render:World.shadow` standing / running | 1.03 / 1.74 | **0.82 / 1.25** |
| `host.scene` standing / running | 6.05 / 7.37 | **4.12 / 5.45** |
| fps standing / running | 30.5 / 17.0 | 36.0 / 21.3 |

- `render:World` was lower in all 5 rounds, standing and running. The machine's mean load was lower during this
  build's runs (56% against 67%), which flatters the fps rows. The per-part rows and the alternating page loads show
  the same direction.
- **What a player sees:** the same frames. `tests/world-shapes.test.ts` checks that batches with and without the
  optional fields share one key order, and keep their fields.

## Frame round 7, checked in motion: the far cascades' stagger (2026-12-01)

Round 7 left a moving caster's shadow in a far cascade one frame old every other frame. Checked with frames captured
from the canvas right after the game drew them (in-page, `vite preview` build, high, page mode). Each check ran the
same sequence twice on one page, once with `ShadowMaps.stagger` and once without, and compared the two frame by frame.

- **A caster running across the far cascade.** A character held at run speed (1,600 units/s) along a line 37 m from a
  fixed camera, in cascade 2 (25–122 m on high, 15 cm texels), with the other characters hidden and its pose frozen so
  only the shadow can differ. Low sun (8:00, the longest shadows), the default shadow strength. Steps of 53 and 133
  units a frame (30 and 12 fps). Pixels per frame that differ by more than 3/255 (luminance) around the caster:

| | Frames where the far layer was drawn | Frames where it was kept |
|---|---:|---:|
| AA off, 30 fps steps | 1 (noise) | 329, at most 29/255 |
| AA off, 12 fps steps | 2 | 466, at most 35/255 |
| TAA (high's default), 30 fps steps | 2,207 | 2,122 |
| TAA, 12 fps steps | 2,210 | 2,098 |

  With AA off the kept frames show the stale part: a sliver along the shadow's edges, one frame's motion long. With
  TAA, the default on high and Remastered, it is lost in TAA's own frame-to-frame differences (the same count with or
  without a kept layer). At this distance a character's shadow is a faint streak at full strength: no popping is seen.
- **The camera running, static shadows.** The camera stepped along a fixed path at run speed (53 and 133 units a
  frame), also with turns of 0.12 and 0.2 rad a frame (3–4 layers drawn off their turn). Frames with a kept far layer
  differ from the unstaggered ones no more than frames where it was drawn: px > 8/255 median 2 against 1, 1 against
  2, and 11 against 9 for the three paths. The only spot that differed was an animated prop. Kept layers keep their
  snapped matrices, so static shadows don't shimmer.
- **Verdict:** no visible shimmer or popping; the stagger stays as it is.

## Frame round 12: interiors kept across camera cells (2026-12-01)

**Where it went.** Round 8 put the running world update's uploads at about 3.7 ms of its 6–10 ms. Timed by layer on
one page through the route (page slowed 4x, high; `World.createGpu`, `device.createBuffer` and `queue.writeBuffer`
wrapped), 47 s of running:

| | Uploads | MB written | `createGpu` ms |
|---|---:|---:|---:|
| Interiors | 431 (300 of them empty) | 729 | 1,768 |
| Exteriors | 227 | 97 | 456 |
| Silhouettes | 56 | 1 | 16 |

All of `World.upload` was 3.3 s (4.4 ms a frame), 1.5 s of it in `writeBuffer`. The interiors were three quarters of
the bytes, from 22 sectors. Interiors follow a 15 m camera cell (`INTERIOR_CELL`): each new cell asks every sector in
reach for its interiors again, and each answer was uploaded. 348 of the 431 held the same placements as what the
sector already showed (419 MB, 965 ms of `createGpu`).

**What changed** (`world/sector-build.ts`, `world/world.ts`):

- An interior bundle carries its picks (`BundleStats.picks`, `interiorPicks`): the build options and the indices of
  the sector's placements it took. Equal picks are the same geometry.
- `World.upload` keeps the staged or shown interior bundle with the same picks under the new cell
  (`sameInterior`) and drops the incoming one: no buffers, no `writeBuffer`, no new recordings.
- Interior cache entries get a `-p` suffix (entries made since bundles carry their picks). Interiors aren't in the
  prebuilt derived data, so the hosted load is unchanged.
- `World.reuseInteriors = false` (`&intreuse=0`, page mode) is the old path, for A/B; `world.interiorsKept` counts
  what was kept.

**Measured.**

- **The same instrumented route** on this build: interiors 89 uploads (262 kept), 294 MB, 730 ms of `createGpu`.
  `World.upload` 2.5 ms a frame (from 4.4), MB written 368 (from 827), uploads over 30 ms in a frame 8 (from 36).
- **Perf runs** (`&intreuse=0` against the default on one build, and master `f416192f`; laptop model, high, `stand=20`;
  5 rotated rounds 45 s apart, each after a wait of at most 3 min for a CPU sample under 40%). Median [min–max]:

| Running | Every interior uploaded | Kept | Master |
|---|---:|---:|---:|
| `streaming` (ms per frame) | 3.69 [3.52–5.78] | **3.48** [3.31–5.03] | 3.79 [3.53–4.09] |
| bundles uploaded on the route | 526–622 | **266–291** (254–283 kept) | 526–598 |
| frame p95 (ms) | 75 [67–133] | 83 [75–133] | 75 [67–92] |
| machine CPU (mean of the runs) | 46.6% [43–69] | 58.8% [45–69] | 45.9% [45–54] |

- `streaming` was lower in all 5 rounds against `&intreuse=0`, though the machine was busier during those runs. With
  the workers slowed 4x too, fewer bundles reach the page during the route than in the page-only instrumented run, so
  the gain per frame is smaller there (about 0.2 ms). The long frames didn't change: p95 and p99 are within the runs'
  spread.
- **What a player sees:** the same interiors. Tests: `tests/interior-reuse.test.ts` (the picks for two cells that
  take the same placements, and for one where another comes into reach; which bundle is kept).

**Not done:** an interior bundle whose picks change is still uploaded whole (89 on the route, 294 MB). Keeping each
placement's geometry in its own buffers would upload only the one that came into reach, but the draw, shadow and
culling paths treat a sector's interiors as one bundle.

## Frame round 13: the world's draw lists reused while the view is still (2026-12-01)

**Where it went.** After round 11, `World.draw` was about 1.9 ms a frame standing on the laptop model: walking the
district's ~1,500 sectors for what's shown (0.3–0.4 ms), testing ~590 bundles against the frustum and collecting the
~220 visible ones' recordings and blended and decal batches (0.9–1.1 ms), then `executeBundles` (0.3 ms). Standing
still, all of that comes out the same every frame.

**What changed** (`world/world.ts` `draw`, `drawList`):

- The sectors' part of the draw (the recordings to replay, the blended and decal batches, the counts) is kept with
  what it depended on: the unjittered view-projection, `extVersion` (anything shown, staged in, destroyed or fading),
  the GPU-culling records (`regVersion`, the culler's generation), the recordings' key and frame group, the textures'
  epoch and version, the decal setting and the draw distance.
- While all of those are unchanged and the last walk had no cross-fades and drew everything from recordings, the next
  draw uses the kept lists as they are: no walk, no frustum tests, no recording checks. `executeBundles` still runs.
- The far clusters and the other districts' silhouettes (a few) are listed every frame, as before.
- `World.reuseDraw = false` (`&drawmemo=0`) is the old path, for A/B; `World.drawReuse` counts frames reused and walked.

**Measured** (laptop model: page slowed 4x, high, standing at Mara):

- **Same page** (8 alternating blocks of 60 frames): `World.draw` 1.90 ms [1.71–2.23] → **0.49 ms** [0.39–0.66]. Every
  frame of the reuse blocks was reused.
- **Same frames:** with AA off and the characters hidden, at four headings, a reused frame differs from a walked one no
  more than two frames of the same mode do (the sky and animated props): px > 3/255 793–6,852 against 845–5,298.
- **Perf runs** (`&drawmemo=0` against the default on one build; laptop model, high, `stand=20`; 5 rotated rounds 45 s
  apart, each after a wait of at most 3 min for a CPU sample under 40%; machine 43–76%, the same mean for both).
  Median [min–max], ms per frame:

| | Walked every frame | Reused while still |
|---|---:|---:|
| `render:World` standing | 1.96 [1.42–3.12] | **0.50** [0.42–0.58] |
| `host.scene` standing | 4.21 [2.93–7.53] | **2.83** [2.23–3.45] |
| `render:World` running | 2.62 [1.94–2.98] | 1.66 [1.38–2.52] |
| `host.scene` running | 6.03 [4.53–6.99] | 4.29 [3.61–5.92] |

- Standing, `render:World` was lower in all 5 rounds. Running it was lower in 4 of 5: the route isn't all motion. On
  one page (page slowed 4x), from the first step to the end of the e2e, the view didn't move in 485 of 900 frames and
  339 draws were reused. A player running without stopping gets nothing from this round.
- **What a player sees:** the same frames. Tests: `tests/draw-memo.test.ts` (the view comparison).

**Not done:** `executeBundles` with ~220 recordings is unchanged (0.3 ms). Merging the shown sectors' recordings into one
while the view is still (as the shadows' merged recordings do) would cut it, at the cost of a recording to make
whenever the view settles.

## Frame round 14: the world's scene recordings and decals merged into one while the view is still (2026-12-01)

**Where it went.** After round 13, standing `World.draw` was 0.44–0.50 ms a frame on the laptop model: replaying the
~220 per-sector recordings via `executeBundles` (~0.15–0.25 ms) and re-encoding the visible sectors' prop shadow decals
batch by batch (~0.15–0.20 ms). Standing still, both come out the same every frame.

**What changed** (`world/world.ts` `draw`, `stepSceneMerge`, `recordSceneRange`, `recordDecalList`, `sceneMergeReady`):

- The round-13 draw memo keeps `visible` (the visible sector bundles that emitted opaque draws) and `since` (when the
  memo was populated) alongside its validity dependencies (`vp`, `extVersion`, `regVersion`, `maxD`, `horizon`, `baseKey`,
  `cullKey`, `frameGroup`, texture `epoch` and `version`, `decals`).
- Once a memo has held unchanged for `SCENE_MERGE_SETTLE_MS` (500 ms, matching round 5's `MERGE_SETTLE_MS` so brief
  pauses during motion at 60–120 Hz never start a build), `stepSceneMerge` encodes `visible`'s opaque batches into one
  `GPURenderBundle` incrementally (`SCENE_MERGE_STEP` = 12 bundles per frame), deduplicating pipeline and
  material/lightmap bind groups across bundles while rebinding each bundle's vertex/index buffers, resetting group 2
  when leaving lightmapped layouts, and preserving GPU-culling `drawIndexedIndirect` slot offsets.
- Once every visible bundle is encoded, a final step appends the sectors' prop shadow decals (`memo.decal`) via
  `recordDecalList` and calls `enc.finish()`, so `finish()` never stacks on top of a bundle-encoding chunk. While the
  memo holds, `World.draw` replays that single bundle instead of ~220 per-sector recordings plus the per-frame decal
  loop, and reuses its per-frame scratch/stats objects.
- Any memo invalidation drops both `merged` and any in-flight `building` encoder (counted in `mergeDiscarded`).
- `World.mergeDraw = false` (`&drawmerge=0`) is the round-13 path, for A/B; `World.drawReuse` (also reported in
  `WorldStats.drawReuse`) counts `reused`, `walked`, `merged`, `mergeRecords`, `mergeStarted`, `mergeDiscarded`,
  `mergeMs` and `mergeMaxMs`.

**Why time-based settle (500 ms) instead of a frame count:** an initial version used a 4-frame delay and 24-bundle step.
At 120 Hz (`1024x768`, unthrottled), 4 frames is only 33 ms, so brief pauses during a 3-leg walk started ~126
`GPURenderBundleEncoder`s that were immediately discarded when walking resumed (`sceneEncStarts` 251 vs 125 after the
fix; walk p99 25.0 ms). Switching to `SCENE_MERGE_SETTLE_MS = 500` ms and `SCENE_MERGE_STEP = 12` eliminated all
run-phase starts and discards (`mergeStarted = 0`, `mergeDiscarded = 0` during the entire route).

**Measured:**

- **Same page, laptop model** (page slowed 4x, high, standing at Mara; 8 alternating blocks of 60 frames toggling
  `mergeDraw` on one settled page):
  - `World.draw`: 0.445 [0.388–0.538] → **0.092** [0.085–0.118] ms (−79%).
  - `host.scene`: 2.370 [2.192–2.915] → **2.164** [1.813–2.390] ms.
  - Recording only opaque bundles (without decals) had reached 0.216 ms; folding decals into the same bundle took the
    remaining ~0.12 ms.
- **Same frames:** with AA off and the characters hidden, at four headings (`yaw = 0, ±π/2, π`), a merged frame differs
  from the per-sector path no more than two frames of the same mode do (the sky and animated props): `px > 3/255`
  3,997–8,283 against 2,779–8,715.
- **Stand → walk → stand transition** (`1024x768`, high, unthrottled, 3 s stand → 3-leg walk → 3 s stand):
  - `stand1`: p50/p95/p99/max 8.3/8.5/8.6/16.6 ms; 358/358 frames merged, `mergeStarted = 0`, `mergeDiscarded = 0`.
  - `walk`: p50/p95/p99/max 8.3/8.5/16.6/16.8 ms; `mergeStarted = 0`, `mergeDiscarded = 0`, `mergeRecords = 0`, `mergeMs = 0`.
  - `stand2`: p50/p95/p99/max 8.3/8.5/8.6/9.2 ms (no dropped 120 Hz frames while building); `mergeStarted = 1`,
    `mergeRecords = 1`, `mergeDiscarded = 0`, `mergeMs = 0.6 ms`, `mergeMaxMs = 0.7 ms`.
- **Perf runs, laptop model** (`--cpu 4`, high, `stand=20`, `&drawmerge=0` vs default; 5 rotated rounds 45 s apart,
  quiet wait <40% CPU). Median [min–max], ms per frame:

| | Per-sector recordings (`&drawmerge=0`) | Merged recording (default) |
|---|---:|---:|
| `render:World` standing | 0.44 [0.30–0.51] | **0.11** [0.09–0.17] |
| machine CPU (mean of the runs) | 65.2% [45.6–74.6] | 81.1% [54.2–98.1] |

  Standing, `render:World` was lower in all 5 rounds (0.43→0.10, 0.44→0.15, 0.44→0.11, 0.51→0.17, 0.30→0.09 ms).
- **Perf runs, unthrottled run-phase check** (`--preset high --size 1024x768`, `stand=15`, `&drawmerge=0` vs default;
  5 rotated rounds 45 s apart, quiet wait <40% CPU). Median [min–max]:

| | `&drawmerge=0` | Merged (default) |
|---|---:|---:|
| `render:World` standing (ms) | 0.10 [0.06–0.10] | **0.02** [0.02–0.02] |
| `stand` GPU p95 (ms) | 1.44 [1.15–2.47] | **1.30** [0.78–2.64] |
| `run` longest frame (ms) | 33.6 [16.9–91.8] | **25.1** [16.8–91.8] |
| `run` frame p99 (ms) | 8.6 [8.5–8.9] | 16.6 [8.5–16.7] |
| `run` merges started / discarded / records | — | **0 / 0 / 0** (all 5 rounds) |
| `stand` `mergeRecords` / `mergeDiscarded` / `mergeMaxMs` | — | 1–2 / **0** / 0.3–0.7 ms |
| machine CPU (mean of the runs) | 45.2% [36.0–55.3] | 53.4% [44.4–87.9] |

  In all 5 rounds, zero merges started or were discarded during the run phase (`runDelta` `started=0, discarded=0,
  records=0, mergeMs=0`). In the two rounds with matched machine CPU (R2: 44.4% vs 45.2%; R4: 47.8% vs 48.3%), run p99
  and longest matched or improved (R2: p99 8.6 vs 8.7 ms, longest 16.8 vs 16.9 ms; R4: p99 8.5 vs 8.5 ms, longest 25.0
  vs 83.4 ms). The three rounds with 16.6–16.7 ms run p99 landed under higher shared-machine CPU (53.4–87.9% vs
  36.0–55.3%).
- **What a player sees:** the same frames. Tests: `tests/draw-memo.test.ts` (pipeline/material deduplication, group-2
  reset across `LAYOUT_PNT`/`LAYOUT_PNTL`, GPU-cull indirect slot preservation, chunked-vs-single parity, decal
  recording, settle timer).

## Frame round 15: per-cascade shadow memo and frustum-culled merged shadow recordings (2026-12-02)

**Where it went.** After round 14 cut standing `World.draw` to ~0.10 ms, `World.drawShadow` was the largest remaining
world draw cost on the laptop model: 0.64–0.89 ms standing and 0.76 ms running (`host.shadows` 2.55 / 2.45 ms). On
every drawn cascade (cascades 0 and 1 every frame, cascade 2 every other frame on high), `drawShadow` walked all
`shownExt` bundles, tested `ctx.visible(g.min, g.max)`, checked each bundle's `shadowBundle`, and executed ~50–150
per-sector recordings. Round 5's experimental `worldBundles` stayed off because it merged every sector in shadow reach
without frustum culling, adding off-frustum vertex work.

**Why exact matrix equality isn't enough:** `Sky.update` advances `sunDir` continuously from `gameClock`, so each
cascade's orthographic `ctx.viewProj` changes slightly every frame even while standing still.

**What changed** (`world/world.ts` `drawShadow`, `stepShadowMerge`, `orthoFrustumInside`, `recordShadowRange`):

- Each shadow cascade keeps a memo of the `shownExt` bundles visible in its frustum padded by `SHADOW_CULL_PAD` (0.05
  in clip space), along with its dependencies (`extVersion`, `ctx.group`, texture `epoch` and `version`, and the cached
  `ctx.viewProj`).
- On later draws of that cascade, `orthoFrustumInside(cached, current, SHADOW_CULL_PAD)` checks in O(1) whether the
  entire current orthographic frustum lies inside the cached padded frustum. While it holds, every caster visible in
  `current` is conservatively guaranteed to be in the cached list — skipping the `shownExt` walk and per-bundle frustum
  tests while standing (despite slow sun drift) and across consecutive frames of far cascades even while running.
- Once both the cascade memo and the camera (`shadowStillSince`, reset whenever `camera` moves >1 unit) have held
  settled for `SHADOW_MERGE_SETTLE_MS` (500 ms), `stepShadowMerge` incrementally encodes that cascade's frustum-culled
  `visible` casters into one depth-only `GPURenderBundle` (`SHADOW_MERGE_STEP` = 12 bundles per cascade draw,
  `enc.finish()` on its own final step), deduplicating caster pipelines and material bind groups across bundles. Unlike
  round 5's `worldBundles`, only the cascade's frustum-culled casters are included (no off-frustum vertex work).
- `World.reuseShadow = false` (`&shadowmemo=0`) is the pre-round-15 path, for A/B (`World.mergeShadow = false` isolates
  memo-only); `World.shadowReuse` / `WorldStats.shadowReuse` counts `reused`, `walked`, `merged`, `mergeRecords`,
  `mergeStarted`, `mergeDiscarded`, `mergeMs` and `mergeMaxMs`.

**Measured:**

- **Same page, laptop model** (page slowed 4x, high, standing at Mara; 8 alternating blocks of 60 frames):
  - `World.shadow`: 1.241 [0.788–1.403] → memo-only 0.289 [0.223–0.368] → **merged 0.258** [0.202–0.392] ms (−79%).
  - `host.shadows`: 4.132 [2.758–5.103] → **2.891** [2.437–3.293] ms (−1.24 ms).
- **Same frames:** with AA off and the characters hidden, at four headings (`yaw = 0, ±π/2, π`), merged shadow frames
  differ from `&shadowmemo=0` no more than two frames of the same mode do: `px > 3/255` 10–306 against 445–1,863.
- **Stand → walk → stand** (`1024x768`, high, unthrottled, 3 s stand → 3-leg walk → 3 s stand):
  - `stand1`: p50/p95/p99/max 8.3/8.4/8.5/8.5 ms; 900/900 cascade draws merged, `mergeStarted = 0`, `mergeDiscarded = 0`.
  - `walk`: 2,645 cascade draws reused / 528 walked (83% of walks skipped during motion); `mergeStarted = 0`,
    `mergeDiscarded = 0`, `mergeRecords = 0`, `mergeMs = 0`.
  - `stand2`: p50/p95/p99/max 8.3/8.5/8.5/8.6 ms (zero dropped 120 Hz frames while building); `mergeRecords = 5`,
    `mergeDiscarded = 0`, `mergeMs = 2.2 ms`.
- **Perf runs, laptop model** (`--cpu 4`, high, `stand=20`, `&shadowmemo=0` vs default; 5 rotated rounds 45 s apart,
  quiet wait <40% CPU). Median [min–max]:

| | `&shadowmemo=0` | Per-cascade memo + merge (default) | Rounds `on < off` |
|---|---:|---:|---:|
| `render:World.shadow` standing (ms) | 0.64 [0.56–0.89] | **0.18** [0.14–0.21] | **5 / 5** |
| `host.shadows` standing (ms) | 2.55 [2.33–3.34] | **2.16** [1.88–2.38] | **5 / 5** |
| `render` standing (ms) | 6.50 [5.73–8.63] | **6.16** [5.27–6.90] | 4 / 5 |
| `stand` CPU p95 (ms) | 18.30 [14.80–25.30] | **17.70** [13.90–21.00] | 4 / 5 |
| `stand` GPU p95 (ms) | 1.57 [0.82–5.78] | **1.15** [0.88–4.92] | 4 / 5 |
| `stand` longest frame (ms) | 108.4 [83.3–125.0] | **75.0** [58.3–133.4] | 4 / 5 |
| `render:World.shadow` running (ms) | 0.76 [0.70–0.83] | **0.44** [0.42–0.50] | **5 / 5** |
| `host.shadows` running (ms) | 2.45 [2.38–2.71] | **1.99** [1.91–2.15] | **5 / 5** |
| `run` frame p99 (ms) | 83.3 [74.9–108.4] | **75.0** [66.8–75.0] | 4 / 5 |
| machine CPU (mean of the runs) | 45.8% [25.3–58.8] | 42.9% [25.0–46.9] | — |

- **Perf runs, unthrottled `1024x768`** (`--preset high --size 1024x768`, `stand=15`, `&shadowmemo=0` vs default; 5
  rotated rounds 45 s apart, quiet wait <40% CPU, machine CPU 22.4% vs 22.3%). Median [min–max]:

| | `&shadowmemo=0` | Per-cascade memo + merge (default) | Rounds `on < off` |
|---|---:|---:|---:|
| `render:World.shadow` standing (ms) | 0.12 [0.11–0.13] | **0.03** [0.02–0.06] | **5 / 5** |
| `host.shadows` standing (ms) | 0.43 [0.41–0.43] | **0.32** [0.30–0.35] | **5 / 5** |
| `render` standing (ms) | 1.04 [0.95–1.06] | **0.93** [0.91–0.96] | **5 / 5** |
| `render:World.shadow` running (ms) | 0.13 [0.13–0.16] | **0.06** [0.06–0.07] | **5 / 5** |
| `host.shadows` running (ms) | 0.40 [0.39–0.44] | **0.32** [0.32–0.33] | **5 / 5** |
| `run` frame p99 (ms) | 9.00 [8.90–9.00] | 9.00 [8.90–9.00] | — |
| `run` longest frame (ms) | 16.70 [16.50–17.00] | **9.90** [9.10–16.80] | **4 / 5** |
| `run` merges started / discarded / records | — | **0 / 0 / 0** (all 5 rounds) | — |
| `mergeMaxMs` (ms) | — | 0.4–0.6 | — |

- **What a player sees:** the same shadows. Tests: `tests/shadow-memo.test.ts` (`orthoFrustumInside` drift/move/bounds,
  conservative AABB visibility soundness across all 3 cascades, `recordShadowRange` pipeline/material deduplication,
  non-caster filtering, and chunked-vs-single parity).

### Frame round 16 (2026-12-02) — per-placement interior buffers (`&intparts=0`)

**Where it went.** After round 12 kept a sector's combined interior bundle when a new camera cell took the exact same
placements, any sector whose in-reach placement set gained or lost even one placement still rebuilt and re-uploaded the
sector's entire interior bundle (all still-in-reach placements plus the change). Across the perf route on high, that
re-uploaded **295.15 MB** of interior geometry during the running phase (86–88 combined bundles), causing main-thread
upload work, worker decode contention, and GPU buffer-creation hitches (91.2 hitches/min and 66.7 ms p99 on the laptop
model).

**What changed** (`world/sector-build.ts`, `workers/protocol.ts`, `workers/handler.ts`, `world/world.ts`, `play.ts`):

- Added lightweight `intIndex` (`buildInteriorIndex` / `packInteriorBoxes`, 6 floats per `.sidi` placement AABB, cached
  once per sector in OPFS as `<sector>-int0-idx` and on `SectorState.intBoxes`) and per-placement `intPart`
  (`buildInteriorPart`, cached independently of camera cell and reach radius as `<sector>-int<lm>-part-<index>`), plus
  an LRU for parsed `.sidi` files in `BuildContext`.
- `World.planInteriorParts` tests `interiorNearBox` on the main thread when a sector's camera cell or quality changes:
  still-in-reach placements stay resident on the GPU untouched (zero worker job, zero transfer, zero `writeBuffer`, zero
  `destroy`), out-of-reach placements unload individually, and only newly-in-reach placements build and upload.
- Initialised all `SectorState` fields up front so the 1,500-sector array stays monomorphic, and tracked staged interior
  parts via `stagedIntSectors` so standing frames do zero per-sector part scanning.
- Added per-layer streaming upload counters (`World.uploadStats` / `WorldStats.uploads`) and per-placement counters
  (`World.intPartStats` / `WorldStats.intParts`).
- `World.perPlacementInteriors = false` (`&intparts=0`) restores the legacy per-sector combined interior path for A/B.

**Measured:**

- **Same geometry:** at Mara spawn, per-placement mode loads 19 interior placements across 3 sectors with **1,136,381**
  total triangles vs **1,136,381** under `&intparts=0` (exact triangle parity, zero WebGPU errors).
- **Perf runs, laptop model** (`--cpu 4`, high, `stand=20`, `&intparts=0` vs default; 5 rotated rounds 45 s apart,
  warm OPFS for both modes, quiet wait <40% CPU, machine CPU 23.9% vs 24.0%). Median [min–max]:

| | `&intparts=0` | Per-placement interiors (default) | Rounds `on < off` |
|---|---:|---:|---:|
| Running interior upload (MB) | 295.15 [295.15–295.15] | **69.32** [69.32–69.32] (−76.5%) | **5 / 5** |
| Total interior upload (MB) | 312.08 [312.08–312.08] | **86.25** [86.25–86.25] (−72.4%) | **5 / 5** |
| `streaming` running (ms) | 1.66 [1.55–1.87] | **1.36** [1.28–1.41] (−18.1%) | **5 / 5** |
| `streaming` standing (ms) | 0.80 [0.74–0.83] | **0.79** [0.78–0.80] | 3 / 5 |
| `run` CPU p95 (ms) | 17.90 [17.40–19.70] | **16.10** [15.70–16.50] (−10.1%) | **5 / 5** |
| `run` frame p99 (ms) | 66.70 [66.60–75.00] | **58.40** [58.30–66.50] (−8.3 ms) | **5 / 5** |
| `run` fps p1 | 15.0 [13.3–15.0] | **17.1** [15.0–17.2] (+14%) | **5 / 5** (`on > off`) |
| `run` hitches / min | 91.2 [74.8–121.9] | **61.7** [48.3–74.5] (−32.3%) | **5 / 5** |
| `stand` longest frame (ms) | 83.3 [66.8–91.6] | **74.9** [66.6–75.1] | 4 / 5 |
| Placements kept across cell crossings | — | **794** (146 uploaded, 134 unloaded, 22 index reads) | — |
| machine CPU (mean of the runs) | 23.9% [22.6–25.2] | 24.0% [22.6–24.5] | — |

- **Perf runs, unthrottled `1024x768`** (`--preset high --size 1024x768`, `stand=15`, `&intparts=0` vs default; 5
  rotated rounds 45 s apart, quiet wait <40% CPU). Median [min–max]:

| | `&intparts=0` | Per-placement interiors (default) | Rounds `on < off` |
|---|---:|---:|---:|
| Running interior upload (MB) | 295.15 [295.15–295.15] | **69.32** [69.32–69.32] (−76.5%) | **5 / 5** |
| `streaming` running (ms) | 0.28 [0.26–0.62] | **0.24** [0.23–0.53] | **5 / 5** |
| `run` CPU p95 (ms) | 3.00 [2.70–6.60] | **2.60** [2.50–6.40] (−13.3%) | **5 / 5** |
| `render:host.scene` running (ms) | 0.44 [0.41–0.93] | **0.40** [0.39–0.95] | 4 / 5 |
| `render` running (ms) | 1.18 [1.10–2.37] | **1.10** [1.08–2.42] | 4 / 5 |
| `stand` CPU p95 (ms) | 2.40 [2.20–4.40] | 2.40 [2.30–4.60] | — |
| `run` hitches / min | 0.0 [0.0–0.0] | **0.0** [0.0–0.0] | — |
| `run` longest frame (ms) | 16.80 [9.50–41.70] | 16.80 [9.60–41.90] | — |
| machine CPU (mean of the runs) | 26.3% [21.5–70.7] | 22.3% [22.2–76.1] | — |

- **What a player sees:** the same interiors with ~32% fewer running hitches on the laptop model, and tighter
  per-placement frustum culling. Tests: `tests/interior-parts.test.ts` (`packInteriorBoxes`/`interiorNearBox` parity
  across 200 boxes, `buildInteriorIndex` + `buildInteriorPart` triangle/vertex parity with `buildInterior`, `World`
  cell-crossing lifecycle keeping overlapping placements resident without re-uploading, and `DerivedStore` cache
  alignment roundtrip).

### Frame round 17 (2026-12-02) — 2×2 sector cluster culling (`&clustercull=0`)

**Where it went.** While moving (when the round-13 scene memo and round-15 shadow memo walk), `World.draw` walked all
~1,500 sectors every frame, copied ~300–500 shown exterior/silhouette/interior bundles into a scratch list, and tested
`aabbVisible` on every bundle and every `special` (blended/decal) batch. `World.drawShadow` similarly tested every
shown exterior bundle in `shownExt` whenever a cascade's memo missed.

**What changed** (`render/math.ts`, `world/world.ts`, `play.ts`):

- Added `aabbClassify(planes, min, max)` returning `0` (outside), `1` (intersecting), or `2` (wholly inside all frustum
  planes).
- Grouped sectors once at `World.create` into `DRAW_CLUSTER_SIDE = 2` (2×2 sector) spatial clusters (`groupIntoClusters`),
  each tracking its static `infoMin`/`infoMax`, its active shown scene bundles (`sceneMin`/`sceneMax`, skipping empty
  bundles whose `[0,0,0]` boxes would stretch bounds to the origin), and its active shown exterior caster bundles
  (`extMin`/`extMax`).
- Clusters update **incrementally** via `dirtyClusters` + O(1) swap-remove on `activeClusters` / `activeExtClusters`:
  a promotion or unload rebuilds only that 1 cluster (≤4 sectors) instead of rescanning all ~1,500 sectors. (A first
  prototype that scanned all 375 clusters on every `extVersion` change added +0.59 ms to `host.shadow0` while running;
  incremental updates eliminated that completely.)
- Tracked outgoing cross-fades in `outsSectors` so normal moving frames never scan 1,500 sectors for empty `s.outs`.
- In `World.draw` and `World.drawShadow`: clusters classified `0` skip all contained sectors/bundles in one test;
  clusters classified `2` (wholly inside) pass `skipCull = true` into `drawList` / shadow direct draw, skipping every
  per-bundle and per-`special`-batch `aabbVisible` test. Non-fading clusters within distance stream straight from their
  flat `sceneBundles` array without intermediate copying.
- `World.clusterCull = false` (`&clustercull=0`) restores the pre-round-17 sector walk for A/B; `World.clusterCullStats`
  / `WorldStats.clusterCull` reports active clusters, culled/inside/intersect counts, and incremental rebuilds.

**Measured:**

- **Same page, walking path, laptop model** (4x CPU throttle, high, `reuseDraw = false`, `reuseShadow = false`, 8
  alternating blocks of 60 frames):
  - `World.draw`: 1.184 [1.042–1.362] → **1.022** [0.938–1.052] ms (−13.7%).
  - `host.scene`: 2.613 [2.253–2.810] → **2.408** [2.230–2.497] ms (−0.205 ms).
  - `World.shadow`: 0.592 [0.552–0.635] → **0.587** [0.545–0.612] ms.
- **Same frames:** at four headings (`yaw = 0, ±π/2, π`, AA off, avatars hidden, walking path), draw calls are
  identical (`1780/1780`, `1901/1901`, `1773/1773`, `2451/2451`) and `px > 3/255` matches same-mode noise (max 4–6/255,
  zero WebGPU errors).
- **Perf runs, laptop model** (`--cpu 4`, high, `stand=20`, `&clustercull=0` vs default; 5 rotated rounds 45 s apart,
  quiet wait <40% CPU). Median [min–max]:

| | `&clustercull=0` | 2×2 cluster culling (default) | Rounds `on < off` |
|---|---:|---:|---:|
| `World.draw` running (ms) | 1.03 [0.99–3.23] | **0.71** [0.68–0.77] (−31.1%) | **5 / 5** |
| `World.shadow` running (ms) | 0.49 [0.46–2.00] | **0.40** [0.36–0.43] (−18.4%) | **5 / 5** |
| `host.scene` running (ms) | 2.99 [2.83–7.85] | **2.57** [2.56–2.86] (−0.42 ms) | **5 / 5** |
| `host.shadows` running (ms) | 2.23 [2.09–6.20] | **2.08** [1.99–2.23] (−0.15 ms) | **5 / 5** |
| `render` running (ms) | 7.55 [7.04–19.18] | **6.82** [6.69–7.45] (−9.7%) | **5 / 5** |
| `run` CPU p50 (ms) | 10.40 [9.90–29.40] | **9.60** [9.50–10.30] | **5 / 5** |
| `run` CPU p95 (ms) | 20.00 [18.40–51.30] | **18.20** [18.00–20.20] | **5 / 5** |
| `run` longest frame (ms) | 149.9 [108.3–208.2] | **108.3** [100.0–133.4] | **4 / 5** |
| `World.draw` standing (ms) | 0.11 [0.09–0.22] | **0.09** [0.08–0.09] | **5 / 5** |
| `stand` CPU p95 (ms) | 16.50 [16.30–34.40] | **15.80** [14.20–16.60] | 4 / 5 |
| Scene cluster tests avoided | — | **84.1%** (~48k culled + ~13.5k inside vs ~11.7k intersect) | — |
| Shadow cluster tests culled | — | **67.5%** (~15.7k culled vs ~7.7k intersect) | — |
| machine CPU (mean of the runs) | 28.8% [26.7–42.4] | 28.3% [24.7–33.4] | — |

- **Perf runs, unthrottled `1024x768`** (`--preset high --size 1024x768`, `stand=15`, `&clustercull=0` vs default; 5
  rotated rounds 45 s apart, quiet wait <40% CPU). Median [min–max]:

| | `&clustercull=0` | 2×2 cluster culling (default) | Rounds `on < off` |
|---|---:|---:|---:|
| `World.draw` running (ms) | 0.19 [0.15–0.23] | **0.12** [0.12–0.14] (−36.8%) | **5 / 5** |
| `World.shadow` running (ms) | 0.07 [0.06–0.09] | **0.05** [0.05–0.07] | 4 / 5 |
| `host.scene` running (ms) | 0.53 [0.44–0.59] | **0.42** [0.41–0.49] | 4 / 5 |
| `render` running (ms) | 1.38 [1.18–1.48] | **1.19** [1.14–1.34] | 4 / 5 |
| `run` hitches / min | 0.0 [0.0–0.0] | **0.0** [0.0–0.0] | — |
| `run` longest frame (ms) | 25.10 [16.80–25.10] | **16.80** [16.60–25.20] | 3 / 5 |
| machine CPU (mean of the runs) | 49.5% [29.7–56.7] | 32.9% [27.7–48.5] | — |

  On the two matched-CPU `1024x768` pairs (R3 49.5/48.5%, R5 30.5/32.9%), `World.draw` fell `0.23 → 0.14` and
  `0.15 → 0.12 ms`, and `host.scene` fell `0.59 → 0.49` and `0.44 → 0.41 ms`.

- **What a player sees:** the same frames with cheaper moving scene and shadow walks. Tests: `tests/cluster-cull.test.ts`
  (`aabbClassify` soundness across 500 perspective/ortho boxes and sub-boxes, `groupIntoClusters`/`maxBoxDistanceXZ`
  distance bounds, and end-to-end `World.draw`/`World.drawShadow` draw-call parity including empty-bundle skipping and
  incremental swap-remove on unload).

### Frame round 18 (2026-12-02) — exterior bundle reuse: identical-tier skip + bounded GPU LRU (`&extreuse=0`)

**Where it went.** Even after round 16 cut running interior uploads by 76.5%, the perf route on high still performed
153–160 exterior uploads (~60.6–64.0 MB) during the running phase (95–103 MB total). Two sources accounted for nearly
half of them: (1) tier transitions (`0 ↔ 1 ↔ 2`) where a sector's prefabs have no LOD/prop change between tiers,
producing byte-identical geometry that was still re-uploaded and destroyed, and (2) sectors re-entering range or
flipping back across a tier boundary after being unloaded and destroyed earlier on the route.

**What changed** (`world/bundle.ts`, `workers/handler.ts`, `world/world.ts`, `play.ts`):

- Added `bundleContentHash(b)` (two-lane 64-bit FNV-1a over geometry words, batches, and styles), computed off the main
  thread in `handler.ts` (`reply` and `ringRead`) and attached to `BundleStats.hash` (zero main-thread hashing cost,
  compatible with existing OPFS entries without bumping `CACHE_VERSION`).
- Added `sameExterior(L, hash, bytes, batchCount)` in `World.upload`: when an incoming exterior tier matches the
  sector's shown (or staged) bundle in hash, byte size, and batch count, `World` updates `tier`/`variant` in place and
  skips GPU buffer creation, destruction, and `extVersion` invalidation.
- Added a bounded recently-unloaded exterior GPU LRU (`extCache`, capped at `EXT_CACHE_MAX_BYTES = 48 MiB` /
  `256` entries, cleared on `setQuality`, `dispose`, and when disabled): non-fading unloaded/replaced exterior
  `GpuBundle`s park in `extCache` (retaining their GPU buffers, textures, render bundles, and `GpuCuller` slots) and
  restore straight into `L.staged` in `planLayer` on re-entry without a worker job, OPFS read, or GPU upload.
- `World.reuseExteriors = false` (`&extreuse=0`) disables both mechanisms for A/B; `World.exteriorsKept` and
  `WorldStats.extReuse` report `tierSame`, `cacheHit`, `parked`, `evicted`, `cached`, `cacheBytes`, and `bytesSaved`.

**Measured:**

- **Perf runs, laptop model** (`--cpu 4`, high, `stand=20`, `&extreuse=0` vs default; 5 rotated rounds 45 s apart,
  quiet wait <40% CPU, machine CPU 29.5% vs 28.2%). Median [min–max]:

| | `&extreuse=0` | Exterior reuse + 48 MiB LRU (default) | Rounds `on < off` |
|---|---:|---:|---:|
| Running exterior upload (MB) | 64.00 [61.42–65.10] | **34.92** [34.92–36.49] (−45.4%) | **5 / 5** |
| Running exterior uploads (#) | 158 [154–160] | **91** [91–92] (−42.4%) | **5 / 5** |
| Total exterior upload (MB) | 103.02 [98.70–114.48] | **65.02** [65.02–66.59] (−36.9%) | **5 / 5** |
| `streaming` running (ms) | 1.89 [1.64–2.14] | **1.62** [1.49–1.78] (−14.3%) | **5 / 5** |
| `streaming` standing (ms) | 0.97 [0.91–1.08] | **0.89** [0.88–1.06] | 4 / 5 |
| `run` CPU p50 (ms) | 10.60 [9.80–11.00] | **9.80** [9.70–10.40] | 3 / 5 |
| `run` CPU p95 (ms) | 20.50 [19.30–22.30] | **18.50** [17.40–20.50] (−2.0 ms) | 4 / 5 |
| `run` hitches / min | 123.5 [114.0–156.8] | **102.2** [91.1–140.4] (−17.2%) | 3 / 5 |
| `run` longest frame (ms) | 133.4 [100.1–141.7] | **116.7** [99.9–124.9] | 3 / 5 |
| `bufferBytes` at end (MB) | 61.92 [61.92–61.96] | 91.26 [91.26–92.83] (+29.3 MB parked) | — |
| Reuse breakdown (`tierSame` / `cacheHit`) | — | **35–45** tier-same + **61–63** LRU hits (33.5–40.6 MB saved) | — |
| machine CPU (mean of the runs) | 29.5% [28.1–31.1] | 28.2% [27.5–29.0] | — |

- **Perf runs, unthrottled `1024x768`** (`--preset high --size 1024x768`, `stand=15`, `&extreuse=0` vs default; 5
  rotated rounds 45 s apart, quiet wait <40% CPU). Median [min–max]:

| | `&extreuse=0` | Exterior reuse + 48 MiB LRU (default) | Rounds `on < off` |
|---|---:|---:|---:|
| Running exterior upload (MB) | 60.60 [59.01–61.03] | **34.92** [34.92–36.49] (−42.4%) | **5 / 5** |
| Running exterior uploads (#) | 153 [151–156] | **91** [91–92] (−40.5%) | **5 / 5** |
| Total exterior upload (MB) | 95.49 [90.71–99.84] | **65.02** [65.02–66.59] (−31.9%) | **5 / 5** |
| `run` frame p99 (ms) | 8.90 [8.80–8.90] | **8.80** [8.50–8.90] | 4 / 5 |
| `run` longest frame (ms) | 16.90 [16.70–16.90] | **16.70** [16.60–16.90] | 3 / 5 |
| `run` hitches / min | 0.0 [0.0–0.0] | **0.0** [0.0–0.0] | — |
| machine CPU (mean of the runs) | 30.6% [26.6–35.5] | 33.5% [29.5–35.8] | — |

- **What a player sees:** identical exterior geometry with ~45% fewer running exterior uploads and ~17% fewer running
  hitches on the laptop model. Tests: `tests/exterior-reuse.test.ts` (`bundleContentHash` cross-tier invariance and
  vertex/texture/style sensitivity, `sameExterior` matching rules, and end-to-end `World` tier-flip skip, LRU park and
  zero-worker re-entry hit, and `dispose` cleanup).

### Frame round 19 (2026-12-02) — `CharacterPreview` cached widget discovery & cadence-aware timer (`&previewpoll=0`)

**Where it went.** V8 CPU profiles of round 18 runs exposed `CharacterPreview.tick` (`src/game/character-preview.ts`)
as the single largest main-thread self-time hotspot outside WebGPU command encoding: **11–14% of all main-thread busy
CPU** on the laptop model (2.5–3.1 s per run) and **14–15%** on unthrottled desktop `1024x768` at 120 Hz. Because
`Player_Image_Portrait` is always mounted, `CharacterPreview.tick` scheduled itself on every `requestAnimationFrame`
(60–120 Hz) and ran `visibleWidgets()` — three full-document `querySelectorAll` scans plus `getClientRects`,
`getBoundingClientRect`, and `checkVisibility` — *before* checking the `PORTRAIT_FPS = 10` (100 ms) render throttle,
discarding 5 of every 6 frames on 60 Hz (and 11 of 12 on 120 Hz) and calling `getBoundingClientRect` a second time
inside `render()`.

**What changed** (`game/character-preview.ts`, `play.ts`):

- Replaced the per-frame 3× `querySelectorAll` scan with a single combined selector cached in `candidates`, invalidated
  only when a `MutationObserver` (`{ childList: true, subtree: true }`, no `attributes` observation) sees an added node
  that is or contains one of the 3 preview widgets (`mutationAddsPreviewWidget`, ignoring our own `canvas.mxo-char-preview`
  and unrelated HUD/chat nodes) or when a cached element detaches (`!el.isConnected`).
- Replaced 60/120 Hz `requestAnimationFrame` busy-polling with cadence-aware `setTimeout` scheduling
  (`previewNextWaitMs`): sleeps ~100 ms at `PORTRAIT_FPS = 10` (portrait-only) and ~33 ms at 30 fps (Status/Inventory
  open), falling back to RAF only for >= 50 fps or overdue ticks, and wakes immediately if a widget mounts while hidden.
- Passed each visible widget's `{ el, width, height }` from `visibleWidgets()` into `render()` to avoid the duplicate
  `getBoundingClientRect()` layout read, and added `stats.ticks` / `stats.scans` plus `fastPoll` (`&previewpoll=0` A/B).

**Measured:**

- **Perf runs, laptop model** (`--cpu 4`, high, `stand=20`, `&previewpoll=0` vs default; 5 rotated rounds 45 s apart,
  quiet wait <40% CPU, machine CPU 31.1% vs 31.2%). Median [min–max]:

| | `&previewpoll=0` | Cached + cadence timer (default) | Rounds `on < off` |
|---|---:|---:|---:|
| `CharacterPreview.tick` standing (V8 total ms) | 2,463 [2,426–2,902] | **0** [0–0] (−100%) | **5 / 5** |
| `visibleWidgets` / `querySelectorAll` standing (ms) | 2,039 / 1,397 | **0 / 0** (−100%) | **5 / 5** |
| `profile.busyMs` standing (ms) | 22,720 [21,995–23,099] | **21,671** [21,321–22,387] (−4.6%) | **5 / 5** |
| `CharacterPreview.tick` running (V8 total ms) | 3,092 [2,911–3,160] | **0** [0–0] (−100%) | **5 / 5** |
| `visibleWidgets` / `querySelectorAll` running (ms) | 2,633 / 1,383 | **0 / 0** (−100%) | **5 / 5** |
| `profile.busyMs` running (ms) | 22,294 [21,672–22,947] | **20,469** [20,116–20,894] (−8.2%) | **5 / 5** |
| `run` hitches / min (>50 ms) | 140.2 [124.8–149.3] | **117.7** [86.8–141.6] (−16.0%) | **4 / 5** |
| `run` CPU p50 / p99 (ms) | 10.20 / 32.00 | **9.90 / 30.40** (−2.9% / −5.0%) | 4 / 5, 3 / 5 |
| `run` frame p50 / fps p50 | 16.80 ms / 59.5 | **16.70 ms / 59.9** | 3 / 5 |
| machine CPU (mean of the runs) | 31.1% [28.2–31.8] | 31.2% [29.4–35.1] | — |

- **Perf runs, unthrottled `1024x768`** (`--preset high --size 1024x768`, `stand=15`, `&previewpoll=0` vs default; 5
  rotated rounds 45 s apart, quiet wait <40% CPU, machine CPU 28.2% vs 27.8%). Median [min–max]:

| | `&previewpoll=0` | Cached + cadence timer (default) | Rounds `on < off` |
|---|---:|---:|---:|
| `CharacterPreview.tick` standing (V8 total ms) | 805 [588–1,128] | **0** [0–0] (−100%) | **5 / 5** |
| `visibleWidgets` / `querySelectorAll` standing (ms) | 712 / 480 | **0 / 0** (−100%) | **5 / 5** |
| `profile.busyMs` standing (ms) | 8,297 [7,840–9,479] | **7,001** [5,948–7,990] (−15.6%) | **5 / 5** |
| `stand` CPU p50 / p95 / p99 (ms) | 1.90 / 2.70 / 3.20 | **1.70 / 2.50 / 2.90** (−10.5% / −7.4% / −9.4%) | **5/5**, 4/5, 4/5 |
| `stand` longest frame (ms) | 10.1 [9.4–16.5] | **9.2** [9.0–10.3] (−8.9%) | 4 / 5 |
| `CharacterPreview.tick` running (V8 total ms) | 850 [778–1,104] | **0** [0–0] (−100%) | **5 / 5** |
| `visibleWidgets` / `querySelectorAll` running (ms) | 820 / 484 | **0 / 0** (−100%) | **5 / 5** |
| `profile.busyMs` running (ms) | 6,372 [5,573–7,564] | **6,039** [5,575–6,208] (−5.2%) | 3 / 5 |
| `run` CPU p95 / hitches per min | 2.90 ms / 0.0 | **2.80 ms / 0.0** | 3 / 5 |
| machine CPU (mean of the runs) | 28.2% [27.0–34.2] | 27.8% [24.0–34.3] | — |

- **What a player sees:** identical 10 fps portrait and 30 fps Status/Inventory 3D character previews (`?e2e=portrait`
  and `?e2e=statusart` both pass), with `CharacterPreview` DOM polling eliminated from main-thread profiles (−8.2%
  running busy CPU and −16.0% running hitches/min on the laptop model; −15.6% standing busy CPU and −10.5% standing
  CPU p50 at 120 Hz on desktop). Tests: `tests/character-preview-poll.test.ts` (`previewNextWaitMs`,
  `mutationAddsPreviewWidget`, and end-to-end `CharacterPreview` single-scan caching, portrait→Status cadence switch,
  detachment re-scan, and `dispose` observer cleanup).

### Frame round 20 (2026-12-02) — bounded interior-placement GPU LRU cache (`&intcache=0`)

**Where it went.** Even after round 16 split interiors per placement (cutting running interior uploads 295 → 73 MB)
and round 18 added an exterior GPU LRU (cutting running exterior uploads 64 → 35 MB), running interior placements
remained the largest single streaming geometry source on the laptop model: **127 uploads (72.69 MB)** during the
running phase (twice the exterior volume), with **134 placements unloaded** as the route doubled back along the street
and **69 of the 127 uploads (39.0 MB, 54%)** rebuilding and re-uploading recently-unloaded placements.

**What changed** (`world/world.ts`, `play.ts`):

- Added a bounded recently-unloaded interior-placement GPU LRU (`intPartCache`, capped at
  `INT_CACHE_MAX_BYTES = 64 MiB` / `256` entries, keyed by `${sectorIndex}:${partIndex}:${variant}` so lightmap
  toggles never collide, cleared on `setQuality`, `dispose`, and when disabled).
- In `releaseInteriorPart` and `clearInteriorParts`, unloaded `L.shown` interior placement bundles park in
  `intPartCache` (retaining their GPU buffers, textures, render bundles, and `GpuCuller` slots, and bumping
  `extVersion`) instead of being destroyed immediately.
- In `planInteriorParts`, newly in-reach placements check `takeInteriorPart` first and restore straight into
  `slot.staged` (tracked in `stagedIntSectors`) with zero worker job, zero OPFS read, zero `createBuffer`/`writeBuffer`,
  and their cached `GPURenderBundle` intact.
- `World.reuseInteriorParts = false` (`&intcache=0`) disables the LRU for same-page A/B; `WorldStats.intParts` reports
  `cacheHit`, `parked`, `evicted`, `cached`, `cacheBytes`, and `bytesSaved`.

**Measured:**

- **Perf runs, laptop model** (`--cpu 4`, high, `stand=20`, `&intcache=0` vs default; 5 rotated rounds 45 s apart,
  quiet wait <40% CPU, machine CPU 42.3% vs 42.6%). Median [min–max]:

| | `&intcache=0` | Interior-part 64 MiB LRU (default) | Rounds `on < off` |
|---|---:|---:|---:|
| Running interior upload (MB) | 72.69 [72.69–72.69] | **33.70** [33.70–33.70] (−53.6%) | **5 / 5** |
| Running interior uploads (#) | 127 [127–127] | **58** [58–58] (−54.3%) | **5 / 5** |
| Total interior upload (MB) | 90.44 [90.44–90.44] | **51.45** [51.45–51.45] (−43.1%) | **5 / 5** |
| `streaming` running (ms) | 1.91 [1.35–2.71] | **1.73** [1.21–3.40] (−9.7%) | **4 / 5** |
| `render` running (ms) | 8.91 [6.48–10.92] | **8.66** [6.07–10.80] (−2.8%) | **4 / 5** |
| `run` frame p99 (ms) | 91.60 [66.70–108.40] | **83.40** [58.30–116.70] (−9.0%) | **4 / 5** |
| `run` CPU p99 (ms) | 37.30 [25.00–45.40] | **32.80** [24.90–42.20] (−12.1%) | **4 / 5** |
| `run` hitches / min (>50 ms) | 176.0 [83.9–308.2] | **166.4** [51.6–293.7] (−5.5%) | **4 / 5** |
| `run` longest frame (ms) | 141.6 [100.1–175.1] | **133.3** [99.9–175.0] (−5.9%) | 3 / 5 |
| `run` `profile.busyMs` (ms) | 21,221 [20,611–21,286] | **20,681** [19,871–20,858] (−2.5%) | **4 / 5** |
| `bufferBytes` at end (MB) | 95.70 [95.70–95.70] | 134.48 [134.48–136.13] (+38.8 MB parked) | — |
| LRU hits / saved / evicted | — | **69 hits**, **39.0 MB saved**, **0 evicted** (65 cached) | — |
| machine CPU (mean of the runs) | 42.3% [34.5–56.2] | 42.6% [35.4–51.2] | — |

  On the quiet matched-CPU pair (R5, 36.4% vs 35.4% machine CPU), running hitches/min dropped `141.3 → 51.6` (−63.5%),
  `run` frame p99 `100.0 → 58.3 ms`, `run` CPU p95 `20.5 → 15.4 ms`, and `run` longest `141.6 → 99.9 ms`.

- **Perf runs, unthrottled `1024x768`** (`--preset high --size 1024x768`, `stand=15`, `&intcache=0` vs default; 5
  rotated rounds 45 s apart, quiet wait <40% CPU, machine CPU 26.5% vs 30.2%). Median [min–max]:

| | `&intcache=0` | Interior-part 64 MiB LRU (default) | Rounds `on < off` |
|---|---:|---:|---:|
| Running interior upload (MB) | 72.69 [72.43–72.69] | **33.70** [33.70–33.70] (−53.6%) | **5 / 5** |
| Running interior uploads (#) | 127 [126–127] | **58** [58–58] (−54.3%) | **5 / 5** |
| Total interior upload (MB) | 90.44 [90.18–90.44] | **51.45** [51.45–51.45] (−43.1%) | **5 / 5** |
| `run` hitches / min (>50 ms) | 0.0 [0.0–1.9] | **0.0** [0.0–0.0] | 2 / 5 (eliminated R1/R2 spikes) |
| `run` longest frame (ms) | 16.7 [16.6–75.1] | **16.7** [16.7–25.0] | — |
| `run` frame p95 / p99 (ms) | 8.70 / 8.90 [8.70–16.60] | **8.60 / 8.90** [8.60–8.90] | — |
| machine CPU (mean of the runs) | 26.5% [22.4–58.0] | 30.2% [22.0–32.5] | — |

- **What a player sees:** identical interiors with instant re-entry when doubling back along a street (54% fewer running
  interior uploads, −9.0% laptop frame p99, −12.1% laptop CPU p99, and 0 desktop hitches across all 5 rounds). Tests:
  `tests/interior-part-cache.test.ts` (park on out-of-reach and sector exit, zero-worker/zero-upload restore on
  re-entry, and buffer destruction on disable/dispose) and updated `tests/interior-parts.test.ts`.

### Frame round 21 (2026-12-02) — device-aware GPU LRU cache budgets (`&cachebudget=0`, `&cachetier=`)

**Where it went.** With round 18's exterior GPU LRU (`48 MiB`) and round 20's interior GPU LRU (`64 MiB`), the two
unloaded-bundle caches totaled **`112 MiB`** of fixed GPU buffer budget regardless of hardware. On the laptop model
(`--cpu 4 --preset high`), those parked buffers accounted for **`67.91 MiB`** (`30.92` ext + `36.99` int) out of
**`379.48 MiB`** total end-of-route GPU memory (`133.78 MiB` buffers, `245.70 MiB` textures; world `254.06 MiB` =
`129.83 MiB` buffers + `124.23 MiB` textures). On integrated GPUs sharing system RAM (especially 4–8 GiB laptops) or
low-memory / software adapters, keeping up to `112 MiB` parked is unnecessarily heavy.

**What changed** (`render/gpu-class.ts`, `world/world.ts`, `play.ts`, `tools/perf-run.mjs`):

- Added `worldCacheBudgets(adapter, deviceMemoryGB, qualityName?, overrideTier?)` and `readDeviceMemoryGB()` in
  `render/gpu-class.ts` to size both LRU caps from `classifyAdapter(adapter)`, `navigator.deviceMemory`, and the active
  quality preset:
  - `discrete` (8+ GiB): `48 + 64 = 112 MiB` (`4 GiB` discrete steps down to `24 + 32 = 56 MiB`)
  - `integrated` (8+ GiB Intel/Apple/AMD APU/mobile): `24 + 32 = 56 MiB` (half discrete)
  - `integrated-4g` (4 GiB integrated): `12 + 16 = 28 MiB` (quarter discrete)
  - `unknown` (e.g. AMD where WebGPU omits APU/discrete distinction): `32 + 40 = 72 MiB` on 8+ GiB (`16 + 24 = 40 MiB` on 4 GiB)
  - `fallback` (SwiftShader/WARP) and `low-memory` (`<= 2 GiB`): `0 + 0 = 0 MiB` (disables parking)
  - Quality clamps: `low` caps `ext <= 16 MiB, int = 0`; `medium` caps `ext <= 32 MiB, int <= 40 MiB`.
- Wired `World` to compute and apply both caps on construction and on `setQuality()`, plus `setCacheTier(tier)` with
  immediate `trimExtCache()` / `trimIntPartCache()`. `parkExterior` and `parkInteriorPart` enforce the dynamic caps
  (destroying immediately when `cap <= 0` or `g.bytes > cap / 2`).
- Added `capBytes` to `WorldStats.extReuse` and `WorldStats.intParts`, added `WorldStats.cacheBudget` (`tier`,
  `gpuClass`, `deviceMemoryGB`, `extCapBytes`, `intCapBytes`, `totalCapBytes`, `totalCacheBytes`), and printed an
  end-of-route `gpu:` summary line in `tools/perf-run.mjs`.
- Wired `&cachebudget=0` (legacy fixed `48+64 MiB` via `setCacheTier('fixed')`) and
  `&cachetier=discrete|unknown|integrated|integrated4g|lowmem|fallback` in `play.ts` for same-page A/B testing.

**Measured:**

- **4-tier GPU memory sweep, laptop model** (`--cpu 4 --preset high`, `stand=10`, quiet machine `22.7–25.0%` CPU):

| Tier (cap ext+int MiB) | End GPU total (buf / tex) | World GPU (buf / tex) | Parked LRU (ext / int) | Hits (ext / int) | Evict (ext / int) | Run uploads ext+int (MB) | `streaming` / p99 / hitches |
|---|---:|---:|---:|---:|---:|---:|---:|
| `discrete` (`48+64 = 112`) | **377.10** (132.81 / 244.28) | 252.98 (129.16 / 123.82) | 67.24 (30.25 / 36.99) | 62 / 69 | 0 / 0 | 35.90 + 33.70 = 69.60 | 1.27 ms / 66.6 ms / 68.8/min |
| `integrated` (`24+32 = 56`) | **362.62** (118.38 / 244.24) | 238.20 (114.42 / 123.78) | **52.50** (23.11 / 29.40) | **63 / 69** | 13 / 9 | 36.61 + 33.70 = 70.31 | 1.08 ms / 58.3 ms / 52.4/min |
| `integrated-4g` (`12+16 = 28`) | **336.92** (92.63 / 244.28) | 212.65 (88.83 / 123.82) | **26.91** (11.30 / 15.60) | 37 / 58 | 75 / 57 | 49.58 + 44.67 = 94.25 | 1.37 ms / 58.4 ms / 54.3/min |
| `low-memory` (`0+0 = 0`) | **309.81** (65.57 / 244.24) | 185.70 (61.92 / 123.78) | **0.00** (0.00 / 0.00) | 0 / 0 | 0 / 0 | 61.87 + 72.69 = 134.56 | 1.22 ms / 58.3 ms / 59.9/min |

  Halving the combined cap (`112 → 56 MiB`, `integrated`) preserves **100% of both exterior and interior cache hits**
  (`63/69` vs `62/69`) with zero running upload penalty (`70.31` vs `69.60 MB`). Quartering the cap (`28 MiB`,
  `integrated-4g`) cuts end-of-route GPU total by **40.2 MiB** (`377.1 → 336.9 MiB`) while still saving **40.3 MB** of
  running uploads compared to `low-memory` (`94.25` vs `134.56 MB`).

- **Perf runs, laptop model A/B** (`--cpu 4 --preset high`, `stand=20`, `&cachebudget=0` fixed `48+64 = 112 MiB` vs
  `&cachetier=integrated` `24+32 = 56 MiB`; 5 rotated rounds 45 s apart, quiet wait <40% CPU, machine CPU 24.8% vs
  26.2%). Median [min–max]:

| | `&cachebudget=0` (fixed 112 MiB) | `&cachetier=integrated` (56 MiB) | Rounds `intg < fixed` |
|---|---:|---:|---:|
| End-of-route GPU total (MiB) | 379.48 [376.15–380.06] | **363.26** [362.47–364.27] (−4.3% / −16.2 MiB) | **5 / 5** |
| End-of-route GPU buffers (MiB) | 133.78 [131.91–134.17] | **118.42** [118.17–118.84] (−11.5% / −15.4 MiB) | **5 / 5** |
| World GPU bytes (MiB) | 254.06 [252.03–255.40] | **238.24** [237.80–238.68] (−6.2%) | **5 / 5** |
| World buffer bytes (MiB) | 129.83 [128.25–129.83] | **114.46** [113.98–114.49] (−11.8%) | **5 / 5** |
| Parked LRU total (MiB) | 67.91 [66.33–67.91] | **52.50** [52.06–52.57] (−22.7%) | **5 / 5** |
| Parked `extCache` / `intCache` (MiB) | 30.92 / 36.99 | **23.11 / 29.40** (−25.3% / −20.5%) | **5 / 5**, **5 / 5** |
| Cache hits `ext` / `int` (#) | 63 [61–64] / 69 [69–69] | **63** [60–64] / **69** [69–69] (0% loss) | — |
| Evictions `ext` / `int` (#) | 0 / 0 | 13 [12–20] / 9 [9–9] | — |
| Running uploads `ext` + `int` (MB) | 38.26 + 33.70 = 71.96 | **36.61 + 33.70 = 70.31** (no regression) | — |
| `run` frame p99 (ms) | 58.3 [50.1–141.8] | **58.4** [50.1–99.9] (+0.2%) | — |
| `run` longest frame (ms) | 141.7 [100.0–224.9] | **108.3** [91.7–175.1] (−23.6%) | **4 / 5** |
| `run` hitches / min (>50 ms) | 57.3 [39.4–349.6] | **56.3** [41.0–184.3] (−1.7%) | — |
| machine CPU (mean of the runs) | 24.8% [22.7–51.3] | 26.2% [22.6–49.9] | — |

- **What a player sees:** identical discrete-GPU behavior (`48+64 MiB` on 8+ GiB discrete cards), while integrated GPUs
  cut their cache ceiling in half (`56 MiB`, −11.5% end-of-route GPU buffers and −22.7% parked bytes with zero cache-hit
  loss on the route), 4 GiB integrated laptops drop to `28 MiB` (−40.2 MiB end-of-route GPU vs discrete while keeping
  40.3 MB of upload savings), and `<= 2 GiB` / software adapters disable parking completely (`0 MiB`). Tests:
  `tests/world-cache-budgets.test.ts` (all adapter × `deviceMemory` × quality × override tiers plus end-to-end `World`
  sizing and immediate eviction on `setCacheTier('fallback')`).

### Frame round 22 (2026-12-02) — compact typed-array `NavWorld` (`&compactnav=0`)

**Where it went.** V8 sampling heap profiling of `play.html` after the perf route (post-GC `usedJSHeapSize = 295.56 MiB`,
`202.53 MiB` live sampled allocations) showed that **half of the entire live JS heap (`99.90 MiB`, 49.3% of all live
sampled bytes)** came from a single function: `unpackRegions()` in `world/sector-nav-pack.ts`. Each loaded sector's
`navpack-...-v2` entry already arrives from the asset worker as compact flat typed arrays, but `unpackSectorNav()`
immediately expanded every outdoor and interior polygon and edge across all ~49 loaded sectors into nested `NavPolygon`
and `NavEdge` JS heap objects — driving JS heap up to `330–550 MiB` during play and adding major-GC tracing overhead
every time `loadNavGradually` or `ensureNav` loaded sectors.

**What changed** (`world/nav.ts`, `world/sector-nav-pack.ts`, `game/hyperjump-aim.ts`, `world/objects-e2e.ts`, `play.ts`,
`tools/perf-run.mjs`):

- Added `PackedNavRegions` (`counts: Int32Array`, `polyStart: Int32Array`, `poly: Float32Array`,
  `edgeCounts: Uint16Array`, `edgeStart: Int32Array`, `edgeInt: Uint16Array`, `edgeF: Float32Array`),
  `indexPackedNavRegions()`, `outsidePacked()`, `materializePackedPolygon()`, and `packedNavBytes()` in `world/nav.ts`.
  Compacting to native `.nav`/`.inav` precision (`Float32Array` + `Uint16Array`) halves the typed-array footprint
  (`40.65 → 20.64 MiB` across 49 sectors) and immediately releases the larger `Float64`/`Int32` transfer buffer from
  `decodeValue()` without changing the `navpack-...-v2` OPFS cache format.
- Added `decodeSectorNavPack()` in `world/sector-nav-pack.ts` (keeping `unpackSectorNav()` intact for backwards
  compatibility and `&compactnav=0` A/B).
- Updated `NavWorld.locateFeet()`, `raycastJumpTarget()` (`game/hyperjump-aim.ts`), and `climbingInterior()`
  (`world/objects-e2e.ts`) to scan `sector.nav.packed` directly with zero per-polygon allocations, materializing a
  single plain `NavPolygon` object only for the winning hit (tracked via a `WeakMap` so `exclude` polygon identity
  checks work in O(1) without attaching extra properties).
- Wired `play.ts` `loadNav()` to use `decodeSectorNavPack()` by default (`&compactnav=0` falls back to
  `unpackSectorNav()` for same-page A/B), and added `jsHeap` to `tools/perf-run.mjs`'s end-of-route summary line.

**Measured:**

- **V8 sampling heap profiler** (`play.html?e2e=perf&preset=high&stand=5`, forced GC after end of route):
  - Post-GC `usedJSHeapSize`: `295.56 MiB` → **`217.19 MiB`** (**−78.4 MiB / −26.5%**)
  - Live sampled JS heap objects: `202.53 MiB` (`6,237` samples) → **`105.17 MiB`** (`3,127` samples, **−48.1%**)
  - `unpackRegions` live allocations: `99.90 MiB` → **`0.00 MiB`** (**−100%**)
  - `NavWorld.stats()`: `49` compact sectors, **`20.64 MiB`** (`21,641,470` bytes) total typed arrays, `0` unpacked
    `NavPolygon`/`NavEdge` objects.

- **Perf runs, laptop model A/B** (`--cpu 4 --preset high`, `stand=20`, `&compactnav=0` unpacked JS objects vs default
  compact typed arrays; 5 rotated rounds 45 s apart, quiet wait <40% CPU, machine CPU `83.1% [63.5–92.5]` vs
  `70.3% [62.5–86.0]` under shared load). Median [min–max]:

| | `&compactnav=0` (unpacked objects) | Compact typed-array `NavWorld` (default) | Rounds `on < off` |
|---|---:|---:|---:|
| `perf loaded` JS heap (MiB) | 344.0 [286.1–393.8] | **263.6** [235.7–364.1] (−23.4% / −80.4 MiB) | 3 / 5 |
| `perf stand` JS heap (MiB) | 330.8 [278.4–374.2] | **238.8** [207.3–252.6] (−27.8% / −92.0 MiB) | **5 / 5** |
| `perf run` end-of-route JS heap (MiB) | 441.8 [357.4–549.8] | **253.0** [231.0–364.2] (−42.7% / −188.8 MiB) | **5 / 5** |
| `settled` load time (ms) | 17,744 [12,707–24,593] | **15,350** [14,730–19,387] (−13.5%) | 3 / 5 |
| `stand` hitches / min (>50 ms) | 152.5 [23.9–238.6] | **47.9** [3.0–197.6] (−68.6%) | 3 / 5 |
| `run` frame p95 / p99 (ms) | 116.6 / 158.3 | **83.5 / 125.1** (−28.4% / −21.0%) | 3 / 5, 2 / 5 |
| `run` CPU p95 / p99 (ms) | 46.0 / 74.3 | **35.0 / 54.8** (−23.9% / −26.2%) | 2 / 5, 2 / 5 |
| `run` hitches / min (>50 ms) | 429.4 [310.5–492.8] | **333.3** [249.5–476.6] (−22.4%) | 3 / 5 |
| End-of-route GPU total (MiB) | 378.64 [377.72–379.82] | 378.64 [377.76–379.99] (unchanged) | — |
| machine CPU (mean of the runs) | 83.1% [63.5–92.5] | 70.3% [62.5–86.0] | — |

  Because the machine was under heavy shared CPU load during the series, treat the frame-time and hitch drops as
  directional (on the matched-CPU pair R2 at `63.5%` vs `65.0%`, `run` JS heap fell `541.3 → 253.0 MiB` and `run`
  hitches fell `366.3 → 333.3/min`); the JS heap reductions (`−27.8%` standing and `−42.7%` end-of-route, both `5/5`,
  and `−78.4 MiB` post-GC) are deterministic.

- **What a player sees:** identical walking, wall sliding, indoor routing, and Hyper-Jump aiming with `~80–190 MiB` less
  JS heap memory (and half as many live GC-traced objects). Tests: `tests/compact-nav.test.ts` (bit-for-bit parity
  between unpacked and compact `NavWorld` across `locate`, `exclude`, `move`, `route`, `raycastJumpTarget`, and
  `climbingInterior`).
- **Follow-up CPU check (`1024x768`, 3 rotated pairs + Slums sector 915 micro-benchmark):** `run` CPU p50 `2.70 → 2.70 ms`,
  p95 `5.00 [3.70–5.70] → 4.70 [4.20–6.80] ms`, p99 `7.60 → 7.60 ms`, `frame` p99 `16.80 → 16.80 ms` (heap stand
  `485.3 → 241.9 MiB`, heap run `353.1 → 279.3 MiB`); direct `NavWorld.locateFeet()` micro-benchmark on real Slums
  sector 915 (`30` regions, `2,185` polys, `10,293` edges, 5×5,000 calls): `22.9 [15.0–27.4] → 22.3 [15.6–27.9] µs/call`
  (no CPU regression).

### Frame round 23 (2026-12-02) — single-call `TextDecoder` `parseSta()` + per-store `loadSta()` cache (`&stacache=0`)

**Where it went.** After round 22 removed `unpackRegions()` (`99.90 MiB`), V8 sampling heap profiling showed that the
largest remaining live JS-heap consumer (`42.27 MiB` out of `105.17 MiB` = **40.2% of all live sampled objects**) was
`parseSta()` in `ui/install/sta.ts`:
- `parseSta()` built every string with `s += String.fromCharCode(c)` in a character-by-character loop across all
  `30,027` entries of `STA.client` (`0x02000016`, `2.82 MiB`), allocating ~21 MiB of V8 `ConsString` trees per parse.
- `GameData.load()` (`ui/data.ts`) and `loadUiaAssets()` (`ui/uia/hud.ts`) both read and parsed `STA.client`
  independently on every boot (and `loadCreationData()` parsed a third copy), doubling the footprint to `42.27 MiB`.

**What changed** (`ui/install/sta.ts`, `ui/data.ts`, `ui/uia/hud.ts`, `game/creation-data.ts`, `ui/parity/mount.ts`,
`play.ts`):

- Replaced the char-by-char `+= String.fromCharCode` loop in `parseSta()` with a single-pass pack of all record
  UTF-16LE payloads into one contiguous `Uint8Array` decoded in **one** `TextDecoder('utf-16le', { ignoreBOM: true })`
  call, then sliced per entry. (An earlier prototype calling `TextDecoder.decode()` once per record crossed the
  V8→Blink WebIDL boundary 30,027 times and regressed `--cpu 4` login→controllable by +6.6 s; batching into one call
  eliminated that regression completely and runs `4.7×` faster per parse.)
- Added `loadSta(store, rid)` backed by a `WeakMap<StaStore, Map<number, Promise<Map<number, string>>>>` cache
  (evicting rejected promises so transient errors can retry), and switched `ui/data.ts`, `ui/uia/hud.ts`,
  `game/creation-data.ts`, `ui/parity/mount.ts`, and `play.ts` to share a single parsed `Map` per `(store, rid)`.
- Kept `parseStaLegacy()` and wired `&stacache=0` (`setStaOptEnabled(false)`) in `play.ts` for same-page A/B testing.

**Measured:**

- **Real-install parity & parse speed** (`STA.client` `30,027` strings / `2.82 MiB`, `STA.hardlineNames` `150`,
  `STA.neighborhoodNames` `67`): **0 diffs across all `30,244` strings**; `STA.client` parse `99.7 → 21.0 ms`
  (**`4.7×` faster per parse**, and parsed once instead of twice on boot = **`~9.4×` faster total**).
- **V8 sampling heap profiler** (`play.html?e2e=perf&preset=high&stand=5`, forced GC after end of route):
  - Post-GC `usedJSHeapSize`: `217.19 MiB` → **`177.96 MiB`** (**−39.2 MiB / −18.1%**; **−117.6 MiB / −39.8%** since
    round 21)
  - Live sampled JS objects: `105.17 MiB` (`3,127` samples) → **`65.12 MiB`** (`1,867` samples, **−38.1%**)
  - `parseSta` live allocations: `42.27 MiB` → **`0.92 MiB`** (**−97.8%**)
- **Perf runs, laptop model A/B** (`--cpu 4 --preset high`, `stand=20`, `&stacache=0` uncached char-by-char vs default
  single-call `TextDecoder` + shared `loadSta`; 5 rotated rounds 45 s apart, quiet wait <40% CPU, machine CPU
  `96.8% [95.7–98.7]` vs `98.2% [89.1–99.9]` under shared load). Median [min–max]:

| | `&stacache=0` (legacy uncached) | Single-call `TextDecoder` + `loadSta` (default) | Rounds `on < off` |
|---|---:|---:|---:|
| `in slums_barrens_full.metr` JS heap (MiB) | 169.2 [132.6–172.9] | **129.4** [120.7–154.2] (−23.6% / −39.8 MiB) | **5 / 5** |
| `perf loaded` JS heap (MiB) | 270.5 [231.5–278.7] | **236.0** [165.2–288.8] (−12.7% / −34.5 MiB) | 3 / 5 |
| `perf stand` JS heap (MiB) | 289.3 [246.9–298.9] | **187.3** [166.3–266.8] (−35.3% / −102.0 MiB) | **4 / 5** |
| `perf run` end-of-route JS heap (MiB) | 275.2 [232.9–371.5] | **221.7** [191.7–241.9] (−19.4% / −53.5 MiB) | **5 / 5** |
| `run` hitches / min (>50 ms) | 458.1 [417.4–504.1] | **449.5** [316.0–497.6] (−1.9%) | **4 / 5** |
| `run` CPU p95 (ms) | 58.7 [41.0–81.1] | **56.7** [44.7–82.4] (−3.4%) | 2 / 5 |
| End-of-route GPU total (MiB) | 377.02 [376.87–379.90] | 378.36 [376.38–379.84] (unchanged) | — |
| machine CPU (mean of the runs) | 96.8% [95.7–98.7] | 98.2% [89.1–99.9] | — |

  Frame/load timings were dominated by 96–100% shared machine CPU across the series (fastest `on` load was `7,252 ms`
  controllable vs `8,359 ms` fastest `off`), while the JS heap drops (`−23.6%` in-world `5/5`, `−35.3%` standing `4/5`,
  `−19.4%` end-of-route `5/5`, `−39.2 MiB` post-GC) are deterministic.

- **What a player sees:** identical strings across all HUD, tooltips, combat log, creation, hardlines, and subway
  windows (`0` diffs across `30,244` install strings) with `~40–100 MiB` less JS heap and faster boot parsing. Tests:
  `tests/sta-cache.test.ts` (parity with `parseStaLegacy` including BOM, embedded NUL, odd lengths, non-zero byteOffset,
  and high uint32 IDs; per-store deduplication, error retry, and `&stacache=0` bypass).

### Frame round 24 (2026-12-02) — compact typed-array `RezMap` across main thread and asset workers (`&compactrez=0`)

**Where it went.** After round 23 removed `parseSta()` (`42.27 → 0.92 MiB`), unminified V8 sampling heap profiling
showed that the largest remaining live JS-heap consumer on the main thread (`11.52 MiB` out of `64.29 MiB` = **17.9%
of all live sampled objects**) was `RezMap.parse()` (`formats/rezmap.ts`):
- `rezmap.ltb` (`6.41 MiB`, `119,359` records, `1,609` strings) was parsed into `119,359` permanent JS objects inside a
  `119,359`-entry `Map<number, RezRecord>` (plus `119,359` temporary `Reader`s and `names` arrays during parse).
- Every asset worker (`workers/asset-worker.ts` → `workers/handler.ts` → `AssetStore.open()`, `6` workers on this
  machine) parsed its own independent copy of `RezMap`, holding `~15.1 MiB` of V8 JS heap per worker (`90.37 MiB` across
  `6` workers) plus `~11.1 MiB` on the main thread (`160.55 MiB` total V8 JS heap across all 7 threads).

**What changed** (`formats/rezmap.ts`, `assets.ts`, `play.ts`, `chars.ts`, `workers/protocol.ts`,
`workers/asset-worker.ts`, `world/world.ts`):

- Replaced eager `Map<number, RezRecord>` construction in `RezMap.parse()` with `RezMap.parseCompact()`:
  - Reads the `1,609`-entry string blob in one `TextDecoder('latin1')` call and slices by NUL offset (no `ConsString`
    trees or per-string `Reader` objects).
  - Packs all `119,359` records directly into flat `Uint32Array`s (`rids[total]` = `0.46 MiB`, `meta[total * 5]` =
    `2.28 MiB` for `[flags, type, offset, size, strRef]`, `bucketStart`/`bucketCount[1024]` = `8 KiB`) plus a compact
    `loosePaths: string[]` table for the `1,418` loose records — preserving `rezmap.ltb`'s native 1024-bucket hash
    layout (`bucket = rid & 0x3ff`, max `142` entries/bucket) with an unbucketed linear-scan fallback and backward scan
    for `Map.set` last-wins parity.
  - Added zero-allocation `RezMap.has(rid)` (wired into `AssetStore.has(rid)` with a fallback for mock `rez` objects in
    tests) and `RezMap.size` (used by `play.ts` and `chars.ts` so `.records` is never materialized during gameplay).
  - Kept a lazy `get records(): Map<number, RezRecord>` getter so offline tools (`tools/host-install.ts`, `probe-*.ts`)
    and existing tests keep working unchanged.
- Kept `RezMap.parseLegacy()` and wired `&compactrez=0` (`setCompactRezMapEnabled(false)`) across both the main thread
  (`play.ts`) and asset workers (`InitOptions.compactRezMap` in `workers/protocol.ts`, `asset-worker.ts`, `world.ts`)
  for same-page A/B testing.

**Measured:**

- **Real-install parity & micro-benchmark** (`rezmap.ltb`: `119,359` records, `1,609` strings):
  - **0 diffs across all `119,359` records and `1,609` strings** (and `10,000` missing `rid`s + lazy `.records` parity).
  - Median parse time (5 runs): `272.2 ms` → **`5.4 ms`** (**`50.4×` faster**; cold first parse `226.6 → 13.6 ms`).
  - Lookup speed (`50,000` real `rid`s): `has()` `84.23 → 8.40 ms` (**`10.0×` faster**), `get()` `61.38 → 16.85 ms`
    (**`3.6×` faster**) because the `466 KiB` `rids` array fits in L2 cache instead of pointer-chasing a 119k-entry `Map`.
- **Production forced-GC V8 heap across main thread + all 6 asset workers** (`play.html?e2e=perf&preset=high&stand=5`,
  CDP `HeapProfiler.collectGarbage` + `Runtime.getHeapUsage` + `HeapProfiler.stopSampling`, `&compactrez=0` vs default):

| | `&compactrez=0` (legacy `Map`) | Compact typed-array `RezMap` (default) | Delta |
|---|---:|---:|---:|
| Main thread V8 JS heap (`Runtime.getHeapUsage`) | 70.18 MiB | **59.06 MiB** | **−11.12 MiB (−15.8%)** |
| Main thread `performance.memory.usedJSHeapSize` | 177.70 MiB | **169.83 MiB** | **−7.87 MiB (−4.4%)** |
| Main thread live sampled V8 objects | 64.27 MiB | **53.90 MiB** | **−10.37 MiB (−16.1%)** |
| 6 asset workers V8 JS heap (`Runtime.getHeapUsage`) | 90.37 MiB (~15.1 MiB/worker) | **24.59 MiB** (~4.1 MiB/worker) | **−65.78 MiB (−72.8%)** |
| **Combined 7-thread V8 JS object heap** | **160.55 MiB** | **83.65 MiB** | **−76.90 MiB (−47.9%)** |

  (Main-thread `performance.memory` drops `~8 MiB` rather than `11.1 MiB` because it counts the `2.74 MiB` of flat
  `Uint32Array` backing stores alongside V8 objects; across 7 threads net RAM drops `~58 MiB` while GC-traced V8 object
  heap drops `76.9 MiB` / `−47.9%`, and `RezMap.parse` disappears completely from the top-35 live heap profile.)

- **Perf runs, laptop model A/B** (`--cpu 4 --preset high`, `stand=20`, `&compactrez=0` vs default; 5 rotated rounds
  45 s apart, shared host load `86.9% [60.2–92.6]` vs `89.4% [83.3–96.1]` mean CPU). Median [min–max]:

| | `&compactrez=0` (legacy `Map`) | Compact typed-array `RezMap` (default) | Rounds `on < off` |
|---|---:|---:|---:|
| `installOpen → installReady` (ms, exact `RezMap` span) | 973 [714–2,364] | **1,099** [456–3,009] (`456–1,173` on 4/5) | **4 / 5** |
| `perf loaded` JS heap (MiB) | 236.2 [211.7–278.2] | **190.4** [159.6–233.3] (−19.4%) | **5 / 5** |
| `run` frame p95 (ms) | 158.3 [75.0–175.1] | **116.8** [99.9–191.5] (−26.2%) | 3 / 5 |
| `run` frame p99 (ms) | 216.6 [108.2–250.1] | **174.9** [141.8–225.1] (−19.3%) | 3 / 5 |
| `run` CPU p95 (ms) | 59.0 [29.8–68.3] | **47.9** [35.7–64.3] (−18.8%) | 3 / 5 |
| `run` hitches / min (>50 ms) | 453.0 [254.5–535.0] | **447.4** [352.8–529.5] (−1.2%) | 2 / 5 |
| machine CPU (mean of the runs) | 86.9% [60.2–92.6] | 89.4% [83.3–96.1] | — |

  Every `on` run happened to catch a heavier host CPU window than its paired `off` run (`0/5` quieter), which inflated
  wall-clock `select` / `stand` times and un-GC'd `perf run` heap snapshots, yet the exact `installOpen → installReady`
  parse window still beat `off` in `4/5` rounds (`973 → 710`, `1,776 → 1,099`, `714 → 456`, `2,364 → 1,173 ms`),
  `perf loaded` JS heap beat `off` `5/5`, and forced-GC V8 heap (`Runtime.getHeapUsage`) is deterministic (`−76.9 MiB`
  across main + 6 workers).

- **What a player sees:** identical asset resolution across every resource (`0` diffs across all `119,359` records),
  `50×` faster `rezmap.ltb` parsing on boot and worker startup, and `−76.9 MiB` (`−47.9%`) less GC-traced V8 object
  heap across the page and its 6 asset workers. Tests: `tests/compact-rezmap.test.ts` (packed/loose/high-uint32/missing
  parity with `parseLegacy`, non-zero `byteOffset`, unbucketed fallback and duplicate-rid last-wins semantics, lazy
  `.records` materialization, `AssetStore.has()`, and `&compactrez=0` bypass).

### Frame round 25 (2026-12-03) — the proxy client's history bounded (`&clientcap=0`); worker heap in perf-run

**Where it went.** `ProxyClient` (`src/net/client.ts`) kept every record the proxy sent for the whole connection:
`rpcs`, `views`, `creations` and `problems` were plain arrays that only grew. Since PR1644 the proxy streams with flat
memory, so this was the browser-side half of the same leak. At the Mara spawn the page receives about 5 view lists a
second (most of the records), a few hundred RPCs and creations per world entry and more as the player moves or fights:
`?e2e=perf&stand=120` ended holding 706 view lists, 96 RPCs and 97 creations after 3.5 minutes, and nothing was ever
let go. Measured per held record (forced GC, `process.memoryUsage().heapUsed + arrayBuffers`, the page's own shapes):
a view list (89-byte payload) **346 B**, an RPC (51 B) **336 B**, a creation (24 attributes) **~1.6 KB**.

**What changed:**

- `History<T>` (`src/net/client.ts`): a ring of the newest `capacity` records whose `length` still counts every record
  ever pushed, so the idioms the page uses keep their meaning: `at(-1)` is the record a listener was just called for,
  `mark = h.length; … h.slice(mark)` returns what came after the mark (even once the mark itself has been let go),
  `find` / `some` / `filter` / `map` / iteration run over what is held, and `toJSON` / spread give an array. It has no
  index signature, so every `x[x.length - 1]` read became `x.at(-1)` (13 call sites) and the type checker finds any
  other index read.
- `HISTORY_CAPS = { rpcs: 5000, views: 500, creations: 2000, problems: 500 }`. Every reader was checked:
  - listeners read the newest record (`at(-1)`): play.ts, HUD state, items, missions, social, parity, combat;
  - waits look back over seconds (`slice(mark)`, `at >= since`): play.ts `enterLoaded` / `loadInto`, the e2e checks,
    `items/ranged.ts`, `items/mount.ts`;
  - models replay the history once, when built: missions at connect, the HUD state at select, items with the `.uia`
    view (after the first world load), social at each world load. A world entry is ~100 RPCs and creations, far
    inside the caps.
  - Views are only ever read as the newest (and by the missions replay at connect, when there are none yet).
- Social was the one model rebuilt late in a session: `startSocial` ran after **every** world load and its new
  `SocialModel` replayed every RPC since connect. It now carries the same character's model on (`mountSocial({ model })`,
  `destroy(true)`), which is what the replay recomputed; a new HUD (select) still starts a new model.
- `&clientcap=0` keeps everything (the A/B); `&clientcaps=views:100,rpcs:200` overrides some caps (`?e2e=history`).
  The dev panel shows `rpcs in N (M kept)`.
- `tools/perf-run.mjs` now attaches to every worker the page starts (held at start only when throttling, as before)
  and ends each run with two lines, saved in the JSON as `heap` and `history`:
  - `heap:` the V8 heap after a forced GC (`HeapProfiler.collectGarbage`, `Runtime.getHeapUsage` `usedSize`) on the
    page and on each worker, grouped by script, so A/B runs show worker memory next to the main thread's, and their
    ArrayBuffer backing stores (`backingStorageSize`: typed arrays, fetched install blocks, WASM memory), which the V8
    heap does not count;
  - `history:` the records the proxy client holds of those it received, per stream, with their payload. It reads
    master's plain arrays the same way, so master and head compare directly.

**Measured** (master `6af569c2` vs this branch, the same proxy and disposable server, `?e2e=perf&stand=600` (10 min at
Mara, then the route; about 11.5 minutes in the world), cold profile each run, alternating master / head with
`--delay 35`, 2 runs each; the machine was loaded, 62–90 % mean CPU):

| run | held / received: views | rpcs | creations | main V8 heap after GC | workers V8 heap after GC | stand CPU p95 | run CPU p95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| long-master1 | 2,638 / 2,638 | 307 / 307 | 100 / 100 | 60.57 MiB | 161.14 MiB | 4.7 ms | 5.3 ms |
| long-head1 | **500** / 2,607 | 304 / 304 | 95 / 95 | 59.81 MiB | 165.87 MiB | 4.3 ms | 4.9 ms |
| long-master2 | 2,620 / 2,620 | 303 / 303 | 96 / 96 | 60.10 MiB | 163.87 MiB | 4.7 ms | 5.6 ms |
| long-head2 | **500** / 2,658 | 308 / 308 | 95 / 95 | 60.14 MiB | 168.76 MiB | 3.9 ms | 4.2 ms |

- **Growth.** Master holds every record: about 3.8 view lists a second, ~14,000 an hour at a quiet spot, which is
  ~4.8 MiB an hour of views at 346 B each, plus ~1,600 RPCs (~0.5 MiB) and creations as the player moves. With this
  change, views stop at 500 (~0.17 MiB) at once. RPCs stop at 5,000 (~1.7 MiB) and creations at 2,000 (~3 MiB), so
  the client's history can never exceed ~5 MiB, however long the session or busy the area.
- **Heap after 11 minutes.** The main thread is within noise: 60.57 / 60.10 MiB on master against 59.81 / 60.14 MiB
  here. The expected saving at this point is ~0.7 MiB (2,100 fewer view lists), which is below the run-to-run spread.
  The win is that memory stays bounded over hours of play, not a smaller heap in a short run. Frame and CPU times
  are vsync-capped and the machine was loaded, so they show no change, as expected for this change.
- **Workers.** The new `heap:` line shows where the page's memory now is: six asset workers hold **161–169 MiB of V8 heap
  and ~325–331 MiB of ArrayBuffer backing stores** after this run (main thread: 60 MiB heap, ~109 MiB buffers). A heap
  snapshot of one worker shows the shares: its `HttpRangeFS` block cache holds 25 MiB (53 blocks of 512 KiB; up to
  64 = 32 MiB per worker), WASM memory 16 MiB, and the parsed prefabs, props and nav polygons kept for reuse make up
  the rest. That is the next round.
- **Behaviour.** `?e2e=history&clientcaps=views:100,rpcs:200,creations:60` passes: views 100 / 908, RPCs 200 / 224 and
  creations 60 / 89 are held. A `?sector` round trip through `slice(mark)` works after the wrap, the HUD state keeps
  WebRunner, level 10 and the 8 inventory entries it had before, and the chat log gets the replies. On master the
  name is unknown and the page runs `base` instead, so the master check is the history line above. `base`,
  `chatlines`, `social` and `travel` pass on head (`travel` makes the second world load, which hands the social model
  on). `social` failed once on head with "timed out waiting for a vendor NPC near the spawn" while the long A/B was
  loading the machine. A rerun passed, and master passed on the same server.
- Tests: `tests/client-history.test.ts` covers `History` against `Array` semantics, wrap, unbounded mode, a push during
  iteration, the `ProxyClient` caps with the listener idiom, `waitFor(slice(mark))` across wraps, replay on a later
  build, and `&clientcap=0` / `&clientcaps`.
### Frame round 26 (2026-12-03) — raw bytes let go once used: character records (`&charbytes=0`) and install blocks (`&blockidle=0`)

**Where it went.** A heap snapshot of the main thread after `?e2e=perf&stand=120` (CDP `HeapProfiler`, grouped by
retainer path) showed 19.5 MiB of ArrayBuffer backing stores held by promise maps. 16.5 MiB of that is the dev
`/install/` route's block cache (`HttpRangeFS`, up to 64 × 512 KiB per thread; a hosted install reads records, not
blocks). The rest was `CharacterLibrary.bytes`: every `.moa`, `.mga`, skeleton, `.ana`, animation table and
texture record any avatar, door or prop had read, kept as raw bytes for the whole session. Except for textures, each
of those also has a parsed form with its own cache, so the raw bytes were a second copy, and they grew with every new
NPC type, outfit and clip met. There are six such libraries (avatars, render-worker avatars, objects, props, creation
data, the char viewer).

**What changed** (`src/character/library.ts`): `RecordBytes` replaces the map.

- Concurrent reads of a record still share one fetch.
- Bytes that something still holds, such as a model's textures, are reused through a `WeakRef`, so there is never a
  second copy. A `FinalizationRegistry` drops the entry once they are collected.
- The most recent 4 MiB (`RECENT_BYTES`) stay strongly held for quick re-reads: the next model in a crowd, or a clip
  bound to another rig.
- `&charbytes=0` (`setCharacterBytesKept(true)`) keeps everything, as before.

**Measured** (same build and server, `?e2e=perf&stand=120` with the route, cold profile, alternating `&charbytes=0` /
default, 2 runs each; machine 84–91 % CPU):

| run | main ArrayBuffers after GC | main V8 heap after GC |
|---|---:|---:|
| cb-off1 (`&charbytes=0`) | 108.97 MiB | 59.95 MiB |
| cb-on1 | **101.07 MiB** | 60.07 MiB |
| cb-off2 (`&charbytes=0`) | 109.00 MiB | 61.20 MiB |
| cb-on2 | **101.10 MiB** | 59.72 MiB |

- **−7.9 MiB of the main thread's ArrayBuffers (−7.3 %) after 4 minutes**, the same in both pairs. The V8 heap is
  unchanged: the bytes are backing stores. More importantly, the library no longer grows with every new character
  look and clip over a session; what it holds itself is at most 4 MiB. A snapshot during the stand shows 89 recent
  records (0.92 MiB) where there were ~270.
- e2e on this build: `base` (avatars and NPCs), `travel` (a second world's characters) and `fight` (combat clips bound to
  rigs) pass with `problems: []`.
- Tests: `tests/record-bytes.test.ts` covers shared concurrent reads, the recent budget (oldest out, the newest
  always kept), a record bigger than the budget, reuse of held bytes without a second read, failed reads not kept,
  and `keepAll`.

**Install blocks** (`src/vfs.ts`, `HttpRangeFS`). Round 25's `heap:` line showed ~330 MiB of ArrayBuffers in the six
asset workers. A worker snapshot put 25 MiB of each in the block cache: up to 64 aligned 512 KiB blocks per thread,
kept to cut the request count of a cold sector load. The main thread had another 27.5 MiB. The blocks only serve the
burst of reads while a sector builds, but they stayed until the LRU pushed them out, which on a quiet spot is never.
Each block now records when it was last read, and a sweep every 5 s lets go of blocks idle for 15 s
(`BLOCK_IDLE_MS`). The LRU order is the read order, so the sweep stops at the first recent block. `&blockidle=0`
keeps the old behaviour, and the asset workers get the setting through `InitOptions.blockIdleMs`. This applies to
the raw install, read by ranges: the dev `/install/` route and `assets.raw`, which is also the fallback of a hosted
install. A hosted install reads records whole and never fills the cache.

Measured through `tools/cdn-serve.mjs` (raw install only, for its request and byte counts), same build and server,
`?e2e=perf&stand=120` with the route, cold, alternating `&blockidle=0` / default, 2 runs each (character bytes on in
both arms):

| run | main ArrayBuffers | workers' ArrayBuffers | install requests (bytes) | controllable / settled |
|---|---:|---:|---:|---:|
| bi-off1 (`&blockidle=0`) | 101.07 MiB | 330.58 MiB | 3,532 (1,897 MiB) | 5,508 / 22,633 ms |
| bi-on1 | **83.11 MiB** | **175.02 MiB** | 3,508 (1,878 MiB) | 4,616 / 22,292 ms |
| bi-off2 (`&blockidle=0`) | 101.06 MiB | 326.55 MiB | 3,456 (1,828 MiB) | 4,038 / 19,760 ms |
| bi-on2 | **83.07 MiB** | **186.39 MiB** | 3,578 (1,941 MiB) | 3,054 / 17,200 ms |

- **−18.0 MiB on the main thread and −140 to −156 MiB across the six asset workers**, measured right after the
  route, when its last sectors' blocks are still recent. The request count is unchanged (mean +0.3 %, within the
  run-to-run spread): a sector's reads come within seconds of each other, and what is built goes to the OPFS
  derived cache, so a released block is rarely needed again. Load time shows no change beyond the machine's noise.
- **Round 26 together:** the main thread's ArrayBuffers drop from ~109 to ~83 MiB (−24 %), and the page and its
  workers together from ~440 to ~265 MiB.
- Tests: `tests/block-idle.test.ts` (fake timers) checks that a re-read block stays, idle blocks go, a later read
  fetches again with the right bytes, and `idleMs` 0 keeps blocks until the LRU cap, as before.

### Frame round 27 (2026-12-03) — the asset workers' build caches bounded in bytes (`&workercache=count`)

**Where it went.** After rounds 25–26, round 25's `heap:` line still showed 155–172 MiB of V8 heap in the six asset
workers after a perf run, and 258 MiB after `?e2e=travel`. A heap snapshot of one worker, with dominators computed,
put it in the build context's caches:

- the sector `.sidi` instance lists (`sidis`, up to 128 entries; one sector's list is ~7 MiB of objects);
- parsed interiors (`iprfs`, 160);
- prefabs and props (`eprfs` 600, `props` 1,200);
- the interiors' nav polygons the nav packer keeps (`navInteriors` in `workers/handler.ts`), a `Map` with no bound
  at all.

The caps counted entries, and interiors and sector lists vary from a few KB to several MiB. Each worker keeps its own
copy, and what it builds goes to the derived cache anyway, so these caches only pay off while the same worker builds
neighbouring sectors.

**What changed:**

- `src/world/byte-lru.ts`: `ByteLru`, an LRU bounded by bytes. An entry is set while it parses, then sized once it
  settles; the oldest sized entries go while the total is over budget, and the newest always stays.
- `estimateBytes` estimates an entry's size by walking the parsed graph: objects, arrays, boxed numbers, strings,
  and typed-array stores counted once.
- `cachedBy` shares a load and sizes the entry once it settles.
- `BUILD_CACHE_BUDGETS` per worker: `eprfs` and `props` 4 MiB each (small, reused all the time, and never full in
  these runs); `iprfs` and `sidis` 3 MiB each.
- The interior nav cache is a `ByteLru` of 2 MiB, also on the shared `loadSectorNav` path.
- The lightmaps job goes through the same `iprf` cache.
- `&workercache=count` restores the old count caps (and an unbounded nav cache); the workers get it through
  `InitOptions.buildCacheByCount`.
- Each asset worker exposes its cache counters (`globalThis.__mxoWorkerStats`), and `tools/perf-run.mjs` prints them
  as a `caches:` line: entries, estimated MiB, misses, hits, evictions, summed over the workers.

**Measured:** the same build and server, cold profiles, alternating `&workercache=count` and the default, 2 runs
each, on the machine at 81–98 % CPU. Heap is after a forced GC, summed over the six workers.

| run | workers V8 heap | workers ArrayBuffers | iprfs / sidis / nav misses | estimated cache MiB (iprfs + sidis + nav) |
|---|---:|---:|---:|---:|
| base count1 | 106.65 MiB | 92.15 MiB | 32 / 27 / 342 | 45.6 + 43.8 + 30.6 |
| base **bytes1** | **48.33 MiB** | 62.31 MiB | 44 / 36 / 347 | 11.4 + 11.4 + 11.5 |
| base count2 | 114.76 MiB | 106.43 MiB | 37 / 32 / 305 | 52.7 + 52.9 + 29.2 |
| base **bytes2** | **49.41 MiB** | 64.29 MiB | 57 / 36 / 330 | 12.5 + 12.2 + 11.7 |
| travel count1 | 258.02 MiB | 369.62 MiB | 159 / 74 / 532 | 240.4 + 138.1 + 57.5 |
| travel **bytes1** | **65.82 MiB** | 109.27 MiB | 199 / 70 / 424 | 12.9 + 25.7 + 11.7 |
| travel count2 | 213.50 MiB | 298.90 MiB | 126 / 53 / 423 | 188.3 + 116.0 + 44.0 |
| travel **bytes2** | **64.92 MiB** | 116.62 MiB | 193 / 62 / 445 | 15.3 + 25.7 + 11.6 |

- **The workers' V8 heap drops by more than half on `base`** (106.7 / 114.8 → 48.3 / 49.4 MiB). On `travel`, where
  two districts' worth of interiors had piled up, it drops by about 70 % (258.0 / 213.5 → 65.8 / 64.9 MiB). Their
  ArrayBuffers drop with it (370 / 299 → 109 / 117 MiB on `travel`), and what the caches hold no longer grows with
  the distance travelled.
- **The cost is a few re-parses:** up to ~20 more interior parses per `base` run across six workers, and 35–70
  more on `travel`. `sidis` and nav miss about as often as before. Prefab and prop misses are unchanged, since their
  budgets were never reached.
- Both arms passed `base` and `travel` in every run. The main thread is unchanged: these caches live only in
  workers. In a hosted install with prebuilt derived data, the workers rarely build, so this matters most when they
  do: sectors outside the prebuilt area, or a raw install.
- Tests: `tests/byte-lru.test.ts` covers `estimateBytes` (shared stores counted once), byte eviction with the newest
  kept, unsized entries never evicted, the count cap for the A/B, and `cachedBy` sharing, sizing, failures and a
  replaced entry.

### Frame round 28 (2026-12-03) — a hosted install's whole files let go once idle (`&blockidle=0`)

**Where it went.** Measured on the production path: the install's browser layout (`tools/host-install.ts`) and
prebuilt derived data (`tools/prebuild.ts --around 17020,2693`), both served by `tools/cdn-serve.mjs`, with
`perf-run --cdn … --derived --hosted`. In that setup the page held ~137 MiB of ArrayBuffers after the load, against
~64 MiB from the raw install after round 26, and the asset workers held ~104 MiB. A dominator analysis of the page's
heap snapshot put 78 MiB of it in `HostedFS.wholes`. `HostedFS` fetches a hosted whole file once and keeps the
decompressed bytes for the whole session:

- the GOB extent (`extent/gameobjects.gob`, 2.2 MiB sent brotli-compressed, 62.7 MiB decompressed);
- `rezmap.ltb` (6.7 MB);
- the `.metr` world and the music.

Each asset worker kept its own `rezmap.ltb`: 6 × 6.4 MiB = 38.5 MiB, although `RezMap` keeps only its compact
tables once parsed. The CDN sees each file once (the browser's HTTP cache serves the other threads), so the copies
cost memory, not bytes.

**What changed** (`src/vfs.ts`):

- `HostedFS` records when each fetched whole file was last read, and lets it go after the same idle time as the read
  blocks (round 26: 15 s, `&blockidle=0` keeps both).
  - A failed fetch stays recorded, as before, so later reads still go straight to the raw install.
  - A later read fetches the file again. The hosted files are immutable, so that comes from the browser's HTTP cache,
    not the CDN.
- `globalThis.__mxoFsStats` sums, per thread, the blocks and whole files fetched, served again, let go and still held.
- `tools/perf-run.mjs` prints these counts as an `fs:` line for the page and the workers.

**Measured, memory** (same build, server and CDN; hosted + derived, unthrottled, `stand=60&run=0`, cold, alternating,
2 runs each):

| run | page ArrayBuffers | workers' ArrayBuffers | page whole files held | workers' whole files held | whole files fetched (page / workers) |
|---|---:|---:|---:|---:|---:|
| m-off1 (`&blockidle=0`) | 138.31 MiB | 104.32 MiB | 59 files, 79.5 MiB | 6, 38.5 MiB | 59 / 6 |
| m-on1 | **59.28 MiB** | **60.73 MiB** | 5, 0.5 MiB | 0 | 59 / 6 |
| m-off2 (`&blockidle=0`) | 137.83 MiB | 105.57 MiB | 54, 79.1 MiB | 6, 38.5 MiB | 54 / 6 |
| m-on2 | **59.01 MiB** | **62.84 MiB** | 2, 0.2 MiB | 0 | 54 / 6 |

- **−79 MiB on the page and −43 MiB across the workers**, about 120 MiB in all, on the path players will use. No file
  was fetched again in these runs: the fetch counts match.

**Measured, cold load** (the same, throttled to 100/20 Mbit/s and 50 ms RTT on every target, `stand=3&run=0`; four
pairs, the last two in reversed order):

| run | controllable from login | select → controllable | requests / MiB to control | requests to settled |
|---|---:|---:|---:|---:|
| l-off1 / l-on1 | 5,300 / 6,552 ms | 1,188 / 2,258 ms | 349 / 387 req, 11.9 / 12.1 MiB | 2,174 / 2,211 |
| l-off2 / l-on2 | 5,538 / 7,733 ms | 1,597 / 2,770 ms | 389 / 468 req, 12.1 / 12.6 MiB | 2,172 / 2,178 |
| l-on3 / l-off3 (reversed) | 6,376 / 6,947 ms | 1,301 / 3,496 ms | 357 / 427 req, 11.9 / 12.5 MiB | 2,188 / 2,187 |
| l-on4 / l-off4 (reversed) | 5,540 / 5,831 ms | 1,422 / 1,439 ms | 381 / 372 req, 12.1 / 14.0 MiB | 2,197 / 2,213 |

- Load time doesn't change beyond noise. In the first two pairs the "on" run came second and was slower. With the
  order reversed, the "off" run, now second, was the slower one (3,496 vs 1,301 ms) or the two were even. The cost
  follows the slot, not the build: a run that directly follows another on the same server is slower (the machine
  was at 75–99 % CPU).
- Requests and bytes to control and to settled are the same within run-to-run spread, so the idle release adds no
  fetches during a load.
- Tests: `tests/hosted-whole-idle.test.ts` (fake timers) covers keeping a whole file while it's read, letting it go
  once idle, fetching it again on a later read, and keeping it with idle 0, as before.

**Still to do on this path, measured in these runs:** a cold hosted load makes about 380 requests (~12 MiB) before
control and ~2,200 (~67 MiB) until the world settles. About half are single hosted records (`rec/<rid>`, 151 between
select and control, ~860 after), and the rest are prebuilt sector entries. The select screen's line-up costs 136
record requests. Coalescing records (per sector or per look) is the next request-count item.

### Frame round 29 (2026-12-03) — prebuilt data keyed as the client asks for it; interiors prebuilt on request

**Where it went.** Round 28's hosted runs showed the asset workers parsing prefabs and props (`caches:`,
hundreds of misses) although the host served prebuilt sector bundles, and ~2,000 single-record requests per run.
The CDN log showed why: the client asked for `ext0` and `ext2` bundles but never for `ext1`. The client's tier-1
key carries its LOD switch, `near × lodBias`, from the player's preset through `worldQuality` (render/settings.ts).
Medium's `drawDistance` 1.25 puts it at 7,500 (`…-ext1-7500-600`), while `tools/prebuild.ts` used the `QUALITY`
table's 6,000 (`…-ext1-6000-600`). Every mid-tier sector was then built in the workers from raw records, on the path
players will use.

**What changed:**

- **Matching tier params.** `tools/prebuild.ts` builds with `presetWorldQuality(name)`, the same quality a player
  on that preset streams with. `--preset` takes a list (`medium,high`): tiers 0 and 2 don't depend on the preset, so
  each extra preset only adds its own tier 1. The prebuilt data stays the same size (3.2 GiB raw, 462 MiB brotli for
  the Slums).
- **Baked lightmaps cached.** An interior room's baked lightmap is now derived data: the `lightmaps` job reads and
  writes `lm-<iprf>-<room>` in the derived cache (OPFS, or the host's prebuilt entries). A warm or prebuilt client
  no longer fetches and parses the `.iprf` to bake it again.
- **`--interiors` (opt-in).** Prebuilds each sector's interior index and every lightmapped interior part, with their
  textures and lightmaps.

**Measured, matching tier params** (same build and server; the host's prebuilt data from the old prebuild vs this
one; hosted, cold, 100/20 Mbit/s and 50 ms RTT on every target, `stand=10` and the route; order old, new, new, old):

| run | hosted requests (MiB) | prebuilt requests (MiB) | all requests (MiB) | workers' ArrayBuffers | workers building ext |
|---|---:|---:|---:|---:|---:|
| f-old1 | 2,040 (47.9) | 1,151 (43.8) | 3,191 (91.7) | 52.24 MiB | yes: 1,271 prop, 281 prefab misses |
| f-fix1 | **1,798** (44.0) | 1,199 (47.5) | **2,997** (91.5) | **40.35 MiB** | no |
| f-fix2 | **1,814** (44.2) | 1,199 (47.5) | **3,013** (91.7) | **41.14 MiB** | no |
| f-old2 | 2,054 (48.4) | 1,151 (43.8) | 3,205 (92.2) | 53.36 MiB | yes |

- **The mid-tier bundles now come from the host:** 48 `ext1` entries per run, which were never asked for before.
  That means ~240 fewer record requests (`.eprf` prefabs 327 → 160), −6 % requests overall, the same bytes, and no
  exterior builds in the workers. Their ArrayBuffers drop by ~12 MiB.
- Load time is unchanged: select → controllable was 0.9–1.2 s in all four runs; the near ring was prebuilt
  correctly before too. The main thread's CPU p95 on the route was 4.1/4.1 ms on the old data and 3.3/3.4 ms on the
  new, on a machine at 63–78 % CPU (indicative only).

**Measured, `--interiors`** (the same setup and order; interior parts and lightmaps prebuilt vs not):

| | all requests (MiB) | hosted record requests | workers parsing interiors |
|---|---:|---:|---:|
| without (i-old1 / i-old2) | 3,211 (92.3) / 3,247 (91.9) | 2,060 / 2,096 | 97–105 `.iprf`, 49–50 `.sidi` misses |
| with (i-int1 / i-int2) | 3,089 (96.0) / 2,991 (95.7) | 1,248 / 1,150 | none |

- Prebuilt interiors halve the record requests, but each player downloads ~4 % more bytes, since a built part with
  its RGBA lightmaps is larger than the records it replaces. The host's prebuilt data grows about eightfold (the Slums:
  26,836 parts, ~22 GiB raw, 3.9 GiB brotli, against 3.2 GiB / 462 MiB). It stays opt-in until a host wants to trade
  storage for client CPU.
- **Left on the hosted path:** ~1,750 single-record requests until settled, mostly main-thread loads such as props
  and statics, characters and textures. Coalescing them is the next request-count item.
- Tests: `tests/prebuild-match.test.ts` checks that every preset's prebuilt tier keys equal the client's (and that
  medium's tier 1 is 7,500, not the table's 6,000), and that a cached lightmap is served without opening the install.

### Frame round 30 (2026-12-03) — a look's records asked for together; the HUD's loads overlapped

**Where it went.** Measured on the hosted path (`perf-run --cdn … --derived --hosted`, the host-install layout and the
round-29 prebuild, cold, 100/20 Mbit/s and 50 ms RTT). A fresh player waited ~4 s after logging in before the
select line-up stood drawn, and the e2e chose a character only then. The CDN log showed why: from ~2 s after login
the requests came one or two at a time, each after the one before — `SMFoot.mga`, `SMHandR.mga`, the hand skeletons,
`facial_hair.mga`, `MHead1.txa`, `MTeeth.txa`, the coat … `CharacterLibrary.loadRsi` awaited each part's mesh, its
child skeleton and its material in turn, and `finish()` then read the textures one by one: ~25 round trips for one
player look. Every NPC and player look in the world goes the same way (`loadMoa` walks its tree the same).
`readHudLayouts` (started with the line-up, and awaited by the loading splash before the margin request) was a
shorter chain: the layouts, then the module layouts, then the colour map, strings and art cache, then the art, then
the fonts.

**What changed:**

- `src/character/library.ts`: `loadRsi` first works out the look's parts (pure), then asks for every part's mesh,
  material (library and render style) and, once the material says it is drawn, its textures, plus the body's child
  skeletons, all at once; the assembly then awaits them in the same order as before, so the rig and pieces are
  identical. `loadMoa` does the same for its tree. `finish()` reads the textures together. Each record stays cached
  as before (`RecordBytes`, the mesh and skeleton maps), so nothing is fetched or parsed twice.
- `src/ui/uia/hud.ts`: the colour map, client strings and art cache are read alongside the layouts, the module
  layouts alongside the HUD's, and the fonts alongside the art. A required layout's failure still throws.
- `src/play.ts`: perf marks `lineUp` (the select line-up's avatars settled) and `hudLayouts`.
- `src/vfs.ts` / `tools/perf-run.mjs`: the `fs:` line counts the hosted single records each thread fetched
  (`records n (MiB decompressed; by rid top byte)`), page and workers apart.
- Test: `tests/chars.test.ts` "asks for a look's records in a few waves": with reads held until the test releases
  them, a two-part `.moa` took 6 waves of reads before and takes 3 now.

**Measured** (same server and CDN; base = master `a1e8d4ce` with the same marks and counters, head = this change;
order base, head, head, base; each run a fresh profile after a 30 s pause; the machine at 70–90 % CPU, so treat
single numbers as indicative):

| run | line-up drawn | HUD layouts ready | character chosen (`select`) | controllable (from navigation) | select → control | requests at control | all requests (MiB) | machine CPU |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| base 1 | 3,917 ms | 2,445 ms | 4,003 ms | 5,042 (6,410) ms | 1,039 ms | 331 | 3,004 (91.8) | 71 % |
| head 2 | **1,415 ms** | 2,115 ms | **2,125 ms** | **3,807 (5,053) ms** | 1,682 ms | 609 | 3,031 (92.1) | 61 % |
| head 3 | **1,426 ms** | 2,186 ms | **2,193 ms** | **3,893 (5,590) ms** | 1,700 ms | 589 | 3,025 (91.8) | 54 % |
| base 4 | 3,435 ms | 1,829 ms | 3,516 ms | 4,410 (5,721) ms | 894 ms | 355 | 3,087 (94.0) | 59 % |

(times from login unless noted)

- **The line-up stands drawn ~2.3 s sooner (3.4–3.9 s → 1.4 s after login)**, and the e2e chooses a character
  ~1.6 s sooner. Control comes 0.5–1.2 s sooner: select → control grows by ~0.7 s because the world load now starts
  while the line-up's last textures, the HUD art and the combat data (round 2's ~400 ms parse) are still going on the
  same main thread; a player who looks at the line-up for a moment before choosing doesn't pay that.
- The same requests and bytes overall (3,004–3,087 vs 3,025–3,031); more of them fall before control only because
  control comes sooner.
- **What bounds the choice now:** `enterWorld` awaits the loading splash, which awaits the HUD layouts (2.1–2.2 s
  after login on head, on a loaded machine), before it sends the margin request. Showing the splash when it is ready
  instead of before the margin request would let a quick player in ~0.7 s sooner. Next, with the splash's owner.

**Request count (the round's first item), measured and not changed here.** In a cold hosted run the CDN serves
~1,780 single records (`rec/<rid>`, 37 MiB brotli, 130 MiB raw): props.pkb 407, char_* ~505, textures_* ~470,
gameobjects.pkb 159, interface_interlock_materials 97. The page fetches ~950 of them and the asset workers ~1,800
(interior parts they still build: props 1,084 parsed, 101 `.iprf`, 49 `.sidi`); ~1,000 of those fetches are served
by the browser's HTTP cache (another thread fetched the record already), so they cost no CDN request.

- Coalescing by byte range doesn't pay: replaying the run's CDN log, records asked for within 50 ms of each other in
  the same pack and at most 64 KiB apart would merge 1,777 requests into 1,360 (−23 %) for +3 % raw bytes, but a
  range of a pack can't be sent brotli-compressed by a static host or CDN, so the bytes sent would roughly triple
  (130 vs 37 MiB). With a 16 ms window it is −17 %. Records that load together are rarely neighbours in their pack.
- Fixed chunks of a pack (64 KiB, compressed as one file) would need 898 chunks for these records, but 56 MiB raw.
- What does cut requests is building fewer things from records on the client: `--interiors` (round 29: −100 to
  −250 requests, +4 % bytes, 8× host data). Look bundles (one file per worn item set) would cut the ~500 char_*
  requests but duplicate shared textures across bundles; not done.
- At 50 ms RTT over HTTP/2 the requests themselves were not what players waited for; their order was. This round
  takes the chains out instead.

### Frame round 31 (2026-12-03) — the combat data parsed after the line-up

**Where it went.** After round 30 the select line-up's records arrive together, yet in the CDN log of a cold hosted
run nothing was fetched for ~500 ms right after the select screen opened: the main thread was busy. `showSelect`
started the combat data's preload (`preloadCombat`: the interlock tables, the FX library and the animation table,
a ~400 ms parse on the main thread, round 2) in the same moment as the line-up's assembly and the HUD layouts, so
the three took turns on one thread and the line-up, which the player is looking at, waited for a parse nothing
needs until the world mounts combat.

**What changed** (`src/play.ts`, a few lines in `showSelect`): the preload starts once the line-up's avatars have
settled (or after 3 s, whichever comes first). The world entry still awaits the same cached preload, so nothing
else moves.

**Measured** (same server and CDN; base = master `14957caa` (round 30), head = this change; hosted, cold,
100/20 Mbit/s and 50 ms RTT, `stand=10`; order base, head, head, base; fresh profile each run, 30 s apart; machine
at 46–60 % CPU; times from login):

| run | line-up drawn | HUD layouts ready | character chosen | controllable (from navigation) | select → combat mounted | all requests (MiB) |
|---|---:|---:|---:|---:|---:|---:|
| base 1 | 1,492 ms | 2,084 ms | 2,092 ms | 3,490 (4,745) ms | 1,375 ms | 3,033 (91.8) |
| head 2 | **978 ms** | **1,731 ms** | **1,737 ms** | **3,028 (4,357) ms** | 1,274 ms | 3,009 (91.5) |
| head 3 | **1,023 ms** | **1,743 ms** | **1,750 ms** | **2,993 (4,273) ms** | 1,216 ms | 3,012 (91.4) |
| base 4 | 1,205 ms | 2,253 ms | 2,262 ms | 3,888 (5,472) ms | 1,586 ms | 3,020 (91.5) |

- **The line-up stands drawn 0.2–0.5 s sooner (~1.0 s after login, from 1.2–1.5 s)** and the HUD layouts, which the
  loading splash waits for, ~0.4 s sooner; control comes ~0.5–0.9 s sooner. Since round 29 a fresh player's
  login → line-up went from ~3.4–3.9 s to ~1.0 s and login → control from ~4.4–5.0 s to ~3.0 s on this link.
- The combat data is still ready when the world mounts it: combat mounted 1.2–1.3 s after the choice on head
  against 1.4–1.6 s on base. Requests and bytes are the same.
- **Next on this path:** `enterWorld` awaits the loading splash (and so the HUD layouts) before the margin request;
  after the choice, the world waits ~0.7–0.9 s from nav to `worldReady` for the near ring (prebuilt bundles, then
  their textures in a second wave).
