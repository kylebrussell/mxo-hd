# Stage 7: input and platform

Keyboard, mouse, gamepad and touch all go through one action layer. The bindings are the player's own, saved per
browser. Browsers that can't run the client get fallbacks, and a title card stands in for the Bink videos.

## Files

```
src/input/actions.ts      the named actions (labels and ids from the original), the presets, gamepad defaults
src/input/bindings.ts     binding names and display names, BindingStore (localStorage mxo.input.v1), input settings
src/input/manager.ts      InputManager: keys (capture phase), mouse, gamepad poll, touch/analog sources, menu sink
src/input/gamepad.ts      Gamepad API mapping, kept pure: dead zones, response curve, edges, trigger chords
src/input/gamepad-shim.ts VirtualGamepad: a scripted navigator.getGamepads() for tests and ?e2e=pad
src/input/hud-actions.ts  the HUD's keys through the action layer, with no change to src/ui
src/input/focus-ring.ts   gamepad menu navigation over the HUD (ability bar, target list, chat)
src/input/touch.ts        virtual stick, look zone and action buttons
src/input/panel.ts        the key-binding window (floating, or embedded in a settings window)
src/input/e2e.ts          ?e2e=pad: a session played on the gamepad
src/platform/fallback.ts  WebGPU check and the message shown when it fails
src/platform/filelist-fs.ts  the install from <input webkitdirectory> (no showDirectoryPicker)
src/platform/device.ts    first-run defaults on phones and tablets
src/platform/splash.ts    the title card in place of the Bink splash videos
tools/probe-keys.ts       read-only: the original's key-binding strings and layouts from the install
```

## The original client's bindings: what the install tells us

`tools/probe-keys.ts` reads the following from the install:

- **The strings:** the `ID_CONFIG_KEYS_*`, `ID_KEY_*` and `ID_MCI_HOTKEY_*` strings of `stringtable_client`. Their ids
  come from mxo-research's id map.
- **The key-binding window:** the `Options_KeyBinding*.uia` layouts.
- **Pages:** Movement/Actions, Targeting/Hot Bar, Chat/Community, UI Hotkeys and Camera. Each action has a Primary and a
  Secondary column.
- **Action numbers:** each widget is named `KeyBindOptions_KeysPage_Action_<n>`. For example, 10 is Walk Forward, 11 Run
  Forward, 12 Walk Back, 13/14 Turn Left/Right, 16/17 Strafe Left/Right, 20 Jump, 21 Use, 25–30 the nearest/next/previous
  enemy and ally, 60–69 hot bar slots 1–10, 70–79 bars 1–10, 93 Clear Target, 102 Toggle Chat, 228 Interlock and 229
  Free Attack. `ActionDef.orig` holds these numbers.
- **Control presets:** `Options_Game.uia` offers Default, FPS and "All Chat" (MMP). The key-binding window has Default,
  MMP and FPS scheme buttons.
- **Prompts:** the conflict prompt and the reset prompt are the original's (`ID_CONFIG_KEYS_CONFIRM_BIND` and
  `_CONFIRM_DEFAULT`), so the panel uses the same wording.
- **Mouse options:** Invert Mouse Y Axis and Mouse Speed.
- **Key names:** `Mouse1` is the left button, then `SHIFT`, `PgUp` and so on. The panel shows keys under these names.
- **Saved bindings:** the client writes `Profiles\<name>\keymap.cfg`. No install here has one, and the defaults are
  compiled into `client.dll`. A search of the binary for an (action, DirectInput key) table, a key-indexed action array,
  or `push` sequences pairing the slot actions with the digit keys found nothing. So the default key per action **is not
  read from the install**.
- **Default movement from observed behaviour:** the native QA tool that drives the retail client
  (`mxo-hd/tools/RealClient/Invoke-RealClient.ps1`, read-only) says "W/S = forward/back, A/D = turn, Q/E = strafe,
  Space = jump". It also opens chat with Enter, targets with Tab, and uses an object by double-clicking it. **High**
  confidence for these. The digits 1–0 for the hot bar match the slot pages.

