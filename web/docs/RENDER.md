# Rendering quality (branch `render`)

The aim: a loving renovation of the original. The game's own art and lighting stay as they were, shown with modern
rendering quality, not reimagined. Every modern feature can be switched off. The **Classic** preset renders as close to
the original D3D9 client as practical. **Remastered** turns everything on.

Everything here runs in `index.html` (the free-camera viewer), `play.html` (the game) and the shared `Renderer`. Pages
that call `Renderer.create(canvas)` get the post chain by default.

## Where things are

| Piece | File | What it does |
|---|---|---|
| Settings and presets | `src/render/settings.ts` | `RenderSettings`, the five presets, validation, versioned (de)serialisation, `SettingsStore` (localStorage, `?preset=` override), and `worldQuality()`, which folds Stage 1's streaming tiers into the same presets |
| Settings panel | `src/render/settings-panel.ts` | F10 or the gear button. Presets, every field, HUD scale and a frame-time overlay. `embedded: true` mounts it inside another settings window |
| Frame host | `src/render/post/frame.ts` | Canvas sizing in device pixels, render resolution, Hor+ projection with jitter, shadow cascades and the feature uniform. Encodes the shadow, scene and post passes |
| Post chain | `src/render/post/chain.ts`, `shaders.ts` | MSAA depth resolve, motion, SSAO with blur, TAAU, bloom, tonemap, FXAA, upscale and CAS. Every pass is timed |
| Scene contract | `src/render/post/contract.ts` | Scene targets, jitter, motion-vector and shadow contracts for drawables (read this first if you draw something) |
| Shared shading | `src/render/post/features.ts` | `featuresWgsl()`: `shadowFactor`, `lightTerm`, `fogMix`, `toScene`, `emissive` and `mipBias`. Classic gamma space or linear HDR |
| Shadows | `src/render/post/shadows.ts` | Stable cascaded shadow maps for the sun (sphere-fit, texel-snapped), 1 to 4 cascades, 3x3 PCF |
| Jitter, Hor+ and sizing | `src/render/post/jitter.ts`, `view.ts` | Halton(2,3) jitter, phase count by upscale ratio, jittered projection, `horPlusFovY`, `CanvasSizer` (`device-pixel-content-box`) |
| Dynamic resolution | `src/render/post/dynres.ts` | Holds a frame-time target. Uses GPU timestamps when available, otherwise vsync-aware probing |
| GPU timing | `src/render/post/timing.ts` | Per-pass timestamp queries |
| Integration | `renderer.ts`, `world/world.ts`, `world/sky.ts`, `render/skinned.ts`, `render/markers.ts`, `game/avatars.ts` | World, sky, characters and markers draw into the HDR targets with the scene's MSAA, cast shadows, and write motion vectors where they move |

## Presets

`settings.ts`. Personal fields survive a preset change: FOV, HUD scale, target fps and the stats overlay.

