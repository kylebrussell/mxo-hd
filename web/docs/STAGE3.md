# Stage 3: characters

**Result: skinned, textured, animated characters from the user's install.**

Player looks are built from RSI values and NPCs from their `.moa`. Each character plays idle, walk or run from a movement speed, plus any named clip.

This stage covers:
- all six character formats, decoded with full coverage;
- GPU skinning in WGSL;
- clip sampling with cross-fades and retargeting;
- player assembly from the RSI library;
- a viewer at `chars.html`.

## What works

| Piece | State |
|---|---|
| Parsers (`src/formats/{ska,mga,moa,ana,animtbl,rsil}.ts`) | Every file in the install parses to the byte (table below) |
| NPC assembly (`CharacterLibrary.loadMoa`) | 3,447 of 3,447 character `.moa` files assemble. 2,768 humanoids resolve idle, walk and run |
| Player assembly (`CharacterLibrary.loadRsi`) | Every RSI item on every body (1,317 looks) assembles with no missing pieces. A look can be given as values or as the raw 13-byte `RSIDescription` |
| Animation (`src/character/animation.ts`) | Linear interpolation for translations and slerp for rotations, retargeting to each body's proportions, root motion removed for in-place locomotion, cross-fades, one-shot clips that return to locomotion |
| Rendering (`src/render/skinned.ts`) | Storage-buffer bone palettes, 4 influences per vertex, BC textures uploaded as-is (WASM fallback), colour-mod and decal materials, alpha-blended hair, back-face culling (meshes are D3D clockwise) |
| Viewer (`chars.html`) | Presets, `.moa` rid, RSI hex, RSI field editor, line-up, clip list with filter, speed slider, orbit camera, HUD (bones, pieces, triangles, clip timings, active layers) |

### Parser coverage

Measured with `npx vite-node tools/probe-chars.ts`, which reads the install and writes nothing:

| Type | Files | Parsed | Notes |
|---|---|---|---|
| `.ska` | 318 | 318 | |
| `.mga` | 2,989 | 2,989 | 7,893 LODs. Every vertex's weights sum to 1. Normals are unit length except in 84 LODs |
| `.moa` | 4,281 | 4,281 | |
| `.ana` | 8,400 | 8,400 | 135 MB parsed in 1.4 s in Node. 5,947 clips carry events. Every rotation key is a unit quaternion |
| `.tbl` | 22 | 22 | |
| `library.rsia` | 1 | 1 | 11 categories, 1,314 component records, 4,927 variants, 12,039 colour options |

`probe-chars.ts tbl assemble` adds the assembly pass. The only notes it reports are 648 meshes whose rids are absent from the install's `rezmap.ltb`, which is a gap in the data rather than a parse failure.

### Evidence

Screenshots are in `side-session-notes/.../stage3-evidence/`. They show game textures, so they are not in the repo.

| File | Shows |
|---|---|
| `01-lineup-idle-walk-run.jpg` | Two RSI players and three NPCs side by side (Lady in Red, Morpheus, Agent Pace), at idle, walk and run |
| `03-player-female-rsi-walk.jpg` | Female RSI player walking: head child skeleton, colour-modulated hair, boots |
| `04-player-male-rsi-run.jpg` | Male RSI player running |
| `05-npc-niobe-emote-wave-hud.jpg` | Niobe playing `stand_emote_wave` by name, with the HUD |
| `06-npc-robot-combat-clip.jpg` | Zero-One robot playing `AD_A_SR_ADLbBreathThrow_F50` (an interlock clip) |
| `07-rsi-bodies-big-male-muscular-male-big-female.jpg`, `08-rsi-gloves-hats-coats-run-walk.jpg` | Body types, coats, gloves and hats |
| `09-crowd-103-characters-before-hand-fix.jpg` | 103 animated characters. Taken before a hand-placement fix, so some big-male hands are mis-skinned in it |

**Performance** (Chromium, the same Ampere GPU as Stage 0), measured with `chars.tick`:
- 103 animated characters (1,235 draws, 241k triangles) take **3.6 ms per frame** end to end, including CPU animation sampling and encoding.
- GPU memory for the three models is 7 MiB.
- Building a player look takes about 200 ms the first time: it loads the 4.5 MB `library.rsia` and the animation table once, then 50–80 ms per further model.

## Integration API (for the coordinator / `play.ts`)