### Presets

| | FPS (initial) | MxO Default |
|---|---|---|
| Move | W/S forward/back, A/D strafe | W/S forward/back, **A/D turn, Q/E strafe** |
| Turn | ←/→ | A/D, ←/→ |
| Use | E | **double-click** (Mouse1), F |
| Withdraw | Q | Z |
| Fly | F | F8 |

The camera starts in third person when an avatar is available. Press V or tap View to switch perspectives.
The follow camera moves in near walls. Use `?first` to start in first person.

Both presets share Shift run, Space/C up/down while flying, V camera, Tab and Shift+Tab next/previous target, Esc clear
target, 1–0 slots, Enter chat, G Interlock, R Free Attack, T tactic, X stand down, K/I/P/J/M/U/O windows, F9 key
bindings and F10 graphics.

**FPS** is exactly the web client's layout before Stage 7, with the arrow keys added as secondaries. The game keeps a
mouse look with the pointer captured, like the original's FPS preset. **This is the initial preset**, for two reasons:
nothing changes for anyone, and the e2e scripts and the other agents' work assume these keys.

**MxO Default** is the original Default movement. It is one click away in the key-binding window. Whether it should be
the initial preset is a decision for the user: a one-line change of `BindingStore.preset`.

## The action layer

- **Actions**, in `actions.ts`: movement (forward, back, strafe, turn, run, fly), Use, select, the targets, slots 1–10,
  the combat actions, chat, the windows and the camera. Each action is either 'hold' or 'press'. Some are bound to a
  context: fly up and fly down apply only in fly mode, so Space can also be bound to something else.
- **Bindings:** a key binding is a `KeyboardEvent.code` with optional modifiers (`Shift+Tab`). Mouse bindings are
  `Mouse0`..`4`, `DblMouse0` and `WheelUp`/`WheelDown`. Gamepad bindings are `Pad:A` … `Pad:Home` or a trigger chord
  such as `Pad:RT+A`. Every action has a primary, a secondary and a gamepad binding.
- **Resolution:** the most specific binding wins (`Shift+Tab` before `Tab`). An action bound to the current mode wins
  in that mode. A key that went down is released to the actions it started, even if the mode changed in between.
- **Modules register actions; they don't read keys.**
  - `play.ts` registers: fly, camera, Use, the graphics and key-binding windows, and menu navigation. It reads
    `input.move()` and `input.takeLook(dt)` once a frame.
  - Combat registers through the new `input` option of `mountCombat`: Interlock, Free Attack, Next Tactic, Withdraw,
    Stand Down, and Select (click to target). With no cursor (gamepad, touch, pointer lock), Select picks at the
    centre of the screen.
- **The HUD's keys:**
  - `src/ui` listens on `window` itself for Enter, Tab, the digits and K/I/P/J/M/U/O.
  - The manager **claims** those keys: it stops them in the capture phase. The actions bound to them then **replay** the
    HUD's own key as a marked synthetic event, which the manager ignores.
  - So the HUD behaves exactly as before, under whatever binding the player chose, and nothing in `src/ui` changed.
  - Escape is not claimed, because it closes things too. Clear Target clears through `hud.send.target(null)`.
  - Previous Target uses `hud.core.nearby()`.
- **What never reaches the game:** typing (in an input, select, textarea or contenteditable) and anything inside a
  panel marked `data-mxo-keys="ui"`.
- **Small behaviour changes:**
  - Holding F or V no longer toggles fly or the camera on key repeat.
  - Shift+Tab is now Previous Target. Before, it did the same as Tab.
  - The mouse-look delta is applied once a frame instead of once per event. The sum is the same.
- **Pointer lock:** a click on the canvas captures the pointer, as before. It belongs to the manager
  (`pointerLock: true`), not to an action, and touch input never captures it.

## The key-binding window

- **Opening it:** press **F9** (action `ui.keybindings`). The HUD's options window (O) also gets an
  **"Advanced Key Bindings"** button, the label of the original's `Game_Button_KeyBindings`.
