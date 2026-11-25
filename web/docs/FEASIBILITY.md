# mxo-web: feasibility of a WebGPU + WASM browser client for The Matrix Online emulator

**Verdict: feasible.** The static world is fully decodable and renders far faster than needed in WebGPU. The emulator
can be reached through a proxy with no server changes. The large costs are not technical blockers: they are the
volume of game-specific systems still to rebuild (characters and animation, interlock combat, UI, effects).

This spike delivers:

1. **Read-only parsers** (TypeScript) for:
   - the archive index and packs (`rezmap.ltb` / `.pkb`)
   - textures (`.txa`)
   - static meshes (`.prop`, `.eprf`)
   - the material library (`.mla`)
   - the world index (`.metr`)
   - sector placement files (`.sid`)
   - 20 unit tests on **synthetic** data. No game bytes are in the repo.
2. **A WASM module** (AssemblyScript) for the hot loops: vertex baking and a BC1/2/3 decode fallback.
3. **A WebGPU render proof** that loads a district from the user's own install at runtime and lets you fly a free camera.
4. **Networking analysis:** [NETWORKING.md](NETWORKING.md). Format details are in [FORMATS.md](FORMATS.md).

## What works today

- **The archive layer.** `rezmap.ltb` is fully understood: a hash table of 119,359 records into uncompressed `.pkb`
  packs. Random-access reads (`File.slice` or HTTP Range) mean the client never loads whole packs.
- **The whole static exterior world.** Every sector of Tutorial, Slums + Barrens, Downtown and International parses
  with zero errors. That is 2,712 sectors, about 40k prefab placements and about 200k prop placements. All 369k Slums
  material tokens resolve, and every referenced texture decodes except one rid that is missing from the install
  itself. Building shells, streets, sidewalks, bridges, elevated highways and street props render in place with the
  right textures.
- **Textures.** The 7.6005 client uses only DXT1, DXT3, DXT5 and A8R8G8B8, plus 22 16-bit bump maps. DXT uploads to
  WebGPU **as-is** (`bc1/2/3-rgba-unorm`, zero transcoding) where the GPU supports BC. Elsewhere, WASM decodes it to RGBA8.
- **Runtime loading from the user's install, two ways:**
  - The **directory picker** (`showDirectoryPicker`, Chromium browsers).
  - A **local dev-server route** (`/install/…` with Range support) pointed at `MXO_INSTALL`.

  Nothing is converted or cached to disk, and `vite build` output contains no game data.

## Measured performance

Test setup:
- **Hardware:** NVIDIA Ampere GPU (adapter info), Chromium 156 (the Claude desktop app's embedded browser), Windows 11.
- **Resolution:** 3072×2304 canvas (devicePixelRatio 3).
- **Rendering:** one pipeline, alpha-tested, two-sided, CPU frustum + distance culling per (sector × texture) batch,
  40,000-unit view distance.

The embedded browser pane was hidden, which throttles `requestAnimationFrame` to about 10 Hz. So frame rate was measured
with `mxo.throughput()`, which renders a camera orbit back-to-back and **waits for the GPU to finish every frame**. That
makes it a conservative, vsync-free upper bound on frame rate.

| Scene | Loaded tris | Load time (parse / bake / textures) | Draws per frame | Tris per frame | **FPS (uncapped)** | GPU memory | JS heap |
|---|---|---|---|---|---|---|---|
| Tutorial, all 36 sectors | 461 k | **0.49 s** (0.29 / 0.06 / 0.13) | 220 | 38–39 k | **265–276** | 43 MiB | 53 MiB |
| Downtown, 150 sectors | 2.36 M | **2.9 s** (1.96 / 0.18 / 0.80) | 950–1,530 | 394–596 k | **204–244** | 219 MiB | 180–480 MiB |
| Slums, 300 sectors | 4.24 M | **4.3 s** (3.02 / 0.28 / 1.00) | 2,170–2,330 | 636–677 k | **175–220** | 344 MiB | about 720 MiB |

- **GPU time** (timestamp queries) is **1.5–3.7 ms per frame** for Tutorial at 3072×2304. CPU encode time is 0.1–0.8 ms.
  The bottleneck is per-draw CPU overhead and the per-frame sync in the benchmark, not the GPU. With rAF the real
  frame rate would be capped at the display refresh.
- **WASM vs JS** for the vertex bake (`tools/bench-bake.ts`, 1 M vertices): **18–21 ms in WASM against 38–40 ms in
  TS**, about 2×, copies included.
- **Where load time goes:** about 10 ms per sector in the browser. Most of that is many small HTTP Range reads through
  the dev server, plus single-threaded parsing on the main thread. The same parse in Node, reading local files, takes
  about 0.9 ms per sector (all of Slums in 1.3 s). Both reads and parsing parallelise trivially into workers.
- **Downtown's GPU figure** includes about 10 MiB of textures left over from a Tutorial load in the same page.
- **Why the JS heap is high:** the spike keeps CPU copies of every parsed mesh and of the baked buffers after upload.
  Dropping them after upload and streaming by sector brings this down to the GPU-side size.
- **Not yet measured:** low-end or integrated GPUs, mobile, Firefox and Safari.

## What's hard, with evidence and the plan for each

### Characters and skinned animation (hard, mostly format work)

- **Formats:** `.moa` (model assembly, 4,281 files), `.mga` (mesh parts, 2,989), `.ska` (skeletons, 318) and `.ana`
  (animations, 8,400) use a **different serialisation from the world files**. The header is `u32 12, u16 version,
  u16 flags`, followed by tightly packed, unaligned fields with length-prefixed names (`null`, `translation`…) and
  `$`-tagged values. This is not the chunk tree, so it needs fresh reverse engineering. Rendering it is routine:
  GPU skinning in WGSL with storage-buffer palettes.
- **Assembly:** a player's look is assembled from RSI parts plus textures (`main_character_library.mla`). mxo-research
  already maps NPC RSIs to `.moa` files.
- **Effort:** 6–10 weeks to reach idle and locomotion animation on players and NPCs.

### Shaders, materials and effects (medium)

- **Render styles:** materials point at `.rsa` render styles, a D3D9 fixed-function description (stages, blend,
  culling, env maps). The spike draws everything two-sided and alpha-tested, ignoring these. A small WGSL "uber-shader"
  keyed by render-style flags covers most of the world.
- **Other gaps:**
  - Lighting is baked into per-instance data (the 72-byte triangles in prop records and the `LITE` chunks in
    interiors) and is not decoded yet.
  - The sky is `resource/environment/skybox`.
  - Weather and particles live in `fx.pkb` (`fx_packed.fxb`). Particles are a separate decode-and-port job.
- **Effort:** 3–5 weeks for faithful world look, plus 4–6 for FX.

### UI/HUD and the Python-driven UI scripts (large, but low technical risk)

- **What's there:** 228 `.uia` layouts. The client logic is Python 2.3 bytecode in `resource/Python/Monolith.ltp` (62
  modules, already dumped in mxo-research) running in `pythonMXO.dll`, plus string tables (`.sta`, already decoded by
  mxo-research).