```ts
import { CharacterLibrary } from './character/library';
import { CharacterRenderer } from './render/skinned';
import { decodeRsi } from './formats/rsil';

const lib = new CharacterLibrary(store);                       // AssetStore from the world loader
const characters = new CharacterRenderer(device, format, {     // same device and canvas format as the world renderer
  depthFormat: 'depth32float', depthCompare: 'greater',        // the world's reversed-Z defaults
  decodeBC: wasm && ((f, d, w, h) => wasm.decodeBC(f, d, w, h)),  // only used when the device lacks BC
});

// From a creation (proxy {t:"creation", attrs}): players carry RSIDescription (hds AttributeClass3827: 15 bytes, the
// RSI bits fill the first 13); NPCs carry their .moa rid as a 4-byte RSI (attribute name to confirm in Stage 4).
const rsi = hexToBytes(attrs.RSIDescription ?? attrs.RSI);
const model = rsi.length === 4 ? await lib.loadMoa(new DataView(rsi.buffer).getUint32(0, true)) : await lib.loadRsi(rsi);
const c = characters.add(model, { position: [x, y, z], yaw: yawByte * Math.PI * 2 / 256 });

// every frame
c.setTransform({ position, yaw });          // server position (ground) and heading
c.setSpeed(unitsPerSecond);                 // < 20 idle, >= 20 walk, >= 380 run; cycle rate scales with speed
characters.update(dt);                       // advance animations, upload palettes
characters.draw(pass, viewProj, cameraPos);  // inside the world's render pass, after the opaque world draws

// combat / emotes (Stage 6)
await c.play('AD_A_SR_ADLbBreathThrow_F50');            // one-shot, then back to locomotion; resolves false if unknown
await c.play('Stand_Emote_Wave', { loop: true, fade: 0.3 }); c.stopClip();
model.clips;                                             // every clip name the model resolves
c.player.current?.events;                                // footsteps, sounds and FX markers with times
```

**Conventions:**
- Units are about 1 cm, Y is up, and space is left-handed: the same world space as the static world.
- A model's origin is at hip height. `Character.standOnGround` (on by default) raises it by `model.groundOffset`, about 95, so that the feet rest on `position`. Turn it off if the server position turns out to be the hip, not the ground.
- Yaw 0 faces +Z, and positive yaw turns towards +X, matching the Stage 2 yaw byte.
- Draw characters after the opaque world, in the same pass. They need no extra attachments.

**Shared-file edits:**
- `vite.config.ts`: `chars.html` added to the build inputs.
- `docs/FORMATS.md`: the characters row moved out of "Not decoded" into a short section.
- Nothing in `renderer.ts`, `play.ts`, `world/*`, `net/*` or `proxy/*` was touched.

## Formats

All values are little-endian.

The character files use a shared object serialisation, not the chunk tree:
- **Object header:** `u32 12, u16 version, u16 flags`, 8 zero bytes.
- **Fields:** tightly packed, with `str8` (u8 length) names.

The "`$`-tagged values" noted in Stage 0 are rids, which often end in the byte `0x24`.

**Matrices** are 16 floats, row-major for row vectors, with the translation in elements 12–14. Read as column-major they are the column-vector matrix directly, so they are used unchanged.

### `.ska` (version 13, flags 0x2000)

```
u8 0, str8 name, u32 ?, u16 boneCount
bone: str8 name, u16 index, u16 parent (0xffff root), mat4 bindGlobal, mat4 inverseBind,
      u32 n, n x (u32 skeleton rid, mat4 offset), u16 childCount, u16 children[]
```

**Retarget entries:**
- Body skeletons carry one entry per bone, all pointing at `pre_production/skeleton.ska` (0x240000dd). That is the skeleton 6,389 of the 8,400 clips were authored on.
- The offset is an identity rotation plus `local translation(body) - local translation(pre_production)`. Verified on `translation`: small_female 9.177 = 4.313 + 4.864.

**Bones:** human bodies have 22 bones (`null`, `translation`, `Torso`, `Upper_Torso`, `Neck`, `Head`, arms 6–13, legs 14–21). The model origin is at the hips and the feet are at about y = −85.

### `.mga` (version 17, flags 0x4000)