- **How that button gets there:** `play.ts` adds it to `.uia-options` from outside, with a MutationObserver, so the UI
  agent's files are untouched.
- **Proposal for the UI agent:** a `hud.addOptionsSection(title, el)` hook. Then `new InputPanel(input, { embedded:
  true, parent })` can sit in the options window, the same way the graphics `SettingsPanel` does.
- **What the window has:**
  - preset buttons;
  - a tab for each page;
  - Primary, Secondary and Gamepad columns. Click a cell, then press the key, mouse button, wheel or pad button.
    Escape cancels. Right-click clears.
  - The conflict prompt: "The control "G" is already bound to Interlock, would you like to release this binding?"
  - "Default", which resets a page, and "Reset all".
  - a Mouse/Gamepad/Touch page: mouse speed, invert Y, keyboard turn speed, stick dead zone, look sensitivity and
    curve, pad invert Y, trigger press point, run tilt, touch on/off/auto, and a live readout of the pad.
- **What's saved:** only the differences from the preset (`{v:1, preset, keys, pad, settings}`), so actions added
  later get their defaults.

## Gamepad

**Standard mapping:**

| Input | Action |
|---|---|
| Left stick | Move. Past a 90% tilt it runs; a partial tilt walks slower. |
| Right stick | Camera (radians per second × the response curve) |
| A | Use |
| B | Clear target |
| X | Interlock |
| Y | Free Attack |
| LB / RB | Previous / next target |
| L3 | Run |
| D-pad up / down / left / right | Tactic / stand down / withdraw / camera mode |
| Back | Menu navigation |
| Start | Options |

**The ability bar is on trigger chords:**
- RT + A/B/X/Y gives slots 1–4.
- LT + A/B/X/Y gives slots 5–8.
- RT + LB/RB gives slots 9–10.
- A trigger counts only past its press point (35% by default), read from its analog value.

**Menu navigation:** Back opens a focus ring over the ability bar, the target window's nearby list and the chat
input, on either HUD view (`.uia` `data-name`s or the CSS classes).
- The d-pad or the left stick moves the ring spatially, repeating while held.
- **A** clicks the item. On the chat input, it focuses the input, or sends the line if one is typed.
- **B** or **Back** closes the ring.

**Dead zones:** a radial dead zone, rescaled so movement starts smoothly at its edge. All the gamepad settings are in
the key-binding window.

**No physical controller was available** on this machine. Everything was driven through the **scripted Gamepad API
shim** (`VirtualGamepad`):
- the unit tests read its snapshots;
- `?gamepad=shim` installs it as `navigator.getGamepads()` (`mxoPlay.pad`);
- the `?e2e=pad` run uses it.

From `getGamepads()` on, the code path is the one a real pad takes.

### `?e2e=pad`

Every game action in this run is a pad input. The script only reads state, and sets the scene the way the fight e2e
does: `?weaken`, and loading abilities through the HUD. The steps:

1. **Walk:** the left stick walks to an NPC while the right stick steers.
2. **Target:** RB cycles targets until the NPC is targeted.
3. **Fight:** X engages, d-pad up changes the tactic, and the trigger chord of the ability's bar slot fires it through
   the HUD. The fight goes to the NPC's death, or d-pad left withdraws.
4. **Menu:** Back opens the ring, A on an ability bar cell uses it, and the d-pad reaches the chat input, where A sends
   `?sector`. The server's answer is the check. B closes the ring.
5. **Door:** the run walks the nav route into the nearest climbing interior with the sticks. Where a door blocks the
   way, A uses it, and the server's door view must say open.

`pass` also requires that no keyboard or mouse input happened. `input.stats` counts presses by source.

## Touch and mobile

**Controls** (`TouchControls`):
- **When they show:** on touch screens (`pointer: coarse`), with `?touch=1`, or with Touch = On in the settings.
- **Move:** a floating stick on the left 45% of the screen. Past 92% it runs.
- **Look:** drag on the right.
- **Buttons:** a grid at the bottom right with Use, Target, Engage, Fire, Tactic, Withdraw, View, Chat and Menu. They
  fire the same actions as keys do.