| | Classic | Low | Medium | High (default) | Remastered |
|---|---|---|---|---|---|
| Render scale / dynamic res | 100% / off | 75% / on, min 50% | 100% / on, min 50% | 100% / on, min 60% | 100% / on, min 67% |
| AA | MSAA 4x | FXAA | TAA | TAA | TAA |
| Sharpening (CAS) | 0 | 0.4 | 0.4 | 0.35 | 0.3 |
| Anisotropy | 16x | 4x | 8x | 16x | 16x |
| Lighting | original curve, gamma space | original | HDR + neutral filmic | HDR | HDR |
| Bloom / SSAO | off / off | off / off | on / off | on / half-res | on / full-res |
| Sun shadows | off | off | low (2 x 1024) | medium (3 x 2048) | high (4 x 2048) |
| Draw distance | 1x (the original's) | 0.75x | 1.25x | 1.5x | 2x |
| Atmosphere / enhanced characters | off / off | off / off | off / off | on / on | on / on |

- **Classic.** The original's D3D9 fixed-function look: textures and lighting in gamma space, the original's fog, draw
  distance and flat far-LOD silhouettes, and no post effects. The additions are only those that don't change the look:
  native-resolution output, MSAA and 16x anisotropic filtering.
- **Stage 1's low/medium/high/ultra** are the same system now. `?quality=ultra` means Remastered. `worldQuality(s)`
  turns the settings into streaming distances and budgets, so there is one list of presets.
- **Saved per browser:** localStorage key `mxo.render.settings`, format `{ v: 1, preset, settings }`. Anything
  unreadable or out of range is repaired field by field (`sanitize`). `?preset=classic` (any preset name) applies a
  preset for one page load without saving it, which is useful for comparisons.

## Must-haves: how each is met

- **Resolution.**
  - `CanvasSizer` keeps the backing store at exactly the displayed size in device pixels, using ResizeObserver
    `device-pixel-content-box`. That is exact at fractional DPRs such as 1.25 or 1.5. It re-measures when the DPR
    changes (monitor moves, browser zoom) and is capped at the GPU's texture limit.
  - Checked at DPR 3: a 1920x1080 CSS viewport gives a 5760x3240 canvas. 640x360 CSS gives 1920x1080 output, and
    1280x720 CSS gives 3840x2160.
  - Render scale runs from 50 to 200% (above 100% is supersampling, box-downscaled).
  - Optional dynamic resolution holds `targetFps`, between `minRenderScale` and the render scale.
  - Upscaling: TAAU reconstructs at output resolution when TAA is on. Otherwise a Catmull-Rom resample is used. CAS
    sharpening and dither are in the final pass. A negative mip bias applies when upscaling.
  - **Hor+:** `fovDeg` is the vertical FOV at 4:3. Wider screens, ultrawide included, see more to the sides at the
    same vertical FOV. Narrower windows keep the 4:3 horizontal FOV, so they never crop.
- **HUD scale.**
  - The DOM HUD is rasterised by the browser at device resolution, independently of the 3D render scale.
  - `applyUiScale()` sets `--mxo-ui-scale` on `<html>`. The value is `settings.uiScale`, or with 0 (automatic) a
    scale by viewport height: 1x up to about 1440 CSS px, 2x at 2160.
  - HUD roots use `zoom: var(--mxo-ui-scale, 1)`. `play.html` applies it to `.mxo-hud`, the class master's `src/ui`
    HUD root already carries.
  - **For the UI-polish agent:** read the scale with `uiScaleFor(settings, innerHeight)` or the CSS variable. Write it
    with `renderer.settings.set({ uiScale })`.
  - To host the graphics settings in your own settings window, use
    `new SettingsPanel(renderer.settings, { parent: yourSection, embedded: true, chain: () => renderer.host?.chain })`.
    That mounts the presets and every field, HUD scale included, as a plain block with no floating window, button or
    F10 key. It uses the same store, so both views stay in sync.
- **Anti-aliasing**, selectable in the panel:
  - **TAA.** Halton(2,3) jitter with 8 to 64 phases by upscale ratio. Camera motion is reconstructed from depth.
    Per-object motion vectors come from skinned characters (previous bone palette and model matrix), markers (previous
    placement per instance) and anything implementing `drawMotion`. TAA reads the motion of the nearest-depth
    neighbour, samples the history with Catmull-Rom, and clips it to a variance box in YCoCg (tighter while moving).
    The blend weight rises with speed, off-screen history is rejected, and accumulation is tonemapped.
  - **FXAA** is the cheaper fallback.
  - **MSAA 4x** applies to the scene pass (Classic's default), with a depth resolve for SSAO, motion and nameplates.
    Changing MSAA needs a page reload, because pipelines are compiled for one sample count. The panel says so.
  - SMAA was not added: FXAA covers the cheap case, and MSAA or TAA cover quality.
- **Textures.**
  - Anisotropic filtering is a setting (1 to 16x) in the shared material sampler, with trilinear mips.
  - Mips are the install's own mip chains (BC textures uploaded as stored).
  - **sRGB-correct:** every colour texture is uploaded once with an `-srgb` view format. In HDR mode, materials sample
    through the sRGB view, so filtering and blending happen in linear light. Lightmaps stay data.
  - In Classic, the plain view reproduces the original's gamma-space maths on purpose, since that is what the art was
    authored against.

## Renovation features (each can be toggled)

- **HDR with a filmic tonemapper.** The scene renders to rgba16float. In linear mode the original's light factor is
  converted with pow 2.2, so mid-tones match the original. The sun gets headroom (`sunScale` 1.15). Fullbright and
  additive surfaces (lamps, neon, windows) get an emissive lift for bloom. Tonemappers: Neutral (the default; Khronos PBR
  Neutral's highlight roll-off, identity below 0.76, so the original's colours and darks stay exactly as authored and
  only HDR highlights are compressed), ACES and AgX. Exposure runs from -3 to +3 EV.
- **Bloom:** a Karis-weighted 6-level down/up chain.
- **SSAO:** depth-only hemisphere AO at half or full resolution with a bilateral blur, applied in the tonemap pass.
- **Real-time sun shadows** for the world (opaque and alpha-tested exterior batches; far-LOD silhouettes and
  interiors don't cast), characters (skinned casters) and markers.
- **Longer draw distance and LOD:** `drawDistance` scales Stage 1's tier distances, and the shadow distance follows it.
- **Fog and atmosphere:** the original's distance fog is kept in both colour spaces. `atmosphere` adds height fog and
  sun scattering on top, in the original's fog colour.
- **Character shading** (`enhancedCharacters`): wrapped diffuse with sun shadows, a Blinn-Phong highlight and a sky
  rim. Off means the original's character lighting.

## Phase B: integration with Stage 1's renderer

- Drawables keep the same API. `renderer.addDrawable(d)` and `renderer.drawables.add(d)` are unchanged, and the
  combat FX (`src/render/fx.ts`, other branch) can keep using them. Optional extras: `drawShadow(ctx)` and
  `drawMotion(ctx)`.
  - A pipeline that targets the scene uses `renderer.colorFormat` (rgba16float under the chain), `DEPTH_FORMAT` and
    `multisample: { count: sampleCountFor(format) }`.
  - For colour constants authored in sRGB, use `toScene()`, or check `scene.features.values.linear` on the CPU.
- `renderer.depthTexture` is the chain's single-sample depth after the MSAA resolve, readable as a texture.
  - Nameplate occlusion (`src/game/occlusion.ts`) works with it in play.html: Classic (MSAA) tested 7 and occluded 4;
    Remastered (TAA) tested 6 and occluded 3.
  - `renderer.lastViewProj` stays unjittered.
- Markers: motion vectors and shadow casting were added. Skinned characters: motion vectors from the previous palette,
  shadows and enhanced shading. Avatars forward both. The sky follows the scene's MSAA and colour space.
- `render(cam, canvas, target)` with an explicit target still bypasses the chain, for external chains and tests.

## Evidence

Everything is in the notes folder, `render-evidence\`. Nothing derived from the install is in the repo.

- **Classic vs Remastered at 1920x1080 output** (viewer, Slums, 6 animated walkers):
  - `final-street-{classic,remastered}.png`: street level with walking characters. Remastered shows the walkers' sun
    shadows on the road, HDR with the neutral tonemapper, and TAA.
  - `final-overpass-{classic,remastered}.png`: the overpass view.
  - `final-aerial-{classic,remastered}.png`: high view. Classic shows the original's flat grey far-LOD silhouettes on
    the skyline. Remastered's 2x draw distance replaces them with textured buildings.
- `final-play-{classic,remastered}.png`: play.html in third person, live on the disposable server.
- Earlier, from the previous session:
  - `v2-*`: TAAU at 50% vs plain upscale.
  - `w-*`, `t-*`: AA modes, the motion-vector debug view, shadows on and off, and the AO-only view.
  - `cmp-aa-crops.png`: AA crop comparison.
- **Marker motion vectors** were checked in the motion debug view (`renderer.host.chain.debug = 'motion'`). Markers
  moving along x and along z show different motion colours, and standing markers show none.
- **play.html?e2e** on a disposable server, 2026-11-24 22:38, with the post chain on at the High preset (TAA, HDR,
  bloom, SSAO, shadows): **pass.** 33 of 33 moves were relayed and matched. 33 avatars, 0 missing. The saved position
  was matched at distance 0. 49 sectors loaded in 4.3 s.
- Benchmarks: `bench-presets.json` (all presets, 1080p and 4K) and `bench-scale50.json` (the iGPU-relevant settings).

## Frame times per preset

Measured on this machine: an RTX 3080 Ti (desktop) with an i9-11900K, Chrome WebGPU with timestamp queries. The
method:
- `mxo.benchPresets(300)` in `index.html`, run in Slums at street level with 6 animated walkers in view, on a 1500-unit
  orbit.
- Dynamic resolution was off, so every preset renders at its fixed scale.
- Each frame waits for the GPU before the next one starts.

The GPU column is the sum of all passes from timestamps: shadows, scene, motion, SSAO, TAA, bloom, tonemap, FXAA,
upscale and final.

| Preset (1920x1080 output) | Render res | GPU ms avg | GPU p95 | CPU encode ms |
|---|---|---|---|---|
| Classic (MSAA 4x) | 1920x1080 | 0.6–1.3 | 1.2–2.4 | 0.7–1.2 |
| Low (FXAA) | 1440x810 | 1.3–1.4 | 1.6–2.8 | 0.7 |
| Medium (TAA, HDR, bloom, 2 cascades) | 1920x1080 | 3.0–3.1 | 3.5–3.8 | 1.4–1.5 |
| High (+ SSAO half-res, 3 cascades, atmosphere) | 1920x1080 | 3.9–4.5 | 4.5–9.0 | 1.9–3.1 |
| Remastered (+ full-res SSAO, 4 cascades, 2x distance) | 1920x1080 | 5.1–5.8 | 5.7–10.7 | 2.3–3.9 |

| Preset (3840x2160 output) | Render res | GPU ms avg | GPU p95 | CPU encode ms |
|---|---|---|---|---|
| Classic | 3840x2160 | 0.57 | 0.66 | 0.45 |
| Low | 2880x1620 | 1.49 | 1.64 | 0.66 |
| Medium | 3840x2160 | 3.22 | 3.34 | 1.11 |
| High | 3840x2160 | 3.63 | 4.13 | 1.61 |
| Remastered | 3840x2160 | 5.82 | 6.62 | 2.60 |

Ranges are two runs of the same benchmark. Remastered at 4K, per pass: SSAO (full-res) 1.87 ms, scene 1.07, TAA 0.79,
AO blur 0.6, bloom 0.34, shadows 0.39, tonemap 0.25 and final 0.26.

- **Every preset stays well under a 16.7 ms frame on this GPU at 4K.**
- **Read these as order of magnitude only.** The RTX 3080 Ti runs these light loads at low clocks, so absolute times
  vary 2 to 3x between runs. Classic at 1080p measured 0.6, 1.3 and 1.9 ms in three runs, and 4K sometimes measures
  faster than 1080p. Chrome also quantises timestamps (100 µs by default). The per-pass split is the reliable part.
- The browser pane was hidden while measuring, which can also affect timing.

### Laptop iGPU budget: an estimate, not a measurement

There is no iGPU on this machine: the i9-11900K's UHD 750 is disabled, and Windows lists only the NVIDIA GPU and a
virtual display. The numbers below **estimate** a mid-range laptop iGPU (Iris Xe 96 EU or Radeon 680M class) as about
**10 to 15x slower** than this GPU in fill rate and bandwidth, the limits that matter for these passes. Treat them as
an estimate:
- **Classic at 1080p** (0.6–1.9 ms here): about 6–28 ms on an iGPU. It is expected to hold 60 fps.
- **Medium with dynamic resolution** at its 50% floor (960x540 render, measured 2.6 ms here): about 26–39 ms. That is
  borderline-to-short of 60, because TAA, bloom, tonemap and the final pass run at output resolution whatever the
  render scale.
- **Low at 50%** (1.5 ms here): about 15–22 ms. It is expected to hold 60.

Recommendation until it is measured on real hardware: **Classic or Low for iGPUs. Medium is the target, but not yet
proven at 60 fps.** The obvious next step is a cheaper Medium for iGPUs: TAA at render resolution with Catmull-Rom
upscale, and half-resolution bloom only.

## Tests

`tests/render.test.ts`, 27 tests on pure maths, no GPU:
- jitter: Halton values, sequence spread, phase count, and a jittered projection moving the image by exactly the
  jitter in pixels;
- Hor+ FOV: 4:3, 16:9, 21:9 and portrait, plus scaled render sizes;
- the dynamic-resolution controller: proportional drop, recovery with headroom, clamping and quantisation, no
  oscillation, CPU-interval probing and back-off, garbage input;
- preset serialisation: distinct presets, round trip, repair of bad input, the store's URL override not saving, and
  the automatic HUD scale;
- shadow cascade fitting: monotonic splits, sphere containment, an orthonormal light basis, points landing inside their
  cascade, stability under rotation and translation;
- reprojection maths.

`npm test` (227 tests), `npx tsc --noEmit` and `npm run build` all pass.

## How to use

```
MXO_VITE_PORT=5190 npm run dev
index.html                     # F10: graphics panel; ?preset=classic|low|medium|high|remastered
mxo.setQuality('remastered')   mxo.benchPresets(300)   mxo.spawnWalkers(6)   mxo.step()
renderer.host.chain.debug = 'motion' | 'ao' | 'depth' | 'off'   # console debug views (mxo.renderer in the viewer)
play.html                      # same panel (F10); presets also drive streaming distances
```

## Gaps and next steps

- **iGPU frame times are estimated, not measured** (see above). A cheaper Medium path for iGPUs is the main
  performance follow-up.
- **SMAA is not implemented.** FXAA is the cheap fallback.
- Changing MSAA needs a page reload, because pipelines are compiled per sample count.
- **Not checked visually:** shadow acne and peter-panning at grazing sun angles in other districts (Downtown,
  International). This session only looked at Slums.
- Animated world props have no per-object motion. Camera motion from depth covers static geometry; moving props would
  need `drawMotion`, as markers have.
- `chars.html` keeps its own simple pipeline and is not on the post chain.
- Not a server matter, so there is no server proposal.
