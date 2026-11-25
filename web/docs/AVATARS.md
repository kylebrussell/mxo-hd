# Avatars in the world (Stage 3 × Stage 4 integration)

**Result: `play.html` draws every entity that has an RSI as a skinned, animated character: other players, NPCs, and
your own character in third person (`V`).** Avatars idle, walk and run from their interpolated speed, face the
server's yaw (yours: the camera's), stand with their feet on the nav floor, and carry their nameplates just above
their heads. Nameplates are now hidden behind walls by a depth test. Markers remain as the fallback.

Everything below ran against my disposable server (label `web7`, proxy 5197, vite 5187, `MXO_MOBS=world
MXO_AGGRO=0`) in the built-in browser.

## What was built

| Piece | File | What it does |
|---|---|---|
| Avatars | `src/game/avatars.ts` (new) | `set(id, {kind, rsi, name})`, `place(id, serverPos, yaw)`, `remove(id)`, `update(dt, eye, viewProj)`, `draw()` (a renderer `Drawable`). Models cached by RSI. Marker while loading and on failure. Speed meter, animation LOD, head height for nameplates, `info()`/`stats` for checks |
| Plate occlusion | `src/game/occlusion.ts` (new) | Compute pass over the world depth buffer at each nameplate anchor, read back asynchronously |
| Play page | `src/play.ts` | Entity events → `avatars.set/remove`; per-frame `place` + `update`; self avatar from the view-2 creation; nameplates above heads and occluded; `avatarCheck()` in the e2e; `tick(n)` and `perf()` for benchmarks; HUD line |
| Tests | `tests/avatars.test.ts` (new) | 9 synthetic tests: RSI → appearance (NPC `.moa` rid, player bits, own view, zero), cache keys, speed meter (clock-timed, smoothing, stop, teleport), animation LOD tiers, on-screen test |

### Appearance: the RSI attribute (confirmed)

**Players and NPCs both use `RSIDescription`** (15 bytes in hds). Stage 3 left the NPC attribute name open. Confirmed
from the server's creations in this run, and from the server code (read-only):
- `Mob.getCreationData()` enables `RSIDescription` and sets it to `hexStringToBytes(getRsiHex())`, 4 bytes.
  `Attribute.setValue` pads to the attribute's 15 bytes with zeros.
- On the wire: Agent Wilson `6e0600400000000000000000000000` is `.moa` rid **0x4000066e** (little-endian u32) =
  `Agent01`. The others: `Agent03` 0x9000009b, `kunoichi_gray` 0x04000c85, `satiNPC` 0x9c00026c,
  `NPCM_LowWolf01` 0x4e0000a5, `FZombie` 0x58000c75, `epn_mhs16g` 0x0800041f, and more (13–17 distinct models per run).
- `UseRSIDescription` was never sent for NPCs. `MoreInfoID` and `Description` carry the same 4 bytes (a server
  placeholder: `// ToDo: Make dynamic`).
- Players: the RSI bits fill the first 13 bytes (`16000300000000000400000000` for every seeded test character: they
  all share the template look, a small male in a long coat and beret).

`appearanceOf(kind, bytes)`: an NPC whose bytes 4–14 are zero is a `.moa` rid; anything else is decoded as a player
RSI, so a humanoid NPC sent with full RSI bits would also work. All-zero bytes mean no look (marker).

**Coverage, live:** 31 of 31 entities with an RSI had an avatar in the e2e run (28 of 28 after the relog), 0 model
failures, plus our own. The two objects without an RSI (goids 592/6520: door, booth) keep their markers.

### Placement: vertical offset

- **The server position stands 95 above the nav floor.** That's the Stage 4 measurement, and hds `NavMesh` says retail's
  y is floor + 95.
- **The client puts the character on `y − 95`.** Stage 3's `standOnGround` then lifts the model by its own
  `groundOffset` (−min y of the bind pose), so its feet touch the floor.