- **Layering:** the stick and look zones are first in the page and under the HUD. The HUD's layer takes pointer events
  only on its widgets, so ability cells, the target list and chat stay tappable. The buttons sit over the HUD.
- **Debug panels:** on touch screens the debug panel is made compact and the debug HUD text is hidden.

**First run on a phone or tablet** (`applyMobileDefaults`):
- It applies only while no graphics settings are saved, and not when there is a `?preset=`.
- It sets the **Classic** preset.
- It sets the HUD scale to the 800×600 layouts fitted to the screen: min(1, w/800, h/600), at least 0.5.

## Fallbacks

- **No WebGPU:** `checkWebGPU()` runs before anything else. When it fails, a full-page message says what's missing and
  what to use instead:
  - no `navigator.gpu`, with a separate note for a non-secure context;
  - no adapter;
  - an error.

  The message has hints for Firefox, Safari and Chromium, and a link to the support table. The install is never
  touched. It applies on `play.html`, `index.html` and `chars.html`. `?webgpu=0` simulates it.
- **No BC textures:** `?bc=0` makes the renderer skip `texture-compression-bc` (a new `bc` option in
  `RendererOptions`). Then everything decodes BC1–3 to RGBA8 in WASM:
  - the world workers (`decodeTexture(…, supportsBC=false, wasm)`);
  - avatars, world objects, combat FX.
- **No directory picker:** `pickInstallFolder()` uses `showDirectoryPicker` where it exists, and otherwise a hidden
  `<input webkitdirectory>`.
  - **`FileListFS`** finds the install root by its `rezmap.ltb`, so choosing the folder above MxO works too. It reads
    byte ranges with `File.slice()`.
  - **Workers** get `[path, File]` pairs, a new `InstallSource` kind `files`. File objects clone to workers, but their
    `webkitRelativePath` doesn't.
  - **Where:** `play.html`, `index.html` and `chars.html`. `?picker=input` forces the fallback in Chromium.

## Bink video

**Where the videos are used.** `client.dll`'s config holds `EnableSplash`, `Splash0..4` and `SplashDelay0..4`. At
startup the client plays, in order, `resource/Bink/wbie.bik`, `sega.bik`, `Bumper_800_600.bik`, `SOESplash.bik` and
`ati.bik`. These are publisher and vendor logo reels: 800×600 Bink 1 (`BIKi`), 61–312 frames at 12–30 fps. The `.bik`
string is also in Massive's in-game advertising settings (`MassiveLocalBink*`), but that ad network is gone, and no
`.bik` other than the five splash files exists in the install.

Other video formats in the install aren't Bink, and none of them is decodable by a browser either:
- **Cinematics** are in-engine: a `.cnb` script plus a world `.metr` per cinematic. Each has a **600×414 JPEG still**,
  `resource/cinematics/cin<N>_<M>.jpg`, 34 in all.
- **The vignettes** in `resource/html/Vignettes` are Flash: Sorenson H.263 FLV, codec id 2, played by `monitor.swf`.

The hosted sign-in page offers all five reels through **Watch intro**. Run
`bash tools/build-web-intro.sh /path/to/resource/Bink /path/to/web-root/media/startup.mp4` with FFmpeg installed
and the output directory present. The video keeps the original sequence and audio. The sign-in page requests it
when the player opens the video and pauses it when they close it or proceed to character selection.

Local-install sessions use the skippable title card in `showSplash()`.
- Any key, click, tap or gamepad button skips it, and it ends on its own after 6 s.
- Behind the title it shows one of the client's own **cinematic stills**, read from the player's install at runtime
  once the install opens. The browser decodes these JPEGs natively.
- It is off during scripted runs (`?e2e`, `?auto`, `?walk`) and with `?splash=0`. It can be turned off for good per
  browser with `setSplashEnabled(false)`, the counterpart of `EnableSplash = 0`.
