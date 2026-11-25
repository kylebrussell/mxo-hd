# .uia UI layouts and the client's own HUD

**Result: the `.uia` format is decoded, all 228 files of the 7.6005 install parse to the last byte, and the HUD in
`play.html` now uses the client's own layouts and UI art.** Every panel is still driven by live server traffic. The
Stage 5 CSS HUD stays as the fallback and behind `?hud=css`.

Coverage, from `npx vite-node tools/probe-uia.ts cover` and `… refs` (read-only; writes nothing):

| Measure | Result |
|---|---|
| Files decoded | **228 / 228**, with 0 trailing bytes and 0 missing children in every file. One file is header-only (20 B) |
| Design sizes | 179 at 800×600, 45 at 1024×768, 4 at 1280×1024 (all live in `layouts/800x600/`) |
| Widgets | 7,138: StaticImage 3,301, Button 1,541, StaticText 1,131, Window 373, FX 308, Slider 130, Option 114, List 71, Check 65, Progress 28, EditText 27, TreeList 27, DropDownList 22 |
| Image blocks | 15,127, plus 25,128 flip-book keys |
| Text string ids | **2,445 / 2,445** resolve in `stringtable_client` (help/tooltip ids: 196 / 196) |
| Text styles | 24,986 / 25,002 resolve in `colormap.xml`. The other 16 are stale numbers in unused slots |
| Image references | 11,919 / 12,036 decode. All 117 misses are one rid, `52000010`, which isn't in this install's rezmap |
| Distinct textures | 85, of which **84 decode**: 51 A8R8G8B8, 18 BC2, 10 BC3, 5 BC1. Source rects fit inside the texture except 3 tiled strips (scanlines, slider track), which wrap |

## The format (`src/formats/uia.ts`)

A `.uia` file is a flat, depth-first dump of fixed-layout C structs. The editor wrote its in-memory widgets out
directly, so you'll find:
- stale bytes after string terminators (e.g. `"0\0xt_Normal"`);
- 20 heap pointers inside every record.

**Header (0x14 bytes):**
- `u32` version, always 19
- `u32` design width
- `u32` design height
- 2 × `u32` that are unused and often stale

**Record:** `0x3ac + N × 0x5c` bytes, plus 12 bytes per animation key. Offsets are from the record start.

| Offset | Field | How it was established |
|---|---|---|
| 0x000 / 0x004 | Text alignment: h (1 left, 2 right, 3 centre) and v (5 top, 6 bottom, 7 middle) | Distribution over 1,131 StaticTexts (3/7 for centred buttons, 1/7 for title bars, 1/5 for multi-line text). Matches what the renders show |
| 0x00c–0x03c | Per-class parameters: slider range (0x24/0x2c), list sizes, text inset (0x14 = 0/2/4) | Histograms per class |
| 0x040 | `u32` 19 (record version) | Constant in all 7,138 records; used as a check |
| 0x04c | Small value (5–13). Probably a draw layer: the toolbar has 7, full-screen windows 13 | Correlation only (**low confidence**, not used) |
| 0x058 | 0x100 when the widget has text | |
| 0x05c–0x068 | `i32` x, y, w, h in design pixels, **absolute** (not relative to the parent) | Chat buttons sit on the chat bar; 2,781 children fit their parent as absolute vs 28 as relative. The 28 are tab pages the client moves in code |
| 0x06c | Text string id (stringtable_client). `0x01000003` (" ") means no text | All 2,445 resolve; for example 0x01000057 "Buddy List", 0x48000002 "Inventory" |
| 0x070 | Help/tooltip string id | 196 / 196 resolve |
| 0x078 | Font class: 1 tiny, 0 small, 2 medium, 3 large | Median text height per value (12/15/17/18 px). Matches the headers of `frankgoth_{tiny,small,medium,large}.ffa` (9/10/12/13 px, line 12/15/17/18) |
| 0x098 / 0x09c | FX rid / FX scale (`f32`) | CUIFX records |
| 0x0a0–0x0ac | 4 × ARGB state tints (always white) | |
| 0x0b0 | 8 × `char[64]` text styles: normal, disabled, highlighted, pressed, list header, hover, item, selected | They are colormap.xml colour names |
| 0x2b4 | Selection colour (ARGB, 0x6000ff40) | |
| 0x2c8 | `char[4]` action tag: `NoOp`, `Move` (title bar), `Resz`, `ChAT`, `ICls` … | The client's command ids |
| 0x2cc | `char[128]` widget name, which is what client.dll looks up ("CUILayout: Widget not found:") | |
| 0x34c | Class id: 0 Button, 1 Check, 2 DropDownList, 3 List, 4 Option, 5 Progress, 6 Slider, 7 StaticImage, 8 StaticText, 9 Window, 15 TreeList, 16 EditText, 18 FX | The editor's default names (`CUIButton-3`, `CUIStaticImage-2` …) across all files, cross-checked with the class names in client.dll (`CUIButton`, `CUITreeList`, `CUIEditText` …) |
| 0x354 | Child count; the children follow depth-first | Every file balances exactly |
| 0x358 | N, the number of image blocks | Base sizes are 0x3ac + 0x5c·N for every N seen |
| 0x35c | 20 stale heap pointers | Same pointer set in every record of a file, permuted |
| 0x3ac | N image blocks of 0x5c bytes, each followed by its keys | |