- **Options:**
  - Run CPython 2.3 compiled to WASM. Possible, but the scripts call a large native API surface in `client.dll`
    that would all need shims.
  - **Recommended:** reimplement the HUD in HTML/CSS/TS, driven by `.uia` layouts and string tables, and use the
    Python modules as the behavioural spec.
- **Effort:** 8–12 weeks for chat, inventory, abilities, target, crew, missions and the map.

### Interlock combat (hardest, highest risk)

- **What it involves:** 1,524 `.ilb` interlock "databases" (ILDB chunk files with named groups such as
  "DP vs KP:Finishing Moves"), driven by server RPCs. Making it work needs the animation system first, plus exact
  timing between two characters' synchronised animations, camera moves and FX. Server-side combat parity is itself
  still being worked on in mxo-hd.
- **Effort:** 10–16 weeks after characters exist. This is where a browser client is most likely to look "not quite
  right" for a long time.

### Interiors, collision and streaming (medium)

- **Interiors:** `.iprf` interior prefabs use a different container (an offset table of embedded chunk files). Their
  placement in `.sidi` is already understood (mxo-hd `navmesh.py`).
- **Collision and navigation:** `.nav` meshes are decoded in mxo-hd. `TBBT` (BSP) and `OCCL` chunks are present in
  every `.eprf`.
- **Streaming:** a full district is 17 M triangles at LOD 0. A real client needs per-sector streaming in workers, the
  prefab LODs (`PLOD` distances are already parsed), and `.slod` far-LOD sector meshes.
- **Effort:** 4–6 weeks.

### Browser platform constraints

- **WebGPU availability:** ships in Chromium browsers, and is newer or partial elsewhere, so verify per target.
  BC textures are a desktop feature; the WASM decode fallback covers the rest at 4× the GPU memory.
- **Directory picker:** Chromium only. Firefox and Safari can use `<input webkitdirectory>`, which yields lazy `File`
  objects (slicing still works), but permission doesn't persist.
- **Install size:** the install is about 5 GB. Parsed or GPU-ready data could be cached in OPFS **on the user's
  machine** (derived from their own files, never uploaded).
- **Audio:** WAV, so WebAudio is easy. Video is Bink, which has no browser decoder; skip or replace it.
- **Copyright:** nothing ships with the app, ever. The client is an engine that reads a legally obtained install. Keep
  it that way in CI too: tests stay synthetic, and an opt-in local probe runs against a real install
  (`npm run probe`).

## Recommended architecture