- **Model ground offsets, measured in the run:**
  - humanoids: 94.85 (player small_male), 94.90 (kunoichi), 94.94 (Agent01/03, werewolf, vampire);
  - `FZombie`: 99.7;
  - `satiNPC` (a child): 52.8.
- **So for adult humanoids the server position is the model origin (the hips) to within 0.15.** That's why retail
  uses 95. Placing the model origin at the server position instead would float Sati 42 units and sink the zombie's
  feet 4.7 into the ground, so feet-on-floor is the rule.
- **Checked numerically in the e2e** (`avatarCheck`):
  - every avatar's feet are at the placed position − 95 (max Δ 0);
  - the placed position equals the interpolated entity position (max Δ 0);
  - NPC feet against the nav floor under them: 30/30 within 2 units (max Δ 0).
- **Checked visually:** screenshots 01 and 02 show feet on the pavement while standing and walking. 03 shows a player
  walking, and 06 a third-person crowd.

### Nameplates

- **Placement:** each plate sits 12 units above the top of its avatar's head (bind-pose height: 185.6 for
  Agent01/small_male, 121 for Sati). The marker fallback uses the marker's 180-unit column.
- **Occlusion:** a depth test, which replaces "plates show through walls". See the next section.

### Plate occlusion: depth test (choice and cost)

- **Choice: the depth buffer, not a nav raycast.** The nav mesh has floor polygons and wall edges only. It has no
  props, no building heights and no other avatars, so a raycast against it would miss most occluders. The depth buffer
  already holds everything drawn.
- **How it works:**
  1. After each frame, `PlateOcclusion.test` projects every plate's anchor (its bottom centre) and uploads
     `(x, y, depth)`.
  2. A 64-wide compute pass reads the world depth texture at 3×3 pixels, 2 apart, around each anchor.
  3. A plate is occluded when every pixel is nearer than the anchor (reversed Z, 0.2% tolerance).
  4. The result is copied to a mappable buffer and read with `mapAsync`. A new test only starts after the last answer
     arrives, so plates use an answer one or two frames old.
- **Cost:** one dispatch of a few workgroups, plus a 4-byte-per-plate readback. The readback latency was 6–7 ms
  (37 ms once, during the relog load).
- **Live:**
  - 5 of 13 plates were hidden in the third-person crowd view (screenshot 06).
  - The same view with occlusion off (`mxoPlay.setPlateOcclusion(false)`, or `?plates=all`) shows three agent plates
    floating on a building wall (screenshot 05).
  - e2e after the relog: 4 tested, 1 occluded.

### Animation

- **Speed:** horizontal speed comes from the placed (interpolated) positions, smoothed by an exponential filter with
  τ = 0.15 s and timed by the clock, not the frame dt.
  - Timing by the clock matters in a hidden tab. Before the change, the first frame after a pause read 3,143 units/s.
  - Speed drives Stage 3's `Locomotion`: idle below 20, walk from 20, run from 380; the cycle rate scales with speed.
- **Heading:**
  - Others use the server yaw byte (interpolated by the entity store). Measured on wandering NPCs, the server yaw matches
    the direction of movement: **211 of 213** samples were within 20°.
  - Yours uses the camera yaw, which is also what you send.
- **NPC wander speed** is about 70–110 units/s, so they walk at a cycle rate of 0.5 (the clamp floor).
- **Two tabs** (WebRunner and WebScout, each logged in through its own proxy session; the observer was in the proxy):
  - Tab A watched WebScout walk two legs: idle → walk (306–331 units/s) → idle → walk → run (390) → idle. The feet
    stayed at the server position − 95 (Δ 0) throughout.
  - Tab B watched WebRunner the same way: walk at 275, then run at 466. The yaw went from 160 to 0 as the walk turned
    north, matching its −135° leg.
  - Screenshot 03 is tab B seeing WebRunner mid-stride. Screenshot 04 is tab B with WebRunner close, nameplate above
    the head.
  - Hidden tabs throttle the scripted walk's timers, which is why the walk speeds are lower than the 450 / 1,600 the
    script asks for.