- Nothing from the install is bundled.

## Evidence

Screenshots are in the notes folder, under `input-evidence/`.

| File | What |
|---|---|
| `01-no-webgpu-message.jpg` | `?webgpu=0`: the message instead of a blank page |
| `02-splash-title-card-with-install-still.jpg` | The title card, with a cinematic still from the install behind it |
| `03-key-bindings-window.jpg` | F9: the Movement/Actions page, the FPS preset, Primary/Secondary/Gamepad columns |
| `04-key-binding-conflict-prompt.jpg` | Binding G to Use: the original's release prompt |

The rebinding was also checked by reloading: `use` was still `['KeyG', null]` and `combat.engage` still `[null, null]`.
The test was then reset to the defaults.

| `05-touch-controls-mobile-walk.jpg` | The 375×812 mobile viewport, `?walk=slums`: touch stick zones, the action buttons, the compact debug panel |
| `06-mobile-in-world-hud-scale-0.5-touch.jpg` | Phone in the world: first-run Classic preset, `.uia` HUD at scale 0.5, touch buttons above the toolbar |
| `07-bc0-wasm-decode-world.jpg` | `?bc=0`: "BC textures decoded in WASM", the world drawn from decoded textures |
| `08-e2e-pad-pass-bc0.jpg` | The end of the clean `?e2e=pad&bc=0` run (pass): the HUD after the pad session |

Live runs were on a disposable server (label `web3`, `MXO_MOBS=world MXO_AGGRO=0`), in the browser pane's hidden tab.

**Clean run, `?e2e=pad&gamepad=shim&char=WebScout&indoor=0&bc=0` on a fresh database: `pass: true`.**
- **Base checks:** nav pass, 27/27 avatars with characters (all textures decoded in WASM), relay 33/33, saved Δ 0.
- **Walk and target:** the sticks walked 432 units to E Pluribus Neo Crusader; RB took 4 presses.
- **Fight:** X engaged; RT+B cast Cheap Shot (198); the NPC died in 2 rounds; the damage matched the server's.
- **Menu:** the ring cast from `Button_Item1` and sent `?sector` from chat.
- **Door:** walked the nav route into sector 915 region 28 (58 waypoints); A opened door `0x39300003` in 69 ms.
- 10 pad presses, 0 keyboard and 0 mouse inputs.

**`?e2e=pad&gamepad=shim&char=WebScout&indoor=0`: every pad step passed.**

| Step | What happened |
|---|---|
| Walk | The sticks walked 544–1,525 units to an NPC |
| Target | 1–2 presses of RB |
| Engage | X; the fight started |
| Tactic | d-pad up |
| Ability | RT+B (bar slot 2, Cheap Shot) cast 198 through the HUD's own key |
| Fight | The NPC died in each run (Lupine Scrapper, Dick Berman); the damage shown matched the server's |
| Menu | Back opened the ring; A on `Button_Item1` cast; the d-pad reached the chat input; A sent `?sector`, which the server answered; B closed the ring |
| Door | Walked the nav route to sector 137's interior with the sticks; A used door `0x8900006`, which opened 118 ms later |

The run had 0 keyboard and 0 mouse inputs.

The first runs turned up four things the e2e script had to handle:
- **Taps between polls:** a fixed 120 ms tap can fall between two polls when a hidden tab throttles rAF. Taps now wait
  until the poll has seen the press.
- **The dead zone stalled steering:** the steering now inverts the dead zone and the response curve.
- **Turning on the spot isn't being blocked.**
- **Throttled frames made walking crawl:** a hidden tab can drop to about 1–2 fps, and the walk speed fell with it.
  During scripted runs, input steps are pumped every 30 ms; the real frame loop is unchanged.

**The base checks in the pad run:** the first run's base checks passed: nav, avatars, relay 32/32 and the save. In the
later runs the test character had wandered (its saved position, over 3,000 units from the spawn) out of the observer's
view, so the base relay check saw 0 updates. That is test hygiene, not input. The fresh-DB rerun above passes.