```
 Browser (TypeScript app)                                                  Server side
 ┌──────────────────────────────────────────────────────────────┐
 │ UI layer: HTML/CSS HUD, driven by .uia layouts + .sta strings  │
 ├──────────────────────────────────────────────────────────────┤
 │ Game client: view/entity state (03), RPC dispatch (04),        │   WSS / WebTransport streams
 │ movement prediction, interlock playback                        │◄──────────────────────────► Smart proxy (.NET)
 ├──────────────────────────────────────────────────────────────┤   plaintext 03/04 + JSON       reuses mxo-hd
 │ Renderer (WebGPU): static world batches, GPU skinning,         │   control (login, char         tools/HeadlessClient:
 │ render-style uber-shader, FX                                   │   select)                      auth TCP 11000,
 ├──────────────────────────────────────────────────────────────┤                                margin TCP 10000,
 │ Asset workers: VFS → rezmap → TS parsers; WASM (Rust or AS)    │                                world UDP 10000
 │ for bake, BC decode, animation decompression, skinning prep;   │                                (one UDP port per player)
 │ OPFS cache of derived data (local only)                        │                                      │
 ├──────────────────────────────────────────────────────────────┤                                      ▼
 │ Install access: directory picker / webkitdirectory /           │                                hds (unmodified)
 │ local helper (Range reads). User's own files, read-only.       │
 └──────────────────────────────────────────────────────────────┘
```

- **Language split:**
  - TS for parsers and game logic. Parsing is I/O- and branch-bound, and TS was fast enough: the entire Slums
    district (1,493 sectors) is checked in 1.3 s in Node.
  - WASM for tight numeric loops: about 2× on the bake, more on decode.
  - AssemblyScript was used here because no Rust toolchain is installed. For the larger modules (animation, skinning
    prep, Twofish if ever needed in the browser) **Rust + wasm-bindgen** is the better long-term choice.
- **Network:** the smart proxy keeps legacy crypto, sequencing and the 30 s liveness rule out of the browser. It also
  adds real session auth for browser players without touching hds (see NETWORKING.md).
- **Server coupling:** the browser speaks the same RPC and view vocabulary as the retail client, so every parity fix
  made in hds for the native client benefits the browser client for free.

## Staged roadmap (rough effort, 1 experienced engineer)

| Stage | Scope | Effort |
|---|---|---|
| 0 ✅ | This spike: formats, world render, numbers, network plan | done |
| 1 ✅ | **World completeness:** interiors (`.iprf`/`.sidi`), render styles (culling, blending, env), sky, `.slod` far LOD, worker-based sector streaming, OPFS cache, low-end GPU testing | 4–6 wk |
| 2 ✅ | **Smart proxy + enter world:** login, character select, load the `.metr` named by RPC `06`, spawn, send movement (W9) and see own position server-confirmed. Done as a minimum loop, see [STAGE2.md](STAGE2.md); its gaps feed stages 3–4 | done |
| 3 ✅ | **Characters:** `.moa`/`.mga`/`.ska`/`.ana` decode, GPU skinning, RSI appearance assembly, idle and locomotion | 6–10 wk |
| 4 ✅ | **Other entities:** 03 view parsing for players and NPCs (schemas from hds `CurrentViewSchemas`), interpolation, nameplates, collision vs `.nav` | 4–6 wk |
| 5 ✅ | **UI/HUD:** chat, inventory, abilities, target, crew, mission UI, map (HTML/TS from `.uia`, Python as spec) | 8–12 wk |
| 6 ✅ | **Combat:** abilities, interlock choreography (`.ilb`), FX (`.fxb`), audio | 10–16 wk |
| 7 ✅ | Polish: settings, input remapping, gamepad, mobile and low-end fallbacks, Bink replacements | open-ended |

**Status, 2026-11-25:** every stage has landed on `master`, built in parallel by agents in about a day of wall-clock
time. Some open items remain. The stage docs hold the evidence:
- Stage 1: [STAGE1.md](STAGE1.md)
- Stage 3: [STAGE3.md](STAGE3.md) and [AVATARS.md](AVATARS.md)
- Stage 4: [STAGE4.md](STAGE4.md) and [WORLDOBJ.md](WORLDOBJ.md)
- Stage 5: [STAGE5.md](STAGE5.md) and [UIA.md](UIA.md)
- Stage 6: [STAGE6.md](STAGE6.md) and [COMBAT.md](COMBAT.md)
- Stage 7: [RENDER.md](RENDER.md), [INPUT.md](INPUT.md) and [SESSION.md](SESSION.md)

[PROGRESS.md](PROGRESS.md) is the running log. The effort column below is the original estimate, kept for reference.

That adds up to roughly **9–14 engineer-months** for a playable but rough client (walk, chat, missions, basic
combat), and more for parity. Stages 1, 2 and 3 can run in parallel; 4 needs 2 and 3, and 6 needs 3 and 4.

## Known gaps in the render proof

- No interiors, sky, lighting/lightmaps, render styles, water or dynamic objects (doors and other game objects are parsed
  but not drawn). Some ground surfaces look missing in places; they are probably interior or `.slod` geometry (not
  investigated).
- All geometry is baked to world space at load. That's fine for static districts, but large ones need streaming.
- The frame-rate figures come from one machine and one browser.

## How to reproduce

```
npm install
npm test                                   # builds the WASM, runs the synthetic-data tests
echo MXO_INSTALL=C:/path/to/MxO > .env.local
npm run dev                                # http://127.0.0.1:5174/?auto&world=tutorial&count=36
npm run probe -- "" slums                  # parse a whole district from the install, print stats only
```

In the page's devtools console: `await mxo.throughput(300)`, then
`await mxo.loadWorld('downtown', undefined, 150)`.