```
u8 lodCount, then per LOD: u8 kind, u8, f32 distance
  kind 0xff: empty slot (no more bytes for it); the list may also end at EOF
  else u32 size, then: u32 nv, u32 nt, u32 a, u32 b, [kind 5: u8 palette], u32 format (0x13/0x33/0x73 = 1/2/3 uv sets),
       12 zero bytes,
       kind 4: u32 bone                          rigid: whole piece follows one bone
       kind 5: u8 palette; if 1: u32 0, u32 max, u32 count, count x u32 bone
       vertex: f32 pos[3], (w-1) x f32 weight, [palette: u8 bone[4]], f32 normal[3], uvSets x f32 uv[2]
               w = b with a palette, a without
       nt x u16[3]
       kind 5 without palette: u32 groups, 12-byte groups: u16 first, u16 count, u8 bone[4] (0xff unused), u32 index end
```

The last weight is `1 - sum`. Coverage counts:
- 3,570 rigid LODs and 4,323 skinned ones;
- 968 skinned LODs carry a palette and the others use vertex groups.

### `.moa` (version 18, flags 0x1000)

```
str8 name, u8 n, n x u32 animation group, u32 skeleton, u32 animation table, i32 parent bone,
f32 pos[3], f32 quat[4], f32[6] (zero), u8 parts, part*, u8 children, node*      (children are full nodes)
part: u32 mesh, u32 material library, char[4] material, u8 n x (char[4] slot, u32 texture),
      u32 n x (char[4] key, u8 type, f32[4])
```

- **Material library:** the part's library is `main_character_library.mla` or the RSI library's own `0xa0000221`.
- **Texture slots:** BASE, SPEC, BUMP, CMAP (the colour-mod mask), DECL and DCL2 (decals).
- **Parameters:** CMC1/CMC2 (colour-mod colours), DIFU, DCOL.
- **Children:** the children are hands (`LHand@9`, `RHand@13`) and heads (`Head@5`), each with its own skeleton. Their offsets are zero in every model.

### `.ana` (version 14, flags 1)

```
u8 flags (bit 0 events), u16 duration ms, u32 skeleton,
[u8 n, n x (u16 time ms, u16 len, char[len] text)], u16 tracks,
track: u16 bone, str8 name, f32 weight, u16 posKeys, u16 rotKeys, u16 keys,
       keys x (u8 flags, u16 time ms, [flags&1: f32 pos[3]], [flags&2: f32 quat x,y,z,w])
```

- **Key contents:** keys hold **local** (parent-space) transforms. Bind-pose locals extracted from the `.ska` match the clips' constant keys exactly (for example Neck: t = (−22.5, 0, 0), q = (0, 0, −0.220, 0.975)).
- **Root motion:** walk and run cycles move the root (`null`) forward, about 2 m per walk cycle. The player removes that motion linearly and reports it as `clip.rootMotion` and `clip.naturalSpeed`: walk is about 180 units/s and run about 600.
- **Unmapped flags:** key flag bits 4 and 8, and header flag bit 1, carry no data. Their meaning is not established.

### Animation table `.tbl` (`resource/Characters/animations.tbl`, 0x2400002d)

```
u16 4, u16 ?, u32 n, n x (str8 name, u16 id), u32 default group, u16 groupCount (+1 in every file),
groups: str8 folder, u32 group rid, u16 n, n x (u16 id, u32 .ana rid)
```

The table holds 5,442 clip names and 19 groups. The first group is "shared"; the others include `shared-female`, the body folders and NPC folders such as Zombie and LowWerewolves.

A model names its groups in its `.moa`, and lookups fall back to "shared". The female bodies, for example, list `shared-female` (0x240005c9).

### RSI library `resource/characters/RSI/library.rsia` (0x3a00020e)

A chunk file (`RSIL` header with the 0xdabeef02 magic). The full layout is in the doc comment of `src/formats/rsil.ts`.

**Bodies:** `ALOC/BODS` lists the bodies with an embedded `.moa` node each, giving the skeleton and animation groups:
- small_male (0x6a), big_male (0x65), muscular_male (0x67);
- big_female (0x64), muscular_female (0x66), small_female (0x69).

**Items:** `ALOC/CLTH/{MALE,FMAL}` holds the item lists per category; the position in a list is the RSI value. It also holds `BCNT`, the bit widths:
- male: `6,5,6,6,5,6,5,5,5,0,4,6,5,5,4,4,5,5,0,5,3`
- female: `6,5,6,5,5,5,6,5,5,4,4,6,5,5,4,4,5,5,0,5,3`