**`?e2e=relog`:**
- Nav 3/3 plus 8/8 samples, avatars pass, relay 33/33, saved position Δ 0.
- The relog distance was 0, the observer deleted our view after 30.5 s, and the relog avatars passed.
- The indoor check stopped one leg about 20 units short, at `18619,495,3947` against the waypoint `18629,3930`. This is
  the known open item in `PROGRESS.md`.
- **The same failure happens on master's code:** the run was repeated with master's `play.ts` and `mount.ts` swapped
  into this worktree, then restored. That run stopped the same leg at the same coordinates, so it is not from Stage 7.

**`?e2e=fight`:**
- **Fight checks:** pass. Melee against Gray Kunoichi, 7 rounds, the NPC died. The gunfight fired 3 shots. Clips,
  damage match and melee were all OK.
- **Base checks:** relay 49/49.
- **Overall `pass` is false**, only because of the same indoor leg.

**Keyboard through the action layer** (`?walk=slums`, synthetic KeyboardEvents):
- W walked;
- Shift+D ran sideways at about 3× the distance;
- F toggled fly on and off.

**Touch** (375×812 mobile viewport):
- **First-run defaults:** the Classic preset and HUD scale 0.5 were applied ("mobile device: first-run defaults
  classic preset, HUD scale 0.5").
- **Touches:** touch PointerEvents on the left zone walked (26 units at partial tilt in 1.2 s) and ran at full tilt
  (160 units in 1.2 s). The right zone turned the camera 0.29 rad. The View button toggled third person.
- **The HUD stays tappable:** `elementFromPoint` hits the HUD's widget, not the stick zone, at the ability cell, the
  chat input and the nearby row. The bare view hits the stick zone.

**Fallbacks:**
- **No WebGPU:** `?webgpu=0` shows the message (screenshot 01).
- **No BC textures:** `?bc=0` logs "BC textures decoded in WASM", and the world draws with no errors.
- **The webkitdirectory path on the real install:** `tools/probe-filelist.ts` lists the install as the input would,
  2,670 files, choosing the folder above `MxO`. `FileListFS` found the root, and `AssetStore` opened 119,359 records.
  The probe read 72 MB and parsed 20 `.txa` files. The worker form (path and file pairs) round-trips.
- **Not tested:** the native folder dialog of `<input webkitdirectory>` (Chromium has the directory picker; `?picker=input`
  forces the fallback).

`npm test`: 311 tests, 27 of them new in `tests/input.test.ts`. `npx tsc --noEmit` and `npm run build` are green.

## Gaps

- **The indoor leg 20 units short** in `?e2e` and `?e2e=relog` is pre-existing (above). It belongs to the
  world-objects/nav owners.
- **The stray tab:** a tab on another agent's port (5181) connected to this agent's proxy (5193) and tried to select
  WebRunner. That stray connection is why the pad runs used WebScout.

- **No physical gamepad was tested.** Everything gamepad was tested through the shim. Button indices follow the W3C
  standard mapping; pads without `mapping: 'standard'` may need a per-pad remap. Gamepad presses alone don't count as a
  user gesture for WebAudio, so a session played only on a pad may stay silent until a key, click or tap.
- **Original actions with no web counterpart are not offered yet:** Jump, Hyper Jump, Mouse Walk/Run, Run Lock,
  bars 1–10, chat scrolling and channels, screenshots, camera zoom/pitch keys, and nearest ally/enemy.
- **The original's own default key for many UI hotkeys is unknown**, because it is compiled into `client.dll`. The
  K/I/P/J/M/U/O keys are the UI agent's choices.
- **iOS Safari:** WebGPU is in Safari 26; not tested here.
- **The vignettes (FLV) and in-engine cinematics (`.cnb`)** are not played. Their stills are only used on the title card.

## Decision: default key layout (2026-11-25)

The user chose to keep "FPS (web default)" (WASD with strafe) as the default for new players. "MxO Default" (the
original scheme: A/D turn, Q/E strafe, double-click to use) stays one click away in the key-binding window (F9).