## Performance

Measured with `mxoPlay.tick(120)`, which draws frames directly. This was needed because the browser pane was hidden,
which throttles rAF. Numbers are CPU per frame in Chromium on the same Ampere GPU as earlier stages; GPU time comes
from the renderer's timestamp query.

| Scene | Avatars drawn / posed per frame | CPU frame (mean / p95) | of which avatar update | Render CPU | Draws, triangles |
|---|---|---|---|---|---|
| All the server's NPCs in range (spawn, 28 avatars, 13 models) | 28 / 18 | **1.72 / 3.3 ms** | 0.75 ms | 0.72 ms | 332, 66k |
| Same, LOD off | 28 / 28 | 1.60 / 2.2 ms | 1.09 ms | 0.38 ms | 332, 66k |
| +200 synthetic avatars in front, within 3,000 | 228 / 188 | 11.8 / 16.4 ms | 9.7 ms | 1.6 ms | 2,701, 537k |
| +200 spread 500–12,000 around | 228 / 81 | **4.6** / 10.2 ms | **3.0 ms** | 1.4 ms | 2,701, 537k |
| Same, LOD off | 228 / 228 | 9.9 / 12.6 ms | 8.6 ms | 1.1 ms | 2,701, 537k |

- **The cost is CPU pose sampling**, about 40–45 µs per avatar per pose. Draw submission is 1–1.6 ms even for 2,700
  draws, and the GPU stays under 5 ms. Mesh LOD wouldn't help, so it isn't used (Stage 3 still loads LOD 0 only).
- **Animation LOD** (`ANIM_LOD` in `avatars.ts`):
  - poses every frame within 3,000 units;
  - 30 Hz to 6,000, 15 Hz to 10,000, 8 Hz beyond;
  - 10 Hz when off screen (sphere test against the last view-projection);
  - not drawn beyond 15,000 (fog).
  - With a spread-out crowd this cuts animation CPU by about 65%.
- **Models are cached by RSI** (13–17 models for about 30 entities), and Stage 3's renderer shares GPU buffers per
  model. All of the server's NPCs in range load in under 2 s after entering, while the district loads.

## Checks

- **`?e2e=relog` with avatars** (2026-11-25 01:25, `avatars-evidence/e2e-relog-avatars-run1.json`): **pass.**
  - `out.avatars`, after the walk: 31/31 entities with an RSI have an avatar, 0 failures, feet Δ 0, sample Δ 0, 30/30
    NPC feet on the nav floor. Our own avatar is `male small_male` at our feet.
  - `out.relogAvatars`, 3 s after the relog spawn: 28/28, 0 failures.
  - The checks from earlier stages are unchanged and pass: nav 3/3 plus 8/8 samples, relay 33/33 equal, 0 parse errors,
    saved Δ 0, view delete after 30.2 s, relog Δ 0.
- **`avatarCheck` works in a hidden tab.** It waits for every model load, then draws one frame itself (`drawFrame`)
  before comparing. Earlier e2e runs relied on rAF only for drawing, so a hidden pane made no difference to them.
- **Unit tests and build:** `npm test` passes 100 tests (91 before, plus 9 in `tests/avatars.test.ts`).
  `npx tsc --noEmit` and `npm run build` are clean.

Screenshots (notes folder `avatars-evidence/`, not the repo, because they show game textures):

| File | Shows |
|---|---|
| `01-npc-agent-feet-on-pavement-nameplate.jpg` | Agent Wilson (Agent01) on the pavement, nameplate above the head |
| `02-npc-agent-walking-closeup-feet-contact.jpg` | Close-up of a walking agent with the feet on the floor, and a walking kunoichi behind |
| `03-tabB-webscout-sees-webrunner-walking.jpg` | Two tabs: WebScout's view of WebRunner walking towards it |
| `04-tabB-webrunner-close-nameplate-above-head.jpg` | WebRunner from close behind, nameplate above the beret |
| `05-third-person-crowd-plates-through-wall-occlusion-off.jpg` | Third person (own avatar centre), agents and players; occlusion off: plates on the building wall |
| `06-third-person-crowd-plates-occluded-by-building.jpg` | The same view with occlusion on: the plates of NPCs behind the building are hidden |

