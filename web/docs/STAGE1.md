# Stage 1: world completeness

**Result:** the world now streams around the camera from worker threads. Sectors load and unload by distance at
three detail tiers, with far-LOD silhouettes, interiors, `.rsa` render styles, the sky from the server's environment,
and a local cache of derived data. A fast flight across Slums or Downtown shows no main-thread hitches.

Screenshots are in the session notes folder `stage1-evidence/`, not in the repo:

| File | Shows |
|---|---|
| `01-slums-spawn-streamed-medium.jpg` | Slums spawn |
| `02-tutorial-envmap-windows.jpg` | Env-mapped windows |
| `03-slums-overview-lod-tiers-slod-fog.jpg` | Tiers, slods, fog |
| `04-sky-bluesky2-noon.jpg` | Sky for `bluesky2` |
| `05-character-materials-from-rsa.jpg` | Characters with `.rsa` materials |
| `06-interior-mara-lobby-lightmapped.jpg` | Lightmapped interior |
| `07-play-streaming-avatars-hud-webrunner-dead.jpg` | play.html on the streaming world |
| `08-downtown-high-streamed.jpg` | Downtown, high quality |

## The API (for play.ts and other modules)

```ts
const world = await World.create(renderer, fs, metrPath, { env: 'bluesky2', quality: 'medium' }); // src/world/world.ts
await world.ready(spawnPos);          // optional: wait until the neighbourhood shows full detail
world.update(camera.pos);             // every frame: streaming decisions and budgeted uploads
renderer.render(camera, canvas);      // the world and its sky are renderer drawables
world.dispose();

renderer.addDrawable({ order, drawBackground?(f), draw?(f), drawTransparent?(f) });  // or renderer.drawables.add(d)
```

- **Drawables** receive a `FrameContext`: the pass, view-projections, eye, frustum planes, the frame bind group (group 0:
  camera, lighting, fog and samplers, `FRAME_WGSL`) and stats counters.
- **Who draws through the hook:** the world (order 0), the sky (order -100), Stage 4 markers and the avatars (order 10).
- **Other renderer state:** `renderer.depthTexture` is the stored, bindable depth used for nameplate occlusion, and
  `renderer.lastViewProj` is the unjittered view-projection.
- **The play.ts change is small:** `World.create`, `ready` and `update` replace `loadDistrict`, `setGeometry` and the
  texture loop. Nav loading is unchanged.

## What works

### 1. Worker-based streaming (`src/world/world.ts`, `src/workers/*`, `src/world/sector-build.ts`)

- **Asset workers** (`hardwareConcurrency` − 1, between 2 and 6) each open the install through the dev route or the
  directory handle. Each runs its own `AssetStore`, material libraries, prefab/prop/interior LRU caches and WASM.
  - The jobs are: sector layers, texture decode, interior lightmaps, the slod index and the sky.
  - Replies transfer typed arrays, so nothing is copied.
  - The main thread only creates GPU buffers and textures, within a byte budget per frame.
  - CPU copies are dropped right after upload, which keeps the JS heap at **13–50 MiB** while hundreds of sectors
    are resident.
- **Per sector, three layers:**
  - **`ext` at a tier:**
    - Tier 0 is LOD0 and all props.
    - Tier 1 is the prefab LOD for the near radius (from the `PLOD` distances) and props of 600 units or more.
    - Tier 2 is the last LOD with no props.
  - **`int`:** interiors, built only for placements near a camera cell (1,500 units wide, a storey high).
  - **`slod`:** the untextured far silhouette. It is drawn only where no exterior tier is resident.
- **Planning:**
  - Desired tiers come from the XZ distance to each sector box, with hysteresis.
  - The job queue is re-prioritised: near detail first, then slods, then the mid tiers.
  - Queued jobs that are no longer wanted are cancelled.
  - New content stays staged until its textures and pipelines are ready (2.5 s at most), and the old content stays
    visible meanwhile, so nothing pops to holes.
  - Pipelines compile with `createRenderPipelineAsync`.

### 2. Render styles (`src/formats/rsa.ts`, `src/render/material.ts`, the uber-shader in `src/render/renderer.ts`)