**Image block (0x5c bytes):**

| Offset | Field |
|---|---|
| +0x00 | State |
| +0x08 | Texture rid (resolves through rezmap like any rid) |
| +0x10 | Normal-map rid (the `_nmap` twin; not used) |
| +0x18 | `i32` source rect in texels |
| +0x28 | 4 × ARGB corner colours (tl, tr, br, bl), which tint/fade the texture or, with no texture, are a flat or gradient fill. The chat window's background is `81000000 → 00000000` left to right |
| +0x48 | Key count |
| +0x4c / +0x50 | Frame w/h |
| +0x58 | Flags (1) |
| after the block | `key count × (u32 sx, u32 sy, u32 ms)`: a flip-book over the same texture, e.g. 7 keys 79×56 on IconLnchr.txa, or 20 keys on gender.txa |

The last `u32` of every record (the flags of its last block, or the last key's duration) is what made the record
boundaries look shifted by 4 at first.

**States** (by class, from the art each state points at):

| Class | States |
|---|---|
| Button | 0 normal, 4 disabled, 6 highlighted, 8 pressed. Matches the four text-style slots |
| Check / Option | 19 normal, 4 disabled, 6 highlighted, 8 pressed/checked |
| Window | Nine-slice: 12 TL, 13 T, 14 TR, 7 L, 0 centre, 10 R, 1 BL, 3 B, 2 BR. On `Inventory_PaperDoll_Frame`, the 9 source rects tile a 3×3 region of `_v2_buttons.txa`: columns x = 108/190/191, rows y = 2/24/25 |
| Progress | 0 background, 9 fill |
| Slider | 0 track, 11 thumb |

**Text:**
- The styles name `colormap.xml` entries (`src/ui/install/colormap.ts`: `value=` or per-corner `tl/tr/br/bl`, with an optional `string_id`).
- Client strings carry inline markup: `{c:RRGGBB}…{/c}` (122 strings), `{b}` (12), `{i}` (4).
- They also carry printf parameters (`%s`, `%U`, …). Both are rendered (`richText`, `fillParams` in `src/ui/uia/render.ts`).

**Confidence:**
- **High** for the container, tree, rects, class ids, text ids, styles, image blocks and keys. Every byte is accounted for and every reference resolves.
- **Medium** for the alignment pair (+0/+4) and the font class (0x78): both are consistent with sizes and renders, but no client code was read.
- **Not identified:** 0x04c (layer?), the per-class parameter words beyond the slider range, and the screen anchoring (see below).

## UI art and fonts

- **Textures:**
  - `resource/interface/GUI/textures/*.txa` are packed in `interface_interlock_materials.pkb`. They're the existing `.txa` format, CPU-decoded by `src/ui/install/pixels.ts`.
  - The HUD's atlases are `_ingame_menus03` (player/target/close buttons), `_v2_buttons`/`_v2_buttons2` (frames, buttons), `_v3_toolbar`, `_v2_compass_ring`, `abl_frame*` and `_Circuitboard`.
  - `src/ui/uia/art.ts` decodes each texture once into a canvas and hands it to the DOM as a `blob:` URL (memory only).
  - RGB tints are pre-multiplied on a canvas; alpha fades use opacity or a CSS mask gradient.
- **Fonts:** `resource/fonts/**/*.ffa` are bitmap fonts: a header with the size and line height, a glyph table, and a `_000.txa` page.
  - Only the header sizes are used so far. Text is drawn with the system "Franklin Gothic Medium" (the client's face), falling back to Arial Narrow.
  - Decoding the `.ffa` glyph table into canvas text is the next step for pixel-exact text.

**Where the rids come from:**
- Packed `.uia` records in `rezmap.ltb` don't carry paths. `rezmap.lta` (the text twin, 10 MB) does, and the probe uses it.
- The HUD uses fixed rids for its 16 layouts (`HUD_LAYOUTS` in `src/ui/uia/hud.ts`), as Stage 5 does for `stringtable_client`.
- Each layout is checked by its expected root widget name when it loads.

## The HUD (`src/ui/uia/*`)

```
src/formats/uia.ts      parseUia(bytes) → {width, height, roots, widgets}; UIA_CLASS, UIA_FONT
src/ui/install/colormap.ts   colormap.xml
src/ui/core.ts          HudCore: HudState + GameData + RPC actions (shared by both views)
src/ui/css.ts           the Stage 5 CSS view (fallback, ?hud=css)
src/ui/uia/art.ts       UiArt: texture rid → decoded canvas → blob URL; tints; spriteStyle()
src/ui/uia/render.ts    UiaView: widget tree → DOM (states, nine-slice, progress, slider, text, flip-books)
src/ui/uia/hud.ts       loadHudLayouts() + mountUiaHud(): the panels and their data bindings
src/ui/index.ts         mountHud(): CSS view first, then swaps to the uia view once the install's layouts load
```

**Panels and their layouts.** Data is the same `HudCore` state as the CSS view, so it's live server traffic only:

| Panel | Layout (root) | Bound widgets |
|---|---|---|
| Vitals | Player.uia (`Player_Window`) | Name, level, the two-part health and IS bars (filled/empty halves resized to the value), numbers, Respawn on death |
| Target | Target.uia (`Target_Window`, placed under the vitals) | Name, level, health `Progress`, nearby list (Tab / click) |
| Ability bar | ToolBar.uia (`ToolBar_Background`) | `Button_Item1..10`: icons from the GOB, click to cast (`80 b9`), cooldown digits. Empty slots show the client's own scanline flip-book |
| Cast bar | Casting.uia | `Casting_Bar` fill and `Casting_Text` while `80 ac` runs |
| Chat | Chat.uia (`Chat_Root` + `Chat_Window_Main`) | Lines in `Chat_List_Anchor` in colormap channel colours. `Chat_Text_Input`. Channel buttons filter and pick the send channel. Team invites use `Chat_Button_System_Accept/Decline` |
| Inventory | Inventory.uia | `Inventory_List` 4×4 cells per bag (`Inventory_Option_Bag1..6`, 16 slots each), select/move (`65`), double-click or the button to use (`80 c6`). `Inventory_ShortName`, `Inventory_Info_Label` "Information: %U" |
| Missions | MissionSelection.uia / MissionStatus.uia (`Msn_Base`) | Contact name, offers in `Msn_Tree_Missions`, briefing in `Msn_Label_Details`, Accept (`80 9b`); once active, the title and Objectives/Status/Log tabs |
| Team / crew | MiniGroup.uia, Crew.uia | Team title and members, invite box (`80 8c`), Accept/Decline (`6f`), Leave. Crew name and members (`80 86`) |
| Map | Map.uia (`Map_Base`) | The district page (atlas.xml) drawn in `Map_Image_BG` with you, entities and mission locations. Location and coordinates labels, zoom in/out, coordinates toggle |
| Character | Status_Common.uia + Status_Base.uia | Handle, name, level, experience, information, the five attributes with spent points, plus CQ/reputation/background in the character-render area |
| Abilities | InGame_Abilities.uia (`Frame`) | 133 known in the discipline area with Load/Unload (`80 ae`) and Use, the description pane (icon, name, level, text), loaded counter |
| Compass, toolbars | Compass.uia, Chat_Toolbar.uia | Ring rotates with the camera; Character/Mission/Chat/Comm buttons open windows |

**Placement:**
- The layouts have absolute 800×600 rects and nothing in the file says how they follow a larger screen. The client does that in code.
- The HUD scales each layout by `min(width/800, height/600)`, clamped to 1–2 (`?hudscale=` overrides it).
- Each layout sticks to the screen edge (third) its design rect sits in. That's a **heuristic**, documented as such.
- `Move` widgets drag their window, and a clicked window comes to the front.

**For other HUD components** (combat log, buff bar, damage numbers):
- `hud.addPanel(id, el, {rect, title?, frame?})` puts any element into the view that is showing. It follows the css → uia swap.
- In the uia view, a titled panel gets the client's nine-slice window frame (borrowed from `MiniObj_Frame`) and is draggable. The panel's `rect` is given in 800×600 design space.
- `hud.skin` (uia only) gives:
  - colormap colours (`Text_Chat_System_Combat_Dmg_Self` …);
  - the client's buttons;
  - any texture sprite by rid and source rect;
  - the font sizes.
- `hud.onViewChange` reports the swap.
- `BuffsHud.uia` (`BuffHud_List`) and `Player.uia`'s `BuffHud_CondFlag_List` are the client's own buff-bar slots, ready to bind.

## Evidence (live, disposable server `mxotest_web8_*`, 2026-11-25)

**`?e2e` run in `play.html` with the uia HUD: `pass: true`, `problems: []`.**
- Vitals showed WebRunner 500 / 500 during and after the run. The coordinator's "Health 0 / 0" report on master did not reproduce here.
- Load time: 16 layouts in 172 ms; the art (the textures those layouts draw) in 1.75 s; 2.0 s in all.

Actions taken through the original layouts:
- **Ability load.** Clicking Load on Awakened in InGame_Abilities was accepted (`80 b2`, slot 0, level 50). Its icon appeared in `Button_Item1` of the ToolBar.
- **Mission.** Opening the mission window asked Zion: Tyndall offered 2 missions. Selecting Courier showed "Carry a data disk between two Zion couriers." in `Msn_Label_Details` and filled the markup string "{c:00FFFF}Selected Mission:{/c} {c:00FF00}%s{/c}". Accept made MissionStatus show "Courier" and the objective "Talk to Leto".
- **Team, tell and chat.**
  - A second client (WebRunner) ran in an iframe. WebScout invited it from the MiniGroup invite box, and WebRunner accepted with its chat window's Accept button.
  - Both HUDs listed WebScout and WebRunner in "WebScout's Mission Team". The chat showed "WebRunner joined your team."
  - WebRunner's tell arrived in WebScout's Chat.uia window as "[tell] WebRunner: …".
- **Map.** The Richland page showed "Richland · Mara" with the marker on Mara and the coordinates label 17620, 3093.

Screenshots are in the notes folder `uia-evidence/`, not the repo:

| File | Shows |
|---|---|
| `00-first-uia-hud-in-world.jpg` | First render: Player, ToolBar with GOB icons, Target "No target" with the nearby list, Chat, Compass, Chat_Toolbar |
| `01-inventory-uia-margin-items.jpg` | Inventory.uia with paper doll, bags and items |
| `02-e2e-pass-with-uia-hud.jpg` | `?e2e` pass with the uia HUD, `?sector` answered in Chat.uia |
| `03-map-richland-mara-target-npc.jpg` | Map.uia: Richland/Mara with the marker; Target.uia on Agent Wilson |
| `04-status-window-character.jpg` | Status_Common + Status_Base: handle, name, level, exp, info, attributes |
| `05-abilities-window-133-known.jpg` | InGame_Abilities with 133 known abilities |
| `06-abilities-load-awakened-80b2-toolbar-icon.jpg` | After Load: Awakened loaded, description pane, icon on the ToolBar |
| `07-mission-selection-tyndall-courier-markup.jpg` | MissionSelection: Tyndall, 2 offers, Courier briefing, coloured "Selected Mission:" |
| `08-mission-status-accepted-objective.jpg` | MissionStatus after Accept: objective "Talk to Leto" |
| `09-team-two-clients-tell-crew-addPanel-demo.jpg` | MiniGroup with both members, Crew.uia, the tell line, and a framed `addPanel` demo |
| `10-1280x720-anchoring-scale-1.2.jpg` | 1280×720: scale 1.2, layouts anchored to their edges |
| `11-hud-css-fallback.jpg` | `?hud=css`: the Stage 5 CSS HUD |

Tests: `tests/uia.test.ts` has 9 synthetic tests:
- header, tree from child counts, rects/text/styles/actions;
- image blocks with flip-book keys after a keyed record;
- empty layout, version checks, trailing bytes;
- colormap parsing;
- parameter filling and sprite mapping.

## Gaps and next steps

1. **`.ffa` bitmap fonts:** decode the glyph table and draw text with the client's own glyphs, instead of the system's Franklin Gothic.
2. **Screen anchoring:** the "nearest edge" placement is a guess; the client.dll code that positions layouts hasn't been read. Field 0x04c (5–13) is unidentified and may be a layer.
3. **Unbound widgets:**
   - experience pips (`Exp_1..10`) and the experience bar: no level thresholds in the HUD state;
   - target vulnerabilities and chevrons;
   - the buddy list and channel list windows (hidden);
   - the hotbar's second row (`_alt`, hidden);
   - the Status tabs other than Base.
4. **FX widgets (308)** aren't drawn: they name particle effects in `fx.pkb`, not UI art.
5. **Paper doll and character render areas** show the client's `whiteback` backdrop; the 3D character isn't rendered into them.
6. **Missing texture `52000010`** (117 references, 32×32 placeholders) isn't in this install's rezmap.
7. **Art decode time:** about 1.75 s on first load. The 512² A8R8G8B8 atlases could be decoded lazily per window instead.

## Server proposal

None. Everything above runs against the unmodified server.