## Shared-file edits (for the merge)

- **`src/play.ts`** (integration, kept in blocks):
  - imports;
  - `avatars` / `occlusion` / `framePlates` state;
  - the entity listener now calls `avatars.set/remove` instead of `markers.add/remove`;
  - `useInstall` creates `Avatars`;
  - `enterWorld` sets the self avatar from the view-2 creation;
  - `drawEntities` takes `dt` and calls `place`, `setHidden` and `update`, with plate positions from `headTop`;
  - the frame body moved into `drawFrame(now, dt)`, which also runs the occlusion test;
  - `tick`, `perf` and `avatarCheck` were added;
  - the e2e has two extra checks;
  - the HUD has an avatars line and a plates line.
  - **The marker renderer is still created and registered; the avatars module drives it.**
- **`src/render/renderer.ts`** (4 lines; Stage 1 owns it, so keep the equivalent when replacing it):
  - the depth texture gets `TEXTURE_BINDING`;
  - `depthStoreOp` changes from `'discard'` to `'store'`;
  - a `depthTexture` getter is added.
  - **The occlusion test needs this:** the last frame's depth32float (reversed Z) world depth, readable after the
    frame.
- **`src/game/nameplates.ts`:** `Plate.occluded?` hides a plate; the header comment is updated.
- **No changes** to `src/character/*`, `src/render/skinned.ts`, `world/*`, `net/*` or the proxy.
- **Merged master** (933a8ce, the seed change; proxy rebuilt) before the final e2e.

## Gaps and next steps

- **All seeded players look the same:** the template RSI. Different looks would need different RSI rows in the
  throwaway DB, or a clothing change (hds `InventoryHandler` announces `RSIDescription` updates). Live RSI updates are
  handled (`set` is a no-op unless the RSI key changes) but weren't exercised, because no clothing change happened.
- **Combat and emote clips** aren't driven yet. The animation block in 03 updates (`e.action`, Stage 4) is parsed, but
  the mapping from action ids to clip names is Stage 6. `avatars.character(id).play(name)` is the hook.
- **Hidden avatars accumulate pose time.** Avatars beyond 15,000 units or hidden stop posing. When shown again, they
  advance by at most 1 s, so one-shot clips aren't fast-forwarded past their end.
- **Plate occlusion is per anchor point:** a plate whose anchor peeks over a wall stays visible. Nameplates of entities
  beyond `maxDistance` (6,000) are hidden anyway.
- **Animation is on the CPU:** 40–45 µs per pose. A busy hub (200+ players in view) would want poses in a worker or
  WASM, or shared poses for identical model, clip and phase. That's the next performance step if crowds grow.
- **Own avatar speed** is measured from your feet, including nav slides along walls. That's the right input for the
  animation, but it differs from the key-input speed.

No server change is needed, so there is no server proposal.

## Run it

```
MXO_PROXY_PORT=5197 MXO_PROXY_DB_LABEL=web7 MXO_MOBS=world MXO_AGGRO=0 dotnet run --project proxy --no-build -- --observer
MXO_VITE_PORT=5187 MXO_PROXY_PORT=5197 npm run dev
open play.html?e2e=relog                         # result in window.mxoPlay.state.e2e (avatars, relogAvatars)
open play.html?auto&char=WebScout&third          # second tab; V toggles third person
mxoPlay.avatarCheck()   mxoPlay.tick(120)   mxoPlay.perf(5000)   mxoPlay.avatars.info(view)
mxoPlay.setPlateOcclusion(false)                 # or ?plates=all
```