- **The `.rsa` decode is complete:** all 155 styles parse to the last byte. The layout is in FORMATS.md.
- **One material description** (`MaterialDesc`) is derived from the decoded style. It covers:
  - blend class and factors, culling, depth test and write, alpha test and reference;
  - lit vs fullbright (including op-7 glow stages);
  - each stage's texture role: base, colour mask, decal and its uv set, env/spec with texgen and combine, bump,
    lightmaps.
- **The world renderer** keys a WGSL uber-shader by these flags:
  - opaque, alpha-test, alpha-blend, additive and multiply;
  - `.rsa` cull with D3D's clockwise front faces;
  - a sphere-mapped SPEC env map masked by the base alpha (`rs_envmap`, 2.3% of world material uses);
  - fullbright, lightmapped interiors, and flat slods.
- **Blended batches** are drawn after all opaque geometry, sorted back to front.
- **Characters use the same description.**
  - `src/character/material.ts` now resolves each token through its library's `.rsa` (`CharacterMaterials`) and derives
    the Stage 3 traits from it. The name-based table is now only the fallback.
  - `tools/probe-charmat.ts` prints all 60 character materials, decoded vs name-guessed. The differences:
    - Several decal styles actually read uv set 2 (`DECL`, `SKDC`, `SCMD` …).
    - `PSCS`, `PSCA`, `SCM1`, `RWSA` and `RWCA` are alpha-blended as well as alpha-tested.
    - `~002` is opaque with an env stage, not alpha-blended.

### 3. Interiors (`src/formats/iprf.ts`, `src/formats/sidi.ts`)

- Both parsers are byte-exact on every file; see FORMATS.md.
- Interiors are placed with the exterior prefab transform. 99.95% of placed Slums meshes fall inside their `.sidi`
  boxes, and the INAV floors land on the floor vertices.
- They are textured through the per-room material tokens, with baked lightmaps per room.
- The `.iprf` parser is its own module so the world-objects agent can reuse it.

### 4. Sky (`src/formats/sky.ts`, `src/world/sky.ts`)

- **From env name to sky:**
  1. The env name from RPC 06 (or a tsec rid) goes through `rez_events.ltb` to a `.tsec`.
  2. `skyAt(time)` gives the clear colour, fog colour and distances, ambient, sun colour and direction, and the
     interior ambient. These are pushed into the frame uniform each frame.
- **What is drawn:** the sky picture, two scrolling cloud layers and the horizon fog rim, on the `.txb` sky meshes
  with their lowest ring at eye level.
- **What isn't drawn yet:** sun, moon and stars.
- The default sky is `default.tsec` (hazy green-grey); `?env=bluesky2&time=12` gives the blue "construct" sky.

### 5. Baked lighting

- **Interior lightmaps (`LMAP`) are decoded and drawn.** Each room's lightmap layers are combined in the worker
  (`bakeRoomLightmap`).
  - The exact combine the client uses is a working hypothesis; see FORMATS.md.
  - The lightmap scale is a single constant, `lighting.lightmapScale`.
- **The 72-byte prop triangles are ground shadow decals.** Their layout and textures are decoded (`lighting.ts`);
  drawing them is open.
- **`.eprf` `SHDM`/`SHDV` chunks are empty** in every prefab sampled.
- **Exterior lighting** is ambient + sun from the `.tsec`. Exteriors carry no lightmaps.

### 6. OPFS cache (`src/cache/opfs.ts`)

- **What is cached:** built sector bundles, decoded textures and the slod index, in this origin's private file
  system.
  - Everything in it is derived from the user's own install.
  - It is never uploaded.
- **Keys:** the directory is `v<CACHE_VERSION>-<install fingerprint>`, so a different install or a format change never
  reads stale data.
- **Clearing:** the viewer's **Clear cache** button, or `mxo.clearCache()`, removes all of it.
- **Effect** (Slums spawn, medium):
  - Neighbourhood ready in **2.2–3.5 s cold** (built 1.5 s, then textures).
  - **0.9–1.2 s warm**, most of which is creating the world and starting the workers.
  - The cache is what makes the dev route usable: textures over HTTP Range reads arrive at ~25–30 MB/s.

### 7. Quality and low-end settings (`src/world/quality.ts`)

- **Presets** are `low`, `medium`, `high` and `ultra`. Each sets:
  - the near, mid and far tier radii;
  - the slod radius, which is also the fog far distance;
  - the interior radius, or no interiors;
  - lightmaps on or off;
  - an LOD bias;
  - the pixel-ratio cap;
  - the texture budget, with LRU eviction of unreferenced textures;
  - the upload budget per frame.