These widths agree exactly with hds `PacketsUtils.getRSIBytes`:
- hds writes a constant `0` bit before its 5-bit shirt, which is the client's 6-bit shirt;
- it writes `00` before its 3-bit tattoo, which is a 5-bit field.

`decodeRsi` reads the 13 bytes MSB-first: sex (1 bit), body (2 bits), then the 21 fields.

**Components:** `CATS` holds 11 categories:
- HAT, HEAD, SHIRT, COAT, PANTS, SHOES, HANDS, GLASSES, HAIR, LEGGINGS, FACIAL_HAIR.

Each component has, per body:
- **Variants**, each with a condition such as `COAT= coat_open_1 OR  COAT= coat_open_2` that names other categories' tags. Assembly picks the first matching conditional variant, otherwise the default.
- **Parts**, which use the `.moa` part record followed by `u32 flags, u16`:
  - flag 2: the part takes the category's colour option;
  - flag 4: the part is skin.
- **Colour options (`COPT`)**, indexed by the colour field: shirtcolor for SHIRT, haircolor for HAIR, and so on. Each holds a material override.

**Head and hand skeletons:** the RSI body records have no children. Head and hand pieces are authored in the space of their child skeleton.
- **Source:** the NPC models with the same body skeleton always attach the same three children: 302 small_female models carry `Head@5 -> Female_Head`, `LHand@9 -> SFLhand` and `RHand@13 -> SFRhand`. That table is `BODY_CHILDREN` in `library.ts`.
- **Placement:** HEAD-category skinned pieces go on the head skeleton. Hand-space pieces go on the left or right hand skeleton, by finger direction (+z for left).

## Gaps and next steps

- **Materials are approximated.** Render styles (`.rsa`) are still not decoded.
  - What is in place: the material token is classified by its render-style name (colour-mod, decal, alpha-blend, two-sided, fullbright), and a single sun plus ambient light is used.
  - Not done: specular/env maps (SPEC, `rs_env*`), bump maps, and the second colour (CMC2).
- **Skin tone and tattoo** values are decoded but not applied. Neither has colour options in the library, so the mechanism is still unknown.
- **No facial or finger animation.** The head and hand child skeletons stay in their bind pose.
  - Their own tables (`character-FHead.tbl`, `character-FHandL.tbl`) parse with the same parser.
  - Driving them is the remaining work.
- **Some outfit combinations show gaps.** Variant selection is first-match. A few coat and dress combinations show small holes at the hips, so the client's precedence rules for conditions are not fully reproduced.
- **Other clips:**
  - Clips authored on a skeleton other than the body's or pre_production keep the target's bind translations for every bone except `translation`.
  - Non-locomotion clips also have their root motion removed by default. Stage 6 can pass `keepRootMotion` to `bindClip`, or apply `clip.rootMotion` to the entity.
- **LOD 0 only.** `.mga` holds up to 5 LODs with switch distances (1,500, 2,500, 6,000, 12,000 and 24,000), so selecting by distance is an easy follow-up.
- **Animation runs on the CPU.** Palettes are computed in JS, which is fine at 100 characters. Moving it to a worker or WASM is the scaling path.
- **No world integration.** Characters are not yet placed in `play.ts`. That is for the coordinator to wire, using the API above.
- **Hand placement:** the "hand-space" test is a heuristic, though all 1,317 RSI looks assemble. It accepts pieces within 30 units of the origin that are skinned to finger-bone indices. A wrong call is visible as spikes at the hips when animated, which is how it was found and fixed.

No server change is needed for this stage.

## Run it

```
npm run dev                                   # MXO_INSTALL in .env.local
http://127.0.0.1:5174/chars.html              # presets; ?lineup; ?moa=58000989; ?rsi=<26 hex chars>; ?clean hides panels
npx vite-node tools/probe-chars.ts            # parser coverage over the install
npx vite-node tools/probe-chars.ts tbl assemble   # plus NPC and RSI assembly coverage
```

In the page:
- `chars.play('stand_emote_wave')`, `chars.setSpeed(600)`, `chars.loadMoa(0x04000556)`.
- `chars.tick(dt, n)` steps frames when the tab is hidden.

`npm test` runs 20 synthetic-byte tests for this stage in `tests/chars.test.ts`, with fixture builders in `tests/charsynth.ts`. They cover:
- every parser and the RSI bit layout against the hds packing;
- conditions;
- rig and skinning math;
- retargeting, root-motion removal, cross-fades and locomotion;
- an end-to-end NPC and player assembly from a synthetic install.