- **In the viewer:** the Quality selector, or `mxo.setQuality(q)`.

## Numbers

**Setup:**
- Hardware and browser: NVIDIA Ampere, Chromium (Claude desktop browser pane), Windows 11, dev server Range route.
- The pane was hidden, which throttles rAF to 1 Hz. So every run below uses the **unpaced loop**
  (`mxo.flythroughUnpaced`): frames run back to back in real time, each waiting for the GPU (`onSubmittedWorkDone`).
- **frame** = wall time per frame, including the GPU wait.
- **main-thread** = the CPU work in the frame (streaming update, uploads, culling, encoding).

### Crossing whole districts (cold cache, medium)

| Run | Distance, speed | Frames | main-thread p50 / p99 / max | frame p50 / p95 / p99 / max | frames > 33 / 50 / 100 ms | near tier 0 missing | Long tasks | End: GPU / JS heap |
|---|---|---|---|---|---|---|---|---|
| **Slums** (-80k,-160k → 110k,30k), y 1500 | 269,000 units at 5,000 units/s (3× run speed), 54 s | 7,692 | 0.9 / 5.9 / 18.2 ms | 6.0 / 14 / 25 / 100 ms | 32 / 7 / 1 | 1.1% of frames | 0 | 290 MiB / 14.5 MiB |
| **Downtown** (-170k,-60k → 30k,150k), y 2500 | 290,000 units at 5,000 units/s, 58 s | 9,395 | 0.8 / 3.8 / 8.7 ms | 5.9 / 9.3 / 13 / 28 ms | **0 / 0 / 0** | 0.5% | 0 | 238 MiB / 23 MiB |

- **Build and load:**
  - Sector layers built during the Slums flight: 3,572, averaging 29 ms each in a worker.
  - Request-to-visible latency p50 15 ms, p95 114 ms, max 258 ms over the last 400 loads.
  - Up to 76 exterior sectors were resident at once.
- **The few slow frames are GPU-side**, with main-thread work at 18 ms at most and no long tasks. They come from texture
  uploads while flying at 3× run speed.
- **Node build costs** (`tools/bench-stream.ts`, same code as the workers, warm caches):
  - Slums tier 0: 4.9 ms average, p95 16 ms per sector.
  - Tier 1: 0.7 ms. Tier 2: 0.4 ms. Slod: 0.4 ms.
  - Interiors within 3,000 units of a sector centre: 21 ms average, p95 90 ms.

### Quality presets (Slums spawn, 8-point loop of radius 3,000 at run speed, warm)

| Preset | Canvas | Resident ext t0/t1/t2, int, slod | Resident tris | Draws | GPU ms p50 / p95 | main-thread p50 / p99 | frame p50 / p95 / p99 | > 33 ms | GPU / heap |
|---|---|---|---|---|---|---|---|---|---|
| low | 1024×768 | 6/14/18, 0, 128 | 0.25 M | 347 | 0.46 / 0.59 | 0.5 / 1.2 ms | 4.9 / 6.1 / 7.1 | 0 | 55 MiB / 19 MiB |
| medium | 1536×1152 | 10/19/45, 7, 303 | 0.68 M | 786 | 0.92 / 1.44 | 0.7 / 3.6 ms | 5.7 / 8.0 / 12 | 0 | 133 MiB / 37 MiB |
| high | 2048×1536 | 20/25/72, 13, 658 | 1.38 M | 1,127 | 1.31 / 2.62 | 1.3 / 7.1 ms | 8.0 / 15 / 25 | 1 | 204 MiB / 18 MiB |
| ultra | 3072×2304 | 29/55/162, 20, 1024 | 2.70 M | 1,553 | 2.03 / 4.85 | 2.1 / 13.6 ms | 11.7 / 27 / 42 | 25 | 350 MiB / 38 MiB |

- **Load:** Slums spawn neighbourhood (11 tier-0 sectors, 0.46 M tris) in **2.2 s cold, 0.9 s warm**. Stage 2 loaded a
  fixed 49 sectors in 2.2–2.7 s.
- **Main-thread cost** grows with draw calls; the GPU is not the limit. Render bundles per sector, or merging batches by
  pipeline, are the next step for ultra.
- **Not measured:** an integrated or low-end GPU, Firefox, Safari. `low` is the preset meant for them.

## Notes for the post-processing agent (branch `render`)

The renderer is shaped so the chain can wrap it without forking it:

- **(a) External targets:**
  - `renderer.render(cam, canvas, target?)` takes a `RenderTarget {color, depth, motion?, width, height, storeDepth?}`.
    Without one, it renders to the swapchain and an internal depth, stored for `depthTexture`.
  - `Renderer.create(canvas, {colorFormat: 'rgba16float', motionFormat: 'rg16float'})` sets the scene format.
  - With `motionFormat` set, world pipelines write NDC motion (current − previous, unjittered) to colour target 1.
  - The sky sets that target's writeMask to 0, so motion stays at its clear value of 0.
  - **Other drawables (markers, avatars) still declare one colour target.** When `f.motionFormat` is set, they need a
    second target with writeMask 0, or a motion output.
  - Tested: an offscreen rgba16float + rg16float + depth target with jitter and sRGB textures renders the world with
    no validation errors.
- **(b) Jitter:** set `renderer.jitter = [px, py]` (pixels) before `render`. The projection adds it in NDC.
  `FrameContext.viewProj` is jittered; `viewProjNoJitter` and `lastViewProj` are not.
- **(c) Previous view-projection:** the frame uniform (`FRAME_WGSL`) carries `prevViewProj`, `viewProjNoJitter` and
  `jitter` (current xy, previous zw). The same values are in `FrameContext`.
- **(d) One place for materials and samplers:**
  - Materials come from `src/render/material.ts`.
  - Samplers are in group 0: `samp` (repeat, trilinear) and `lmSamp` (clamped lightmaps).
    `renderer.setAnisotropy(n)` rebuilds them; `renderer.materialSampler` exposes `samp`.
  - `RendererOptions.colorSpace: 'srgb'` uploads colour textures as `*-srgb` formats. Lightmaps stay linear.
  - The default, `'gamma'`, keeps D3D9-style gamma-space maths.

## Gaps and next steps

- **Shadow decals and `.shdw` meshes:** decoded but not drawn. Sun, moon, stars and lens flares are not drawn either.
- **Glow (op 7) stages** are approximated in the world shader as lit. Multi-pass styles draw pass 0's state with the
  combined stage roles.
- **Bump maps, detail textures and the lake-water bump-env** are not drawn. None of these are used in Slums or Downtown.
- **The interior lightmap combine and scale** are not confirmed against client.dll. Lights don't switch.
- **Interiors only stream near the camera** (cell radius plus one storey window). Distant windows show no interiors.
- **Main-thread cost at ultra:** the next step is to record a render bundle per sector bundle.
- **The slod index needs `rezmap.lta`** (10 MB of text, parsed once and cached). An install without it gets no slods.
- **e2e in play.html:** the streaming world, nav, markers and avatars all work in `play.html`. The `?e2e` run did not
  reach its verdict in my run.
  - **Cause:** the server killed WebRunner at the spawn within seconds. The HUD showed Health 0/500, DEAD, with Agent
    Wilson and Agent Lee nearby.
  - **Result:** from then on the server answered every position update with `CorrectPosition`. The source is
    mxo-hd `PlayerCharacter.cs:60`, which applies when `ControlActions.CanMove` is false.
  - The walk legs never finish, so the e2e never reaches its verdict.
  - This is server/world state (NPC aggression at the spawn, or the level-50 seed), not the renderer.
  - Evidence: `07-play-streaming-avatars-hud-webrunner-dead.jpg`.

## Run it

```
npm run dev                         # MXO_INSTALL in .env.local
http://127.0.0.1:5174/?auto&world=slums&quality=medium&at=17020,700,2693&yaw=0.6&pitch=0.1
  &env=bluesky2&time=12             # sky from an environment, fixed time of day
  &nocache  &inthread               # no OPFS cache / no workers (debug)
console: await mxo.flythroughUnpaced([[-80000,1500,-160000],[110000,1500,30000]], 5000)
         mxo.stats(); mxo.setQuality('low'); await mxo.clearCache()
npx vite-node tools/bench-stream.ts slums 300            # Node: build every layer, print timings (no writes)
npx vite-node tools/probe-rsa.ts | probe-iprf.ts slums | probe-slod.ts | probe-sky.ts bluesky2 | probe-charmat.ts | probe-lod.ts
```

There are no server proposals; nothing in Stage 1 needed a server change.
